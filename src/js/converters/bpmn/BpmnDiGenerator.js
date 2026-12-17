import { generateLayout, DEFAULT_LAYOUT_ALGORITHM, layoutUsesPipeline } from './layout/index.js';
import { applyPipeline } from './layout/pipeline/index.js';
import { collectAllNodes, LABELED_EVENT_TAGS } from './layout/layoutUtils.js';


// Переиспользование раскладки (B-6).
//
// Кэш живёт между вызовами: редактор пересобирает схему на каждую паузу в наборе,
// и одна и та же структура не должна раскладываться заново. Поэтому ключ обязан
// описывать ВСЁ, что раскладка читает как геометрию. Пропущенный вход — это не
// «лишний пересчёт», а залипшая схема: узлы, дорожки и резервы вернутся из
// снимка, а изменившийся вход применят только те шаги, что идут ПОСЛЕ
// восстановления (`applyArtifactBounds`). Ровно так «Билет» с `.положение низ`
// переезжал на `лево`, оставляя зарезервированную снизу полосу.
const LAYOUT_CACHE_LIMIT = 8;
const layoutCache = new Map();
const layoutStats = { runs: 0, hits: 0 };

export function getLayoutStats() {
  return { runs: layoutStats.runs, hits: layoutStats.hits };
}

export function resetLayoutStats() {
  layoutStats.runs = 0;
  layoutStats.hits = 0;
}

/** Сбросить кэш раскладки: тесты сравнивают свежий расчёт с повторным. */
export function clearLayoutCache() {
  layoutCache.clear();
}

/**
 * Ключ артефакта: сторона, `.внутри-дорожки` и подпись — входы геометрии.
 *
 * `collectArtifactReserves` резервирует место по стороне (`artifactsAboveTask`,
 * `artifactsBelowTask`, `artifactsSideTask`), а подпись входит в резерв своей
 * высотой. Одни только id (как было раньше) делали смену `.положение`
 * невидимой для кэша.
 */
function artifactKey(ref) {
  return [
    ref.id,
    ref.side || 't',
    ref.insideLane === false ? 'out' : 'in',
    ref.name || '',
  ].join('>');
}

function structuralKey(model, algorithm, alignEndEvents = true) {
  const parts = [];

  // Алгоритм раскладки входит в ключ: две схемы с одинаковой структурой, но
  // разными директивами `! алгоритм-автораскладки` дают разную геометрию, и
  // снимок одного алгоритма не должен применяться к другому.
  parts.push('a:' + (algorithm || DEFAULT_LAYOUT_ALGORITHM));
  // Директива `! не-сдвигать-события-конца`: флаг меняет геометрию, поэтому
  // он входит в ключ кэша — иначе снимок с выравниванием вернулся бы в
  // раскладку без него.
  parts.push('e:' + (alignEndEvents === false ? 'off' : 'on'));

  const collab = model.collaboration;
  parts.push(collab ? [
    // Имя участника — часть раскладки: `BpmnLayoutGenerator` переносит его по
    // высоте пула, поэтому переименование пула обязано миновать кэш.
    collab.participants.map(p => p.id + '>' + p.processRef + '>' + (p.name || '')).join(','),
    collab.associations.map(a => a.id + ':' + a.sourceRef + '>' + a.targetRef).join(','),
    collab.messageFlows.map(m => m.id + ':' + m.sourceRef + '>' + m.targetRef).join(','),
    // Текст комментария — его размер (`annotationSize`) входит в резерв вокруг
    // владельца, сторона и `.внутри-дорожки` двигают сам комментарий.
    collab.textAnnotations.map(t => [t.id, t.side || 't',
      t.insideLane === false ? 'out' : 'in', t.text || ''].join('>')).join(','),
  ].join('|') : '-');

  const boundsKey = (node) => (node.bounds
    ? [node.bounds.x, node.bounds.y, node.bounds.width, node.bounds.height].join(':')
    : '');
  const joinKey = (node) => (node.joinBounds
    ? [node.joinBounds.x, node.joinBounds.y].join(':')
    : '');

  for (const process of model.processes) {
    parts.push('p:' + process.id + ':' +
      process.lanes.map(l => l.id + '[' + l.flowNodeRefs.join(',') + ']').join(','));

    const walk = (nodes) => {
      for (const node of nodes) {
        // Имя в ключе — только там, где оно меняет геометрию. Подпись шлюза и
        // подпись события пишутся в DI своей рамкой (`labelWidth`,
        // `eventLabelReserve`, резерв подписи шлюза), поэтому новая подпись
        // сдвигает резервы и рамку. Подпись задачи bpmn.io верстает сам внутри
        // фигуры, поэтому переименование задачи раскладку не сдвигает
        // (B-6: кэш переиспользуется).
        const geometryName = String(node.tag || '').includes('Gateway') ||
          LABELED_EVENT_TAGS.has(node.tag)
          ? (node.name || '') : '';
        parts.push([
          node.id, node.tag, geometryName, node.laneId || '', node.attachedToRef || '',
          node.triggeredByEvent ? 'tev' : '',
          node.isExpanded === false ? 'col' : '',
          (node.eventDefinitions || []).map(d => d.definition).join('+'),
          node.cancelActivity === false ? 'nc' : '',
          node.isForCompensation ? 'comp' : '',
          node.defaultFlowId || '',
          node.loopCharacteristics ? JSON.stringify(node.loopCharacteristics) : '',
          (node.dataInputAssocs || []).map(a => a.sourceRef).join(','),
          (node.dataOutputAssocs || []).map(a => a.targetRef).join(','),
          boundsKey(node), joinKey(node),
        ].join('/'));
        if (node.children && node.children.length) {
          parts.push('{');
          walk(node.children);
          parts.push('}');
        }
      }
    };
    walk(process.flowNodes);

    for (const flow of process.sequenceFlows) {
      parts.push(flow.id + '>' + flow.sourceRef + '-' + flow.targetRef +
        (flow.name ? '/' + flow.name : '') + (flow.condition ? '/c' : ''));
    }
    for (const node of collectAllNodes(process.flowNodes)) {
      for (const flow of node.sequenceFlows || []) {
        parts.push(flow.id + '>' + flow.sourceRef + '-' + flow.targetRef +
          (flow.name ? '/' + flow.name : '') + (flow.condition ? '/c' : ''));
      }
    }

    parts.push('d:' + process.dataObjects.map(obj => obj.id).join(','));
    parts.push('r:' + process.dataObjectRefs
      .map(ref => artifactKey(ref) + '>' + ref.dataObjectRef).join(','));
    parts.push('s:' + process.dataStores.map(ref => artifactKey(ref)).join(','));
    parts.push('g:' + (process.groups || [])
      .map(group => group.id + '>' +
        (group.owners && group.owners.length ? group.owners : (group.ownerId ? [group.ownerId] : [])).join('+') +
        ':' + (group.name || '')).join(','));
  }

  return parts.join('|');
}

function snapshotGeometry(model) {
  const copyPoint = (point) => (point ? { ...point } : null);
  const copyWaypoints = (points) => (points ? points.map(([x, y]) => [x, y]) : null);

  const processes = [];
  for (const process of model.processes) {
    const allNodes = collectAllNodes(process.flowNodes);

    const nodes = allNodes.map(node => ({
      id: node.id,
      bounds: copyPoint(node.bounds),
      labelPos: copyPoint(node.labelPos),
      // Грань, на которой висит граничное событие: `fixBoundaryBounds` считает
      // рамку кружка от рамки задачи, и без флага кэшированная раскладка
      // вернула бы кружок на нижнюю грань, а трассу потока — с верхней.
      boundaryUp: node.boundaryUp === true,
      // Коридоры message flow — выход раскладки, который читает общий конвейер
      // (`messageFlowRoutes`, `alignMessageFlowTargets`). Без них попадание в
      // кэш теряет оси связи: пул-приёмник не сдвигается под вертикаль, а
      // маршрут падает в старую форму — геометрия стрелок меняется от кнопки
      // «Обновить» (КАСКО 15/19, кейсы 7/8/9).
      messageCorridorX: node.messageCorridorX,
      messageCorridorSide: node.messageCorridorSide || null,
      messageCorridorWidth: node.messageCorridorWidth,
      messageCorridorMode: node.messageCorridorMode || null,
      messageTargetCorridorX: node.messageTargetCorridorX,
      messageTargetCorridorSide: node.messageTargetCorridorSide || null,
      messageTargetCorridorWidth: node.messageTargetCorridorWidth,
      messageTargetCorridorMode: node.messageTargetCorridorMode || null,
      messageTargetCorridorXByFlow: node.messageTargetCorridorXByFlow
        ? { ...node.messageTargetCorridorXByFlow }
        : null,
      dataAssocs: [
        ...(node.dataInputAssocs || []).map(assoc => ({
          id: assoc.id,
          waypoints: copyWaypoints(assoc.waypoints),
          labelPos: copyPoint(assoc.labelPos),
        })),
        ...(node.dataOutputAssocs || []).map(assoc => ({
          id: assoc.id,
          waypoints: copyWaypoints(assoc.waypoints),
          labelPos: copyPoint(assoc.labelPos),
        })),
      ],
    }));

    const flows = [];
    const addFlow = (flow) => flows.push({
      id: flow.id,
      waypoints: copyWaypoints(flow.waypoints),
      labelPos: copyPoint(flow.labelPos),
    });
    for (const flow of process.sequenceFlows) addFlow(flow);
    for (const node of allNodes) {
      for (const flow of node.sequenceFlows || []) addFlow(flow);
    }

    const artifacts = [
      ...process.dataObjectRefs.map(ref => ({
        id: ref.id, bounds: copyPoint(ref.bounds), labelPos: copyPoint(ref.labelPos),
      })),
      ...process.dataStores.map(ref => ({
        id: ref.id, bounds: copyPoint(ref.bounds), labelPos: copyPoint(ref.labelPos),
      })),
    ];
    const groups = (process.groups || []).map(group => ({
      id: group.id, bounds: copyPoint(group.bounds), labelPos: copyPoint(group.labelPos),
    }));
    const associations = (process.associations || []).map(assoc => ({
      id: assoc.id,
      waypoints: copyWaypoints(assoc.waypoints),
      labelPos: copyPoint(assoc.labelPos),
    }));

    processes.push({
      id: process.id,
      bounds: copyPoint(process.bounds),
      lanes: process.lanes.map(lane => ({ id: lane.id, bounds: copyPoint(lane.bounds) })),
      nodes,
      flows,
      artifacts,
      groups,
      associations,
    });
  }

  // Геометрия collaboration (пулы, комментарии, ассоциации, message flow) —
  // часть снимка: модуль, раскладывающий схему целиком (`pipeline: false`),
  // не пересчитывает её после восстановления из кэша.
  let collaboration = null;
  if (model.collaboration) {
    const collab = model.collaboration;
    collaboration = {
      participants: collab.participants.map(item => ({
        id: item.id, name: item.name, bounds: copyPoint(item.bounds),
      })),
      textAnnotations: collab.textAnnotations.map(item => ({
        id: item.id, bounds: copyPoint(item.bounds),
      })),
      associations: collab.associations.map(item => ({
        id: item.id,
        waypoints: copyWaypoints(item.waypoints),
        labelPos: copyPoint(item.labelPos),
      })),
      messageFlows: collab.messageFlows.map(item => ({
        id: item.id,
        waypoints: copyWaypoints(item.waypoints),
        labelPos: copyPoint(item.labelPos),
      })),
    };
  }

  return { processes, collaboration };
}

function applyGeometry(model, snapshot) {
  const byProcessId = new Map(snapshot.processes.map(item => [item.id, item]));

  for (const process of model.processes) {
    const saved = byProcessId.get(process.id);
    if (!saved) return false;

    process.bounds = saved.bounds ? { ...saved.bounds } : null;

    const laneById = new Map(saved.lanes.map(item => [item.id, item]));
    for (const lane of process.lanes) {
      const laneSnapshot = laneById.get(lane.id);
      if (!laneSnapshot) return false;
      lane.bounds = laneSnapshot.bounds ? { ...laneSnapshot.bounds } : null;
    }

    const nodeById = new Map(saved.nodes.map(item => [item.id, item]));
    const allNodes = collectAllNodes(process.flowNodes);

    for (const node of allNodes) {
      const nodeSnapshot = nodeById.get(node.id);
      if (!nodeSnapshot) return false;
      node.bounds = nodeSnapshot.bounds ? { ...nodeSnapshot.bounds } : null;
      node.labelPos = nodeSnapshot.labelPos ? { ...nodeSnapshot.labelPos } : null;
      node.boundaryUp = nodeSnapshot.boundaryUp === true;

      // Коридоры message flow возвращаются в модель: конвейер после
      // восстановления из кэша читает их так же, как после раскладки.
      const restoreCorridorX = (key, value) => {
        if (value !== undefined) node[key] = value;
        else delete node[key];
      };
      restoreCorridorX('messageCorridorX', nodeSnapshot.messageCorridorX);
      restoreCorridorX('messageCorridorWidth', nodeSnapshot.messageCorridorWidth);
      node.messageCorridorSide = nodeSnapshot.messageCorridorSide;
      if (nodeSnapshot.messageCorridorMode) node.messageCorridorMode = nodeSnapshot.messageCorridorMode;
      else delete node.messageCorridorMode;
      restoreCorridorX('messageTargetCorridorX', nodeSnapshot.messageTargetCorridorX);
      restoreCorridorX('messageTargetCorridorWidth', nodeSnapshot.messageTargetCorridorWidth);
      node.messageTargetCorridorSide = nodeSnapshot.messageTargetCorridorSide;
      if (nodeSnapshot.messageTargetCorridorMode) node.messageTargetCorridorMode = nodeSnapshot.messageTargetCorridorMode;
      else delete node.messageTargetCorridorMode;
      if (nodeSnapshot.messageTargetCorridorXByFlow) {
        node.messageTargetCorridorXByFlow = { ...nodeSnapshot.messageTargetCorridorXByFlow };
      } else {
        delete node.messageTargetCorridorXByFlow;
      }

      const assocById = new Map(nodeSnapshot.dataAssocs.map(item => [item.id, item]));
      for (const assoc of [...node.dataInputAssocs || [], ...node.dataOutputAssocs || []]) {
        const item = assocById.get(assoc.id);
        if (!item) return false;
        assoc.waypoints = item.waypoints
          ? item.waypoints.map(([x, y]) => [x, y])
          : null;
        assoc.labelPos = item.labelPos ? { ...item.labelPos } : null;
      }
    }

    const flowById = new Map(saved.flows.map(item => [item.id, item]));
    const restoreFlow = (flow) => {
      const flowSnapshot = flowById.get(flow.id);
      if (!flowSnapshot) return false;
      flow.waypoints = flowSnapshot.waypoints
        ? flowSnapshot.waypoints.map(([x, y]) => [x, y])
        : null;
      flow.labelPos = flowSnapshot.labelPos ? { ...flowSnapshot.labelPos } : null;
      return true;
    };

    for (const flow of process.sequenceFlows) {
      if (!restoreFlow(flow)) return false;
    }
    for (const node of allNodes) {
      for (const flow of node.sequenceFlows || []) {
        if (!restoreFlow(flow)) return false;
      }
    }

    const artifactById = new Map(saved.artifacts.map(item => [item.id, item]));
    for (const ref of [...process.dataObjectRefs, ...process.dataStores]) {
      const item = artifactById.get(ref.id);
      if (!item) return false;
      ref.bounds = item.bounds ? { ...item.bounds } : null;
      ref.labelPos = item.labelPos ? { ...item.labelPos } : null;
    }

    const groupById = new Map(saved.groups.map(item => [item.id, item]));
    for (const group of process.groups || []) {
      const item = groupById.get(group.id);
      if (!item) return false;
      group.bounds = item.bounds ? { ...item.bounds } : null;
      group.labelPos = item.labelPos ? { ...item.labelPos } : null;
    }

    const assocById = new Map(saved.associations.map(item => [item.id, item]));
    for (const assoc of process.associations || []) {
      const item = assocById.get(assoc.id);
      if (!item) return false;
      assoc.waypoints = item.waypoints
        ? item.waypoints.map(([x, y]) => [x, y])
        : null;
      assoc.labelPos = item.labelPos ? { ...item.labelPos } : null;
    }
  }

  if (model.collaboration) {
    const collab = model.collaboration;
    const saved = snapshot.collaboration;
    if (!saved) return false;

    const participantById = new Map(saved.participants.map(item => [item.id, item]));
    for (const participant of collab.participants) {
      const item = participantById.get(participant.id);
      if (!item) return false;
      participant.bounds = item.bounds ? { ...item.bounds } : null;
      // Имя участника раскладка переносит по высоте пула
      // (`poolLines.join('\n')`): без возврата имени кэш теряет перенос строки.
      participant.name = item.name;
    }

    const annotationById = new Map(saved.textAnnotations.map(item => [item.id, item]));
    for (const annotation of collab.textAnnotations) {
      const item = annotationById.get(annotation.id);
      if (!item) return false;
      annotation.bounds = item.bounds ? { ...item.bounds } : null;
    }

    const restoreCollabEdge = (savedItems, entities) => {
      const byId = new Map(savedItems.map(item => [item.id, item]));
      for (const entity of entities || []) {
        const item = byId.get(entity.id);
        if (!item) return false;
        entity.waypoints = item.waypoints
          ? item.waypoints.map(([x, y]) => [x, y])
          : null;
        entity.labelPos = item.labelPos ? { ...item.labelPos } : null;
      }
      return true;
    };
    if (!restoreCollabEdge(saved.associations, collab.associations)) return false;
    if (!restoreCollabEdge(saved.messageFlows, collab.messageFlows)) return false;
  }

  return true;
}

function rememberLayout(key, model) {
  if (layoutCache.has(key)) layoutCache.delete(key);
  layoutCache.set(key, snapshotGeometry(model));
  while (layoutCache.size > LAYOUT_CACHE_LIMIT) {
    layoutCache.delete(layoutCache.keys().next().value);
  }
}

export function recalculateDi(model, options = {}) {
  const algorithm = (options && options.algorithm) || DEFAULT_LAYOUT_ALGORITHM;
  const alignEndEvents = (options && options.alignEndEvents) !== false;
  const key = structuralKey(model, algorithm, alignEndEvents);
  const cached = layoutCache.get(key);

  if (cached && applyGeometry(model, cached)) {
    layoutStats.hits++;
  } else {
    // Модуль раскладки выбирается директивой `! алгоритм-автораскладки`
    // (см. `layout/index.js`); без директивы — раскладка ЯРБП.
    generateLayout(model, algorithm, { alignEndEvents });
    layoutStats.runs++;
    rememberLayout(key, model);
  }

  // Общий конвейер (артефакты, message flow, пулы, группы, ассоциации) —
  // отдельный слой `layout/pipeline/`. Модуль, раскладывающий схему целиком
  // (`pipeline: false`), отдаёт готовую геометрию и конвейером не трогается.
  if (layoutUsesPipeline(algorithm)) {
    applyPipeline(model, algorithm);
  }

  return model;
}
