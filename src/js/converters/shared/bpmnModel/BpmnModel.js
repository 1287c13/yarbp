export class BpmnDefinitions {
  constructor() {
    this.id            = null;
    this.collaboration = null;
    this.processes     = [];
    this.categories    = [];   // B-7: <bpmn:category> для групп
    this.rootElements  = [];   // message / error / signal / escalation
  }
}

// Объявленный элемент уровня definitions, на который ссылается событие:
// `<bpmn:message id="Message_1" name="Заказ принят" />`.
export class BpmnRootElement {
  constructor({ id, tag, name }) {
    this.id   = id;
    this.tag  = tag;
    this.name = name || null;
  }
}

export class BpmnCategory {
  constructor(id) {
    this.id     = id;
    this.values = [];   // { id, value }
  }
}

export class BpmnCollaboration {
  constructor() {
    this.id              = null;
    this.participants    = [];
    this.messageFlows    = [];
    this.textAnnotations = [];
    this.associations    = [];
  }
}

export class BpmnMessageFlow {
  constructor({ id, sourceRef, targetRef, name }) {
    this.id        = id;
    this.sourceRef = sourceRef;
    this.targetRef = targetRef;
    this.name      = name || null;
    this.position  = null;   // строка исходника — для предупреждений
    this.waypoints = null;
    this.labelPos  = null;   // ← ИЗМЕНЕНО
  }
}

export class BpmnTextAnnotation {
  constructor({ id, text }) {
    this.id     = id;
    this.text   = text || null;
    this.bounds = null;

    // `.положение` (t/r/b/l) и `.внутри-дорожки`: где стоит артефакт
    // относительно владельца и входит ли он в полосу (см. buildModel).
    this.side      = 't';
    this.insideLane = true;
  }
}

export class BpmnAssociation {
  constructor({ id, sourceRef, targetRef, direction }) {
    this.id         = id;
    this.sourceRef  = sourceRef;
    this.targetRef  = targetRef;
    this.direction  = direction || 'None';   // None | One
    this.position   = null;                  // строка исходника — для предупреждений
    this.waypoints  = null;
    this.labelPos   = null;   // ← ИЗМЕНЕНО
  }
}

export class BpmnParticipant {
  constructor(id, name, processRef) {
    this.id         = id;
    this.name       = name || null;
    this.processRef = processRef;
    this.bounds     = null;
  }
}

export class BpmnProcess {
  constructor() {
    this.id             = null;
    this.name           = null;
    this.isExecutable   = true;      // схема ЯРБП — всегда исполняемый процесс
    this.poolName       = null;      // B-7: имя пула-участника (по умолчанию = имя процесса)
    this.laneSetId      = null;
    this.lanes          = [];        // листья: в них лежат flowNodeRefs и полосы раскладки
    this.laneRoots      = [];        // верхний уровень дерева `..дорожки`
    this.flowNodes      = [];
    this.sequenceFlows  = [];
    this.dataObjects    = [];
    this.dataObjectRefs = [];
    this.dataStores     = [];
    this.groups         = [];        // B-7: <bpmn:group> задачи
    this.associations   = [];        // B-16: <bpmn:association> внутри процесса
    this.bounds         = null;
  }
}

export class BpmnGroup {
  constructor({ id, name, categoryValueId, ownerId, owners }) {
    this.id              = id;
    this.name            = name || null;
    this.categoryValueId = categoryValueId;
    // D81: одна группа на имя — у неё может быть НЕСКОЛЬКО владельцев
    // (все задачи с этим `.группа`); `ownerId` — первый из них.
    this.owners          = Array.isArray(owners) && owners.length
      ? owners.slice()
      : (ownerId ? [ownerId] : []);
    this.ownerId         = ownerId || this.owners[0] || null;
    this.bounds          = null;
    this.labelPos        = null;   // внешняя подпись (порт bpmn-io-2)
  }
}

export class BpmnLane {
  constructor(id, name) {
    this.id           = id;
    this.name         = name || null;
    this.flowNodeRefs = [];
    this.children     = [];   // вложенные дорожки (`childLaneSet`)
    this.bounds       = null;
  }

  isLeaf() {
    return !this.children.length;
  }
}

export class BpmnFlowNode {
  constructor({ id, tag, name }) {
    this.id   = id;
    this.tag  = tag;
    this.name = name || null;

    this.incoming = [];
    this.outgoing = [];

    this.attachedToRef       = null;
    this.cancelActivity      = null;   // boundary: false → cancelActivity="false"
    // Одно событие может нести несколько определений (multiple): у каждого —
    // свой тег и тело. Порядок — порядок `.тип` в разметке.
    this.eventDefinitions    = [];     // [{ definition, body }]
    this.parallelMultiple    = false;  // multiple: все триггеры (`.срабатывание все`)
    this.calledElement       = null;   // callActivity: id вызываемого процесса
    this.defaultFlowId       = null;   // шлюз: id потока по умолчанию
    this.loopCharacteristics = null;
    this.isForCompensation   = false;  // активность-компенсатор
    this.triggeredByEvent    = false;  // событийный подпроцесс
    this.isInterrupting      = null;   // старт событийного подпроцесса: false
    this.eventGatewayType    = null;   // 'Parallel' у событийного шлюза
    this.method              = null;   // транзакция: ##Compensate/##Image/##Store
    this.ordering            = null;   // ad-hoc: Parallel/Sequential
    this.children            = [];
    this.sequenceFlows       = [];
    this.dataInputAssocs     = [];
    this.dataOutputAssocs    = [];
    this.isExpanded          = null;
    this.laneId              = null;

    this.bounds              = null;
    this.joinBounds          = null;
    this.labelPos            = null;
  }
}

export class BpmnSequenceFlow {
  constructor({ id, sourceRef, targetRef, name }) {
    this.id        = id;
    this.sourceRef = sourceRef;
    this.targetRef = targetRef;
    this.name      = name || null;
    this.condition = null;   // <bpmn:conditionExpression> у ветки
    this.waypoints = null;
    this.labelPos  = null;
  }
}

export class BpmnDataOutputAssociation {
  constructor({ id, targetRef, name }) {
    this.id         = id;
    this.targetRef  = targetRef;
    this.name       = name || null;
    this.waypoints  = null;
  }
}

// Чтение данных задачей: источник — `dataObjectReference`, приёмник — задача.
export class BpmnDataInputAssociation {
  constructor({ id, sourceRef, name }) {
    this.id         = id;
    this.sourceRef  = sourceRef;
    this.name       = name || null;
    this.waypoints  = null;
  }
}

export class BpmnDataObjectReference {
  constructor({ id, name, dataObjectRef }) {
    this.id            = id;
    this.name          = name || null;
    this.dataObjectRef = dataObjectRef;
    this.bounds        = null;
    this.labelPos      = null;

    // `.положение` (t/r/b/l) и `.внутри-дорожки` (см. buildModel).
    this.side       = 't';
    this.insideLane = true;
  }
}

export class BpmnDataStoreReference {
  constructor({ id, name }) {
    this.id     = id;
    this.name   = name || null;
    this.bounds = null;
    this.labelPos = null;

    // По умолчанию база данных — под пулом (снаружи полосы).
    this.side       = 'b';
    this.insideLane = false;
  }
}