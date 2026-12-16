import {
  NAMESPACES, TARGET_NAMESPACE, EXPORTER, EXPORTER_VERSION,
  INDENT, sizeFor, isSubProcessTag,
} from '../shared/bpmnModel/definitions.js';
import { escapeHtml } from '../shared/bpmnModel/utils.js';

// Перенос строки в XML-атрибуте нормализуется в пробел, поэтому пишем `&#10;`:
// иначе имя пула, разбитое на строки под ширину шапки, склеится обратно.
function escapeAttr(value) {
  return escapeHtml(String(value === null || value === undefined ? '' : value))
    .replace(/\r\n|\r|\n/g, '&#10;');
}



/**
 * `dc:Bounds` подписи.
 *
 * Раньше подписи шлюзов и потоков писались как `0×0`: bpmn.io считает такую
 * рамку нулевой по ширине и ломает текст по буквам, а зарезервированное в
 * раскладке место не совпадает с нарисованным. Размер считаем по тексту.
 */
function labelBounds(pos) {
  const width  = pos.width  !== undefined ? pos.width  : 0;
  const height = pos.height !== undefined ? pos.height : 0;
  return `<dc:Bounds x="${pos.x}" y="${pos.y}" width="${width}" height="${height}" />`;
}


export function serializeBpmn(definitions) {
  const lines = [];

  lines.push('<?xml version="1.0" encoding="UTF-8"?>');

  const nsAttrs = [
    `xmlns:xsi="${NAMESPACES.xsi}"`,
    `xmlns:bpmn="${NAMESPACES.bpmn}"`,
    `xmlns:bpmndi="${NAMESPACES.bpmndi}"`,
    `xmlns:dc="${NAMESPACES.dc}"`,
    `xmlns:di="${NAMESPACES.di}"`,
  ].join(' ');

  lines.push(
    `<bpmn:definitions ${nsAttrs} ` +
    `id="${escapeHtml(definitions.id)}" ` +
    `targetNamespace="${TARGET_NAMESPACE}" ` +
    `exporter="${EXPORTER}" exporterVersion="${EXPORTER_VERSION}">`
  );

  if (definitions.collaboration) {
    serializeCollaboration(definitions.collaboration, definitions, lines, 1);
  }

  // Объявленные message/error/signal/escalation — до процессов: на них
  // ссылаются определения событий (`messageRef` и т.п.).
  for (const element of definitions.rootElements || []) {
    serializeRootElement(element, lines, 1);
  }

  for (const process of definitions.processes) {
    serializeProcess(process, definitions, lines, 1);
  }

  for (const category of definitions.categories || []) {
    serializeCategory(category, lines, 1);
  }

  serializeDiagram(definitions, lines, 1);

  lines.push('</bpmn:definitions>');
  return lines.join('\n');
}

function serializeRootElement(element, lines, depth) {
  const ind = INDENT.repeat(depth);
  const name = element.name ? ` name="${escapeHtml(element.name)}"` : '';
  lines.push(`${ind}<bpmn:${element.tag} id="${escapeHtml(element.id)}"${name} />`);
}

function serializeCategory(category, lines, depth) {
  const ind = INDENT.repeat(depth);
  lines.push(`${ind}<bpmn:category id="${escapeHtml(category.id)}">`);
  for (const value of category.values) {
    lines.push(
      `${ind}${INDENT}<bpmn:categoryValue id="${escapeHtml(value.id)}" ` +
      `value="${escapeHtml(value.value || '')}" />`
    );
  }
  lines.push(`${ind}</bpmn:category>`);
}


function serializeCollaboration(collab, definitions, lines, depth) {
  const ind = INDENT.repeat(depth);
  lines.push(`${ind}<bpmn:collaboration id="${escapeHtml(collab.id)}">`);
  for (const p of collab.participants) {
    // Пул-чёрный-ящик не ссылается на процесс: `processRef` не пишем.
    const processRef = p.processRef
      ? ` processRef="${escapeHtml(p.processRef)}"`
      : '';
    lines.push(
      `${ind}${INDENT}<bpmn:participant id="${escapeHtml(p.id)}" ` +
      `name="${escapeAttr(p.name || '')}"${processRef} />`
    );
  }
  for (const ta of collab.textAnnotations) {
    lines.push(`${ind}${INDENT}<bpmn:textAnnotation id="${escapeHtml(ta.id)}">`);
    lines.push(`${ind}${INDENT}${INDENT}<bpmn:text>${escapeHtml(ta.text)}</bpmn:text>`);
    lines.push(`${ind}${INDENT}</bpmn:textAnnotation>`);
  }
  for (const a of collab.associations) {
    lines.push(
      `${ind}${INDENT}<bpmn:association id="${escapeHtml(a.id)}" ` +
      `associationDirection="None" ` +
      `sourceRef="${escapeHtml(a.sourceRef)}" targetRef="${escapeHtml(a.targetRef)}" />`
    );
  }
  for (const mf of collab.messageFlows) {
    lines.push(
      `${ind}${INDENT}<bpmn:messageFlow id="${escapeHtml(mf.id)}" ` +
      `sourceRef="${escapeHtml(mf.sourceRef)}" targetRef="${escapeHtml(mf.targetRef)}" />`
    );
  }
  lines.push(`${ind}</bpmn:collaboration>`);
}

function serializeProcess(process, definitions, lines, depth) {
  const ind = INDENT.repeat(depth);
  lines.push(
    `${ind}<bpmn:process id="${escapeHtml(process.id)}" ` +
    `isExecutable="${process.isExecutable}">`
  );

  if (process.lanes.length) {
    serializeLaneSet(process, lines, depth + 1);
  }

  // Членство в группе — ссылки `categoryValueRef` на узлах-членах (в BPMN 2.0
  // группа сама по себе состав не описывает). Раскладка 2.0 идёт по этим
  // ссылкам, поэтому без них группа в XML оставалась пустой.
  const groupRefs = new Map();
  for (const group of process.groups || []) {
    if (!group.categoryValueId) continue;
    const ownerIds = group.owners && group.owners.length
      ? group.owners
      : (group.ownerId ? [group.ownerId] : []);
    for (const ownerId of ownerIds) {
      if (!groupRefs.has(ownerId)) groupRefs.set(ownerId, []);
      if (!groupRefs.get(ownerId).includes(group.categoryValueId)) {
        groupRefs.get(ownerId).push(group.categoryValueId);
      }
    }
  }

  for (const node of process.flowNodes) {
    serializeFlowNode(node, lines, depth + 1, groupRefs);
  }

  for (const ref of process.dataObjectRefs) {
    lines.push(
      `${ind}${INDENT}<bpmn:dataObjectReference id="${escapeHtml(ref.id)}" ` +
      `name="${escapeHtml(ref.name || '')}" dataObjectRef="${escapeHtml(ref.dataObjectRef)}" />`
    );
  }
  for (const obj of process.dataObjects) {
    const name = obj.name ? ` name="${escapeHtml(obj.name)}"` : '';
    lines.push(`${ind}${INDENT}<bpmn:dataObject id="${escapeHtml(obj.id)}"${name} />`);
  }
  for (const ref of process.dataStores) {
    lines.push(
      `${ind}${INDENT}<bpmn:dataStoreReference id="${escapeHtml(ref.id)}" ` +
      `name="${escapeHtml(ref.name || '')}" />`
    );
  }

  for (const group of process.groups || []) {
    lines.push(
      `${ind}${INDENT}<bpmn:group id="${escapeHtml(group.id)}" ` +
      `categoryValueRef="${escapeHtml(group.categoryValueId)}" />`
    );
  }

  for (const assoc of process.associations || []) {
    lines.push(
      `${ind}${INDENT}<bpmn:association id="${escapeHtml(assoc.id)}" ` +
      `associationDirection="${escapeHtml(assoc.direction || 'None')}" ` +
      `sourceRef="${escapeHtml(assoc.sourceRef)}" ` +
      `targetRef="${escapeHtml(assoc.targetRef)}" />`
    );
  }

  for (const flow of process.sequenceFlows) {
    serializeSequenceFlow(flow, lines, depth + 1);
  }

  lines.push(`${ind}</bpmn:process>`);
}

function serializeLaneSet(process, lines, depth) {
  const ind = INDENT.repeat(depth);
  lines.push(`${ind}<bpmn:laneSet id="${escapeHtml(process.laneSetId)}">`);
  const roots = process.laneRoots.length ? process.laneRoots : process.lanes;
  for (const lane of roots) {
    serializeLane(lane, lines, depth + 1);
  }
  lines.push(`${ind}</bpmn:laneSet>`);
}

// Вложенная дорожка уходит в `childLaneSet` родителя: ссылки на узлы — только
// у листьев (там, где раскладка ставит полосы), у группы — только дети.
function serializeLane(lane, lines, depth) {
  const ind = INDENT.repeat(depth);
  lines.push(`${ind}<bpmn:lane id="${escapeHtml(lane.id)}" name="${escapeHtml(lane.name || '')}">`);
  for (const ref of lane.flowNodeRefs) {
    lines.push(`${ind}${INDENT}<bpmn:flowNodeRef>${escapeHtml(ref)}</bpmn:flowNodeRef>`);
  }
  if (lane.children && lane.children.length) {
    lines.push(`${ind}${INDENT}<bpmn:childLaneSet id="${escapeHtml(lane.id)}_childLaneSet">`);
    for (const child of lane.children) {
      serializeLane(child, lines, depth + 2);
    }
    lines.push(`${ind}${INDENT}</bpmn:childLaneSet>`);
  }
  lines.push(`${ind}</bpmn:lane>`);
}

// Все дорожки дерева: группы и листья — каждому нужен DI-шэйп.
function collectLaneShapes(process) {
  const result = [];
  const walk = (lane) => {
    result.push(lane);
    if (lane.children) for (const child of lane.children) walk(child);
  };
  const roots = process.laneRoots.length ? process.laneRoots : process.lanes;
  for (const lane of roots) walk(lane);
  return result;
}

function serializeFlowNode(node, lines, depth, groupRefs) {
  const ind = INDENT.repeat(depth);
  const tag = `bpmn:${node.tag}`;

  const attrs = [`id="${escapeHtml(node.id)}"`];
  if (node.name) attrs.push(`name="${escapeHtml(node.name)}"`);
  if (node.tag === 'boundaryEvent' && node.attachedToRef) {
    attrs.push(`attachedToRef="${escapeHtml(node.attachedToRef)}"`);
  }
  if (node.cancelActivity === false) attrs.push('cancelActivity="false"');
  if (node.defaultFlowId) attrs.push(`default="${escapeHtml(node.defaultFlowId)}"`);
  if (node.calledElement) attrs.push(`calledElement="${escapeHtml(node.calledElement)}"`);
  if (node.isForCompensation) attrs.push('isForCompensation="true"');
  if (node.isInterrupting === false) attrs.push('isInterrupting="false"');
  if (node.triggeredByEvent) attrs.push('triggeredByEvent="true"');
  if (node.method) attrs.push(`method="${escapeHtml(node.method)}"`);
  if (node.ordering) attrs.push(`ordering="${escapeHtml(node.ordering)}"`);
  if (node.eventGatewayType) {
    attrs.push(`eventGatewayType="${escapeHtml(node.eventGatewayType)}"`);
  }
  // `parallelMultiple` есть только у ловящих событий (CatchEvent).
  if (node.parallelMultiple && isCatchEventTag(node.tag)) {
    attrs.push('parallelMultiple="true"');
  }

  const eventDefs = node.eventDefinitions || [];
  const loopLines = loopCharacteristicsLines(node.loopCharacteristics, ind + INDENT);
  const hasInner = node.children && node.children.length;
  const inputAssocs  = node.dataInputAssocs  || [];
  const outputAssocs = node.dataOutputAssocs || [];
  const hasAssocs = inputAssocs.length > 0 || outputAssocs.length > 0;
  const ioSpecXml = ioSpecificationXml(node, inputAssocs, outputAssocs, ind + INDENT);
  const groupRefList = (groupRefs && groupRefs.get(node.id)) || [];

  const hasBody =
    node.incoming.length ||
    node.outgoing.length ||
    eventDefs.length ||
    loopLines ||
    hasInner ||
    hasAssocs ||
    groupRefList.length;

  if (!hasBody) {
    lines.push(`${ind}<${tag} ${attrs.join(' ')} />`);
    return;
  }

  lines.push(`${ind}<${tag} ${attrs.join(' ')}>`);

  for (const id of node.incoming) lines.push(`${ind}${INDENT}<bpmn:incoming>${escapeHtml(id)}</bpmn:incoming>`);
  for (const id of node.outgoing) lines.push(`${ind}${INDENT}<bpmn:outgoing>${escapeHtml(id)}</bpmn:outgoing>`);

  for (const id of groupRefList) {
    lines.push(`${ind}${INDENT}<bpmn:categoryValueRef>${escapeHtml(id)}</bpmn:categoryValueRef>`);
  }

  if (eventDefs.length) {
    for (const definition of eventDefs) {
      for (const line of eventDefinitionLines(node, definition, ind + INDENT)) {
        lines.push(line);
      }
    }
  }

  if (loopLines) {
    for (const line of loopLines) lines.push(line);
  }

  if (ioSpecXml) {
    for (const line of ioSpecXml) lines.push(line);
  }

  if (hasAssocs) {
    for (const a of inputAssocs) {
      lines.push(`${ind}${INDENT}<bpmn:dataInputAssociation id="${escapeHtml(a.id)}">`);
      lines.push(`${ind}${INDENT}${INDENT}<bpmn:sourceRef>${escapeHtml(a.sourceRef)}</bpmn:sourceRef>`);
      lines.push(`${ind}${INDENT}</bpmn:dataInputAssociation>`);
    }
    for (const a of outputAssocs) {
      lines.push(`${ind}${INDENT}<bpmn:dataOutputAssociation id="${escapeHtml(a.id)}">`);
      lines.push(`${ind}${INDENT}${INDENT}<bpmn:targetRef>${escapeHtml(a.targetRef)}</bpmn:targetRef>`);
      lines.push(`${ind}${INDENT}</bpmn:dataOutputAssociation>`);
    }
  }

  if (hasInner) {
    for (const child of node.children) {
      serializeFlowNode(child, lines, depth + 1, groupRefs);
    }
    for (const flow of node.sequenceFlows || []) {
      serializeSequenceFlow(flow, lines, depth + 1);
    }
  }

  lines.push(`${ind}</${tag}>`);
}

function isCatchEventTag(tag) {
  return tag === 'startEvent' || tag === 'intermediateCatchEvent' ||
    tag === 'boundaryEvent';
}

function loopCharacteristicsLines(loop, ind) {
  if (!loop) return null;

  if (loop.kind === 'standardLoop') {
    const attrs = [];
    if (loop.testBefore === true) attrs.push('testBefore="true"');
    if (loop.maximum) attrs.push(`loopMaximum="${escapeHtml(loop.maximum)}"`);
    const attrsText = attrs.length ? ' ' + attrs.join(' ') : '';
    return [`${ind}<bpmn:standardLoopCharacteristics${attrsText} />`];
  }

  if (loop.kind !== 'multiInstanceParallel' && loop.kind !== 'multiInstanceSequential') {
    return null;
  }

  const attrs = [];
  if (loop.isSequential) attrs.push('isSequential="true"');
  const children = [];
  if (loop.cardinality) {
    children.push(['loopCardinality', loop.cardinality]);
  }
  if (loop.completionCondition) {
    children.push(['completionCondition', loop.completionCondition]);
  }
  const attrsText = attrs.length ? ' ' + attrs.join(' ') : '';

  if (!children.length) {
    return [`${ind}<bpmn:multiInstanceLoopCharacteristics${attrsText} />`];
  }

  const out = [`${ind}<bpmn:multiInstanceLoopCharacteristics${attrsText}>`];
  for (const [tag, value] of children) {
    out.push(`${ind}${INDENT}<bpmn:${tag} xsi:type="bpmn:tFormalExpression">` +
      escapeHtml(value) + `</bpmn:${tag}>`);
  }
  out.push(`${ind}</bpmn:multiInstanceLoopCharacteristics>`);
  return out;
}

// Определение события вместе с телом: таймер (`timeDuration`/`timeDate`/
// `timeCycle`), условие (`conditional`), ссылка на объявленный
// message/error/signal/escalation, `activityRef` компенсации, имя ссылки.
// Без тела остаётся самозакрытый тег, как был.
function eventDefinitionLines(node, definition, ind) {
  const tag = `bpmn:${definition.definition}`;
  const body = definition.body || {};
  const attrs = [];
  const children = [];

  if (body.message)    attrs.push(`messageRef="${escapeHtml(body.message.id)}"`);
  if (body.error)      attrs.push(`errorRef="${escapeHtml(body.error.id)}"`);
  if (body.signal)     attrs.push(`signalRef="${escapeHtml(body.signal.id)}"`);
  if (body.escalation) attrs.push(`escalationRef="${escapeHtml(body.escalation.id)}"`);
  if (body.activityRef) attrs.push(`activityRef="${escapeHtml(body.activityRef)}"`);

  // Ссылочное событие связывается по имени: пара «источник → цель» — это два
  // `<bpmn:linkEventDefinition name="…"/>` с одинаковым именем. `.связка`
  // главнее подписи; без неё имя берётся из `.имя`, как раньше.
  if (definition.definition === 'linkEventDefinition') {
    const linkName = body.linkName || node.name;
    if (linkName) attrs.push(`name="${escapeHtml(linkName)}"`);
  }

  if (body.duration)  children.push(['timeDuration', body.duration]);
  if (body.date)      children.push(['timeDate', body.date]);
  if (body.cycle)     children.push(['timeCycle', body.cycle]);
  if (body.condition) children.push(['condition', body.condition]);

  const attrsText = attrs.length ? ' ' + attrs.join(' ') : '';

  if (!children.length) return [`${ind}<${tag}${attrsText} />`];

  const out = [`${ind}<${tag}${attrsText}>`];
  for (const [childTag, value] of children) {
    out.push(`${ind}${INDENT}<bpmn:${childTag} xsi:type="bpmn:tFormalExpression">` +
      escapeHtml(value) + `</bpmn:${childTag}>`);
  }
  out.push(`${ind}</${tag}>`);
  return out;
}

// `ioSpecification` задачи: какие данные она принимает и отдаёт.
function ioSpecificationXml(node, inputAssocs, outputAssocs, ind) {
  if (!inputAssocs.length && !outputAssocs.length) return null;

  const outer = ind;
  const level2 = ind + INDENT;
  const level3 = level2 + INDENT;

  const lines = [`${outer}<bpmn:ioSpecification>`];
  const inputs = [];
  const outputs = [];

  inputAssocs.forEach((assoc, index) => {
    const id = `${node.id}_dataInput_${index + 1}`;
    inputs.push(id);
    lines.push(`${level2}<bpmn:dataInput id="${escapeHtml(id)}" name="${escapeHtml(assoc.name || '')}" />`);
  });
  outputAssocs.forEach((assoc, index) => {
    const id = `${node.id}_dataOutput_${index + 1}`;
    outputs.push(id);
    lines.push(`${level2}<bpmn:dataOutput id="${escapeHtml(id)}" name="${escapeHtml(assoc.name || '')}" />`);
  });

  if (inputs.length) {
    lines.push(`${level2}<bpmn:inputSet id="${escapeHtml(node.id)}_inputSet">`);
    for (const id of inputs) {
      lines.push(`${level3}<bpmn:dataInputRefs>${escapeHtml(id)}</bpmn:dataInputRefs>`);
    }
    lines.push(`${level2}</bpmn:inputSet>`);
  }
  if (outputs.length) {
    lines.push(`${level2}<bpmn:outputSet id="${escapeHtml(node.id)}_outputSet">`);
    for (const id of outputs) {
      lines.push(`${level3}<bpmn:dataOutputRefs>${escapeHtml(id)}</bpmn:dataOutputRefs>`);
    }
    lines.push(`${level2}</bpmn:outputSet>`);
  }

  lines.push(`${outer}</bpmn:ioSpecification>`);
  return lines;
}

function serializeSequenceFlow(flow, lines, depth) {
  const ind = INDENT.repeat(depth);
  const attrs = [
    `id="${escapeHtml(flow.id)}"`,
    `sourceRef="${escapeHtml(flow.sourceRef)}"`,
    `targetRef="${escapeHtml(flow.targetRef)}"`,
  ];
  if (flow.name) attrs.splice(1, 0, `name="${escapeHtml(flow.name)}"`);

  if (!flow.condition) {
    lines.push(`${ind}<bpmn:sequenceFlow ${attrs.join(' ')} />`);
    return;
  }

  lines.push(`${ind}<bpmn:sequenceFlow ${attrs.join(' ')}>`);
  lines.push(`${ind}${INDENT}<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">` +
    escapeHtml(flow.condition) + '</bpmn:conditionExpression>');
  lines.push(`${ind}</bpmn:sequenceFlow>`);
}


function serializeDiagram(definitions, lines, depth) {
  const ind = INDENT.repeat(depth);
  const planeRef = definitions.collaboration
    ? definitions.collaboration.id
    : (definitions.processes[0] ? definitions.processes[0].id : '');

  lines.push(`${ind}<bpmndi:BPMNDiagram id="BPMNDiagram_1">`);
  lines.push(`${ind}${INDENT}<bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="${escapeHtml(planeRef)}">`);

  if (definitions.collaboration) {
    for (const p of definitions.collaboration.participants) {
      serializeParticipantShape(p, lines, depth + 2);
    }
    for (const ta of definitions.collaboration.textAnnotations) {
      serializeTextAnnotationShape(ta, lines, depth + 2);
    }
    for (const a of definitions.collaboration.associations) {
      if (a.waypoints && a.waypoints.length) {
        serializeEdge(a.id, a.waypoints, lines, depth + 2, false, null);
      }
    }
    for (const mf of definitions.collaboration.messageFlows) {
      serializeEdge(mf.id, mf.waypoints, lines, depth + 2, !!mf.name, mf.labelPos);
    }
  }

  for (const process of definitions.processes) {
    for (const lane of collectLaneShapes(process)) {
      serializeLaneShape(lane, lines, depth + 2);
    }
    serializeFlowNodesShapes(process.flowNodes, lines, depth + 2);
    serializeFlowNodesAssocs(process.flowNodes, lines, depth + 2);

    for (const ref of process.dataObjectRefs) {
      serializeArtifactShape(ref, lines, depth + 2);
    }
    for (const ref of process.dataStores) {
      serializeArtifactShape(ref, lines, depth + 2);
    }
    for (const group of process.groups || []) {
      serializeGroupShape(group, lines, depth + 2);
    }
    for (const assoc of process.associations || []) {
      if (assoc.waypoints && assoc.waypoints.length) {
        serializeEdge(assoc.id, assoc.waypoints, lines, depth + 2, false, null);
      }
    }

    for (const flow of process.sequenceFlows) {
      serializeEdge(flow.id, flow.waypoints, lines, depth + 2, !!flow.name, flow.labelPos);
    }
    serializeSubProcessEdges(process.flowNodes, lines, depth + 2);
  }

  lines.push(`${ind}${INDENT}</bpmndi:BPMNPlane>`);
  lines.push(`${ind}</bpmndi:BPMNDiagram>`);
}

function serializeFlowNodesShapes(nodes, lines, depth) {
  for (const node of nodes) {
    serializeNodeShape(node, lines, depth);
    if (node.children && node.children.length) {
      serializeFlowNodesShapes(node.children, lines, depth);
    }
  }
}

function serializeFlowNodesAssocs(nodes, lines, depth) {
  for (const node of nodes) {
    for (const a of node.dataOutputAssocs || []) {
      if (a.waypoints && a.waypoints.length) {
        serializeEdge(a.id, a.waypoints, lines, depth, false, null);
      }
    }
    for (const a of node.dataInputAssocs || []) {
      if (a.waypoints && a.waypoints.length) {
        serializeEdge(a.id, a.waypoints, lines, depth, false, null);
      }
    }
    if (node.children && node.children.length) {
      serializeFlowNodesAssocs(node.children, lines, depth);
    }
  }
}

function serializeSubProcessEdges(nodes, lines, depth) {
  for (const node of nodes) {
    if (node.children && node.children.length) {
      for (const flow of node.sequenceFlows || []) {
        serializeEdge(flow.id, flow.waypoints, lines, depth, !!flow.name, flow.labelPos);
      }
      serializeSubProcessEdges(node.children, lines, depth);
    }
  }
}

function serializeParticipantShape(p, lines, depth) {
  const ind = INDENT.repeat(depth);
  const b = p.bounds || { x: 0, y: 0, width: 600, height: 250 };
  const width  = b.width  !== undefined ? b.width  : 600;
  const height = b.height !== undefined ? b.height : 250;

  lines.push(`${ind}<bpmndi:BPMNShape id="${escapeHtml(p.id)}_di" bpmnElement="${escapeHtml(p.id)}" isHorizontal="true">`);
  lines.push(`${ind}${INDENT}<dc:Bounds x="${b.x}" y="${b.y}" width="${width}" height="${height}" />`);
  lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel />`);
  lines.push(`${ind}</bpmndi:BPMNShape>`);
}

function serializeLaneShape(lane, lines, depth) {
  if (!lane.bounds) return;
  const ind = INDENT.repeat(depth);
  const b = lane.bounds;
  const width  = b.width  !== undefined ? b.width  : 600;
  const height = b.height !== undefined ? b.height : 250;

  lines.push(`${ind}<bpmndi:BPMNShape id="${escapeHtml(lane.id)}_di" bpmnElement="${escapeHtml(lane.id)}" isHorizontal="true">`);
  lines.push(`${ind}${INDENT}<dc:Bounds x="${b.x}" y="${b.y}" width="${width}" height="${height}" />`);
  lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel />`);
  lines.push(`${ind}</bpmndi:BPMNShape>`);
}

function serializeNodeShape(node, lines, depth) {
  const ind = INDENT.repeat(depth);
  const size = sizeFor(node.tag, { collapsed: node.isExpanded === false });
  const b = node.bounds || { x: 0, y: 0 };
  const width  = b.width  !== undefined ? b.width  : size.width;
  const height = b.height !== undefined ? b.height : size.height;
  const isMarkerVisible = node.tag === 'exclusiveGateway';

  const attrs = [
    `id="${escapeHtml(node.id)}_di"`,
    `bpmnElement="${escapeHtml(node.id)}"`,
  ];
  if (isMarkerVisible) attrs.push(`isMarkerVisible="true"`);
  if (isSubProcessTag(node.tag)) attrs.push(`isExpanded="${node.isExpanded !== false}"`);

  lines.push(`${ind}<bpmndi:BPMNShape ${attrs.join(' ')}>`);
  lines.push(`${ind}${INDENT}<dc:Bounds x="${b.x}" y="${b.y}" width="${width}" height="${height}" />`);
  if (node.labelPos) {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel>`);
    lines.push(`${ind}${INDENT}${INDENT}${labelBounds(node.labelPos)}`);
    lines.push(`${ind}${INDENT}</bpmndi:BPMNLabel>`);
  } else {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel />`);
  }
  lines.push(`${ind}</bpmndi:BPMNShape>`);
}

function serializeTextAnnotationShape(ta, lines, depth) {
  if (!ta.bounds) return;
  const ind = INDENT.repeat(depth);
  const b = ta.bounds;
  const width  = b.width  !== undefined ? b.width  : 100;
  const height = b.height !== undefined ? b.height : 30;

  lines.push(`${ind}<bpmndi:BPMNShape id="${escapeHtml(ta.id)}_di" bpmnElement="${escapeHtml(ta.id)}">`);
  lines.push(`${ind}${INDENT}<dc:Bounds x="${b.x}" y="${b.y}" width="${width}" height="${height}" />`);
  lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel />`);
  lines.push(`${ind}</bpmndi:BPMNShape>`);
}

function serializeGroupShape(group, lines, depth) {
  if (!group.bounds) return;
  const ind = INDENT.repeat(depth);
  const b = group.bounds;

  lines.push(`${ind}<bpmndi:BPMNShape id="${escapeHtml(group.id)}_di" bpmnElement="${escapeHtml(group.id)}">`);
  lines.push(`${ind}${INDENT}<dc:Bounds x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" />`);
  if (group.labelPos) {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel>`);
    lines.push(`${ind}${INDENT}${INDENT}${labelBounds(group.labelPos)}`);
    lines.push(`${ind}${INDENT}</bpmndi:BPMNLabel>`);
  } else {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel />`);
  }
  lines.push(`${ind}</bpmndi:BPMNShape>`);
}

function serializeArtifactShape(ref, lines, depth) {
  if (!ref.bounds) return;
  const ind = INDENT.repeat(depth);
  const b = ref.bounds;
  const size = sizeFor(
    ref.dataObjectRef ? 'dataObjectReference' : 'dataStoreReference');
  const width  = b.width  !== undefined ? b.width  : size.width;
  const height = b.height !== undefined ? b.height : size.height;

  lines.push(`${ind}<bpmndi:BPMNShape id="${escapeHtml(ref.id)}_di" bpmnElement="${escapeHtml(ref.id)}">`);
  lines.push(`${ind}${INDENT}<dc:Bounds x="${b.x}" y="${b.y}" width="${width}" height="${height}" />`);
  if (ref.labelPos) {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel>`);
    lines.push(`${ind}${INDENT}${INDENT}${labelBounds(ref.labelPos)}`);
    lines.push(`${ind}${INDENT}</bpmndi:BPMNLabel>`);
  } else {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel />`);
  }
  lines.push(`${ind}</bpmndi:BPMNShape>`);
}

function serializeEdge(id, waypoints, lines, depth, withLabel, labelPos) {
  const ind = INDENT.repeat(depth);
  const wps = waypoints || [[0, 0], [0, 0]];

  lines.push(`${ind}<bpmndi:BPMNEdge id="${escapeHtml(id)}_di" bpmnElement="${escapeHtml(id)}">`);
  for (const [x, y] of wps) {
    lines.push(`${ind}${INDENT}<di:waypoint x="${x}" y="${y}" />`);
  }
  if (withLabel) {
    lines.push(`${ind}${INDENT}<bpmndi:BPMNLabel>`);
    lines.push(`${ind}${INDENT}${INDENT}${labelBounds(labelPos || { x: 0, y: 0 })}`);
    lines.push(`${ind}${INDENT}</bpmndi:BPMNLabel>`);
  }
  lines.push(`${ind}</bpmndi:BPMNEdge>`);
}