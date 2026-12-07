import { nodeTypes } from '../../../core/YarbpParser.js';
import {
  BpmnDefinitions, BpmnCollaboration, BpmnParticipant,
  BpmnProcess, BpmnLane, BpmnFlowNode, BpmnSequenceFlow,
  BpmnMessageFlow, BpmnTextAnnotation, BpmnAssociation,
  BpmnCategory, BpmnGroup,
  BpmnDataInputAssociation, BpmnDataOutputAssociation,
  BpmnDataObjectReference, BpmnDataStoreReference, BpmnRootElement,
} from './BpmnModel.js';
import {
  IdGenerator, extractExplicitId, childValue, readBounds, readJoinBounds,
  nodeName, nodeText,
} from './utils.js';
import {
  TASK_TAG_MAP, DEFAULT_TASK_TAG,
  GATEWAY_TAG_MAP, DEFAULT_GATEWAY_TAG,
  EVENT_DEFINITION_MAP, CATCH_EVENT_DEFINITIONS, EVENT_DIRECTION,
  EVENT_DETAIL_KEYS, EVENT_REF_KEYS,
  LOCATION, LOOP, ARTIFACT_OFFSETS,
  ARTIFACT_SIDE_MAP, ARTIFACT_DEFAULT_SIDE, ARTIFACT_DEFAULT_INSIDE,
  KNOWN_NODE_KEYS,
  isFlowNode, isArtifact,
} from './definitions.js';

function lineAt(source, offset) {
  if (!source || !Number.isFinite(offset)) return 0;

  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let index = 0; index < limit; index++) {
    if (source[index] === '\n') line++;
  }
  return line;
}

function warn(ctx, node, message) {
  const start = node && node.position ? node.position.start : undefined;
  ctx.warnings.push({ line: lineAt(ctx.source, start), message });
}

// Значение-флаг из разметки.
function isFlagOn(value) {
  return value === true || value === 'да' || value === 'yes';
}

function isFlagOff(value) {
  return value === false || value === 'нет' || value === 'no';
}

/**
 * Размещение артефакта: `.положение` и `.внутри-дорожки`.
 *
 * Значения по умолчанию повторяют прежнюю картинку: данные и комментарии — над
 * владельцем внутри полосы, база данных — под пулом. Неизвестное значение не
 * молчит: предупреждение с подсказкой, какие варианты допустимы.
 */
function artifactPlacement(node, entityKey, ctx) {
  const key = String(entityKey || '');

  let side = ARTIFACT_DEFAULT_SIDE[key] || 't';
  const rawSide = childValue(node, 'положение');
  if (rawSide !== undefined && rawSide !== null && String(rawSide).trim() !== '') {
    const text = String(rawSide).trim().toLowerCase();
    if (ARTIFACT_SIDE_MAP[text]) {
      side = ARTIFACT_SIDE_MAP[text];
    } else {
      warn(ctx, node, 'неизвестное .положение «' + rawSide + '»: допустимо ' +
        'верх, право, низ, лево');
    }
  }

  let insideLane = ARTIFACT_DEFAULT_INSIDE[key] !== false;
  const rawInside = childValue(node, 'внутри-дорожки');
  if (rawInside !== undefined && rawInside !== null && String(rawInside).trim() !== '') {
    if (isFlagOn(rawInside)) insideLane = true;
    else if (isFlagOff(rawInside)) insideLane = false;
    else {
      warn(ctx, node, 'неизвестное .внутри-дорожки «' + rawInside + '»: ' +
        'допустимо да или нет');
    }
  }

  return { side, insideLane };
}

export function buildModel(ast, options = {}) {
  const ctx = {
    idGen:       new IdGenerator(),
    nodesById:   new Map(),
    nodesByName: new Map(),
    source:      options.source || '',
    warnings:    [],
    rootElements:       [],   // message / error / signal / escalation
    rootElementsByName: new Map(),
  };

  const definitions = new BpmnDefinitions();
  definitions.id    = ctx.idGen.next('Definitions');

  const topMeans = (ast.children || []).filter(n => n.nodeType === nodeTypes.MEANING);
  const processNodes = topMeans.filter(n => n.key === 'процесс');

  for (const pNode of processNodes) {
    const proc = buildProcess(pNode, ctx);
    pruneEmptyLanes(proc, ctx);
    definitions.processes.push(proc);
  }

  definitions.rootElements = ctx.rootElements;

  const allTextAnnotations = [];
  const allAssociations    = [];
  const allMessageFlows    = [];

  for (const proc of definitions.processes) {
    if (proc._category) {
      definitions.categories.push(proc._category);
      delete proc._category;
    }
    if (proc._pendingArtifacts) {
      allTextAnnotations.push(...proc._pendingArtifacts.textAnnotations);
      allAssociations.push(...proc._pendingArtifacts.associations);
      allMessageFlows.push(...proc._pendingArtifacts.messageFlows);
      delete proc._pendingArtifacts;
    }
  }

  // Пул (participant) нужен всегда: рамка процесса — часть схемы, а не
  // следствие того, что в процессе завели дорожки или артефакты. Раньше
  // collaboration появлялся только при 2+ процессах или артефактах, и схема
  // без дорожек рисовалась «голыми» фигурами без рамки.
  const needsCollab = definitions.processes.length > 0;

  if (needsCollab) {
    const collab = new BpmnCollaboration();
    collab.id = ctx.idGen.next('Collaboration');
    for (const proc of definitions.processes) {
      const participant = new BpmnParticipant(
        ctx.idGen.next('Participant'), proc.poolName || proc.name, proc.id);
      collab.participants.push(participant);
    }
    collab.textAnnotations = allTextAnnotations;
    collab.associations    = allAssociations;
    collab.messageFlows    = allMessageFlows;
    definitions.collaboration = collab;
  }

  validateModel(definitions, ctx);
  definitions.warnings = ctx.warnings;

  return definitions;
}

// Дорожка без участников — след роли, объявленной только внутри подпроцесса:
// её узлы лежат в рамке подпроцесса, а не в полосе пула. Пустая полоса на
// картинке — мусор (тонкая лента в 9 px), поэтому выкидываем её и объясняем:
// чтобы полоса была, роль надо объявить и на внешнем уровне.
function pruneEmptyLanes(process, ctx) {
  if (!process.lanes.length) return;

  const kept = [];
  for (const lane of process.lanes) {
    if (lane.flowNodeRefs.length) {
      kept.push(lane);
      continue;
    }
    warn(ctx, process,
      'дорожка «' + (lane.name || lane.id) + '» не рисуется: роль объявлена ' +
      'только внутри подпроцесса — на внешнем уровне её нужно указать заново');
  }

  process.lanes = kept;
  if (!kept.length) process.laneSetId = null;
}

// Проверки «а схема получилась осмысленной» (B-1).
function validateModel(definitions, ctx) {
  for (const process of definitions.processes) {
    const starts = process.flowNodes.filter(node => node.tag === 'startEvent');
    if (!starts.length) {
      warn(ctx, process,
        'в процессе «' + (process.name || process.id) + '» нет стартового события');
    }

    checkIncoming(process.flowNodes, ctx);
  }

  if (definitions.collaboration) {
    // Кто в каком процессе: нужно, чтобы понять, соединяет ли message flow разные пулы (только так он валиден по BPMN).
    const ownerByNodeId = new Map();
    const collectOwners = (nodes, process) => {
      for (const node of nodes || []) {
        ownerByNodeId.set(node.id, process);
        if (node.children && node.children.length) collectOwners(node.children, process);
      }
    };
    for (const process of definitions.processes) collectOwners(process.flowNodes, process);

    for (const flow of definitions.collaboration.messageFlows) {
      const where = { position: flow.position };
      const known = ctx.nodesById.has(flow.sourceRef) && ctx.nodesById.has(flow.targetRef);
      if (!known) {
        warn(ctx, where, 'связь ссылается на неизвестный узел: ' +
          flow.sourceRef + ' → ' + flow.targetRef);
        continue;
      }

      const sourceProcess = ownerByNodeId.get(flow.sourceRef);
      const targetProcess = ownerByNodeId.get(flow.targetRef);
      if (sourceProcess && sourceProcess === targetProcess) {
        warn(ctx, where, 'связь соединяет узлы одного пула «' +
          (sourceProcess.name || sourceProcess.id) + '»: по BPMN message flow ' +
          'идёт между пулами, внутри пула нужен sequence flow');
      }
    }
  }
}

function checkIncoming(nodes, ctx) {
  for (const node of nodes || []) {
    if (node.tag !== 'startEvent' && node.tag !== 'boundaryEvent' && !node.incoming.length) {
      warn(ctx, node, 'у узла «' + (node.name || node.tag) + '» нет входящего потока');
    }

    if (Array.isArray(node.children) && node.children.length) {
      checkIncoming(node.children, ctx);
    }
  }
}


function buildProcess(node, ctx) {
  const process = new BpmnProcess();
  // B-7: `.ид` у процесса нужен, чтобы на него можно было ссылаться из `задача .тип вызов .вызывает = <ид>`.
  process.id = extractExplicitId(node) || ctx.idGen.next('Process');
  process.name = nodeName(node);
  // Схема ЯРБП — всегда исполняемый процесс: флаг `.исполняемый` из языка убран,
  // а `isExecutable="false"` в чужом просмотрщике только вводил в заблуждение.
  process.isExecutable = true;
  // B-7: `.пул = <имя>` → имя пула-участника.
  process.poolName = childValue(node, 'пул') || nodeName(node) || null;
  process.bounds = readBounds(node);
  process.position = node.position;
  process._pendingArtifacts = {
    textAnnotations: [],
    associations:    [],
    messageFlows:    [],
  };

  const children = (node.children || []).filter(c => c.nodeType === nodeTypes.MEANING);

  // Дорожки появляются по мере первого упоминания роли в `.роль`: отдельного
  // блока `..роли` больше нет — список ролей и есть порядок дорожек.
  const laneState = { current: null };

  buildChainOfNodes(children, ctx, process, {
    isFirst: true,
    laneState,
  });

  return process;
}


function buildChainOfNodes(nodes, ctx, process, opts) {
  const flowNodes = nodes.filter(isFlowNode);
  const lastIndex = flowNodes.length - 1;

  let head = null;
  let openTails = [];
  let first = opts.isFirst;
  let index = -1;

  for (const node of nodes) {
    if (!isFlowNode(node)) continue;
    index += 1;

    if (!KNOWN_NODE_KEYS.has(node.key)) {
      warn(ctx, node, 'неизвестный узел «' + node.key + '» — пропущен');
      continue;
    }

    const built = buildNode(node, ctx, process, {
      isFirst: first,
      // Последний узел цепочки: событие без `.расположение` здесь — конец
      // процесса. Пока этот признак не передавался, конечное событие без
      // явного `.расположение конец` оставалось промежуточным бросающим, на
      // него не вёл ни один поток, и раскладка ставила его в клетку старта.
      isLast: index === lastIndex,
      laneState: opts.laneState,
      container: opts.container || process,
    });
    if (!built) continue;

    first = false;

    if (!head) head = built.head;

    for (const tail of openTails) {
      addSequenceFlow(tail, built.head, ctx, opts.container || process);
    }

    openTails = [];
    if (built.tail) openTails.push(built.tail);
    for (const b of built.branches) {
      if (b) openTails.push(b);
    }
  }

  return { head, tails: openTails };
}


function buildNode(node, ctx, process, opts) {
  switch (node.key) {
    case 'событие':    return buildEvent(node, ctx, process, opts);
    case 'задача':     return buildTask(node, ctx, process, opts);
    case 'шлюз':       return buildGateway(node, ctx, process, opts);
    case 'подпроцесс': return buildSubProcess(node, ctx, process, opts);
    default:           return null;
  }
}


function buildEvent(node, ctx, process, opts) {
  const name       = nodeName(node);
  const explicitId = extractExplicitId(node);
  const location   = childValue(node, 'расположение');
  const direction  = childValue(node, 'направление');

  const { definition, body } = resolveEventDefinition(node, ctx);

  const childFlow = (node.children || []).filter(isFlowNode);

  let tag;
  if (location === LOCATION.END) {
    tag = 'endEvent';
  } else if (opts.isFirst && location !== LOCATION.INTERMEDIATE) {
    tag = 'startEvent';
  } else if (opts.isLast && !childFlow.length && location !== LOCATION.INTERMEDIATE) {
    // Последнее событие цепочки и есть конец процесса: за ним ничего нет,
    // исходящих потоков быть не может. Явное `.расположение конец` при этом
    // не обязательно — раньше без него событие становилось промежуточным,
    // оставалось без входящего потока и рисовалось в клетке старта.
    tag = 'endEvent';
  } else {
    const catching = direction === EVENT_DIRECTION.CATCH
      || (direction !== EVENT_DIRECTION.THROW && CATCH_EVENT_DEFINITIONS.has(definition));
    tag = catching ? 'intermediateCatchEvent' : 'intermediateThrowEvent';
  }

  const id = explicitId || ctx.idGen.next(idPrefixForEvent(tag));
  const self = new BpmnFlowNode({ id, tag, name });
  self.eventDefinition = definition;
  self.eventDefinitionBody = body;
  self.bounds = readBounds(node);
  self.position = node.position;
  applyRole(node, ctx, process, opts);
  registerNode(self, name, ctx, process, opts);

  if (tag === 'endEvent') {
    return { head: self, tail: null, branches: [] };
  }

  if (!childFlow.length) {
    return { head: self, tail: self, branches: [] };
  }

  const inner = buildChainOfNodes(childFlow, ctx, process, {
    isFirst: false,
    laneState: opts.laneState,
    container: opts.container,
  });

  if (inner.head) {
    addSequenceFlow(self, inner.head, ctx, opts.container || process);
  }

  return {
    head: self,
    tail: inner.tails.length ? inner.tails[inner.tails.length - 1] : self,
    branches: inner.tails.slice(0, -1),
  };
}

// Определение события и его тело. `.тип` главнее — он и даёт имя элемента
// (`messageEventDefinition` и т.п.). Ключи тела (`.длительность`, `.сообщение`…)
// подразумевают определение сами: короткая запись без промаха мимо типа.
function resolveEventDefinition(node, ctx) {
  const typeValue = childValue(node, 'тип');

  let definition = null;
  if (typeValue !== null) {
    definition = EVENT_DEFINITION_MAP[typeValue] || null;
    if (!definition) {
      warn(ctx, node, 'неизвестный тип события «' + typeValue + '» — без определения');
    }
  }

  const body = {};
  const details = [];

  for (const [key, spec] of Object.entries(EVENT_DETAIL_KEYS)) {
    const value = childValue(node, key);
    if (value === null || String(value).trim() === '') continue;
    details.push({ key, kind: spec.kind, definition: spec.definition, value: String(value).trim() });
  }

  for (const [key, spec] of Object.entries(EVENT_REF_KEYS)) {
    const value = childValue(node, key);
    if (value === null || String(value).trim() === '') continue;
    details.push({
      key, kind: spec.kind, definition: spec.definition, spec,
      value: String(value).trim(),
    });
  }

  if (!details.length) return { definition, body };

  if (!definition) {
    definition = details[0].definition;
    const others = details.filter(item => item.definition !== definition);
    if (others.length) {
      warn(ctx, node, 'одно событие — одно определение: ключи ' + keysOf(others) +
        ' требуют другого типа, они не учтены');
    }
  } else {
    const mismatch = details.filter(item => item.definition !== definition);
    if (mismatch.length) {
      warn(ctx, node, 'ключи ' + keysOf(mismatch) +
        ' не относятся к определению «' + definition + '» — взят .тип');
    }
  }

  // Объявления заводим только для того, что действительно попало в определение:
  // иначе на противоречии в definitions остаётся сирота, на которую никто не
  // ссылается, — а `.сообщение` при `.тип таймер` это ровно тот случай.
  for (const item of details) {
    if (item.definition !== definition) continue;
    body[item.kind] = item.spec
      ? { id: resolveRootElement(ctx, item.spec, item.value), name: item.value }
      : item.value;
  }

  return { definition, body };
}

function keysOf(items) {
  return items.map(item => '«.' + item.key + '»').join(', ');
}

// Одинаковое имя — один объявленный элемент: два события с `.сообщение Заказ`
// ссылаются на один `<bpmn:message id="Message_1" name="Заказ"/>`.
function resolveRootElement(ctx, spec, name) {
  const key = spec.kind + ':' + name;
  const existing = ctx.rootElementsByName.get(key);
  if (existing) return existing.id;

  const element = new BpmnRootElement({
    id: ctx.idGen.next(spec.prefix),
    tag: spec.rootTag,
    name,
  });
  ctx.rootElements.push(element);
  ctx.rootElementsByName.set(key, element);
  return element.id;
}

function idPrefixForEvent(tag) {
  switch (tag) {
    case 'startEvent':             return 'StartEvent';
    case 'endEvent':               return 'EndEvent';
    case 'intermediateThrowEvent': return 'IntermediateThrowEvent';
    case 'boundaryEvent':          return 'BoundaryEvent';
    default:                       return 'Event';
  }
}


// `.роль` — липкая: переключает текущую дорожку для узла и всех последующих
// узлов того же уровня. Ключ читается у ЛЮБОГО потокового узла: раньше его
// понимала только `задача`, и `.роль` у события, шлюза или подпроцесса молча
// терялся — узел оставался в дорожке предыдущего узла (типовая ошибка: конечное
// событие отклонённой ветки уезжало в дорожку исполнителя соседней ветки).
//
// Сама дорожка заводится здесь же, при первом упоминании роли: список ролей
// больше не пишется в начале процесса (`..роли`), поэтому порядок дорожек —
// это порядок первого появления `.роль` в документе.
function applyRole(node, ctx, process, opts) {
  const roleValue = childValue(node, 'роль');
  if (roleValue === null) return;
  const laneState = opts && opts.laneState;
  if (!laneState) return;

  const name = String(roleValue).trim();
  if (!name) return;

  let lane = process.lanes.find(item => item.name === name);
  if (!lane) {
    lane = new BpmnLane(ctx.idGen.next('Lane'), name);
    process.lanes.push(lane);
    if (!process.laneSetId) process.laneSetId = ctx.idGen.next('LaneSet');
  }

  laneState.current = lane;
}


function buildTask(node, ctx, process, opts) {
  const name       = nodeName(node);
  const explicitId = extractExplicitId(node);
  const typeValue  = childValue(node, 'тип');
  const tag        = TASK_TAG_MAP[typeValue] || DEFAULT_TASK_TAG;

  // Раньше опечатка в `.тип` молча становилась ручной задачей: в схеме всё
  // «есть», а тип потерян. Предупреждаем так же, как у шлюза и события.
  if (typeValue !== null && /\S\s*=/.test(String(typeValue))) {
    warn(ctx, node,
      'в .тип попало «' + typeValue + '»: похоже, значение и атрибут перепутаны. ' +
      'Сначала значение, потом атрибуты — например, `задача = Проверить .тип сервис`');
  } else if (typeValue !== null && !TASK_TAG_MAP[typeValue]) {
    warn(ctx, node,
      'неизвестный тип задачи «' + typeValue + '» — пользовательская по умолчанию');
  }

  applyRole(node, ctx, process, opts);

  const id = explicitId || ctx.idGen.next('Activity');
  const self = new BpmnFlowNode({ id, tag, name });
  self.bounds = readBounds(node);
  self.position = node.position;
  self.loopCharacteristics = readLoopCharacteristics(node);
  // Активность-компенсатор: её вызывает компенсирующее событие (BPMN `isForCompensation`).
  if (isFlagOn(childValue(node, 'компенсация'))) self.isForCompensation = true;

  // B-7: вызов другого процесса — `callActivity` + `calledElement`.
  if (tag === 'callActivity') {
    const called = childValue(node, 'вызывает');
    if (called === null) {
      warn(ctx, node, 'у задачи-вызова нет .вызывает — callActivity без calledElement');
    } else {
      self.calledElement = String(called);
    }
  } else {
    const called = childValue(node, 'вызывает');
    if (called !== null) {
      warn(ctx, node, '«.вызывает» работает только у задачи-вызова (.тип вызов) — здесь пропущено');
    }
  }

  registerNode(self, name, ctx, process, opts);

  const branches = buildBoundaryBranches(node, self, ctx, process, opts);
  buildArtifacts(node, self, ctx, process, opts);

  const children = (node.children || []).filter(isFlowNode);
  if (!children.length) {
    return { head: self, tail: self, branches };
  }

  // Вложенные потоковые узлы задачи (кроме `событие` — это boundary) образуют
  // цепочку после задачи. Пример из readme ставит `шлюз` внутрь задачи, и
  // раньше развилка просто выпадала из схемы.
  //
  // Всё, что идёт ПОСЛЕ первого `событие`, принадлежит ветке граничного события
  // (`buildBoundaryBranches` собирает сегмент «событие + хвост»). Раньше эти же
  // узлы строились ещё и как цепочка после задачи, и `шлюз = g4` в примере
  // редактора появлялся два раза — отдельным `Gateway_N` и в ветке boundary.
  const boundaryIndex = children.findIndex(
    child => child.key === 'событие' && !closesBoundaryBranch(child));
  const tailChildren = boundaryIndex < 0 ? children : children.slice(0, boundaryIndex);
  const nested = tailChildren.filter(child => child.key !== 'событие');
  if (!nested.length) {
    return { head: self, tail: self, branches };
  }

  const inner = buildChainOfNodes(nested, ctx, process, {
    isFirst: false,
    laneState: opts.laneState,
    container: opts.container,
  });

  if (inner.head) {
    addSequenceFlow(self, inner.head, ctx, opts.container || process);
  }

  return {
    head: self,
    tail: inner.tails.length ? inner.tails[inner.tails.length - 1] : self,
    branches: [...branches, ...inner.tails.slice(0, -1)],
  };
}

function readLoopCharacteristics(node) {
  const value = childValue(node, 'повторение');
  if (value === LOOP.PARALLEL)   return 'multiInstanceParallel';
  if (value === LOOP.SEQUENTIAL) return 'multiInstanceSequential';
  if (value === LOOP.STANDARD)   return 'standardLoop';
  return null;
}


function buildArtifacts(node, task, ctx, process, opts) {
  const artifacts = (node.children || []).filter(isArtifact);
  for (const art of artifacts) {
    // Значение у артефакта обязательно, но оно может прийти и явным свойством (`.имя`, `.текст`) после `! разбор-сахара`.
    if (nodeText(art) === '') {
      warn(ctx, art, 'у артефакта «' + art.key + '» нет значения — ' +
        'пишите «' + art.key + ' = <значение>»');
    }

    switch (art.key) {
      case 'комментарий':  buildComment(art, task, ctx, process); break;
      case 'данные':       buildDataObject(art, task, ctx, process); break;
      case 'данные-вход':  buildDataInput(art, task, ctx, process); break;
      case 'база-данных':  buildDataStore(art, task, ctx, process); break;
      case 'группа':       buildGroup(art, task, ctx, process); break;
      case 'связь':        buildMessageFlow(art, task, ctx, process); break;
    }
  }
}

function buildComment(node, task, ctx, process) {
  const text = nodeText(node);
  const id = ctx.idGen.next('TextAnnotation');
  const ta = new BpmnTextAnnotation({ id, text });
  Object.assign(ta, artifactPlacement(node, 'комментарий', ctx));

  const assocId = ctx.idGen.next('Association');
  const assoc = new BpmnAssociation({
    id: assocId,
    sourceRef: task.id,
    targetRef: id,
  });

  process._pendingArtifacts.textAnnotations.push(ta);
  process._pendingArtifacts.associations.push(assoc);
}

// Общий `dataObject` на имя: два `.данные Товар` в разных задачах — это один объект данных и две ссылки на него (в…
function resolveDataObject(process, ctx, name) {
  const key = name || null;
  const existing = process.dataObjects.find(obj => (obj.name || null) === key);
  if (existing) return existing.id;

  const id = ctx.idGen.next('DataObject');
  process.dataObjects.push({ id, name: key });
  return id;
}

function buildDataObject(node, task, ctx, process) {
  const name = nodeName(node);
  const dataObjectId = resolveDataObject(process, ctx, name);

  const refId = ctx.idGen.next('DataObjectReference');
  const ref = new BpmnDataObjectReference({
    id: refId,
    name,
    dataObjectRef: dataObjectId,
  });
  Object.assign(ref, artifactPlacement(node, node.key, ctx));

  const assocId = ctx.idGen.next('DataOutputAssociation');
  const assoc = new BpmnDataOutputAssociation({
    id: assocId,
    targetRef: refId,
    name,
  });

  process.dataObjectRefs.push(ref);
  task.dataOutputAssocs.push(assoc);
}

function buildDataInput(node, task, ctx, process) {
  const name = nodeName(node);
  const dataObjectId = resolveDataObject(process, ctx, name);

  const refId = ctx.idGen.next('DataObjectReference');
  const ref = new BpmnDataObjectReference({
    id: refId,
    name,
    dataObjectRef: dataObjectId,
  });
  Object.assign(ref, artifactPlacement(node, node.key, ctx));

  const assocId = ctx.idGen.next('DataInputAssociation');
  const assoc = new BpmnDataInputAssociation({
    id: assocId,
    sourceRef: refId,
    name,
  });

  process.dataObjectRefs.push(ref);
  task.dataInputAssocs.push(assoc);
}

function buildGroup(node, task, ctx, process) {
  const name = nodeName(node);

  let category = process._category;
  if (!category) {
    category = new BpmnCategory(ctx.idGen.next('Category'));
    process._category = category;
  }

  const categoryValueId = ctx.idGen.next('CategoryValue');
  category.values.push({ id: categoryValueId, value: name });

  process.groups.push(new BpmnGroup({
    id: ctx.idGen.next('Group'),
    name,
    categoryValueId,
    ownerId: task.id,
  }));
}

function buildDataStore(node, task, ctx, process) {
  const name = nodeName(node);
  const id = ctx.idGen.next('DataStoreReference');
  const ref = new BpmnDataStoreReference({ id, name });
  Object.assign(ref, artifactPlacement(node, node.key, ctx));

  const assocId = ctx.idGen.next('DataOutputAssociation');
  const assoc = new BpmnDataOutputAssociation({
    id: assocId,
    targetRef: id,
  });

  process.dataStores.push(ref);
  task.dataOutputAssocs.push(assoc);
}

function buildMessageFlow(node, task, ctx, process) {
  const value = String(node.value || '').trim();
  const arrowMatch = value.match(/^(-->|<--)\s+(.+)$/);
  if (!arrowMatch) {
    // Раньше битая связь исчезала молча: в схеме её просто не было.
    warn(ctx, node, 'связь «' + (value || '—') + '» не разобрана: нужно ' +
      '«связь = --> <ид узла>» или «связь = <-- <ид узла>»');
    return;
  }

  const [, arrow, refRaw] = arrowMatch;
  const ref = refRaw.trim();

  let sourceRef, targetRef;
  if (arrow === '-->') {
    sourceRef = task.id;
    targetRef = ref;
  } else {
    sourceRef = ref;
    targetRef = task.id;
  }

  const id = ctx.idGen.next('Flow');
  const mf = new BpmnMessageFlow({ id, sourceRef, targetRef });
  mf.position = node.position;

  // По BPMN message flow соединяет **разные** пулы.
  process._pendingArtifacts.messageFlows.push(mf);
}


// Конечное событие (`.расположение конец`) внутри задачи ветку граничного
// события ЗАКРЫВАЕТ, а не открывает вторую: раньше `событие = … .расположение
// конец` после ветки становилось ещё одним boundary той же задачи, и в схеме
// появлялись два кружка с одним `attachedToRef`, нарисованные точно друг на
// друге (проверка на наложения boundary-события пропускает).
function closesBoundaryBranch(node) {
  return childValue(node, 'расположение') === LOCATION.END;
}


function buildBoundaryBranches(node, parentTask, ctx, process, opts) {
  const children = (node.children || []).filter(isFlowNode);
  if (!children.length) return [];

  const segments = [];
  let current = null;

  for (const child of children) {
    if (child.key === 'событие' && !closesBoundaryBranch(child)) {
      current = [child];
      segments.push(current);
    } else if (current) {
      current.push(child);
    }
  }

  // Дорожка ветки граничного события не должна протекать в продолжение цепочки
  // после задачи: `.роль` внутри ветки переключала общий `laneState`, и весь
  // остаток процесса (включая соседние ветки) уезжал в дорожку исполнителя
  // эскалации. `ветка` шлюза клонирует состояние точно так же.
  const laneState = opts && opts.laneState;
  const branchLane = laneState ? laneState.current : null;

  const branches = [];
  for (const segment of segments) {
    const branchState = laneState ? { current: branchLane } : null;
    const branchOpts = branchState ? { ...opts, laneState: branchState } : opts;
    const boundaryNode = segment[0];
    const name = nodeName(boundaryNode);
    const explicitId = extractExplicitId(boundaryNode);
    const id = explicitId || ctx.idGen.next('BoundaryEvent');
    const boundary = new BpmnFlowNode({ id, tag: 'boundaryEvent', name });
    boundary.bounds = readBounds(boundaryNode);
    boundary.position = boundaryNode.position;
    boundary.attachedToRef = parentTask.id;

    const boundaryEvent = resolveEventDefinition(boundaryNode, ctx);
    boundary.eventDefinition = boundaryEvent.definition;
    boundary.eventDefinitionBody = boundaryEvent.body;

    const cancelling = childValue(boundaryNode, 'прерывающее');
    if (isFlagOff(cancelling)) boundary.cancelActivity = false;
    // Само граничное событие остаётся в дорожке задачи: `branchState` стартует
    // с неё же, а `.роль` внутри ветки меняет только клон.
    registerNode(boundary, null, ctx, process, branchOpts);

    const rest = segment.slice(1);
    if (!rest.length) continue;

    const inner = buildChainOfNodes(rest, ctx, process, {
      isFirst: false,
      laneState: branchState,
      container: opts.container,
    });

    if (inner.head) {
      addSequenceFlow(boundary, inner.head, ctx, opts.container || process);
    }

    if (inner.tails.length) {
      for (const t of inner.tails) branches.push(t);
    }
  }

  return branches;
}


function buildGateway(node, ctx, process, opts) {
  const name       = nodeName(node);
  const explicitId = extractExplicitId(node);
  const typeValue  = childValue(node, 'тип');
  const tag        = GATEWAY_TAG_MAP[typeValue] || DEFAULT_GATEWAY_TAG;

  // B-4: `параллельный`, `инклюзивный`, `событийный`; остальное — исключающий.
  if (typeValue !== null && /\S\s*=/.test(String(typeValue))) {
    warn(ctx, node,
      'в .тип попало «' + typeValue + '»: похоже, значение и атрибут перепутаны. ' +
      'Сначала значение, потом атрибуты — например, `шлюз = Слияние .тип параллельный`');
  } else if (typeValue !== null && tag === DEFAULT_GATEWAY_TAG) {
    warn(ctx, node, 'неизвестный тип шлюза «' + typeValue + '» — исключающий по умолчанию');
  }

  const id = explicitId || ctx.idGen.next('Gateway');
  const fork = new BpmnFlowNode({ id, tag, name });
  fork.bounds = readBounds(node);
  fork.position = node.position;
  applyRole(node, ctx, process, opts);
  registerNode(fork, name, ctx, process, opts);

  // Дорожка развилки — «внешняя» для всего блока. Ветки делят общий
  // `laneState.current` и оставляют в нём роль последней ветки; после блока
  // возвращаем дорожку развилки, иначе следующий узел без `.роль` (в кейсе —
  // `событие = Конец` за закрывающим шлюзом) уезжает в полосу нижней ветки.
  const laneState = opts && opts.laneState;
  const forkLane = laneState ? laneState.current : null;

  const allChildren = (node.children || []).filter(c => c.nodeType === nodeTypes.MEANING);
  const branchNodes = allChildren.filter(c => c.key === 'ветка');
  const afterNodes  = allChildren.filter(c => c.key !== 'ветка' && isFlowNode(c));

  const branchTails = [];

  for (const branchNode of branchNodes) {
    const branchName = branchNode.value ?? null;
    const branchChildren = (branchNode.children || []).filter(isFlowNode);

    if (!branchChildren.length) {
      branchTails.push({ head: fork, tail: fork, name: branchName, empty: true });
      continue;
    }

    // У каждой ветки СВОЙ счётчик роли, засеянный дорожкой развилки. Общий
    // `laneState` тут не годится: ветки строятся подряд, и роль, объявленная в
    // «да», липла к узлам «нет» — событие без своей роли уезжало в дорожку
    // исполнителя соседней ветки. Роль — свойство своего пути: узел ветки без
    // `.роль` продолжает роль последнего узла ЭТОЙ ветки, а если внутри ветки
    // роли не объявляли — роль развилки.
    const branchState = laneState ? { current: forkLane } : null;

    const inner = buildChainOfNodes(branchChildren, ctx, process, {
      isFirst: false,
      laneState: branchState,
      container: opts.container,
    });

    if (!inner.head) {
      branchTails.push({ head: fork, tail: fork, name: branchName, empty: true });
      continue;
    }

    const flow = addSequenceFlow(fork, inner.head, ctx, opts.container || process);
    flow.name = branchName;

    const condition = childValue(branchNode, 'условие');
    if (condition !== null) flow.condition = String(condition);

    if (isFlagOn(childValue(branchNode, 'по-умолчанию'))) {
      fork.defaultFlowId = flow.id;
    }

    branchTails.push({
      head: inner.head,
      tail: inner.tails.length ? inner.tails[inner.tails.length - 1] : null,
      name: branchName,
    });
  }

  // Одна объявленная ветка — шлюз всё равно развилка, а не «условие пути»:
  // второй выход должен быть, иначе на картинке вопрос без альтернативы и
  // закрывающий ромб висит на одной стрелке. Добавляем ПУСТУЮ ветку без имени:
  // подпись не выдумываем — захочет пользователь, напишет `ветка = <имя>` сам.
  // Пустая ветка даёт поток «шлюз → слияние» — ту самую обходную стрелку.
  if (branchNodes.length === 1 && branchTails.length === 1 && !branchTails[0].empty) {
    branchTails.push({ head: fork, tail: fork, empty: true });
  }

  const openTails = branchTails
    .filter(bt => bt.tail && bt.tail.tag !== 'endEvent')
    .map(bt => ({ node: bt.tail, name: bt.name, empty: !!bt.empty }));

  let gatewayTail;
  let branchContinuations = [];

  if (!branchNodes.length) {
    // Шлюз без веток — это точка слияния (или просто пропуск потока): он
    // передаёт управление дальше как обычный узел. Раньше tail был null, и
    // следующий сиблинг оставался без входящего потока (§17.5 №7).
    gatewayTail = fork;
  } else if (openTails.length === 0) {
    gatewayTail = null;
  } else if (openTails.length === 1 && openTails[0].node === fork) {
    // Единственная открытая ветка пустая: продолжение — сам шлюз, догадки нет
    // и второе слияние не нужно (иначе два ромба подряд).
    gatewayTail = fork;
    // Подпись ветки достаётся потоку, который пойдёт от шлюза дальше
    // (его создаёт вызывающий код).
    if (openTails[0].empty && openTails[0].name) fork.pendingFlowName = openTails[0].name;
  } else if (tag === 'eventBasedGateway') {
    // Событийный шлюз не сходится: ветки ведут в разные ловящие события, и продолжение идёт от КАЖДОЙ ветки.
    const tailNodes = openTails.map(bt => bt.node);
    gatewayTail = tailNodes[tailNodes.length - 1];
    branchContinuations = tailNodes.slice(0, -1);
  } else if (openTails.length === 1) {
    // Дожила одна ветка — сходиться нечему: вторая оборвалась конечным событием
    // (пустая обходная ветка приходит в сам шлюз и разобрана выше). Ромб с одной
    // входящей стрелкой на картинке читается как вопрос без альтернативы, а
    // управления не меняет, поэтому продолжение идёт прямо из хвоста ветки.
    gatewayTail = openTails[0].node;
  } else {
    // Две и более живых ветвей — нужна точка сходимости: потоков, приходящих в
    // продолжение, не должно быть несколько «в воздухе». Развилка в разметке —
    // это пара «открылся/закрылся»; ромб не рисуется только там, где сходиться
    // нечему (единственная живая ветка или пустая обходная — разобраны выше).
    const join = new BpmnFlowNode({
      id: ctx.idGen.next('Gateway'),
      tag,
      name: null,
    });
    join.bounds = readJoinBounds(node);
    join.position = node.position;
    registerNode(join, null, ctx, process, opts);

    // Закрывающий шлюз живёт в дорожке РАЗВИЛКИ: пара «открылся/закрылся»
    // должна читаться в одной полосе, и раскладка берёт дорожку из `laneId`.
    // Ветки делят роль по своим путям и общий `laneState` не трогают, поэтому
    // обычно слияние уже в полосе развилки; перенос ниже — страховка для
    // контейнеров, где роль разрешилась иначе.
    if (fork.laneId && join.laneId !== fork.laneId) {
      const from = process.lanes.find(lane => lane.id === join.laneId);
      if (from) from.flowNodeRefs = from.flowNodeRefs.filter(id => id !== join.id);

      const to = process.lanes.find(lane => lane.id === fork.laneId);
      if (to) to.flowNodeRefs.push(join.id);

      join.laneId = fork.laneId;
    }

    for (const tail of openTails) {
      const flow = addSequenceFlow(tail.node, join, ctx, opts.container || process);
      // Пустая ветка идёт от самого шлюза: без переноса подписи на поток
      // «нижняя» стрелка авто-слияния оставалась безымянной.
      if (tail.empty && tail.name) flow.name = tail.name;
    }
    gatewayTail = join;
  }

  if (afterNodes.length) {
    const after = buildChainOfNodes(afterNodes, ctx, process, {
      isFirst: false,
      laneState: opts.laneState,
      container: opts.container,
    });
    if (after.head) {
      // Для событийного шлюза продолжаем от каждой ветки, для остальных — от общей точки слияния.
      const sources = branchContinuations.length
        ? openTails.map(bt => bt.node)
        : [gatewayTail];
      for (const source of sources) {
        if (source) addSequenceFlow(source, after.head, ctx, opts.container || process);
      }
    }
    restoreLaneState(laneState, forkLane);
    return {
      head: fork,
      tail: after.tails.length ? after.tails[after.tails.length - 1] : gatewayTail,
      branches: [...branchContinuations, ...after.tails.slice(0, -1)],
    };
  }

  restoreLaneState(laneState, forkLane);
  return { head: fork, tail: gatewayTail, branches: branchContinuations };
}


// Ветки и содержимое подпроцесса правят общий `laneState.current`. По выходу из
// контейнера возвращаем дорожку контейнера: роль — свойство того, кто её
// объявил, а не «последнего, кого построили».
function restoreLaneState(laneState, lane) {
  if (laneState && lane) laneState.current = lane;
}


function buildSubProcess(node, ctx, process, opts) {
  const name       = nodeName(node);
  const explicitId = extractExplicitId(node);
  const id = explicitId || ctx.idGen.next('Activity');
  const self = new BpmnFlowNode({ id, tag: 'subProcess', name });
  self.bounds = readBounds(node);
  self.position = node.position;
  // `.свернутый да` — подпроцесс рисуется одной фигурой, без содержимого.
  // В BPMN это `isExpanded="false"`: внутренний поток существует, но не виден,
  // поэтому дети в модель не попадают — иначе сериализатор выдал бы им DI.
  const collapsed = isFlagOn(childValue(node, 'свернутый'));
  self.isExpanded = !collapsed;
  self.loopCharacteristics = readLoopCharacteristics(node);
  if (isFlagOn(childValue(node, 'компенсация'))) self.isForCompensation = true;
  applyRole(node, ctx, process, opts);
  registerNode(self, name, ctx, process, opts);

  // Дорожка самого подпроцесса — внешняя для его содержимого (см. buildGateway).
  const laneState = opts && opts.laneState;
  const outerLane = laneState ? laneState.current : null;

  const children = (node.children || []).filter(isFlowNode);

  if (collapsed) {
    if (children.length) {
      warn(ctx, node, 'содержимое свёрнутого подпроцесса «' + (name || id) +
        '» не рисуется: уберите `.свернутый` или вложенные узлы');
    }
    return { head: self, tail: self, branches: [] };
  }

  if (!children.length) {
    return { head: self, tail: self, branches: [] };
  }

  buildChainOfNodes(children, ctx, process, {
    isFirst: true,
    laneState: opts.laneState,
    container: self,
  });

  restoreLaneState(laneState, outerLane);

  return {
    head: self,
    tail: self,
    branches: [],
  };
}


function registerNode(node, name, ctx, process, opts) {
  const container = (opts && opts.container) || process;

  if (ctx.nodesById.has(node.id)) {
    warn(ctx, node, 'идентификатор «' + node.id + '» уже занят — узел перезаписан');
  }

  if (container === process) {
    process.flowNodes.push(node);
  } else {
    container.children.push(node);
  }

  ctx.nodesById.set(node.id, node);
  if (name) ctx.nodesByName.set(name, node);

  if (container === process) {
    const laneState = opts && opts.laneState;
    if (laneState && laneState.current) {
      node.laneId = laneState.current.id;
      laneState.current.flowNodeRefs.push(node.id);
    }
  }
}

function addSequenceFlow(source, target, ctx, container) {
  const id = ctx.idGen.next('Flow');
  const flow = new BpmnSequenceFlow({
    id,
    sourceRef: source.id,
    targetRef: target.id,
    name: null,
  });

  // Пустая ветка шлюза не создаёт своего узла: её подпись хранится на шлюзе и
  // достаётся первому потоку, который от него отходит (см. buildGateway).
  if (source.pendingFlowName) {
    flow.name = source.pendingFlowName;
    source.pendingFlowName = null;
  }

  if (container && container.sequenceFlows) {
    container.sequenceFlows.push(flow);
  }

  source.outgoing.push(id);
  target.incoming.push(id);
  return flow;
}