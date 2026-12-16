// Модуль автораскладки BPMN: порт bpmn-auto-layout@2.0.0-alpha.2 (MIT, bpmn-io).
//
// Включается директивой `! алгоритм-автораскладки bpmn-io-2` (при `! как БПМН`).
// В реестре `layout/index.js` помечен `pipeline: false`: модуль отдаёт геометрию
// схемы ЦЕЛИКОМ — узлы, потоки, дорожки, пулы, артефакты, ассоциации, message
// flow, группы и внешние подписи, — поэтому общий конвейер `layout/pipeline/`
// (артефакты, стек пулов, message flow, ассоциации) после него не запускается.
// Это и есть граница «алгоритм vs конвейер»: порт 2.0 рендерит схему по
// правилам оригинальной библиотеки (с намеренными отличиями D78: компактные
// зазоры, высота дорожки, `ComplexGateway`, область артефактов данных и
// событийный подпроцесс в дорожке), а не по конвенциям общего конвейера.
//
// Устройство:
//   * `upstream.js` — адаптированный исходник 2.0 (алгоритм один в один:
//     слоистая раскладка, visibility-маршрутизация, артефакты, message flow,
//     подписи, группы, пулы и дорожки);
//   * этот файл — адаптер BpmnModel → moddle-подобное дерево определений
//     (обёртки с `$instanceOf`, как у bpmn-moddle) → вызов `layoutDefinitions`
//     → раскладка готовых DI-элементов обратно в поля модели
//     (`bounds`, `labelPos`, `waypoints`).
//
// Элементы модели обёрнуты в лёгкие объекты: алгоритм 2.0 читает у них те же
// свойства, что у moddle-элементов (`$type`, `$parent`, `$instanceOf`,
// `flowElements`, `artifacts`, `laneSets`, `dataInputAssociations` и т. д.).

import { isSubProcessTag } from '../../../shared/bpmnModel/definitions.js';
import { layoutDefinitions } from './upstream.js';

// --- Типы BPMN: обёртки отвечают на `$instanceOf(type)` ---------------------

const TASK_BPMN_TYPES = {
  task: 'bpmn:Task', manualTask: 'bpmn:ManualTask', userTask: 'bpmn:UserTask',
  serviceTask: 'bpmn:ServiceTask', scriptTask: 'bpmn:ScriptTask',
  sendTask: 'bpmn:SendTask', receiveTask: 'bpmn:ReceiveTask',
  businessRuleTask: 'bpmn:BusinessRuleTask', callActivity: 'bpmn:CallActivity',
};
const GATEWAY_BPMN_TYPES = {
  exclusiveGateway: 'bpmn:ExclusiveGateway', parallelGateway: 'bpmn:ParallelGateway',
  inclusiveGateway: 'bpmn:InclusiveGateway', eventBasedGateway: 'bpmn:EventBasedGateway',
  complexGateway: 'bpmn:ComplexGateway',
};
const EVENT_BPMN_TYPES = {
  startEvent: 'bpmn:StartEvent', endEvent: 'bpmn:EndEvent',
  intermediateCatchEvent: 'bpmn:IntermediateCatchEvent',
  intermediateThrowEvent: 'bpmn:IntermediateThrowEvent',
  boundaryEvent: 'bpmn:BoundaryEvent',
};
const SUBPROCESS_BPMN_TYPES = {
  subProcess: 'bpmn:SubProcess', transaction: 'bpmn:Transaction',
  adHocSubProcess: 'bpmn:AdHocSubProcess',
};

const TYPE_SUPERS = new Map();
function registerType(type, ...supers) {
  TYPE_SUPERS.set(type, new Set([ type, ...supers ]));
}

const BASE = [ 'bpmn:BaseElement' ];
const FLOW_ELEMENT = [ 'bpmn:FlowElement', ...BASE ];
const FLOW_NODE = [ 'bpmn:FlowNode', ...FLOW_ELEMENT ];
const ACTIVITY = [ 'bpmn:Activity', ...FLOW_NODE ];
const EVENT = [ 'bpmn:Event', ...FLOW_NODE ];
const GATEWAY = [ 'bpmn:Gateway', ...FLOW_NODE ];

registerType('bpmn:BaseElement');
registerType('bpmn:FlowElement', ...BASE);
registerType('bpmn:FlowNode', ...FLOW_ELEMENT);
registerType('bpmn:Task', ...ACTIVITY);
for (const name of [ 'ManualTask', 'UserTask', 'ServiceTask', 'ScriptTask', 'SendTask',
  'ReceiveTask', 'BusinessRuleTask' ]) {
  registerType('bpmn:' + name, 'bpmn:Task', ...ACTIVITY);
}
registerType('bpmn:CallActivity', ...ACTIVITY);
registerType('bpmn:SubProcess', ...ACTIVITY);
registerType('bpmn:Transaction', 'bpmn:SubProcess', ...ACTIVITY);
registerType('bpmn:AdHocSubProcess', 'bpmn:SubProcess', ...ACTIVITY);
for (const name of [ 'ExclusiveGateway', 'ParallelGateway', 'InclusiveGateway',
  'EventBasedGateway', 'ComplexGateway' ]) {
  registerType('bpmn:' + name, ...GATEWAY);
}
for (const name of [ 'StartEvent', 'EndEvent', 'IntermediateCatchEvent',
  'IntermediateThrowEvent', 'BoundaryEvent' ]) {
  registerType('bpmn:' + name, ...EVENT);
}
registerType('bpmn:SequenceFlow', ...FLOW_ELEMENT);
registerType('bpmn:DataObject', ...FLOW_ELEMENT);
registerType('bpmn:DataObjectReference', ...FLOW_ELEMENT);
registerType('bpmn:DataStoreReference', ...FLOW_ELEMENT);
registerType('bpmn:TextAnnotation', ...BASE);
registerType('bpmn:Group', ...BASE);
registerType('bpmn:Association', ...BASE);
registerType('bpmn:MessageFlow', ...BASE);
registerType('bpmn:DataAssociation', ...BASE);
registerType('bpmn:DataInputAssociation', 'bpmn:DataAssociation', ...BASE);
registerType('bpmn:DataOutputAssociation', 'bpmn:DataAssociation', ...BASE);
registerType('bpmn:Lane', ...BASE);
registerType('bpmn:LaneSet', ...BASE);
registerType('bpmn:Participant', ...BASE);
registerType('bpmn:Process', ...BASE);
registerType('bpmn:Collaboration', ...BASE);
registerType('bpmn:Definitions', ...BASE);
for (const name of [ 'Timer', 'Message', 'Signal', 'Error', 'Escalation', 'Conditional',
  'Compensate', 'Cancel', 'Terminate', 'Link', 'Multiple' ]) {
  registerType('bpmn:' + name + 'EventDefinition', ...BASE);
}

function capitalize(text) {
  const value = String(text || '');
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function isType(type, superType) {
  if (!type) return false;
  if (type === superType) return true;
  const supers = TYPE_SUPERS.get(type);
  return supers ? supers.has(superType) : false;
}

function bpmnTypeOf(tag) {
  return TASK_BPMN_TYPES[tag] || GATEWAY_BPMN_TYPES[tag] ||
    EVENT_BPMN_TYPES[tag] || SUBPROCESS_BPMN_TYPES[tag] || 'bpmn:Task';
}

function is(element, type) {
  return !!element && typeof element.$instanceOf === 'function' && element.$instanceOf(type);
}

// --- Обёртки элементов модели (moddle-подобный слой) -------------------------

class ModelWrapper {
  constructor(entity, type, parent) {
    this.modelEntity = entity;
    this.$type = type;
    this.$parent = parent || null;
    this.$attrs = {};
  }

  $instanceOf(type) {
    return isType(this.$type, type);
  }
}

class NodeWrapper extends ModelWrapper {
  constructor(node, parent) {
    super(node, bpmnTypeOf(node.tag), parent);
    this.kind = 'node';
    this.id = node.id;
    this.name = node.name || '';
    this.incoming = [];
    this.outgoing = [];
    this.attachedToRef = null;
    this.default = null;
    this.eventDefinitions = (node.eventDefinitions || []).map(item => {
      const definition = {
        $type: 'bpmn:' + capitalize(item.definition),
        name: item.name || '',
      };
      definition.$instanceOf = (type) => type === definition.$type;
      return definition;
    });
    this.triggeredByEvent = node.triggeredByEvent === true;
    this.isExpanded = node.isExpanded !== false;
    this.dataInputAssociations = [];
    this.dataOutputAssociations = [];
    if (isSubProcessTag(node.tag)) {
      this.flowElements = [];
      this.artifacts = [];
      this.laneSets = [];
    }
  }
}

class LaneWrapper extends ModelWrapper {
  constructor(lane, parent) {
    super(lane, 'bpmn:Lane', parent);
    this.kind = 'lane';
    this.id = lane.id;
    this.name = lane.name || '';
    this.flowNodeRef = [];
    this.childLaneSet = null;
  }
}

function containerNodes(container) {
  if (Array.isArray(container.flowNodes)) return container.flowNodes;
  if (Array.isArray(container.children)) return container.children;
  return [];
}

function containerFlows(container) {
  return Array.isArray(container.sequenceFlows) ? container.sequenceFlows : [];
}

/**
 * Собрать moddle-подобное дерево определений из BpmnModel.
 *
 * Порядок элементов в `flowElements`/`artifacts` повторяет порядок XML
 * (`serializeBpmn.js`): от него зависит документный порядок 2.0 (обратные
 * рёбра, выбор ствола, порядок обхода артефактов).
 */
function wrapModel(model) {
  const definitions = new ModelWrapper(model, 'bpmn:Definitions', null);
  definitions.id = model.id || 'Definitions_1';
  definitions.rootElements = [];
  definitions.categories = [];
  definitions.diagrams = [];

  const nodeWrappers = new Map();
  const wrapperById = new Map();
  const artifactRefWrappers = new Map();
  const processWrappers = new Map();

  const makeSequenceFlow = (flow, scopeWrapper) => {
    const source = wrapperById.get(flow.sourceRef);
    const target = wrapperById.get(flow.targetRef);
    if (!source || !target) return null;
    const edge = new ModelWrapper(flow, 'bpmn:SequenceFlow', scopeWrapper);
    edge.kind = 'sequenceFlow';
    edge.id = flow.id;
    edge.name = flow.name || '';
    edge.sourceRef = source;
    edge.targetRef = target;
    source.outgoing.push(edge);
    target.incoming.push(edge);
    return edge;
  };

  const processNodes = new Map();

  // Ближайшая общая область-контейнер для нескольких владельцев артефакта:
  // цепочка `$parent` идёт от самого глубокого узла к определениям.
  const scopeChain = wrapper => {
    const chain = [];
    for (let current = wrapper; current; current = current.$parent) {
      chain.push(current);
    }
    return chain;
  };
  const commonScope = wrappers => {
    if (!wrappers.length) return null;
    let chain = scopeChain(wrappers[0]);
    for (let index = 1; index < wrappers.length; index++) {
      const allowed = new Set(scopeChain(wrappers[index]));
      chain = chain.filter(item => allowed.has(item));
    }
    return chain[0] || null;
  };

  const makeNode = (node, parentWrapper) => {
    const wrapper = new NodeWrapper(node, parentWrapper);
    nodeWrappers.set(node, wrapper);
    if (node.id) wrapperById.set(node.id, wrapper);
    let nodes = processNodes.get(currentProcess);
    if (!nodes) {
      nodes = [];
      processNodes.set(currentProcess, nodes);
    }
    nodes.push(node);

    if (isSubProcessTag(node.tag)) {
      for (const child of containerNodes(node)) {
        wrapper.flowElements.push(makeNode(child, wrapper));
      }
      for (const flow of containerFlows(node)) {
        const edge = makeSequenceFlow(flow, wrapper);
        if (edge) {
          wrapper.flowElements.push(edge);
          wrapperById.set(edge.id, edge);
        }
      }
    }
    return wrapper;
  };

  let currentProcess = null;

  const wrapLane = (lane, parent) => {
    const wrapper = new LaneWrapper(lane, parent);
    for (const id of lane.flowNodeRefs || []) {
      const node = wrapperById.get(id);
      if (node) wrapper.flowNodeRef.push(node);
    }
    if (lane.children && lane.children.length) {
      const laneSet = {
        $type: 'bpmn:LaneSet',
        id: (lane.id || 'Lane') + '_childLaneSet',
        lanes: [],
        $parent: wrapper,
        $instanceOf(type) { return type === 'bpmn:LaneSet'; },
      };
      wrapper.childLaneSet = laneSet;
      for (const child of lane.children) laneSet.lanes.push(wrapLane(child, laneSet));
    }
    return wrapper;
  };

  for (const process of model.processes) {
    currentProcess = process;
    const processWrapper = new ModelWrapper(process, 'bpmn:Process', definitions);
    processWrapper.kind = 'process';
    processWrapper.id = process.id;
    processWrapper.name = process.name || '';
    processWrapper.flowElements = [];
    processWrapper.artifacts = [];
    processWrapper.laneSets = [];
    processWrappers.set(process, processWrapper);
    definitions.rootElements.push(processWrapper);

    for (const node of containerNodes(process)) {
      processWrapper.flowElements.push(makeNode(node, processWrapper));
    }

    // Артефакты-данные: объект живёт в той области, где его используют
    // (задача во вложенном подпроцессе → артефакт этого подпроцесса). Если
    // оставить ссылку на уровне процесса, 2.0 не свяжет её с задачей внутри
    // подпроцесса и повесит «в воздухе» углом пула.
    const dataArtifactEntries = [];
    for (const ref of process.dataObjectRefs || []) {
      const wrapper = new ModelWrapper(ref, 'bpmn:DataObjectReference', processWrapper);
      wrapper.kind = 'dataObjectRef';
      wrapper.id = ref.id;
      wrapper.name = ref.name || '';
      wrapper.dataObjectRef = null;
      wrapperById.set(wrapper.id, wrapper);
      artifactRefWrappers.set(wrapper.id, wrapper);
      dataArtifactEntries.push({ id: wrapper.id, wrapper });
    }
    const dataObjectWrappers = new Map();
    for (const obj of process.dataObjects || []) {
      const wrapper = new ModelWrapper(obj, 'bpmn:DataObject', processWrapper);
      wrapper.kind = 'dataObject';
      wrapper.id = obj.id;
      wrapper.name = obj.name || '';
      processWrapper.flowElements.push(wrapper);
      wrapperById.set(wrapper.id, wrapper);
      dataObjectWrappers.set(wrapper.id, wrapper);
    }
    for (const wrapper of artifactRefWrappers.values()) {
      if (wrapper.$type !== 'bpmn:DataObjectReference') continue;
      const ref = wrapper.modelEntity.dataObjectRef;
      if (ref) wrapper.dataObjectRef = dataObjectWrappers.get(ref) || null;
    }
    for (const ref of process.dataStores || []) {
      const wrapper = new ModelWrapper(ref, 'bpmn:DataStoreReference', processWrapper);
      wrapper.kind = 'dataStoreRef';
      wrapper.id = ref.id;
      wrapper.name = ref.name || '';
      wrapperById.set(wrapper.id, wrapper);
      artifactRefWrappers.set(wrapper.id, wrapper);
      dataArtifactEntries.push({ id: wrapper.id, wrapper });
    }

    const dataArtifactScopes = new Map();
    for (const node of processNodes.get(process) || []) {
      const nodeWrapper = nodeWrappers.get(node);
      if (!nodeWrapper) continue;
      const refIds = new Set();
      for (const assoc of node.dataInputAssocs || []) {
        if (assoc.sourceRef) refIds.add(assoc.sourceRef);
      }
      for (const assoc of node.dataOutputAssocs || []) {
        if (assoc.targetRef) refIds.add(assoc.targetRef);
      }
      for (const refId of refIds) {
        if (!dataArtifactScopes.has(refId)) dataArtifactScopes.set(refId, []);
        dataArtifactScopes.get(refId).push(nodeWrapper.$parent);
      }
    }
    for (const { id, wrapper } of dataArtifactEntries) {
      const scope = commonScope(dataArtifactScopes.get(id) || []) || processWrapper;
      wrapper.$parent = scope;
      if (!Array.isArray(scope.artifacts)) scope.artifacts = [];
      scope.artifacts.push(wrapper);
    }

    for (const flow of process.sequenceFlows || []) {
      const edge = makeSequenceFlow(flow, processWrapper);
      if (edge) {
        processWrapper.flowElements.push(edge);
        wrapperById.set(edge.id, edge);
      }
    }

    const laneRoots = process.laneRoots && process.laneRoots.length
      ? process.laneRoots
      : (process.lanes || []);
    if (laneRoots.length) {
      const laneSet = {
        $type: 'bpmn:LaneSet',
        id: process.laneSetId || ('LaneSet_' + process.id),
        lanes: [],
        $parent: processWrapper,
        $instanceOf(type) { return type === 'bpmn:LaneSet'; },
      };
      for (const lane of laneRoots) laneSet.lanes.push(wrapLane(lane, laneSet));
      processWrapper.laneSets.push(laneSet);
    }

    // Ассоциации данных (DataInput/DataOutput) — дети задач, а не процесса.
    for (const node of processNodes.get(process) || []) {
      const nodeWrapper = nodeWrappers.get(node);
      for (const assoc of node.dataInputAssocs || []) {
        const source = artifactRefWrappers.get(assoc.sourceRef);
        if (!source) continue;
        const wrapper = new ModelWrapper(assoc, 'bpmn:DataInputAssociation', nodeWrapper);
        wrapper.kind = 'dataInputAssoc';
        wrapper.id = assoc.id;
        wrapper.name = assoc.name || '';
        wrapper.sourceRef = [ source ];
        wrapper.targetRef = null;
        nodeWrapper.dataInputAssociations.push(wrapper);
      }
      for (const assoc of node.dataOutputAssocs || []) {
        const target = artifactRefWrappers.get(assoc.targetRef);
        if (!target) continue;
        const wrapper = new ModelWrapper(assoc, 'bpmn:DataOutputAssociation', nodeWrapper);
        wrapper.kind = 'dataOutputAssoc';
        wrapper.id = assoc.id;
        wrapper.name = assoc.name || '';
        wrapper.sourceRef = null;
        wrapper.targetRef = target;
        nodeWrapper.dataOutputAssociations.push(wrapper);
      }
    }

    // Группы и ассоциации процесса — артефакты (`process.artifacts`).
    for (const group of process.groups || []) {
      const wrapper = new ModelWrapper(group, 'bpmn:Group', processWrapper);
      wrapper.kind = 'group';
      wrapper.id = group.id;
      wrapper.name = group.name || '';
      const categoryValue = {
        id: group.categoryValueId,
        value: group.name || '',
        $type: 'bpmn:CategoryValue',
        $instanceOf(type) { return type === 'bpmn:CategoryValue'; },
      };
      wrapper.categoryValueRef = categoryValue;
      // Членство в группе: владелец ссылается на значение категории, как в
      // корректном BPMN XML (по этим ссылкам 2.0 и находит состав группы).
      // D81: владельцев может быть несколько — ссылку получает каждый.
      const ownerIds = group.owners && group.owners.length
        ? group.owners
        : (group.ownerId ? [group.ownerId] : []);
      for (const ownerId of ownerIds) {
        const owner = wrapperById.get(ownerId);
        if (!owner) continue;
        if (!Array.isArray(owner.categoryValueRef)) owner.categoryValueRef = [];
        if (!owner.categoryValueRef.includes(categoryValue)) {
          owner.categoryValueRef.push(categoryValue);
        }
      }
      processWrapper.artifacts.push(wrapper);
    }
    for (const assoc of process.associations || []) {
      const source = wrapperById.get(assoc.sourceRef);
      const target = wrapperById.get(assoc.targetRef);
      if (!source || !target) continue;
      const wrapper = new ModelWrapper(assoc, 'bpmn:Association', processWrapper);
      wrapper.kind = 'association';
      wrapper.id = assoc.id;
      wrapper.name = '';
      wrapper.sourceRef = source;
      wrapper.targetRef = target;
      wrapper.associationDirection = assoc.direction || 'None';
      processWrapper.artifacts.push(wrapper);
    }
  }
  currentProcess = null;

  // Ссылки на владельца и поток по умолчанию — после сборки всех узлов.
  for (const [ node, wrapper ] of nodeWrappers) {
    if (node.attachedToRef) {
      wrapper.attachedToRef = wrapperById.get(node.attachedToRef) || null;
    }
    if (node.defaultFlowId) {
      wrapper.default = wrapper.outgoing.find(edge => edge.id === node.defaultFlowId) || null;
    }
  }

  // --- Collaboration: участники, комментарии, ассоциации, message flow -----
  let collabWrapper = null;
  if (model.collaboration) {
    const collab = model.collaboration;
    collabWrapper = new ModelWrapper(collab, 'bpmn:Collaboration', definitions);
    collabWrapper.kind = 'collaboration';
    collabWrapper.id = collab.id;
    collabWrapper.flowElements = [];
    collabWrapper.artifacts = [];
    collabWrapper.participants = [];
    collabWrapper.messageFlows = [];
    definitions.rootElements.unshift(collabWrapper);

    const processById = new Map(
      [ ...processWrappers.entries() ].map(([ process, wrapper ]) => [ process.id, wrapper ]));

    for (const participant of collab.participants || []) {
      const wrapper = new ModelWrapper(participant, 'bpmn:Participant', collabWrapper);
      wrapper.kind = 'participant';
      wrapper.id = participant.id;
      wrapper.processRef = participant.processRef
        ? (processById.get(participant.processRef) || null)
        : null;
      wrapper.name = participant.name ||
        (wrapper.processRef && wrapper.processRef.name) || '';
      collabWrapper.participants.push(wrapper);
      wrapperById.set(wrapper.id, wrapper);
    }

    const annotationWrappers = [];
    for (const annotation of collab.textAnnotations || []) {
      const wrapper = new ModelWrapper(annotation, 'bpmn:TextAnnotation', collabWrapper);
      wrapper.kind = 'textAnnotation';
      wrapper.id = annotation.id;
      wrapper.name = '';
      wrapper.text = annotation.text || '';
      annotationWrappers.push(wrapper);
      wrapperById.set(wrapper.id, wrapper);
      collabWrapper.artifacts.push(wrapper);
    }

    for (const assoc of collab.associations || []) {
      const source = wrapperById.get(assoc.sourceRef);
      const target = wrapperById.get(assoc.targetRef);
      if (!source || !target) continue;
      const wrapper = new ModelWrapper(assoc, 'bpmn:Association', collabWrapper);
      wrapper.kind = 'association';
      wrapper.id = assoc.id;
      wrapper.name = '';
      wrapper.sourceRef = source;
      wrapper.targetRef = target;
      wrapper.associationDirection = assoc.direction || 'None';
      collabWrapper.artifacts.push(wrapper);
    }

    for (const messageFlow of collab.messageFlows || []) {
      const source = wrapperById.get(messageFlow.sourceRef);
      const target = wrapperById.get(messageFlow.targetRef);
      if (!source || !target) continue;
      const wrapper = new ModelWrapper(messageFlow, 'bpmn:MessageFlow', collabWrapper);
      wrapper.kind = 'messageFlow';
      wrapper.id = messageFlow.id;
      wrapper.name = messageFlow.name || '';
      wrapper.sourceRef = source;
      wrapper.targetRef = target;
      collabWrapper.messageFlows.push(wrapper);
    }
  }

  // Синтетические исходные DI: 2.0 разворачивает подпроцесс только если в
  // исходном DI у него `isExpanded="true"`, иначе выносит детей в отдельный
  // BPMNPlane. Наш сериализатор всегда пишет один план и `isExpanded` по
  // модели, поэтому отдаём исходному алгоритму развёрнутость из модели.
  const root = collabWrapper || definitions.rootElements.find(item => item.$type === 'bpmn:Process');
  if (root) {
    const planeElement = [];
    for (const wrapper of nodeWrappers.values()) {
      if (!is(wrapper, 'bpmn:SubProcess') || !wrapper.isExpanded) continue;
      planeElement.push({
        $type: 'bpmndi:BPMNShape',
        bpmnElement: wrapper,
        isExpanded: true,
        $instanceOf(type) { return type === 'bpmndi:BPMNShape'; },
      });
    }
    definitions.diagrams = [ {
      $type: 'bpmndi:BPMNDiagram',
      id: 'BPMNDiagram_1',
      plane: {
        $type: 'bpmndi:BPMNPlane',
        bpmnElement: root,
        planeElement,
      },
    } ];
  }

  return definitions;
}

// --- Перенос геометрии DI обратно в BpmnModel --------------------------------

function copyRect(rect) {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function applyPlaneGeometry(definitions) {
  for (const diagram of definitions.diagrams || []) {
    for (const di of diagram.plane?.planeElement || []) {
      if (di.$instanceOf('bpmndi:BPMNShape')) applyShape(di);
      else if (di.$instanceOf('bpmndi:BPMNEdge')) applyEdge(di);
    }
  }
}

function applyShape(di) {
  const wrapper = di.bpmnElement;
  const entity = wrapper && wrapper.modelEntity;
  if (!entity || !di.bounds) return;
  const label = di.label && di.label.bounds ? copyRect(di.label.bounds) : null;

  switch (wrapper.kind) {
    case 'node':
      entity.bounds = copyRect(di.bounds);
      entity.labelPos = label;
      break;
    case 'lane':
    case 'participant':
      entity.bounds = copyRect(di.bounds);
      break;
    case 'dataObjectRef':
    case 'dataStoreRef':
    case 'group':
      entity.bounds = copyRect(di.bounds);
      entity.labelPos = label;
      break;
    case 'textAnnotation':
      entity.bounds = copyRect(di.bounds);
      break;
    default:
      break;
  }
}

function applyEdge(di) {
  const wrapper = di.bpmnElement;
  const entity = wrapper && wrapper.modelEntity;
  if (!entity) return;
  const points = (di.waypoint || []).map(point => [ point.x, point.y ]);
  const label = di.label && di.label.bounds ? copyRect(di.label.bounds) : null;

  switch (wrapper.kind) {
    case 'sequenceFlow':
    case 'messageFlow':
      entity.waypoints = points;
      entity.labelPos = label;
      break;
    case 'association':
    case 'dataInputAssoc':
    case 'dataOutputAssoc':
      entity.waypoints = points;
      break;
    default:
      break;
  }
}

export class BpmnIo2LayoutGenerator {
  constructor(model, options = {}) {
    this.model = model;
    this.processes = (options && options.processes) || model.processes;
  }

  generate() {
    const definitions = wrapModel(this.model);
    layoutDefinitions(definitions);
    applyPlaneGeometry(definitions);
  }
}


