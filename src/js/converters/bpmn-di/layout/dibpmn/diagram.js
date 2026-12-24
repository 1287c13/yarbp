// Модель схемы для порта: адаптер `BpmnDefinitions` (yarbp) → структуры
// `Diagram` исходника (`bpmn-di-generator.py`, класс `Diagram`).
//
// В исходнике `Diagram` разбирает `.bpmn`-файл: структуру процесса и исходный
// DI-слой. В yarbp файла нет — модель строит `shared/bpmnModel/buildModel.js`
// из разметки, поэтому адаптер:
//   * раскладывает дерево процессов/подпроцессов в плоские `nodes` (как
//     `_parse_process`) — с `parent`, `process`, `incoming`, `outgoing`,
//     `attached`, `link`, `triggered_by_event`;
//   * собирает `flows`, `message_flows`, `associations`, `artifacts`, `groups`,
//     `participants`, `lanes_by_process` теми же словарями;
//   * «исходный DI» (`di_shapes`) берёт из `bounds` модели, а где геометрии
//     нет — из размеров форм по умолчанию (`DEFAULT_SIZES`).
//
// Отличия от исходника (осознанные, для разметки без файла):
//   * порядок дорожек — порядок объявления в модели (в исходнике дорожки
//     сортируются по y фигуры дорожки из DI; геометрии дорожек в модели нет);
//   * узел вне дорожек получает роль 1 (в исходнике роль = None и раскладка
//     по дорожкам не строится: в `.bpmn` из bpmn.io дорожки есть всегда).

import { CONTAINER_TAGS, DEFAULT_SIZES } from './constants.js';

/** Размер формы по умолчанию для тега (без исходного DI-слоя). */
export function defaultShapeSize(tag, collapsed = false) {
  // `DEFAULT_SIZES` записаны как `{ width, height }` (числа конвертера `bpmn`),
  // а адаптер и дальше по коду ждёт `{ w, h }` — как у `boundsSize`.
  const pick = (key) => ({ w: DEFAULT_SIZES[key].width, h: DEFAULT_SIZES[key].height });
  if (tag === 'startEvent' || tag === 'endEvent' ||
      tag === 'intermediateThrowEvent' || tag === 'intermediateCatchEvent' ||
      tag === 'boundaryEvent') return pick('event');
  if (String(tag).includes('Gateway')) return pick('gateway');
  if (CONTAINER_TAGS.has(tag)) return pick(collapsed ? 'task' : 'subProcess');
  if (tag === 'dataObjectReference') return pick('dataObjectRef');
  if (tag === 'dataStoreReference') return pick('dataStoreRef');
  if (tag === 'textAnnotation') return pick('textAnnotation');
  return pick('task');
}

function boundsSize(bounds) {
  if (!bounds) return null;
  const w = Number(bounds.width);
  const h = Number(bounds.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return { w, h };
}

/** Ссылочное имя link-события (`.связка` → `linkEventDefinition.linkName`). */
function linkNameOf(node) {
  const item = (node.eventDefinitions || [])
    .find(entry => entry && entry.definition === 'linkEventDefinition');
  if (!item) return null;
  const body = item.body;
  const name = body && typeof body === 'object' ? body.linkName : body;
  return name ? String(name) : null;
}

/**
 * Собрать модель схемы для алгоритма из `BpmnDefinitions`.
 *
 * Возвращает объект с полями исходного `Diagram`: `nodes`, `flows`,
 * `message_flows`, `associations`, `artifacts`, `groups`, `participants`,
 * `processes`, `lanes_by_process`, `di_shapes`, плюс порядки обхода
 * (`*Order` — массивы id в порядке объявления, как порядок XML).
 */
export function buildDiagram(model) {
  const diagram = {
    nodes: new Map(), nodeOrder: [],
    flows: new Map(), flowOrder: [],
    message_flows: new Map(), messageOrder: [],
    associations: new Map(), associationOrder: [],
    artifacts: new Map(), artifactOrder: [],
    groups: new Map(), groupOrder: [],
    participants: new Map(), participantOrder: [],
    processes: [],
    lanes_by_process: new Map(),
    node_lane: new Map(),
    di_shapes: new Map(),
  };

  const addNode = (node, parentId, processId) => {
    const entry = {
      id: node.id,
      tag: node.tag,
      name: node.name || '',
      parent: parentId,
      process: processId,
      incoming: (node.incoming || []).slice(),
      outgoing: (node.outgoing || []).slice(),
      attached: node.attachedToRef || null,
      link: linkNameOf(node),
      triggered_by_event: node.triggeredByEvent === true,
      laneId: node.laneId || null,
    };
    diagram.nodes.set(entry.id, entry);
    diagram.nodeOrder.push(entry.id);

    const collapsed = node.isExpanded === false;
    const size = boundsSize(node.bounds) || defaultShapeSize(node.tag, collapsed);
    const shape = { w: size.w, h: size.h };
    if (CONTAINER_TAGS.has(node.tag)) {
      shape.isExpanded = collapsed ? 'false' : 'true';
    }
    diagram.di_shapes.set(entry.id, shape);
  };

  const walkNodes = (nodes, parentId, processId) => {
    for (const node of nodes || []) {
      addNode(node, parentId, processId);
      if (node.children && node.children.length) {
        walkNodes(node.children, node.id, processId);
      }
    }
  };

  const addFlow = (flow) => {
    if (!flow || !flow.id || diagram.flows.has(flow.id)) return;
    diagram.flows.set(flow.id, {
      id: flow.id,
      name: flow.name || '',
      source: flow.sourceRef,
      target: flow.targetRef,
    });
    diagram.flowOrder.push(flow.id);
  };

  // Связи подпроцессов лежат в их контейнерах (`node.sequenceFlows`):
  // контейнеры обходятся раньше потоков процесса — как в `.bpmn`.
  const collectFlows = (nodes) => {
    for (const node of nodes || []) {
      for (const flow of node.sequenceFlows || []) addFlow(flow);
      if (node.children && node.children.length) collectFlows(node.children);
    }
  };

  // `withName = false` — привязка данными (`dataInputAssociation` /
  // `dataOutputAssociation`): в BPMN у неё нет подписи. Модель ЯРБП кладёт в
  // `name` имя объекта данных (для прежнего DI), а порт принял бы его за
  // подпись ассоциации и пытался поставить плашку.
  const addAssociation = (assoc, source, target, withName = true) => {
    if (!assoc || !assoc.id) return;
    diagram.associations.set(assoc.id, {
      id: assoc.id,
      name: withName ? (assoc.name || '') : '',
      source,
      target,
    });
    diagram.associationOrder.push(assoc.id);
  };

  const addArtifact = (ref, tag) => {
    if (!ref || !ref.id || diagram.artifacts.has(ref.id)) return;
    const text = tag === 'textAnnotation' ? String(ref.text || '') : '';
    diagram.artifacts.set(ref.id, {
      id: ref.id, tag, name: ref.name || '', text,
    });
    diagram.artifactOrder.push(ref.id);
    const size = boundsSize(ref.bounds) || defaultShapeSize(tag, tag === 'textAnnotation');
    diagram.di_shapes.set(ref.id, { w: size.w, h: size.h });
  };

  const walkAssocNodes = (nodes) => {
    for (const node of nodes || []) {
      for (const assoc of node.dataInputAssocs || []) {
        addAssociation(assoc, assoc && assoc.sourceRef, node.id, false);
      }
      for (const assoc of node.dataOutputAssocs || []) {
        addAssociation(assoc, node.id, assoc && assoc.targetRef, false);
      }
      if (node.children && node.children.length) walkAssocNodes(node.children);
    }
  };

  for (const process of model.processes || []) {
    diagram.processes.push(process.id);
    diagram.lanes_by_process.set(process.id, (process.lanes || []).map(lane => ({
      id: lane.id,
      name: lane.name || '',
      nodes: (lane.flowNodeRefs || []).slice(),
      y: boundsSize(lane.bounds) && lane.bounds && Number.isFinite(Number(lane.bounds.y))
        ? Number(lane.bounds.y)
        : null,
    })));

    walkNodes(process.flowNodes, null, process.id);
    collectFlows(process.flowNodes);
    for (const flow of process.sequenceFlows || []) addFlow(flow);
    walkAssocNodes(process.flowNodes);

    for (const ref of process.dataObjectRefs || []) addArtifact(ref, 'dataObjectReference');
    for (const ref of process.dataStores || []) addArtifact(ref, 'dataStoreReference');
    for (const assoc of process.associations || []) {
      addAssociation(assoc, assoc && assoc.sourceRef, assoc && assoc.targetRef);
    }
    for (const group of process.groups || []) {
      if (!group || !group.id || diagram.groups.has(group.id)) continue;
      const owners = (group.owners && group.owners.length
        ? group.owners
        : (group.ownerId ? [ group.ownerId ] : [])).slice();
      diagram.groups.set(group.id, {
        id: group.id,
        category: group.id,
        name: group.name || '',
        owners,
      });
      diagram.groupOrder.push(group.id);
    }
  }

  const collab = model.collaboration;
  if (collab) {
    for (const participant of collab.participants || []) {
      if (!participant || !participant.id) continue;
      diagram.participants.set(participant.id, {
        id: participant.id,
        name: participant.name || '',
        processRef: participant.processRef || null,
      });
      diagram.participantOrder.push(participant.id);
    }
    for (const flow of collab.messageFlows || []) {
      if (!flow || !flow.id) continue;
      diagram.message_flows.set(flow.id, {
        id: flow.id,
        name: flow.name || '',
        source: flow.sourceRef,
        target: flow.targetRef,
      });
      diagram.messageOrder.push(flow.id);
    }
    for (const annotation of collab.textAnnotations || []) {
      addArtifact(annotation, 'textAnnotation');
    }
    for (const assoc of collab.associations || []) {
      addAssociation(assoc, assoc && assoc.sourceRef, assoc && assoc.targetRef);
    }
  }

  // Индекс «узел → индекс дорожки» (0-based): по нему роль элемента.
  // Дорожки — в порядке геометрии исходной схемы: сверху вниз по y фигуры
  // дорожки, если геометрия известна (устойчиво: при равных y — порядок
  // объявления); без геометрии — порядок объявления, как в модели.
  for (const processId of diagram.processes) {
    let lanes = diagram.lanes_by_process.get(processId) || [];
    if (lanes.length > 1 && lanes.every(lane => lane.y !== null)) {
      lanes = lanes
        .map((lane, idx) => [ lane, idx ])
        .sort((a, b) => (a[0].y - b[0].y) || (a[1] - b[1]))
        .map(pair => pair[0]);
      diagram.lanes_by_process.set(processId, lanes);
    }
    lanes.forEach((lane, idx) => {
      for (const nodeId of lane.nodes || []) diagram.node_lane.set(nodeId, idx);
    });
  }

  return diagram;
}

/** Участник (пул) процесса — по processRef (как `Diagram.pool_participant`). */
export function poolParticipant(diagram, processId) {
  for (const participant of diagram.participants.values()) {
    if (participant.processRef === processId) return participant.id;
  }
  return null;
}

/** Индекс дорожки (0-based) для узла, либо `null`. */
export function laneIndex(diagram, nodeId) {
  const idx = diagram.node_lane.get(nodeId);
  return idx === undefined ? null : idx;
}
