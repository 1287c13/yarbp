import { BpmnLayoutGenerator } from './BpmnLayoutGenerator.js';
import { LAYOUT } from './layoutConfig.js';
import {
  collectAllNodes, collectNodesById, collectNodeIds,
  findAssocOwner, findAssocOwnerAll, simpleWaypoints, messageFlowWaypoints,
  assocWaypoints,
  annotationSize, artifactLabelSide, artifactJointSide, eventLabelSize,
  LABELED_EVENT_TAGS,
} from './layoutUtils.js';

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

function structuralKey(model) {
  const parts = [];

  const collab = model.collaboration;
  parts.push(collab ? [
    collab.participants.map(p => p.id + '>' + p.processRef).join(','),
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

    processes.push({
      id: process.id,
      bounds: copyPoint(process.bounds),
      lanes: process.lanes.map(lane => ({ id: lane.id, bounds: copyPoint(lane.bounds) })),
      nodes,
      flows,
    });
  }
  return { processes };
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

export function recalculateDi(model) {
  const key = structuralKey(model);
  const cached = layoutCache.get(key);

  if (cached && applyGeometry(model, cached)) {
    layoutStats.hits++;
  } else {
    const layout = new BpmnLayoutGenerator(model);
    layout.generate();
    layoutStats.runs++;
    rememberLayout(key, model);
  }

  // сначала артефакты: они могут поднять верхнюю границу пула,
  // и участник должен получить уже итоговые размеры
  for (const process of model.processes) {
    applyArtifactBounds(model, process);
  }

  // B-23: артефакт сбоку занимает центр грани — вход в неё уводится мимо.
  clearArtifactEntryBands(model);

  syncParticipantBounds(model);

  applyCollaborationArtifacts(model);

  // комментарии ставятся поверх объектов данных и тоже могут поднять рамку —
  // участник должен узнать об этом до того, как его размеры уйдут в XML
  syncParticipantBounds(model);

  for (const process of model.processes) {
    fixBoundaryBounds(process);
  }

  stackProcesses(model);

  // D28: пул-приёмник сообщения сдвигается под вертикаль связи.
  alignMessageFlowTargets(model);

  // Чёрные ящики — по итоговым границам процесс-пулов: `stackProcesses` ставит
  // их ДО выравнивания связей, а `alignMessageFlowTargets` двигает процесс-пул.
  syncBlackBoxPools(model);

  // Дорожки-группы (вложенные) получают рамку по объединению листьев — после
  // всех сдвигов пулов.
  for (const process of model.processes) {
    computeParentLaneBounds(process);
  }

  for (const process of model.processes) {
    applyGroupBounds(process);
  }

  for (const process of model.processes) {
    refreshAssocWaypoints(process);
    keepArtifactLabelsOffStrokes(process);
  }
  refreshCollaborationWaypoints(model);

  return model;
}


/**
 * Вход потока в боковую грань — мимо артефакта (B-23).
 *
 * Объект данных `.положение лево` стоит на `visualIndent` левее задачи и по
 * высоте накрывает центр её левой грани — то есть ровно точку входа потока
 * (`7.txt`: «Оплатить счёт» и объект «Счёт»). Сдвинуть артефакт некуда: в
 * дорожке над задачей и под ней по `contentPadding`, а объект с подписью выше
 * этой полосы. Поэтому сдвигается АНКЕР входа: поток входит в ту же грань ниже
 * (или выше) объекта, а отрезок подхода переставляется на новый Y. Фигура,
 * дорожка и пул при этом не двигаются.
 */
function clearArtifactEntryBands(model) {
  for (const process of model.processes) {
    const artifacts = [...process.dataObjectRefs, ...process.dataStores]
      .filter(ref => ref.bounds);
    if (!artifacts.length) continue;

    const nodes = collectAllNodes(process.flowNodes);
    const flows = [...process.sequenceFlows];
    for (const node of nodes) {
      for (const flow of node.sequenceFlows || []) flows.push(flow);
    }

    for (const flow of flows) {
      const points = flow.waypoints;
      if (!points || points.length < 3) continue;

      const end = points[points.length - 1];
      const corner = points[points.length - 2];
      const before = points[points.length - 3];
      // Грань входа принимает горизонталь, а подход к повороту — вертикаль.
      if (Math.abs(corner[1] - end[1]) > 0.5) continue;
      if (Math.abs(before[0] - corner[0]) > 0.5) continue;

      const target = nodes.find(node => node.id === flow.targetRef && node.bounds);
      if (!target) continue;
      const box = target.bounds;
      const onFace = Math.abs(end[0] - box.x) < 0.5 ||
        Math.abs(end[0] - (box.x + box.width)) < 0.5;
      if (!onFace) continue;

      const lo = Math.min(corner[0], end[0]);
      const hi = Math.max(corner[0], end[0]);
      const crossed = artifacts.find(ref => {
        const rect = ref.bounds;
        if (rect.y - 0.5 >= end[1] || rect.y + rect.height + 0.5 <= end[1]) return false;
        return lo < rect.x + rect.width && hi > rect.x;
      });
      if (!crossed) continue;

      const rect = crossed.bounds;
      // Зазор до артефакта — читаемый, а от края грани хватает полутора пикселей:
      // анкер обязан остаться СТРОГО внутри грани.
      const clearance = LAYOUT.visualIndent / 2;
      const top = box.y + 1.5;
      const bottom = box.y + box.height - 1.5;
      let y = null;
      if (rect.y + rect.height + clearance <= bottom) {
        y = rect.y + rect.height + clearance;
      } else if (rect.y - clearance >= top) {
        y = rect.y - clearance;
      }
      if (y === null) continue;

      points[points.length - 1] = [end[0], y];
      points[points.length - 2] = [corner[0], y];
    }
  }
}


function syncParticipantBounds(model) {
  if (!model.collaboration) return;
  for (const process of model.processes) {
    const participant = model.collaboration.participants.find(
      p => p.processRef === process.id);
    if (!participant || !process.bounds) continue;
    participant.bounds = {
      x: process.bounds.x,
      y: process.bounds.y,
      width: process.bounds.width,
      height: process.bounds.height,
    };
  }
}


/**
 * Пул-чёрный-ящик встаёт по границам процесс-пулов ПОСЛЕ выравнивания связей.
 *
 * `stackProcesses` ставит ящик по `processPools[0].bounds.x` и `max(width)` в тот
 * момент, когда пулы ещё не сдвинуты, а `alignMessageFlowTargets` двигает
 * процесс-пул уже после (`7.txt`: `Participant_1` 174.5…2439.75, ящик — на
 * −30…2235.25, то есть на 204.5 левее и с недобором справа). Внутри ящика пусто,
 * важна только рамка, в которую входит message flow, поэтому левый край и ширину
 * берём по факту: `x = min(x)`, `width = max(width)`. `y`/`height` не трогаем —
 * их задал стек.
 */
function syncBlackBoxPools(model) {
  const collab = model.collaboration;
  if (!collab) return;
  const processPools = collab.participants.filter(p => p.processRef && p.bounds);
  if (!processPools.length) return;

  const x = processPools.reduce((acc, p) => Math.min(acc, p.bounds.x), Infinity);
  const width = processPools.reduce((acc, p) => Math.max(acc, p.bounds.width), 0);

  for (const participant of collab.participants) {
    if (participant.processRef || !participant.bounds) continue;
    participant.bounds.x = x;
    participant.bounds.width = width;
  }
}


/**
 * Подпись артефакта — на стороне, противоположной входу ассоциации.
 *
 * bpmn.io рисует подпись объекта данных под фигурой. Ассоциация входит в грань,
 * обращённую к владельцу (объект над задачей — вход снизу), и подпись под
 * фигурой оказывается ровно на линии: текст читался перечёркнутым. Ставим
 * подпись явными `Bounds` на противоположную сторону; сторона входа считается
 * той же функцией, что и в трассе (`artifactJointSide`).
 */
function placeArtifactLabel(ref, owner) {
  if (!ref.name || !ref.bounds || !owner || !owner.bounds) return;
  const joint = artifactJointSide(ref.bounds, owner.bounds);
  const side = artifactLabelSide(joint);
  const size = eventLabelSize(ref.name);
  ref.labelPos = {
    x: ref.bounds.x + ref.bounds.width / 2 - size.width / 2,
    y: side === 't'
      ? ref.bounds.y - size.height - LAYOUT.artifactLabelGap
      : ref.bounds.y + ref.bounds.height + LAYOUT.artifactLabelGap,
    width: size.width,
    height: size.height,
  };
}


/**
 * Мешает ли коридор сообщения артефакту на стороне `side` узла.
 *
 * Линия уходит от источника вниз (если приёмник ниже) или вверх; в приёмник она
 * приходит с противоположной стороны. Артефакт, стоящий на этой грани, линия
 * перечеркнёт — его уводят в сторону, как от вертикального потока.
 */
function artifactCorridorConflict(model, nodeId, side) {
  const collab = model.collaboration;
  if (!collab || !collab.messageFlows.length) return false;
  if (side !== 't' && side !== 'b') return false;

  const processIndex = (id) => {
    for (let i = 0; i < model.processes.length; i++) {
      const ids = new Set();
      collectNodeIds(model.processes[i].flowNodes, ids);
      if (ids.has(id)) return i;
    }
    return null;
  };

  for (const flow of collab.messageFlows) {
    const from = processIndex(flow.sourceRef);
    const to = processIndex(flow.targetRef);
    if (from === null || to === null || from === to) continue;
    const dir = to > from ? 'down' : 'up';

    if (flow.sourceRef === nodeId) {
      if (dir === 'down' && side === 'b') return true;
      if (dir === 'up' && side === 't') return true;
    }
    if (flow.targetRef === nodeId) {
      if (dir === 'down' && side === 't') return true;
      if (dir === 'up' && side === 'b') return true;
    }
  }
  return false;
}


/**
 * Есть ли у узла поток через грань со стороны артефакта: верхнюю — если объект
 * данных стоит над задачей, нижнюю — если под ней.
 *
 * Нужно для выбора места артефакта: если с этой стороны входит/выходит поток,
 * артефакт уводят с осевой линии, иначе трасса идёт сквозь него (маршрутизатор
 * входит в грань по центру). Если потока нет — артефакт встаёт ровно над/под
 * центром, и ассоциация к нему получается прямой линией.
 *
 * Проверяется ФАКТИЧЕСКИЙ стык трассы, а не положение соседа по потоку. Пока
 * сравнивались только `y`, «потоком сверху» считалась любая задача ниже
 * источника — даже когда стрелка входила в её ЛЕВУЮ грань. Артефакт уводили с
 * оси без причины, и ассоциация «объект ↔ задача» рисовалась изломом:
 * `notes/cases/bpmn-golden/2.txt` («Оформить заказ поставщику»: вертикаль
 * `Flow_3` идёт на 12 px левее объекта) и `6.txt` («Принять товар на склад»).
 * У одной и той же схемы одиночный объект данных над задачей выходил то
 * прямой линией, то ломаной — ровно из-за этого ложного срабатывания.
 *
 * Стык в BPMN — центр грани, поэтому проверка точная: точка совпадает с
 * центром нужной грани и по X, и по Y. Нет трасс (ручная геометрия, пустой
 * поток) — остаётся прежняя грубая оценка по `y`.
 */
function hasVerticalPort(node, nodesById, flowsById, above) {
  if (!node || !node.bounds) return false;
  const cx = node.bounds.x + node.bounds.width / 2;
  const faceY = above ? node.bounds.y : node.bounds.y + node.bounds.height;
  const tolerance = 1;

  let measured = 0;
  const flowIds = [...(node.incoming || []), ...(node.outgoing || [])];
  for (const flowId of flowIds) {
    const flow = flowsById.get(flowId);
    const waypoints = flow && flow.waypoints;
    if (!waypoints || waypoints.length < 2) continue;
    measured++;
    const point = flow.sourceRef === node.id
      ? waypoints[0]
      : waypoints[waypoints.length - 1];
    if (Math.abs(point[0] - cx) <= tolerance && Math.abs(point[1] - faceY) <= tolerance) {
      return true;
    }
  }
  if (measured) return false;      // трассы известны — ответ точный

  const oTop = node.bounds.y;
  const oBottom = node.bounds.y + node.bounds.height;

  const check = (otherId) => {
    const other = nodesById.get(otherId);
    if (!other || !other.bounds) return false;
    const otherTop = other.bounds.y;
    const otherBottom = other.bounds.y + other.bounds.height;
    return above
      ? otherBottom <= oTop + 0.5
      : otherTop >= oBottom - 0.5;
  };

  for (const flowId of node.incoming || []) {
    const flow = flowsById.get(flowId);
    if (flow && check(flow.sourceRef)) return true;
  }
  for (const flowId of node.outgoing || []) {
    const flow = flowsById.get(flowId);
    if (flow && check(flow.targetRef)) return true;
  }
  return false;
}


/**
 * Ставит группу артефактов одного владельца на заданную сторону.
 *
 * `t`/`b` — ряд по горизонтали (над/под владельцем или за границей пула),
 * `l`/`r` — столбик сбоку. Сторона и «внутри дорожки» приходят из `.положение`
 * и `.внутри-дорожки` (по умолчанию: данные и комментарии сверху внутри полосы,
 * база данных снизу под пулом). Размеры у видов артефактов разные (объект данных
 * 36×50, база 50×50), поэтому каждый ставится по своему размеру.
 */
function placeArtifactGroup(group, pool, annotationSpace, avoidCorridor) {
  const { owner, side, inside, items } = group;
  const ob = owner.bounds;
  const itemGap = LAYOUT.dataObjectGap;

  if (side === 't' || side === 'b') {
    // Шаг ряда — по ПОДПИСИ, а не по фигуре: подпись объекта данных шире
    // (62 против 36), и два объекта в ряд давали наезд текста на текст
    // (`7.txt`: `DataObjectReference_4` 2156.25..2218.25 и
    // `DataObjectReference_5` 2204.25..2266.25 при фигурах в 48 px друг от
    // друга). Одиночный артефакт от этого не меняется: шаг нужен только
    // между соседями.
    const stepOf = (item) => {
      const label = item.ref.name ? eventLabelSize(item.ref.name) : null;
      return Math.max(item.size.width, label ? label.width : 0);
    };
    const rowWidth = items.reduce((sum, item) => sum + stepOf(item), 0) +
      (items.length - 1) * itemGap;
    const gap = side === 't' ? LAYOUT.dataObjectAbove : LAYOUT.dataStoreBelow;

    let top;
    if (side === 't') {
      if (!inside && pool) {
        // «Снаружи» — над рамкой пула, как база данных под ним.
        top = pool.y - gap - Math.max(...items.map(item => item.size.height));
      } else {
        const extra = annotationSpace.get(owner.id) || 0;
        top = ob.y - extra - gap - Math.max(...items.map(item => item.size.height));
      }
    } else if (inside) {
      top = ob.y + ob.height + gap;
    } else {
      const bottom = pool ? pool.y + (pool.height || 0) : ob.y + ob.height;
      top = bottom + gap;
    }

    let startX;
    if (side === 't') {
      // Над владельцем. Если сверху есть вертикальный поток, ряд уводят с
      // осевой линии (иначе поток идёт сквозь артефакт); если потока нет —
      // ряд стоит ровно над центром, и ассоциация получается прямой.
      const centerX = ob.x + ob.width / 2;
      if (avoidCorridor) {
        const corridor = LAYOUT.dataObjectEntryCorridor;
        startX = ob.x + ob.width - rowWidth - LAYOUT.visualIndent / 2;
        if (startX < centerX + corridor && startX + rowWidth > centerX - corridor) {
          startX = centerX - corridor - rowWidth;
        }
      } else {
        startX = centerX - rowWidth / 2;
      }
    } else {
      // Снизу — по центру владельца. Если вниз уходит поток (message flow
      // в пул ниже), ряд уводят с осевой линии: иначе вертикаль проходит
      // сквозь артефакт (`7.txt`: база `SQL` под «Отправить заказ» и связь
      // в «Поставщик»). Пока правило было только для стороны 't', база
      // всегда стояла на оси и её перечёркивала стрелка.
      const centerX = ob.x + ob.width / 2;
      if (avoidCorridor) {
        const corridor = LAYOUT.dataObjectEntryCorridor;
        startX = ob.x + ob.width - rowWidth - LAYOUT.visualIndent / 2;
        if (startX < centerX + corridor && startX + rowWidth > centerX - corridor) {
          startX = centerX - corridor - rowWidth;
        }
      } else {
        startX = centerX - rowWidth / 2;
      }
    }

    let x = startX;
    const placed = [];
    for (const item of items) {
      placed.push({ item, x });
      x += stepOf(item) + itemGap;
    }

    if (side === 't' && avoidCorridor) {
      // Подпись шире фигуры: даже если ряд ушёл от коридора входа, свисающий
      // вправо текст подписи может лечь на вертикаль потока — уводим ряд ещё
      // левее на ширину подписи.
      const centerX = ob.x + ob.width / 2;
      const corridor = LAYOUT.dataObjectEntryCorridor;
      let rightMost = -Infinity;
      for (const place of placed) {
        const label = place.item.ref.name ? eventLabelSize(place.item.ref.name) : null;
        const labelWidth = label ? label.width : 0;
        rightMost = Math.max(rightMost,
          place.x + place.item.size.width / 2 + labelWidth / 2);
      }
      const shift = rightMost - (centerX - corridor);
      if (shift > 0) {
        for (const place of placed) place.x -= shift;
      }
    }

    for (const place of placed) {
      const size = place.item.size;
      // Фигура центрируется в своей ступени: ступень шире фигуры, если
      // подпись шире (шаг ряда считается по подписи).
      const step = stepOf(place.item);
      const x = place.x + (step - size.width) / 2;
      place.item.ref.bounds = { x, y: top, width: size.width, height: size.height };
    }
    return;
  }

  // Сбоку: столбик по вертикали, центр — на середине владельца.
  const totalH = items.reduce((sum, item) => sum + item.size.height, 0) +
    (items.length - 1) * itemGap;
  const startY = ob.y + ob.height / 2 - totalH / 2;

  let x;
  const widest = Math.max(...items.map(item => item.size.width));
  if (inside || !pool) {
    x = side === 'r' ? ob.x + ob.width + LAYOUT.visualIndent
                     : ob.x - LAYOUT.visualIndent - widest;
  } else {
    x = side === 'r' ? pool.x + (pool.width || 0) + LAYOUT.visualIndent
                     : pool.x - LAYOUT.visualIndent - widest;
  }

  let y = startY;
  for (const item of items) {
    // Столбик выравнивается по правому краю (рядом с владельцем), поэтому
    // широкая база не «уезжает» от задачи.
    const itemX = side === 'r' ? x : x + widest - item.size.width;
    item.ref.bounds = { x: itemX, y, width: item.size.width, height: item.size.height };
    y += item.size.height + itemGap;
  }
}


/**
 * Полоса над задачей, занятая граничными событиями с ветвью вверх.
 *
 * Кружок такого события висит на ВЕРХНЕЙ грани задачи, подпись — над кружком
 * (`BpmnLayoutGenerator.attachBoundaryParams`), и место под них зарезервировано
 * в полосе артефактов над фигурой. Комментарии и объекты данных стоят в той же
 * полосе — значит, их координаты обязаны сдвинуться вверх на этот резерв, иначе
 * подпись кружка ляжет на текст комментария. Числа — те же, что в раскладке.
 */
function boundaryBandsOf(process) {
  const bands = new Map();
  for (const node of collectAllNodes(process.flowNodes)) {
    if (node.tag !== 'boundaryEvent' || node.boundaryUp !== true) continue;
    // Число обязано совпадать с `BpmnLayoutGenerator.reserveBoundaryBands`: там
    // полоса входит в клетку задачи (и в границу дорожки), здесь на ту же
    // величину поднимаются артефакты над задачей. Подпись кружка стоит СПРАВА
    // от него, а не сверху, поэтому полосе хватает половины кружка — выноса над
    // гранью задачи. Пока здесь считалось «половина + зазор + высота подписи»
    // (54 при 18 в раскладке), комментарий поднимался на 36 px выше своего
    // места и вылезал в дорожку над задачей (`bpmn_travel_booking`: отступ
    // сверху у Lane_2 становился −18).
    const need = LAYOUT.boundarySize / 2;
    bands.set(node.attachedToRef, Math.max(bands.get(node.attachedToRef) || 0, need));
  }
  return bands;
}


function applyArtifactBounds(model, process) {
  const nodesById = new Map();
  collectNodesById(process.flowNodes, nodesById);

  // у каких задач есть текстовая аннотация: объекты данных ставим выше неё, иначе «Накладная» и «Заказ собран по…
  // Резерв берём по фактической высоте комментария — она зависит от текста.
  const annotationSpace = new Map();
  const collab = model.collaboration;
  if (collab) {
    for (const assoc of collab.associations) {
      const ta = collab.textAnnotations.find(t => t.id === assoc.targetRef);
      if (!ta) continue;
      annotationSpace.set(assoc.sourceRef,
        LAYOUT.textAnnotationAbove + annotationSize(ta.text).height);
    }
  }

  // Полоса граничного события с ветвью вверх (`boundaryBandsOf`) в резерв
  // артефакта НЕ входит: кружок свисает над верхней гранью всего на
  // `boundarySize / 2` (18), а объект данных стоит выше на `dataObjectAbove`
  // (30) — между ними остаётся 12 px, наложения нет. Пока полоса входила в
  // резерв, стрелка к объекту над задачей с граничным событием была 48 px против
  // 30 px у объекта под задачей (`6.txt`: «Накладная возврата» вверх и «Заявка»
  // вниз) — длина ассоциации зависела от того, с какой стороны стоит артефакт.
  // Вверх резерв по-прежнему поднимает КОММЕНТАРИЙ (`applyCollaborationArtifacts`):
  // тот широкий и начинается сразу над гранью.

  // Артефакты группируются по (владелец, сторона, внутри/снаружи): `.положение`
  // и `.внутри-дорожки` читаются в модели (buildModel), по умолчанию — как раньше
  // (данные и комментарии сверху, база данных под пулом).
  const groups = new Map();
  const addRef = (ref, size, tag) => {
    const owner = findAssocOwner(process, ref.id);
    if (!owner || !owner.bounds) return;
    const side = ref.side || 't';
    const inside = ref.insideLane !== false;
    const key = owner.id + '|' + side + '|' + (inside ? 'in' : 'out');
    if (!groups.has(key)) groups.set(key, { owner, side, inside, items: [] });
    groups.get(key).items.push({ ref, size, tag });
  };
  for (const ref of process.dataObjectRefs) {
    addRef(ref, { width: LAYOUT.dataObjectWidth, height: LAYOUT.dataObjectHeight },
      'dataObjectReference');
  }
  for (const ref of process.dataStores) {
    addRef(ref, { width: LAYOUT.dataStoreWidth, height: LAYOUT.dataStoreHeight },
      'dataStoreReference');
  }

  let topMost = Infinity;
  const pool = process.bounds || null;

  const flowsById = new Map();
  for (const flow of process.sequenceFlows) flowsById.set(flow.id, flow);
  // Потоки подпроцессов лежат в `node.sequenceFlows` своего контейнера, а не в
  // `process.sequenceFlows`: без них у задачи внутри подпроцесса стык не
  // находился, и объект данных вставал на ось потока.
  for (const node of collectAllNodes(process.flowNodes)) {
    for (const flow of node.sequenceFlows || []) flowsById.set(flow.id, flow);
  }

  for (const group of groups.values()) {
    const corridorConflict = artifactCorridorConflict(model, group.owner.id, group.side);
    placeArtifactGroup(group, pool, annotationSpace,
      corridorConflict || hasVerticalPort(group.owner, nodesById, flowsById, group.side !== 'b'));

    for (const item of group.items) {
      // подпись — явными Bounds на стороне, противоположной входу ассоциации:
      // иначе bpmn.io рисует её под фигурой, ровно на линии входа.
      placeArtifactLabel(item.ref, group.owner);
      nodesById.set(item.ref.id,
        { id: item.ref.id, tag: item.tag, bounds: item.ref.bounds });
      // «Снаружи пула» рамку не поднимают: артефакт и должен остаться за ней.
      if (!group.inside) continue;
      topMost = Math.min(topMost, item.ref.bounds.y);
      if (item.ref.labelPos) topMost = Math.min(topMost, item.ref.labelPos.y);
    }
  }

  // Артефакты стоят над/под задачей, то есть за пределами пула: поднимаем рамку,
  // иначе подпись «Товар» срезается верхней границей. Если дорожки нарисованы,
  // видимая рамка — верхняя дорожка, её и тянем.
  if (topMost !== Infinity) {
    raiseFrame(process, topMost - LAYOUT.artifactLabelSpace);
  }

  const allNodes = collectAllNodes(process.flowNodes);
  for (const node of allNodes) {
    for (const a of node.dataOutputAssocs || []) {
      const source = nodesById.get(node.id);
      const target = nodesById.get(a.targetRef);
      if (!source || !target) continue;
      a.waypoints = assocWaypoints(source, target);
    }
    for (const a of node.dataInputAssocs || []) {
      const source = nodesById.get(a.sourceRef);
      const target = nodesById.get(node.id);
      if (!source || !target) continue;
      a.waypoints = assocWaypoints(source, target);
    }
  }
}


/** Верхняя видимая рамка процесса: верхняя дорожка, иначе пул. */
function frameOf(process) {
  const topLane = process.lanes
    .filter(lane => lane.bounds)
    .sort((a, b) => a.bounds.y - b.bounds.y)[0];
  if (topLane) return topLane.bounds;
  return process.bounds || null;
}


/**
 * Тянет рамку вверх до `neededTop`. Двигается только рамка: координаты фигур
 * остаются на месте, поэтому стрелки и связи не пересчитываются.
 */
function raiseFrame(process, neededTop) {
  const frame = frameOf(process);
  if (!frame) return;
  const extra = frame.y - neededTop;
  if (extra <= 0) return;
  frame.y -= extra;
  frame.height += extra;
  if (process.bounds && frame !== process.bounds) {
    process.bounds.y -= extra;
    process.bounds.height += extra;
  }
}


/**
 * Комментарии, привязанные к узлам процесса: связь «узел ↔ аннотация» в любую
 * сторону. Нужны, чтобы подрезать их по своему пулу, а не по чужому.
 */
function processTextAnnotations(model, process) {
  const collab = model.collaboration;
  if (!collab) return [];

  const nodeIds = new Set();
  collectNodeIds(process.flowNodes, nodeIds);

  const result = [];
  for (const ta of collab.textAnnotations) {
    const linked = collab.associations.some(a =>
      (a.targetRef === ta.id && nodeIds.has(a.sourceRef)) ||
      (a.sourceRef === ta.id && nodeIds.has(a.targetRef)));
    if (linked) result.push(ta);
  }
  return result;
}


/**
 * X комментария, стоящего НАД владельцем, — с уходом от осевых линий потоков.
 *
 * По умолчанию комментарий центрирован над задачей. Но сверху в задачу входит
 * поток или из неё выходит ветка граничного события — вертикаль проходит сквозь
 * текст комментария (`bpmn_travel_booking`: подпроцесс → «Согласовать
 * командировку»). Правило то же, что у объектов данных над задачей
 * (`placeArtifactGroup`): при занятой оси комментарий уводится ВЛЕВО, за
 * коридор входа (`dataObjectEntryCorridor`). Ось правее рамки комментария —
 * уводить не нужно.
 */
function annotationColumnX(ob, size, axes) {
  const centerX = ob.x + ob.width / 2;
  const corridor = LAYOUT.dataObjectEntryCorridor;
  const x = centerX - size.width / 2;
  const busy = axes.filter(axis => x < axis + corridor && x + size.width > axis - corridor);
  if (!busy.length) return x;
  return Math.min(...busy) - corridor - size.width;
}


function applyCollaborationArtifacts(model) {
  const collab = model.collaboration;
  if (!collab) return;

  // Полосы граничных событий с ветвью вверх — по всем процессам сразу:
  // комментарий может стоять над задачей любого из них.
  const boundaryBands = new Map();
  for (const proc of model.processes) {
    for (const [ownerId, need] of boundaryBandsOf(proc)) {
      boundaryBands.set(ownerId, Math.max(boundaryBands.get(ownerId) || 0, need));
    }
  }

  const nodesById = new Map();
  for (const proc of model.processes) {
    collectNodesById(proc.flowNodes, nodesById);
    for (const ref of proc.dataObjectRefs) {
      nodesById.set(ref.id, { id: ref.id, tag: 'dataObjectReference', bounds: ref.bounds });
    }
    for (const ref of proc.dataStores) {
      nodesById.set(ref.id, { id: ref.id, tag: 'dataStoreReference', bounds: ref.bounds });
    }
  }

  // Осевые линии вертикалей, идущих от задачи ВВЕРХ: комментарий не встаёт на
  // них — линия перечёркивает текст. Две оси: вход/выход потока по центру
  // верхней грани (`hasVerticalPort`) и выход ветки граничного события — он
  // поднимается по центру кружка (`BpmnLayoutGenerator.boundaryUpRoute`), а
  // кружок стоит справа, на `boundaryRightShift` от правого края задачи.
  const axesAbove = new Map();
  const addAxis = (ownerId, x) => {
    if (!ownerId) return;
    const list = axesAbove.get(ownerId) || [];
    if (!list.some(item => Math.abs(item - x) < 0.5)) list.push(x);
    axesAbove.set(ownerId, list);
  };
  for (const proc of model.processes) {
    const flowsById = new Map();
    for (const flow of proc.sequenceFlows) flowsById.set(flow.id, flow);
    for (const node of collectAllNodes(proc.flowNodes)) {
      if (node.tag === 'boundaryEvent' && node.boundaryUp === true && node.attachedToRef) {
        const ownerNode = nodesById.get(node.attachedToRef);
        if (ownerNode && ownerNode.bounds) {
          addAxis(node.attachedToRef,
            ownerNode.bounds.x + ownerNode.bounds.width - LAYOUT.boundaryRightShift);
        }
      }
      if (node.bounds && hasVerticalPort(node, nodesById, flowsById, true)) {
        addAxis(node.id, node.bounds.x + node.bounds.width / 2);
      }
    }
  }

  for (const ta of collab.textAnnotations) {
    const owner = findAssocOwnerAll(model, ta.id);
    const size = annotationSize(ta.text);
    if (owner && owner.bounds) {
      // `.положение` работает и для комментария: текст живёт внутри рамки,
      // поэтому «внутри дорожки» ему ни на что не влияет.
      const ob = owner.bounds;
      const side = ta.side || 't';
      // Над задачей с граничным событием, чья ветка уходит вверх, комментарий
      // стоит ВЫШЕ полосы кружка и его подписи (`boundaryBandsOf`).
      const band = boundaryBands.get(owner.id) || 0;
      if (side === 't') {
        ta.bounds = {
          x: annotationColumnX(ob, size, axesAbove.get(owner.id) || []),
          y: ob.y - band - LAYOUT.textAnnotationAbove - size.height,
          width: size.width,
          height: size.height,
        };
      } else if (side === 'b') {
        ta.bounds = {
          x: ob.x + ob.width / 2 - size.width / 2,
          y: ob.y + ob.height + LAYOUT.textAnnotationAbove,
          width: size.width,
          height: size.height,
        };
      } else {
        ta.bounds = {
          x: side === 'r'
            ? ob.x + ob.width + LAYOUT.visualIndent
            : ob.x - LAYOUT.visualIndent - size.width,
          y: ob.y + ob.height / 2 - size.height / 2,
          width: size.width,
          height: size.height,
        };
      }
    } else if (ta.bounds) {
      // Владельца не нашли — размер всё равно должен соответствовать тексту.
      ta.bounds = { x: ta.bounds.x, y: ta.bounds.y, width: size.width, height: size.height };
    }
    nodesById.set(ta.id, { id: ta.id, tag: 'textAnnotation', bounds: ta.bounds });
  }

  // Широкий комментарий над узкой задачей вылезал за левую границу пула:
  // подрезаем по рамке и поднимаем саму рамку, если по высоте не влез.
  for (const process of model.processes) {
    const frame = frameOf(process);
    if (!frame) continue;
    let topMost = Infinity;
    for (const ta of processTextAnnotations(model, process)) {
      if (!ta.bounds) continue;
      const left = frame.x + LAYOUT.visualIndent;
      const right = frame.x + frame.width - LAYOUT.visualIndent;
      if (ta.bounds.x < left) ta.bounds.x = left;
      if (ta.bounds.x + ta.bounds.width > right) {
        ta.bounds.x = Math.max(left, right - ta.bounds.width);
      }
      topMost = Math.min(topMost, ta.bounds.y);
    }
    if (topMost !== Infinity) raiseFrame(process, topMost - LAYOUT.artifactLabelSpace);
  }

  for (const a of collab.associations) {
    const s = nodesById.get(a.sourceRef);
    const t = nodesById.get(a.targetRef);
    if (!s || !t || !s.bounds || !t.bounds) continue;
    a.waypoints = assocWaypoints(s, t);
  }

  const routes = messageFlowRoutes(model, nodesById);
  keepMessageFlowsOffFigures(collab, nodesById, routes);
  alignMessageFlowAxes(collab, nodesById, routes);
  for (const mf of collab.messageFlows) {
    if (routes.has(mf.id)) mf.waypoints = routes.get(mf.id);
  }
}


// Линия к пулу-чёрному-ящику: пул во всю ширину, и диагональ «из центра в
// центр» читалась бы как сломанная — входим в ближайшую горизонтальную грань
// по вертикали источника, с поправкой в пределы рамки приёмника.
function participantFlowWaypoints(source, target) {
  const s = source.bounds;
  const t = target.bounds;
  if (!s || !t) return null;

  const x = s.x + s.width / 2;
  const clampX = Math.min(Math.max(x, t.x + 10), t.x + t.width - 10);

  if (t.y >= s.y + s.height / 2) {
    return [[x, s.y + s.height], [clampX, t.y]];
  }
  return [[x, s.y], [clampX, t.y + t.height]];
}


// Отступ анкера от грани фигуры: точка не встаёт в самый угол.
const MESSAGE_AXIS_INSET = LAYOUT.columnGap / 2;
// Запас вокруг кружка граничного события: ось не ставится ни в его точку, ни
// вплотную к нему.
const MESSAGE_ANCHOR_CLEARANCE = LAYOUT.columnGap / 4;


/**
 * Маршруты message flow (D56): параллельные вертикали.
 *
 * Связь между пулами — вертикальный коридор, но ось коридора не обязана быть
 * центром источника. Несколько связей в ОДИН узел получают общий сдвиг δ: ось
 * i-й связи — `центр источника + δ`, в приёмник она входит по той же оси.
 * Расстояние между линиями остаётся таким же, как между источниками, и все
 * линии вертикальны.
 *
 * δ ищется в общем для группы интервале: анкер обязан лежать и на грани
 * источника, и на грани приёмника. Из интервала вычитаются полосы граничных
 * событий приёмника — входить в кружок нельзя. Общего δ нет — каждая связь
 * получает свою ось на грани приёмника, а связь, чей источник на эту ось не
 * попадает, идёт L-обходом: вертикаль на концах, горизонталь уходит в зазор
 * между пулами (§4.5 п.4). Пара пулов со встречными связями иначе неразрешима:
 * требования к X у них противоречивы (B-14).
 */
function keepMessageFlowsOffFigures(collab, nodesById, routes) {
  for (const flow of collab.messageFlows) {
    const points = routes.get(flow.id);
    if (!points || points.length !== 2) continue;   // только прямые вертикали
    const source = nodesById.get(flow.sourceRef);
    const target = nodesById.get(flow.targetRef);
    if (!source || !target || !source.bounds || !target.bounds) continue;

    const lo = Math.max(source.bounds.x, target.bounds.x) + 1;
    const hi = Math.min(source.bounds.x + source.bounds.width,
      target.bounds.x + target.bounds.width) - 1;
    if (lo >= hi) continue;

    const y1 = Math.min(points[0][1], points[1][1]);
    const y2 = Math.max(points[0][1], points[1][1]);
    const blocked = [];
    const containers = new Set(['subProcess', 'transaction', 'adHocSubProcess',
      'eventSubProcess', 'participant']);
    for (const node of nodesById.values()) {
      if (node.id === flow.sourceRef || node.id === flow.targetRef) continue;
      if (!node.bounds) continue;
      if (containers.has(node.tag)) continue;   // рамки контейнеров
      if (node.children && node.children.length) continue;
      if (node.bounds.y >= y2 || node.bounds.y + node.bounds.height <= y1) continue;
      blocked.push([node.bounds.x - 0.5, node.bounds.x + node.bounds.width + 0.5]);
    }
    blocked.sort((one, two) => one[0] - two[0]);

    const free = [];
    let cursor = lo;
    for (const [from, to] of blocked) {
      if (to <= cursor) continue;
      if (from > cursor) free.push([cursor, Math.min(from, hi)]);
      cursor = Math.max(cursor, to);
      if (cursor >= hi) break;
    }
    if (cursor < hi) free.push([cursor, hi]);
    if (!free.length) continue;

    const preferred = points[0][0];
    let best = null;
    for (const [from, to] of free) {
      if (to - from < 1) continue;
      const middle = (from + to) / 2;
      const value = Math.min(Math.max(preferred, from + 1), to - 1);
      const delta = Math.abs(value - preferred);
      if (best === null || delta < best.delta) best = { value, delta, middle };
    }
    if (!best) continue;
    const axis = Math.abs(preferred - best.value) < 0.5 ? preferred : best.middle;
    points[0][0] = axis;
    points[1][0] = axis;
  }
}

function alignMessageFlowAxes(collab, nodesById, routes) {
  const groups = new Map();
  for (const flow of collab.messageFlows) {
    if (!groups.has(flow.targetRef)) groups.set(flow.targetRef, []);
    groups.get(flow.targetRef).push(flow);
  }

  for (const [targetId, flows] of groups) {
    if (flows.length !== 2) continue;
    const target = nodesById.get(targetId);
    if (!target || !target.bounds) continue;

    const items = [];
    for (const flow of flows) {
      const points = routes.get(flow.id);
      const source = nodesById.get(flow.sourceRef);
      if (!points || points.length < 2 || !source || !source.bounds) break;
      items.push({ flow, points, source });
    }
    if (items.length !== 2) continue;
    items.sort((one, two) => one.source.bounds.x - two.source.bounds.x);

    const sourceGap = Math.abs(items[1].points[0][0] - items[0].points[0][0]);
    const targetGap = Math.abs(items[1].points[items[1].points.length - 1][0]
      - items[0].points[items[0].points.length - 1][0]);
    if (Math.abs(sourceGap - targetGap) <= 1) continue;

    const t = target.bounds;
    const gap = Math.min(LAYOUT.columnGap, t.width - 2);
    if (gap <= 0) continue;

    const one = items[0].source.bounds;
    const two = items[1].source.bounds;
    const low = Math.max(one.x + 1, two.x + 1 - gap);
    const high = Math.min(one.x + one.width - 1, two.x + two.width - 1 - gap);
    if (low > high) continue;

    const sourceAxis1 = Math.min(Math.max(items[0].points[0][0], low), high);
    const sourceAxis2 = sourceAxis1 + gap;

    const targetLow = t.x + 1;
    const targetHigh = t.x + t.width - 1 - gap;
    if (targetLow > targetHigh) continue;
    const targetAxis1 = Math.min(Math.max(
      Math.min(items[0].points[items[0].points.length - 1][0],
        items[1].points[items[1].points.length - 1][0]), targetLow), targetHigh);
    const targetAxis2 = targetAxis1 + gap;

    const targetBelow = target.bounds.y > items[0].source.bounds.y;
    const horizontalY = targetBelow
      ? target.bounds.y - LAYOUT.columnGap
      : target.bounds.y + target.bounds.height + LAYOUT.columnGap;

    const axes = [sourceAxis1, sourceAxis2];
    const targets = [targetAxis1, targetAxis2];
    items.forEach((item, index) => {
      const s = item.source.bounds;
      const sourceY = targetBelow ? s.y + s.height : s.y;
      const targetY = targetBelow ? target.bounds.y
        : target.bounds.y + target.bounds.height;
      routes.set(item.flow.id, [
        [axes[index], sourceY],
        [axes[index], horizontalY],
        [targets[index], horizontalY],
        [targets[index], targetY],
      ]);
    });
  }
}

function messageFlowRoutes(model, nodesById) {
  const routes = new Map();
  const collab = model.collaboration;
  if (!collab || !collab.messageFlows.length) return routes;

  const boundaryRanges = new Map();   // id владельца → запрещённые полосы
  for (const process of model.processes) {
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node.tag === 'boundaryEvent' && node.attachedToRef && node.bounds) {
          const rect = node.bounds;
          if (!boundaryRanges.has(node.attachedToRef)) {
            boundaryRanges.set(node.attachedToRef, []);
          }
          boundaryRanges.get(node.attachedToRef).push({
            from: rect.x,
            to: rect.x + rect.width,
          });
        }
        if (node.children && node.children.length) walk(node.children);
      }
    };
    walk(process.flowNodes);
  }

  const groups = new Map();
  for (const flow of collab.messageFlows) {
    if (!groups.has(flow.targetRef)) groups.set(flow.targetRef, []);
    groups.get(flow.targetRef).push(flow);
  }

  const plans = new Map();

  for (const [targetId, flows] of groups) {
    const target = nodesById.get(targetId);
    if (!target || !target.bounds) continue;

    const items = [];
    for (const flow of flows) {
      const source = nodesById.get(flow.sourceRef);
      if (!source || !source.bounds) continue;
      // Конец — пул-чёрный-ящик: ось задаёт его рамка, а не узел.
      if (source.tag === 'participant' || target.tag === 'participant') {
        plans.set(flow.id, { source, target, axis: null });
        continue;
      }
      items.push({
        flow, source,
        scx: source.bounds.x + source.bounds.width / 2,
      });
    }
    if (!items.length) continue;
    items.sort((one, two) => String(one.flow.id).localeCompare(String(two.flow.id)));

    const blocked = boundaryRanges.get(targetId) || [];
    const delta = messageGroupDelta(items, target, blocked);

    if (delta !== null) {
      for (const item of items) {
        plans.set(item.flow.id, {
          source: item.source, target, axis: item.scx + delta, straight: true,
        });
      }
      continue;
    }

    // Общего сдвига нет — раскладываем оси по одной, сохраняя порядок
    // источников и максимально возможное расстояние между линиями. Линии
    // остаются ПАРАЛЛЕЛЬНЫМИ (у каждой один и тот же X на концах), просто стоят
    // теснее, чем стоят источники: грань приёмника уже.
    const ranges = items.map(item => allowedAxisRange(item, target, blocked));
    if (ranges.every(range => range)) {
      let previousAxis = null;
      let previousScx = null;
      items.forEach((item, index) => {
        const range = ranges[index];
        const wanted = previousAxis === null ? range[0] : Math.max(range[0],
          previousAxis + (item.scx - previousScx));
        const axis = Math.min(Math.max(wanted, range[0]), range[1]);
        previousAxis = axis;
        previousScx = item.scx;
        plans.set(item.flow.id, {
          source: item.source, target, axis, straight: true,
        });
      });
      continue;
    }

    // Оси не хватило ни одной связи — разводим по одной: первыми ось получают
    // те, чей источник уже стоит против грани приёмника.
    const taken = [];
    const ordered = [...items].sort((one, two) => {
      const inOne = insideSpan(one.scx, target.bounds) ? 0 : 1;
      const inTwo = insideSpan(two.scx, target.bounds) ? 0 : 1;
      if (inOne !== inTwo) return inOne - inTwo;
      return String(one.flow.id).localeCompare(String(two.flow.id));
    });
    for (const item of ordered) {
      const axis = pickMessageAxis(target, taken, blocked);
      taken.push(axis);
      plans.set(item.flow.id, {
        source: item.source, target, axis,
        straight: insideSpan(axis, item.source.bounds),
      });
    }
  }

  for (const flow of collab.messageFlows) {
    const plan = plans.get(flow.id);
    if (!plan) continue;
    routes.set(flow.id, buildMessageRoute(model, flow, plan, nodesById));
  }
  return routes;
}


function insideSpan(value, bounds) {
  return value > bounds.x + 1 && value < bounds.x + bounds.width - 1;
}


/**
 * Интервал, в котором может стоять ось связи: он общий для грани источника и
 * грани приёмника, из него вычтены полосы граничных событий приёмника.
 */
function allowedAxisRange(item, target, blocked) {
  const s = item.source.bounds;
  const t = target.bounds;

  const build = (inset, axisInset) => {
    let lo = Math.max(s.x + inset, t.x + axisInset);
    let hi = Math.min(s.x + s.width - inset, t.x + t.width - axisInset);
    if (lo > hi) return null;

    let pieces = [[lo, hi]];
    for (const range of blocked) {
      const from = range.from - MESSAGE_ANCHOR_CLEARANCE;
      const to = range.to + MESSAGE_ANCHOR_CLEARANCE;
      const next = [];
      for (const [start, end] of pieces) {
        if (to <= start || from >= end) { next.push([start, end]); continue; }
        if (from > start) next.push([start, from]);
        if (to < end) next.push([to, end]);
      }
      pieces = next;
    }
    if (!pieces.length) return null;

    // Кусок, в котором стоит центр источника, иначе самый широкий.
    const own = pieces.find(([start, end]) => item.scx >= start && item.scx <= end);
    if (own) return own;
    return pieces.reduce((acc, piece) =>
      (piece[1] - piece[0] > acc[1] - acc[0] ? piece : acc));
  };

  return build(1, MESSAGE_AXIS_INSET) || build(1, 2);
}


/**
 * Общий сдвиг δ для группы связей в один узел (`null` — общего нет).
 *
 * Интервал сначала считается с комфортным отступом от грани приёмника, затем с
 * минимальным: граничное событие на этой грани часто оставляет узкую полосу.
 */
function messageGroupDelta(items, target, blocked) {
  const fits = (delta) => items.every(item => {
    const axis = item.scx + delta;
    return !blocked.some(range => axis > range.from - MESSAGE_ANCHOR_CLEARANCE &&
      axis < range.to + MESSAGE_ANCHOR_CLEARANCE);
  });

  for (const inset of [MESSAGE_AXIS_INSET, 2]) {
    let lo = -Infinity;
    let hi = Infinity;
    for (const item of items) {
      const s = item.source.bounds;
      const t = target.bounds;
      lo = Math.max(lo, s.x + 1 - item.scx, t.x + inset - item.scx);
      hi = Math.min(hi, s.x + s.width - 1 - item.scx,
        t.x + t.width - inset - item.scx);
    }
    if (lo > hi) continue;

    const prefer = Math.min(Math.max(0, lo), hi);
    if (fits(prefer)) return prefer;
    for (let delta = lo; delta <= hi + 1e-9; delta += 1) {
      if (fits(delta)) return delta;
    }
  }
  return null;
}


/** Свободная ось на грани приёмника: центр, затем ±`columnGap`. */
function pickMessageAxis(target, taken, blocked) {
  const t = target.bounds;
  const inset = Math.min(MESSAGE_AXIS_INSET, t.width / 2 - 1);
  const lo = t.x + inset;
  const hi = t.x + t.width - inset;
  const free = (value) => Math.abs(value - Math.max(lo, Math.min(hi, value))) < 0.5 &&
    !taken.some(axis => Math.abs(axis - value) < 1) &&
    !blocked.some(range => value > range.from - MESSAGE_ANCHOR_CLEARANCE &&
      value < range.to + MESSAGE_ANCHOR_CLEARANCE);

  const center = t.x + t.width / 2;
  if (free(center)) return center;
  for (let step = 1; step <= 8; step++) {
    const right = center + step * LAYOUT.columnGap;
    if (free(right)) return right;
    const left = center - step * LAYOUT.columnGap;
    if (free(left)) return left;
  }
  return center;
}


/** Пул (рамка процесса) для узла или пула-чёрного-ящика. */
function poolFrameOf(model, nodeId) {
  const collab = model.collaboration;
  if (!collab) return null;
  const participant = collab.participants.find(p => p.id === nodeId);
  if (participant && participant.bounds) return participant.bounds;
  for (const process of model.processes) {
    const ids = new Set();
    collectNodeIds(process.flowNodes, ids);
    if (ids.has(nodeId)) return process.bounds || null;
  }
  return null;
}


/**
 * Где провести горизонталь L-обхода: в зазоре между пулами концов, начиная от
 * пула источника и уходя от него, пока полоса не станет свободной.
 */
function messageGapLaneY(model, flow, down, x1, x2, nodesById) {
  const sourcePool = poolFrameOf(model, flow.sourceRef);
  const targetPool = poolFrameOf(model, flow.targetRef);

  let top = -Infinity;
  let bottom = Infinity;
  if (down) {
    if (sourcePool) top = sourcePool.y + sourcePool.height;
    if (targetPool) bottom = targetPool.y;
  } else {
    if (targetPool) top = targetPool.y + targetPool.height;
    if (sourcePool) bottom = sourcePool.y;
  }
  if (!(top < bottom)) return (top + bottom) / 2;

  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  const obstacles = [];
  for (const node of nodesById.values()) {
    if (node.bounds) obstacles.push(node.bounds);
  }

  const free = (y) => !obstacles.some(rect => y > rect.y - 1 &&
    y < rect.y + rect.height + 1 && lo < rect.x + rect.width && hi > rect.x);

  const step = 3;
  const limit = Math.ceil((bottom - top) / step);
  for (let k = 0; k <= limit; k++) {
    const y = down ? top + 9 + k * step : bottom - 9 - k * step;
    if (y <= top || y >= bottom) break;
    if (free(y)) return y;
  }
  return (top + bottom) / 2;
}


function buildMessageRoute(model, flow, plan, nodesById) {
  const s = plan.source.bounds;
  const t = plan.target.bounds;

  if (plan.axis === null) {
    return participantFlowWaypoints(plan.source, plan.target);
  }

  const down = t.y >= s.y + s.height / 2;
  const fromY = down ? s.y + s.height : s.y;
  const toY = down ? t.y : t.y + t.height;
  const departure = plan.straight ? plan.axis : s.x + s.width / 2;

  if (Math.abs(departure - plan.axis) < 0.5) {
    return [[departure, fromY], [plan.axis, toY]];
  }

  // L-обход: вертикаль на концах, горизонталь — в зазоре между пулами.
  const y = messageGapLaneY(model, flow, down, departure, plan.axis, nodesById);
  return [[departure, fromY], [departure, y], [plan.axis, y], [plan.axis, toY]];
}


function fixBoundaryBounds(process) {
  const allNodes = collectAllNodes(process.flowNodes);
  for (const node of allNodes) {
    if (node.tag !== 'boundaryEvent') continue;
    const owner = allNodes.find(n => n.id === node.attachedToRef);
    if (!owner || !owner.bounds) continue;
    const ob = owner.bounds;
    const half = LAYOUT.boundarySize / 2;
    // Ветка уходит в дорожку выше — кружок на ВЕРХНЕЙ грани задачи
    // (`BpmnLayoutGenerator.attachBoundaryParams` решает это по дорожкам и
    // кладёт ответ в `node.boundaryUp`).
    const up = node.boundaryUp === true;
    node.bounds = {
      x: ob.x + ob.width - half - LAYOUT.boundaryRightShift,
      y: up ? ob.y - half : ob.y + ob.height - half,
      width: LAYOUT.boundarySize,
      height: LAYOUT.boundarySize,
    };
  }
}


const BLACKBOX_POOL_HEIGHT = 80;


/**
 * Нижняя граница пула с учётом артефактов, которые висят ПОД ним.
 *
 * База данных ставится на `dataStoreBelow` ниже рамки пула, и следующий пул
 * стека вставал ровно на `poolStackGap` от рамки — база верхнего процесса
 * оказывалась поверх задачи нижнего («Закупка по заявке»: «SQL» на «Проверить
 * наличие»).
 */
function processBottom(process) {
  let bottom = process.bounds.y + process.bounds.height;
  for (const ref of process.dataStores || []) {
    if (ref.bounds) bottom = Math.max(bottom, ref.bounds.y + ref.bounds.height);
  }
  return bottom;
}


function stackProcesses(model) {
  let y = 0;
  for (const process of model.processes) {
    if (!process.bounds) continue;
    const dy = y - process.bounds.y;
    if (dy !== 0) {
      shiftProcessBy(process, 0, dy);
      if (model.collaboration) {
        for (const p of model.collaboration.participants) {
          if (p.processRef === process.id && p.bounds) {
            p.bounds.y += dy;
          }
        }
        shiftProcessTextAnnotations(model, process, 0, dy);
      }
    }
    // Следующий пул встаёт ниже ПРЯМОУГОЛЬНИКА верхнего пула и его артефактов:
    // база данных висит на `dataStoreBelow` под рамкой, и без учёта её низа
    // следующий пул накрывал бы задачу («Закупка по заявке»: «SQL» на
    // «Проверить наличие»).
    y = processBottom(process) + LAYOUT.poolStackGap;
  }

  // Пулы-чёрные-ящики — под процессами, шириной с самый широкий пул: внутри
  // пусто, важна только рамка, в которую входит message flow.
  const collab = model.collaboration;
  if (!collab) return;
  const processPools = collab.participants.filter(p => p.processRef && p.bounds);
  const width = processPools.reduce(
    (acc, p) => Math.max(acc, p.bounds.width), 0) || 600;
  const x = processPools.length ? processPools[0].bounds.x : 0;

  for (const participant of collab.participants) {
    if (participant.processRef) continue;
    participant.bounds = { x, y, width, height: BLACKBOX_POOL_HEIGHT };
    y += BLACKBOX_POOL_HEIGHT + LAYOUT.poolStackGap;
  }
}


// Рамка дорожки-группы — объединение рамок её листьев: bpmn.io рисует полосы
// по DI-шэйпам, и у `childLaneSet` должен быть свой прямоугольник.
function computeParentLaneBounds(process) {
  const roots = process.laneRoots && process.laneRoots.length
    ? process.laneRoots : process.lanes;

  const visit = (lane) => {
    if (!lane.children || !lane.children.length) return lane.bounds || null;
    let box = null;
    for (const child of lane.children) {
      const b = visit(child);
      if (!b) continue;
      if (!box) {
        box = { x: b.x, y: b.y, width: b.width, height: b.height };
        continue;
      }
      const right = Math.max(box.x + box.width, b.x + b.width);
      const bottom = Math.max(box.y + box.height, b.y + b.height);
      box.x = Math.min(box.x, b.x);
      box.y = Math.min(box.y, b.y);
      box.width = right - box.x;
      box.height = bottom - box.y;
    }
    if (box) lane.bounds = box;
    return lane.bounds || null;
  };

  for (const lane of roots) visit(lane);
}

/**
 * Пул-приёмник сообщения встаёт под вертикаль связи (D28).
 *
 * Связь объявлена на задаче источника. Если целевой процесс объявлен **ниже**,
 * линия от задачи идёт вниз по её колонке, если выше — вверх. Колонка источника
 * своя (раскладка держит её свободной, `keepMessageCorridors`), поэтому весь
 * целевой процесс сдвигается по X так, чтобы узел приёмника встал на эту
 * вертикаль — линия получается прямой.
 */
function alignMessageFlowTargets(model) {
  const collab = model.collaboration;
  if (!collab || !collab.messageFlows.length) return;

  const nodesById = new Map();
  const processOf = new Map();
  for (const process of model.processes) {
    collectNodesById(process.flowNodes, nodesById);
    const walk = (nodes) => {
      for (const node of nodes) {
        processOf.set(node.id, process);
        if (node.children && node.children.length) walk(node.children);
      }
    };
    walk(process.flowNodes);
  }

  // Порядок обхода — по идентификатору потока, а не по порядку объявления:
  // итерации «до устойчивости» здесь невозможны. Две встречные связи одной пары
  // пулов («заказ» вниз и «подтверждение» вверх) задают ПРОТИВОРЕЧИВЫЕ требования
  // к X: повтор проходов раскачивает схему (в `7.txt` пулы уезжали на 2400 px
  // вправо, а третья связь выходила диагональю). Один детерминированный проход
  // оставляет пул там, куда его поставила последняя по порядку связь; вторая
  // связь пары остаётся негарантированно вертикальной — это B-14.
  const order = [...collab.messageFlows]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));

  for (const flow of order) {
    const source = nodesById.get(flow.sourceRef);
    const target = nodesById.get(flow.targetRef);
    const sourceProcess = processOf.get(flow.sourceRef);
    const targetProcess = processOf.get(flow.targetRef);
    if (!source || !target || !source.bounds || !target.bounds) continue;
    if (!sourceProcess || !targetProcess || sourceProcess === targetProcess) continue;

    const dx = (source.bounds.x + source.bounds.width / 2) -
               (target.bounds.x + target.bounds.width / 2);
    if (Math.abs(dx) < 0.5) continue;

    shiftProcessBy(targetProcess, dx, 0);
    shiftProcessTextAnnotations(model, targetProcess, dx, 0);
    for (const participant of collab.participants) {
      if (participant.processRef === targetProcess.id && participant.bounds) {
        participant.bounds.x += dx;
      }
    }
  }
}


function shiftProcessTextAnnotations(model, process, dx, dy) {
  const collab = model.collaboration;
  if (!collab || !collab.textAnnotations.length) return;

  const nodeIds = new Set();
  collectNodeIds(process.flowNodes, nodeIds);

  const taIds = new Set();
  for (const a of collab.associations) {
    if (nodeIds.has(a.sourceRef) && collab.textAnnotations.some(t => t.id === a.targetRef)) {
      taIds.add(a.targetRef);
    }
    if (nodeIds.has(a.targetRef) && collab.textAnnotations.some(t => t.id === a.sourceRef)) {
      taIds.add(a.sourceRef);
    }
  }

  for (const ta of collab.textAnnotations) {
    if (taIds.has(ta.id) && ta.bounds) {
      ta.bounds.x += dx;
      ta.bounds.y += dy;
    }
  }
}

/**
 * Сдвиг процесса целиком — стек пулов (`stackProcesses`) и подгонка приёмника
 * message flow (`alignMessageFlowTargets`).
 *
 * Двигается всё, что рисуется: рамки, дорожки, фигуры, их подписи, подписи
 * потоков и трассы. Подпись потока без этого оставалась в координатах раскладки:
 * у второго пула «да»/«нет» уезжали в первый, а у первого подпись отставала от
 * своей линии на величину нормализации (`stackProcesses` возвращает пул в 0).
 */
function shiftProcessBy(process, dx, dy) {
  if (process.bounds) {
    process.bounds.x += dx;
    process.bounds.y += dy;
  }
  for (const lane of process.lanes) {
    if (lane.bounds) {
      lane.bounds.x += dx;
      lane.bounds.y += dy;
    }
  }
  const allNodes = collectAllNodes(process.flowNodes);
  for (const node of allNodes) {
    if (node.bounds) {
      node.bounds.x += dx;
      node.bounds.y += dy;
    }
    if (node.labelPos) {
      node.labelPos.x += dx;
      node.labelPos.y += dy;
    }
  }
  for (const flow of process.sequenceFlows) {
    if (flow.waypoints) {
      flow.waypoints = flow.waypoints.map(([x, y2]) => [x + dx, y2 + dy]);
    }
    // Подпись потока («да»/«нет» ветки) — такая же геометрия, как фигура:
    // без сдвига она остаётся в координатах раскладки, отстаёт от своей линии
    // и уезжает в первый пул, когда этот пул встаёт ниже по стеку (D45).
    if (flow.labelPos) {
      flow.labelPos.x += dx;
      flow.labelPos.y += dy;
    }
  }
  for (const node of allNodes) {
    for (const flow of node.sequenceFlows || []) {
      if (flow.waypoints) {
        flow.waypoints = flow.waypoints.map(([x, y2]) => [x + dx, y2 + dy]);
      }
      if (flow.labelPos) {
        flow.labelPos.x += dx;
        flow.labelPos.y += dy;
      }
    }
  }
  for (const ref of process.dataObjectRefs) {
    if (ref.bounds) { ref.bounds.x += dx; ref.bounds.y += dy; }
    if (ref.labelPos) { ref.labelPos.x += dx; ref.labelPos.y += dy; }
  }
  for (const ref of process.dataStores) {
    if (ref.bounds) { ref.bounds.x += dx; ref.bounds.y += dy; }
    if (ref.labelPos) { ref.labelPos.x += dx; ref.labelPos.y += dy; }
  }
  for (const node of allNodes) {
    for (const a of node.dataOutputAssocs || []) {
      if (a.waypoints) {
        a.waypoints = a.waypoints.map(([x, y2]) => [x + dx, y2 + dy]);
      }
    }
    for (const a of node.dataInputAssocs || []) {
      if (a.waypoints) {
        a.waypoints = a.waypoints.map(([x, y2]) => [x + dx, y2 + dy]);
      }
    }
  }
}


// Группа — рамка вокруг задачи.
function applyGroupBounds(process) {
  const nodesById = new Map();
  collectNodesById(process.flowNodes, nodesById);

  for (const group of process.groups || []) {
    const owner = nodesById.get(group.ownerId);
    if (!owner || !owner.bounds) continue;
    const pad = LAYOUT.groupPadding;
    group.bounds = {
      x: owner.bounds.x - pad,
      y: owner.bounds.y - pad,
      width: owner.bounds.width + 2 * pad,
      height: owner.bounds.height + 2 * pad,
    };
  }
}


function refreshAssocWaypoints(process) {
  const nodesById = new Map();
  collectNodesById(process.flowNodes, nodesById);
  for (const ref of process.dataObjectRefs) {
    nodesById.set(ref.id, { id: ref.id, tag: 'dataObjectReference', bounds: ref.bounds });
  }
  for (const ref of process.dataStores) {
    nodesById.set(ref.id, { id: ref.id, tag: 'dataStoreReference', bounds: ref.bounds });
  }
  const allNodes = collectAllNodes(process.flowNodes);
  for (const node of allNodes) {
    for (const a of node.dataOutputAssocs || []) {
      const source = nodesById.get(node.id);
      const target = nodesById.get(a.targetRef);
      if (!source || !target || !source.bounds || !target.bounds) continue;
      a.waypoints = assocWaypoints(source, target);
    }
    for (const a of node.dataInputAssocs || []) {
      const source = nodesById.get(a.sourceRef);
      const target = nodesById.get(node.id);
      if (!source || !target || !source.bounds || !target.bounds) continue;
      a.waypoints = assocWaypoints(source, target);
    }
  }

  // Ассоциации между узлами процесса (`ассоциация = --> <ид>`).
  for (const a of process.associations || []) {
    const source = nodesById.get(a.sourceRef);
    const target = nodesById.get(a.targetRef);
    if (!source || !target || !source.bounds || !target.bounds) continue;
    a.waypoints = assocWaypoints(source, target);
  }
}

/**
 * Подпись артефакта не должна стоять на линии потока или ассоциации.
 *
 * `placeArtifactLabel` ставит текст по центру фигуры, на стороне,
 * противоположной входу ассоциации. Этого хватает, пока рядом нет других
 * линий. Но когда объект данных стоит над задачей и линия уходит от него
 * вертикально, центрированная подпись оказывается ровно на этой вертикали —
 * текст читается перечёркнутым (`bpmn_artifacts_placement`, «Договор» при
 * совмещённых по X объектах данных соседних дорожек; там же подпись накрывает
 * `sequenceFlow`, а не свою ассоциацию). Отводим подпись вбок — в ту сторону,
 * где она встанет ближе к центру фигуры: тот же приём, что у граничного
 * события (`BpmnLayoutGenerator.placeBoundaryLabel`).
 */
function keepArtifactLabelsOffStrokes(process) {
  const segments = [];
  const addWaypoints = (items) => {
    for (const item of items || []) {
      const points = item && item.waypoints;
      if (!points) continue;
      for (let i = 0; i + 1 < points.length; i++) segments.push([points[i], points[i + 1]]);
    }
  };

  addWaypoints(process.sequenceFlows);
  addWaypoints(process.associations);
  for (const node of collectAllNodes(process.flowNodes)) {
    addWaypoints(node.sequenceFlows);
    addWaypoints(node.dataOutputAssocs);
    addWaypoints(node.dataInputAssocs);
  }
  if (!segments.length) return;

  const TOUCH = 1.5;
  const GAP = 2;

  // Подпись, прижатая на `TOUCH` к своим краям: линия, идущая по самой рамке,
  // дефектом не считается — рамка не рисуется.
  const labelBox = (label, x) => ({
    x: x + TOUCH,
    y: label.y + TOUCH,
    width: label.width - 2 * TOUCH,
    height: label.height - 2 * TOUCH,
  });

  const segmentBox = ([a, b]) => ({
    x: Math.min(a[0], b[0]) - 0.5,
    y: Math.min(a[1], b[1]) - 0.5,
    width: Math.abs(b[0] - a[0]) + 1,
    height: Math.abs(b[1] - a[1]) + 1,
  });

  const intersects = (box, rect) => box.x < rect.x + rect.width && rect.x < box.x + box.width
    && box.y < rect.y + rect.height && rect.y < box.y + box.height;

  // Фигуры — такие же препятствия, как трассы: подпись объекта данных не
  // должна уезжать от своей линии на соседнюю задачу (7.txt: DataObjectReference_1
  // над Activity_2). Рамки контейнеров не считаем — артефакт может лежать внутри.
  const figureBoxes = collectAllNodes(process.flowNodes)
    .filter(node => node.bounds && !(node.children && node.children.length))
    .map(node => node.bounds);
  const blockers = segments.map(segmentBox).concat(figureBoxes);

  // Отрезки/фигуры, перечёркивающие подпись в позиции `x`.
  const blockingAt = (label, x) => {
    const box = labelBox(label, x);
    return blockers.filter(rect => intersects(box, rect));
  };

  for (const ref of [...process.dataObjectRefs, ...process.dataStores]) {
    const label = ref.labelPos;
    if (!label || !label.width) continue;
    if (!blockingAt(label, label.x).length) continue;

    const center = label.x + label.width / 2;
    let best = null;
    let bestDelta = Infinity;

    for (const direction of [1, -1]) {
      let x = label.x;
      let placed = true;
      for (let step = 0; step < 4; step++) {
        const blocking = blockingAt(label, x);
        if (!blocking.length) break;
        x = direction > 0
          ? Math.max(...blocking.map(rect => rect.x + rect.width + GAP))
          : Math.min(...blocking.map(rect => rect.x - GAP - label.width));
        if (step === 3) placed = false;   // места нет — сторона не годится
      }
      if (!placed) continue;
      const delta = Math.abs(x + label.width / 2 - center);
      if (delta < bestDelta) {
        best = x;
        bestDelta = delta;
      }
    }

    if (best !== null) label.x = best;
  }
}


function refreshCollaborationWaypoints(model) {
  const collab = model.collaboration;
  if (!collab) return;

  const nodesById = new Map();
  for (const proc of model.processes) {
    collectNodesById(proc.flowNodes, nodesById);
    for (const ref of proc.dataObjectRefs) {
      nodesById.set(ref.id, { id: ref.id, tag: 'dataObjectReference', bounds: ref.bounds });
    }
    for (const ref of proc.dataStores) {
      nodesById.set(ref.id, { id: ref.id, tag: 'dataStoreReference', bounds: ref.bounds });
    }
  }
  for (const ta of collab.textAnnotations) {
    nodesById.set(ta.id, { id: ta.id, tag: 'textAnnotation', bounds: ta.bounds });
  }
  // Пулы-чёрные-ящики — цели/источники message flow: у них есть только рамка.
  for (const participant of collab.participants) {
    if (participant.processRef || !participant.bounds) continue;
    nodesById.set(participant.id, {
      id: participant.id, tag: 'participant', bounds: participant.bounds,
    });
  }

  for (const a of collab.associations) {
    const s = nodesById.get(a.sourceRef);
    const t = nodesById.get(a.targetRef);
    if (!s || !t || !s.bounds || !t.bounds) continue;
    a.waypoints = assocWaypoints(s, t);
  }

  const routes = messageFlowRoutes(model, nodesById);
  keepMessageFlowsOffFigures(collab, nodesById, routes);
  alignMessageFlowAxes(collab, nodesById, routes);
  for (const mf of collab.messageFlows) {
    if (routes.has(mf.id)) mf.waypoints = routes.get(mf.id);
  }
}