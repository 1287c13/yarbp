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
  GATEWAY_TAG_MAP, DEFAULT_GATEWAY_TAG, EVENT_GATEWAY_TYPE,
  SUBPROCESS_TYPE_MAP, DEFAULT_SUBPROCESS_TYPE, SUBPROCESS_TYPE_ALIASES,
  TRANSACTION_METHOD_MAP, ADHOC_ORDER_MAP,
  MULTIPLE_TRIGGER, LOOP_CHECK,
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

// Идентификатор узла с учётом явного (`.ид` или `#id` в ключе). Явный id
// занимает своё имя в генераторе: иначе следующий автоматический id того же
// префикса совпал бы с ним (`процесс#Process_1` → второй процесс тоже
// `Process_1`).
function claimId(ctx, explicitId, prefix) {
  if (explicitId) {
    ctx.idGen.reserve(explicitId);
    return explicitId;
  }
  return ctx.idGen.next(prefix);
}

// `.прервать-поток да` — элемент обрывает поток: исходящей линии (sequence
// flow) после него нет. Ветка шлюза с таким хвостом считается закрытой.
function interruptsFlow(node) {
  return isFlagOn(childValue(node, 'прервать-поток'));
}

// Все значения ключа по порядку (`resolveEventDefinitions` собирает так
// повторные `.тип`: одно событие — несколько определений).
function childValues(node, key) {
  return (node.children || [])
    .filter(child => child.nodeType === nodeTypes.MEANING && child.key === key)
    .map(child => child.value);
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
  let insideLaneExplicit = false;
  const rawInside = childValue(node, 'внутри-дорожки');
  if (rawInside !== undefined && rawInside !== null && String(rawInside).trim() !== '') {
    if (isFlagOn(rawInside)) { insideLane = true; insideLaneExplicit = true; }
    else if (isFlagOff(rawInside)) { insideLane = false; insideLaneExplicit = true; }
    else {
      warn(ctx, node, 'неизвестное .внутри-дорожки «' + rawInside + '»: ' +
        'допустимо да или нет');
    }
  }

  return { side, insideLane, insideLaneExplicit };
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
  // Пул-чёрный-ящик: участник без процесса. На него ссылается message flow
  // (`связь = --> <ид пула>`), а внутри рисовать нечего — только рамка с именем.
  const poolNodes = topMeans.filter(n => n.key === 'пул');

  for (const pNode of processNodes) {
    const proc = buildProcess(pNode, ctx);
    pruneEmptyLanes(proc, ctx);
    definitions.processes.push(proc);
  }

  const blackBoxes = poolNodes.map(pNode => buildBlackBoxPool(pNode, ctx));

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
  const needsCollab = definitions.processes.length > 0 || blackBoxes.length > 0;

  if (needsCollab) {
    const collab = new BpmnCollaboration();
    collab.id = ctx.idGen.next('Collaboration');
    for (const proc of definitions.processes) {
      const participant = new BpmnParticipant(
        ctx.idGen.next('Participant'), proc.poolName || proc.name, proc.id);
      collab.participants.push(participant);
    }
    collab.participants.push(...blackBoxes);
    collab.textAnnotations = allTextAnnotations;
    collab.associations    = allAssociations;
    collab.messageFlows    = allMessageFlows;
    definitions.collaboration = collab;
  }

  validateModel(definitions, ctx);
  definitions.warnings = ctx.warnings;

  return definitions;
}

// Пул-чёрный-ящик объявляется на верхнем уровне: `пул = Клиент .ид Pool_Client`.
// У него нет процесса, только имя и явный id, на который ссылается `связь`.
function buildBlackBoxPool(node, ctx) {
  const name = nodeName(node);
  const id = claimId(ctx, extractExplicitId(node), 'Participant');
  if (ctx.nodesById.has(id)) {
    warn(ctx, node, 'идентификатор «' + id + '» уже занят — пул перезаписан');
  }
  const participant = new BpmnParticipant(id, name, null);
  ctx.nodesById.set(id, { id, tag: 'participant', participant });
  return participant;
}


// Дорожка без участников — след роли, объявленной только внутри подпроцесса:
// её узлы лежат в рамке подпроцесса, а не в полосе пула. Пустая полоса на
// картинке — мусор (тонкая лента в 9 px), поэтому выкидываем её и объясняем:
// чтобы полоса была, роль надо объявить и на внешнем уровне.
function pruneEmptyLanes(process, ctx) {
  if (!process.lanes.length && !process.laneRoots.length) return;

  const pruneLane = (lane) => {
    if (!lane.children.length) {
      if (lane.flowNodeRefs.length) return lane;
      warn(ctx, process,
        'дорожка «' + (lane.name || lane.id) + '» не рисуется: роль объявлена ' +
        'только внутри подпроцесса — на внешнем уровне её нужно указать заново');
      return null;
    }
    lane.children = lane.children.map(pruneLane).filter(Boolean);
    return lane.children.length ? lane : null;
  };

  const roots = process.laneRoots.length ? process.laneRoots : process.lanes;
  process.laneRoots = roots.map(pruneLane).filter(Boolean);
  process.lanes = collectLaneLeaves(process.laneRoots);
  if (!process.lanes.length) process.laneSetId = null;
}


function collectLaneLeaves(lanes) {
  const leaves = [];
  const walk = (lane) => {
    if (!lane.children.length) {
      leaves.push(lane);
      return;
    }
    for (const child of lane.children) walk(child);
  };
  for (const lane of lanes) walk(lane);
  return leaves;
}

// Проверки «а схема получилась осмысленной» (B-1).
function validateModel(definitions, ctx) {
  for (const process of definitions.processes) {
    const starts = process.flowNodes.filter(node => node.tag === 'startEvent');
    if (!starts.length) {
      warn(ctx, process,
        'в процессе «' + (process.name || process.id) + '» нет стартового события');
    }

    checkIncoming(process.flowNodes, ctx, null);
    validateAssociations(process, ctx);
    validateCompensations(process.flowNodes, ctx);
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

    // Битая связь не выпускается в модель. Раньше она оставалась с висячим
    // `sourceRef`, `serializeBpmn` писал `<bpmn:messageFlow …/>`, а экспорт
    // падал на импорте в bpmn-js: `#sourceRef not specified`. Предупреждение
    // остаётся — оно единственный след ошибки в разметке.
    const keptFlows = [];
    for (const flow of definitions.collaboration.messageFlows) {
      const where = { position: flow.position };
      const sourceKnown = ctx.nodesById.has(flow.sourceRef);
      const targetKnown = ctx.nodesById.has(flow.targetRef);
      if (!sourceKnown || !targetKnown) {
        // Называем, чего именно нет: опечатка в разметке обычно в одном конце, а
        // «неизвестный узел: A → B» не говорит, в каком. И сразу говорим, что
        // поток выброшен: иначе пользователь ищет связь, которой нет в схеме.
        const missing = [];
        if (!sourceKnown) missing.push('источник «' + flow.sourceRef + '»');
        if (!targetKnown) missing.push('цель «' + flow.targetRef + '»');
        // Без согласования по роду: «источник не найден», но «цель не найдена» —
        // поэтому вторая часть фразы безличная.
        warn(ctx, where, 'связь не построена: ' + missing.join(' и ') +
          (missing.length === 1 ? ' — такого узла нет в схеме, ' : ' — таких узлов нет в схеме, ') +
          'поток пропущен (нужен `.ид` существующего узла или пула)');
        continue;
      }

      const sourceProcess = ownerByNodeId.get(flow.sourceRef);
      const targetProcess = ownerByNodeId.get(flow.targetRef);
      if (sourceProcess && sourceProcess === targetProcess) {
        warn(ctx, where, 'связь соединяет узлы одного пула «' +
          (sourceProcess.name || sourceProcess.id) + '»: по BPMN message flow ' +
          'идёт между пулами, внутри пула нужен sequence flow');
      }
      keptFlows.push(flow);
    }
    definitions.collaboration.messageFlows = keptFlows;
  }
}

function checkIncoming(nodes, ctx, containerTag) {
  for (const node of nodes || []) {
    // Событийный подпроцесс по BPMN живёт вне потока: входящего у него нет.
    // Активности ad-hoc подпроцесса тоже не связаны потоком — порядок у них
    // свободный, и «нет входящего» здесь норма, а не ошибка разметки.
    if (node.tag !== 'startEvent' && node.tag !== 'boundaryEvent' &&
        !node.triggeredByEvent && containerTag !== 'adHocSubProcess' &&
        !isCatchingLinkEvent(node) &&
        !node.incoming.length) {
      warn(ctx, node, 'у узла «' + (node.name || node.tag) + '» нет входящего потока');
    }

    if (Array.isArray(node.children) && node.children.length) {
      checkIncoming(node.children, ctx, node.tag);
    }
  }
}


function collectNodeIds(nodes, target) {
  for (const node of nodes || []) {
    target.add(node.id);
    if (Array.isArray(node.children) && node.children.length) {
      collectNodeIds(node.children, target);
    }
  }
}


// Ассоциация соединяет элементы ОДНОГО процесса: ссылки проверяем по факту,
// когда все узлы уже собраны (`.ассоциация --> цель` может стоять раньше цели).
function validateAssociations(process, ctx) {
  if (!process.associations.length) return;

  const ids = new Set();
  collectNodeIds(process.flowNodes, ids);

  const kept = [];
  for (const assoc of process.associations) {
    if (!ctx.nodesById.has(assoc.sourceRef) || !ctx.nodesById.has(assoc.targetRef)) {
      warn(ctx, assoc, 'ассоциация ссылается на неизвестный узел: ' +
        assoc.sourceRef + ' → ' + assoc.targetRef);
      continue;
    }
    if (assoc.sourceRef === assoc.targetRef) {
      warn(ctx, assoc, 'ассоциация соединяет узел с самим собой — пропущена');
      continue;
    }
    if (!ids.has(assoc.sourceRef) || !ids.has(assoc.targetRef)) {
      warn(ctx, assoc, 'ассоциация соединяет узлы разных процессов: ' +
        'по BPMN она живёт внутри одного процесса — пропущена');
      continue;
    }
    kept.push(assoc);
  }
  process.associations = kept;
}


// `.компенсирует <ид>` обязан указывать на активность этого процесса.
function validateCompensations(nodes, ctx) {
  for (const node of nodes || []) {
    for (const definition of node.eventDefinitions || []) {
      const ref = definition.body && definition.body.activityRef;
      if (!ref) continue;

      const target = ctx.nodesById.get(ref);
      if (!target) {
        warn(ctx, node, 'компенсация ссылается на неизвестную активность «' + ref + '»');
        continue;
      }
      if (target === node) {
        warn(ctx, node, 'компенсация ссылается на само событие — activityRef пропущен');
        delete definition.body.activityRef;
        continue;
      }
      const isActivity = target.tag && !String(target.tag).includes('Event') &&
        !String(target.tag).includes('Gateway');
      if (!isActivity) {
        warn(ctx, node, 'компенсация ссылается на «' + (target.name || ref) +
          '», а это не активность');
      }
    }

    if (Array.isArray(node.children) && node.children.length) {
      validateCompensations(node.children, ctx);
    }
  }
}


function buildProcess(node, ctx) {
  const process = new BpmnProcess();
  // B-7: `.ид` у процесса нужен, чтобы на него можно было ссылаться из `задача .тип вызов .вызывает = <ид>`.
  process.id = claimId(ctx, extractExplicitId(node), 'Process');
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
  //
  // `..дорожки` задаёт дерево заранее: вложенная `роль` — дочерняя дорожка,
  // листья получают узлы по `.роль`, а в XML уходят `childLaneSet`.
  const lanesNode = children.find(c => c.key === 'дорожки');
  const laneState = {
    current: null,
    byName: lanesNode ? buildLaneTree(process, lanesNode, ctx) : null,
  };

  buildChainOfNodes(children, ctx, process, {
    isFirst: true,
    laneState,
  });

  return process;
}


/**
 * Дерево дорожек из `..дорожки`: `роль = <имя>` верхнего уровня и вложенные
 * `роль` — поддорожки. Возвращает карту `имя → лист` для `.роль` узлов;
 * полосы раскладки строятся по листьям (`process.lanes`).
 */
function buildLaneTree(process, node, ctx) {
  const byName = new Map();

  const makeLane = (roleNode, parent) => {
    const name = String(nodeName(roleNode) || '').trim();
    if (!name) {
      warn(ctx, roleNode, 'у дорожки нет имени — пропущена');
      return null;
    }
    if (byName.has(name)) {
      warn(ctx, roleNode, 'дорожка «' + name + '» объявлена дважды — взята первая');
      return byName.get(name);
    }

    const id = claimId(ctx, extractExplicitId(roleNode), 'Lane');
    const lane = new BpmnLane(id, name);
    byName.set(name, lane);

    if (parent) parent.children.push(lane);
    else process.laneRoots.push(lane);

    const nested = (roleNode.children || [])
      .filter(c => c.nodeType === nodeTypes.MEANING && c.key === 'роль');
    for (const child of nested) makeLane(child, lane);

    if (!lane.children.length) process.lanes.push(lane);
    return lane;
  };

  const roots = (node.children || [])
    .filter(c => c.nodeType === nodeTypes.MEANING && c.key === 'роль');
  for (const roleNode of roots) makeLane(roleNode, null);

  if (process.laneRoots.length && !process.laneSetId) {
    process.laneSetId = ctx.idGen.next('LaneSet');
  }
  return byName;
}


function buildChainOfNodes(nodes, ctx, process, opts) {
  const flowNodes = nodes.filter(isFlowNode);
  const lastIndex = flowNodes.length - 1;

  let head = null;
  let openTails = [];
  let first = opts.isFirst;
  let index = -1;

  for (let pos = 0; pos < nodes.length; pos += 1) {
    const node = nodes[pos];
    if (!isFlowNode(node)) continue;
    // `..дорожки` — объявление полос, а не узел потока.
    if (node.key === 'дорожки') continue;
    index += 1;

    if (!KNOWN_NODE_KEYS.has(node.key)) {
      warn(ctx, node, 'неизвестный узел «' + node.key + '» — пропущен');
      continue;
    }

    // Следующий сиблинг видит только цепочка: `шлюз` без веток сразу после
    // развилки — её закрывающий ромб (см. buildGateway, «явное слияние»).
    const mergePos = (node.key === 'шлюз') ? nextFlowIndex(nodes, pos) : -1;
    const mergeNode = (mergePos >= 0 && isBranchlessGateway(nodes[mergePos]))
      ? nodes[mergePos] : null;

    const built = buildNode(node, ctx, process, {
      isFirst: first,
      // Последний узел цепочки: событие без `.расположение` здесь — конец
      // процесса. Пока этот признак не передавался, конечное событие без
      // явного `.расположение конец` оставалось промежуточным бросающим, на
      // него не вёл ни один поток, и раскладка ставила его в клетку старта.
      isLast: index === lastIndex,
      // Ветки событийного шлюза — ловящие события, а не конец процесса.
      noAutoEnd: !!opts.noAutoEnd,
      laneState: opts.laneState,
      container: opts.container || process,
      mergeNode,
    });
    if (!built) continue;

    // Развилка забрала авторский ромб-слияние себе: цепочка его пропускает.
    if (built.mergeConsumed && mergePos >= 0) {
      pos = mergePos;
      index += 1;
    }

    // Событийный подпроцесс стоит вне потока: к нему и от него не идёт
    // sequence flow, поэтому цепочку он не продолжает и `first` не снимает.
    if (built.standalone) {
      if (!head) head = built.head;
      continue;
    }

    first = false;

    if (!head) head = built.head;

    for (const tail of openTails) {
      // Два события-ссылки подряд: между ними стрелки нет — пара связана
      // `.связка` (linkEventDefinition), а не потоком управления. Поток тут
      // был лишней линией и держал конец ветки в чужой колонке (D80).
      if (isLinkEvent(tail) && isLinkEvent(built.head)) continue;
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
  let built;
  switch (node.key) {
    case 'событие':    built = buildEvent(node, ctx, process, opts); break;
    case 'задача':     built = buildTask(node, ctx, process, opts); break;
    case 'шлюз':       built = buildGateway(node, ctx, process, opts); break;
    case 'подпроцесс': built = buildSubProcess(node, ctx, process, opts); break;
    default:           return null;
  }
  // `.прервать-поток да`: после узла нет исходящего потока — цепочка/ветка на
  // нём заканчивается, закрывающий шлюз для одинокой ветки не рисуется.
  if (built && interruptsFlow(node)) {
    built.tail = null;
    built.branches = [];
  }
  return built;
}


function buildEvent(node, ctx, process, opts) {
  const name       = nodeName(node);
  const explicitId = extractExplicitId(node);
  const location   = childValue(node, 'расположение');
  const direction  = childValue(node, 'направление');

  const { definitions: eventDefs, parallelMultiple } = resolveEventDefinitions(node, ctx);

  const childFlow = (node.children || []).filter(isFlowNode);

  let tag;
  if (location === LOCATION.END) {
    tag = 'endEvent';
  } else if (opts.isFirst && location !== LOCATION.INTERMEDIATE) {
    tag = 'startEvent';
  } else if (opts.isLast && !opts.noAutoEnd && !childFlow.length &&
             location !== LOCATION.INTERMEDIATE) {
    // Последнее событие цепочки и есть конец процесса: за ним ничего нет,
    // исходящих потоков быть не может. Явное `.расположение конец` при этом
    // не обязательно — раньше без него событие становилось промежуточным,
    // оставалось без входящего потока и рисовалось в клетке старта.
    tag = 'endEvent';
  } else {
    // Ловящее — если так сказано явно или ВСЕ определения ловящие (несколько
    // `.тип` на одном событии). Смесь ловящего и бросающего тегом не
    // выразить: остаётся бросающее, а конвертер предупредит.
    const allCatchable = eventDefs.length > 0 &&
      eventDefs.every(item => CATCH_EVENT_DEFINITIONS.has(item.definition));
    const catching = direction === EVENT_DIRECTION.CATCH
      || (direction !== EVENT_DIRECTION.THROW && allCatchable);
    tag = catching ? 'intermediateCatchEvent' : 'intermediateThrowEvent';
  }

  const id = claimId(ctx, explicitId, idPrefixForEvent(tag));
  const self = new BpmnFlowNode({ id, tag, name });
  self.eventDefinitions = eventDefs;
  self.parallelMultiple = parallelMultiple;
  // Старт событийного подпроцесса: `.прерывающее нет` → isInterrupting="false".
  if (tag === 'startEvent' && opts.container && opts.container.triggeredByEvent) {
    if (isFlagOff(childValue(node, 'прерывающее'))) self.isInterrupting = false;
  }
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

  if (inner.head && !interruptsFlow(node)) {
    addSequenceFlow(self, inner.head, ctx, opts.container || process);
  }

  return {
    head: self,
    tail: inner.tails.length ? inner.tails[inner.tails.length - 1] : self,
    branches: inner.tails.slice(0, -1),
  };
}

// Определения события и их тела. Повторный `.тип` даёт несколько определений
// (multiple event); `.срабатывание все` — parallelMultiple. Ключи тела
// (`.длительность`, `.сообщение`…) подразумевают определение сами: короткая
// запись без промаха мимо типа.
function resolveEventDefinitions(node, ctx) {
  const result = [];

  const addDefinition = (definition) => {
    let item = result.find(entry => entry.definition === definition);
    if (!item) {
      item = { definition, body: {} };
      result.push(item);
    }
    return item;
  };

  for (const raw of childValues(node, 'тип')) {
    if (raw === null || String(raw).trim() === '') continue;
    const typeValue = String(raw).trim();
    const definition = EVENT_DEFINITION_MAP[typeValue] || null;
    if (!definition) {
      warn(ctx, node, 'неизвестный тип события «' + typeValue + '» — без определения');
      continue;
    }
    addDefinition(definition);
  }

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

  // Ни одного `.тип`, но есть тело — определение берём из него, как раньше.
  if (!result.length && details.length) {
    addDefinition(details[0].definition);
  }

  const declared = result.map(item => item.definition);

  for (const item of details) {
    if (!declared.includes(item.definition)) {
      warn(ctx, node, 'ключи ' + keysOf([item]) +
        ' не относятся к определению события — пропущены (есть: ' +
        declared.join(', ') + ')');
      continue;
    }
    const target = result.find(entry => entry.definition === item.definition);
    target.body[item.kind] = item.spec
      ? { id: resolveRootElement(ctx, item.spec, item.value), name: item.value }
      : item.value;
  }

  // Ссылочное событие: пара «источник → цель» связывается по имени `.связка`.
  const link = result.find(item => item.definition === 'linkEventDefinition');
  if (link) {
    const linkValue = childValue(node, 'связка');
    if (linkValue !== null && String(linkValue).trim() !== '') {
      link.body.linkName = String(linkValue).trim();
    }
  } else if (childValue(node, 'связка') !== null) {
    warn(ctx, node, '«.связка» работает только у события-ссылки (.тип ссылка) — здесь пропущено');
  }

  // Компенсация: `activityRef` — какую активность компенсируем.
  const compensate = result.find(item => item.definition === 'compensateEventDefinition');
  if (compensate) {
    const refValue = childValue(node, 'компенсирует');
    if (refValue !== null && String(refValue).trim() !== '') {
      compensate.body.activityRef = String(refValue).trim();
    }
  } else if (childValue(node, 'компенсирует') !== null) {
    warn(ctx, node, '«.компенсирует» работает только у события-компенсации (.тип компенсация)');
  }

  // `.срабатывание` — только у множественного события (два и более `.тип`):
  // `все` → parallelMultiple (И), `любое` → multiple (ИЛИ, по умолчанию).
  let parallelMultiple = false;
  const trigger = childValue(node, 'срабатывание');
  if (trigger !== null && String(trigger).trim() !== '') {
    const text = String(trigger).trim();
    if (text === MULTIPLE_TRIGGER.ALL) parallelMultiple = true;
    else if (text !== MULTIPLE_TRIGGER.ANY) {
      warn(ctx, node, 'неизвестное .срабатывание «' + text +
        '»: допустимо ' + MULTIPLE_TRIGGER.ANY + ' или ' + MULTIPLE_TRIGGER.ALL);
    }
    if (result.length < 2) {
      warn(ctx, node, '«.срабатывание» имеет смысл при двух и более .тип — ' +
        'у события одно определение');
    }
  }

  if (result.length > 1) {
    const catchable = result.filter(item => CATCH_EVENT_DEFINITIONS.has(item.definition));
    if (catchable.length && catchable.length !== result.length) {
      warn(ctx, node, 'в одном событии смешаны ловящие и бросающие определения — ' +
        'тег выбран по правилам направления');
    }
  }

  return { definitions: result, parallelMultiple };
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

  let lane;
  if (laneState.byName) {
    // Дерево `..дорожки` объявлено: роль — это лист дерева. Незнакомая роль
    // не теряется: дорожка добавляется в конец, но пользователь получает
    // предупреждение (опечатка иначе молча меняла картинку).
    lane = laneState.byName.get(name);
    if (!lane) {
      warn(ctx, node, 'роль «' + name + '» не объявлена в ..дорожки — ' +
        'дорожка добавлена в конец');
      lane = new BpmnLane(ctx.idGen.next('Lane'), name);
      process.laneRoots.push(lane);
      process.lanes.push(lane);
      laneState.byName.set(name, lane);
      if (!process.laneSetId) process.laneSetId = ctx.idGen.next('LaneSet');
    }
  } else {
    lane = process.lanes.find(item => item.name === name);
    if (!lane) {
      lane = new BpmnLane(ctx.idGen.next('Lane'), name);
      process.lanes.push(lane);
      process.laneRoots.push(lane);
      if (!process.laneSetId) process.laneSetId = ctx.idGen.next('LaneSet');
    }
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

  const id = claimId(ctx, explicitId, 'Activity');
  const self = new BpmnFlowNode({ id, tag, name });
  self.bounds = readBounds(node);
  self.position = node.position;
  self.loopCharacteristics = readLoopCharacteristics(node, ctx);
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
  buildNodeAssociations(node, self, ctx, process);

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

  if (inner.head && !interruptsFlow(node)) {
    addSequenceFlow(self, inner.head, ctx, opts.container || process);
  }

  return {
    head: self,
    tail: inner.tails.length ? inner.tails[inner.tails.length - 1] : self,
    branches: [...branches, ...inner.tails.slice(0, -1)],
  };
}

function readLoopCharacteristics(node, ctx) {
  const rawValue = childValue(node, 'повторение');
  let kind = null;
  if (rawValue === LOOP.PARALLEL)        kind = 'multiInstanceParallel';
  else if (rawValue === LOOP.SEQUENTIAL) kind = 'multiInstanceSequential';
  else if (rawValue === LOOP.STANDARD)   kind = 'standardLoop';
  else if (rawValue !== null && String(rawValue).trim() !== '') {
    warn(ctx, node, 'неизвестное .повторение «' + rawValue + '»: допустимо ' +
      LOOP.PARALLEL + ', ' + LOOP.SEQUENTIAL + ', ' + LOOP.STANDARD);
  }

  const cardinality = childValue(node, 'кратность');
  const completion  = childValue(node, 'условие-завершения');
  const maximum     = childValue(node, 'максимум');
  const check       = childValue(node, 'проверка');

  const hasDetails = [cardinality, completion, maximum, check]
    .some(value => value !== null && String(value).trim() !== '');

  if (!kind) {
    if (hasDetails) {
      warn(ctx, node, 'детали повторения (.кратность/.условие-завершения/' +
        '.максимум/.проверка) без .повторение — пропущены');
    }
    return null;
  }

  const result = { kind, isSequential: kind === 'multiInstanceSequential' };

  const readPositiveInt = (value, key) => {
    if (value === null || String(value).trim() === '') return null;
    const text = String(value).trim();
    if (!/^\d+$/.test(text) || Number(text) <= 0) {
      warn(ctx, node, '«.' + key + '» должно быть целым положительным числом — пропущено');
      return null;
    }
    return text;
  };

  if (kind === 'standardLoop') {
    if (cardinality !== null || completion !== null) {
      warn(ctx, node, '«.кратность» и «.условие-завершения» относятся к ' +
        'мультиэкземпляру (.повторение ' + LOOP.PARALLEL + '/' +
        LOOP.SEQUENTIAL + ') — пропущены');
    }
    result.maximum = readPositiveInt(maximum, 'максимум');
    if (check !== null && String(check).trim() !== '') {
      const text = String(check).trim();
      if (text === LOOP_CHECK.BEFORE) result.testBefore = true;
      else if (text === LOOP_CHECK.AFTER) result.testBefore = false;
      else {
        warn(ctx, node, 'неизвестное .проверка «' + text + '»: допустимо ' +
          LOOP_CHECK.BEFORE + ' или ' + LOOP_CHECK.AFTER);
      }
    }
    return result;
  }

  if (maximum !== null || check !== null) {
    warn(ctx, node, '«.максимум» и «.проверка» относятся к циклу (.повторение ' +
      LOOP.STANDARD + ') — пропущены');
  }
  result.cardinality = readPositiveInt(cardinality, 'кратность');
  if (completion !== null && String(completion).trim() !== '') {
    result.completionCondition = String(completion).trim();
  }
  return result;
}


// Ассоциация между узлами процесса: `ассоциация = --> <ид>` (к цели),
// `<-- <ид>` (от узла) или `-- <ид>` (без направления). В отличие от `связь`
// (message flow между пулами) живёт внутри процесса и соединяет его элементы.
function buildNodeAssociations(node, owner, ctx, process) {
  const items = (node.children || [])
    .filter(c => c.nodeType === nodeTypes.MEANING && c.key === 'ассоциация');

  for (const item of items) {
    const value = String(item.value || '').trim();
    const match = value.match(/^(-->|<--|--)\s+(.+)$/);
    if (!match) {
      warn(ctx, item, 'ассоциация «' + (value || '—') + '» не разобрана: нужно ' +
        '«ассоциация = --> <ид узла>», «<-- <ид узла>» или «-- <ид узла>»');
      continue;
    }

    const [, arrow, refRaw] = match;
    const ref = refRaw.trim();
    if (!ref) continue;

    const assoc = new BpmnAssociation({
      id: ctx.idGen.next('Association'),
      sourceRef: arrow === '<--' ? ref : owner.id,
      targetRef: arrow === '<--' ? owner.id : ref,
      direction: arrow === '--' ? 'None' : 'One',
    });
    assoc.position = item.position;
    process.associations.push(assoc);
  }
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

  // D81: одна `<bpmn:group>` и одно `<bpmn:categoryValue>` на ИМЯ группы —
  // все задачи с тем же именем становятся владельцами (членами) одной группы,
  // а не отдельными рамками `Group_1`/`Group_2` с одинаковой подписью.
  if (name !== null && name !== undefined && name !== '') {
    const existing = (process.groups || []).find(group => (group.name || '') === name);
    if (existing) {
      if (!existing.owners.includes(task.id)) existing.owners.push(task.id);
      if (!existing.ownerId) existing.ownerId = task.id;
      return;
    }
  }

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
    owners: [task.id],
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
    const id = claimId(ctx, explicitId, 'BoundaryEvent');
    const boundary = new BpmnFlowNode({ id, tag: 'boundaryEvent', name });
    boundary.bounds = readBounds(boundaryNode);
    boundary.position = boundaryNode.position;
    boundary.attachedToRef = parentTask.id;

    const boundaryEvent = resolveEventDefinitions(boundaryNode, ctx);
    boundary.eventDefinitions = boundaryEvent.definitions;
    boundary.parallelMultiple = boundaryEvent.parallelMultiple;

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
  } else if (typeValue !== null && !GATEWAY_TAG_MAP[String(typeValue).trim()]) {
    warn(ctx, node, 'неизвестный тип шлюза «' + typeValue + '» — исключающий по умолчанию');
  }

  const id = claimId(ctx, explicitId, 'Gateway');
  const fork = new BpmnFlowNode({ id, tag, name });
  // `событийный-параллельный` — тот же `eventBasedGateway`, но с
  // `eventGatewayType="Parallel"` (bpmn.io рисует плюс).
  if (tag === 'eventBasedGateway' && typeValue !== null &&
      String(typeValue).trim() === 'событийный-параллельный') {
    fork.eventGatewayType = EVENT_GATEWAY_TYPE.PARALLEL;
  }
  fork.bounds = readBounds(node);
  fork.position = node.position;
  applyRole(node, ctx, process, opts);
  registerNode(fork, name, ctx, process, opts);

  // `.прервать-поток да` на шлюзе: из ромба не выходит ни одной линии.
  const stopFlow = interruptsFlow(node);

  // Дорожка развилки — «внешняя» для всего блока. Ветки делят общий
  // `laneState.current` и оставляют в нём роль последней ветки; после блока
  // возвращаем дорожку развилки, иначе следующий узел без `.роль` (в кейсе —
  // `событие = Конец` за закрывающим шлюзом) уезжает в полосу нижней ветки.
  const laneState = opts && opts.laneState;
  const forkLane = laneState ? laneState.current : null;

  const allChildren = (node.children || []).filter(c => c.nodeType === nodeTypes.MEANING);
  const branchNodes = allChildren.filter(c => c.key === 'ветка');
  const afterNodes  = allChildren.filter(c => c.key !== 'ветка' && isFlowNode(c));

  // «Явное слияние»: развилка забрала этот `шлюз` себе как закрывающий ромб —
  // см. вызов `buildNode(..., { asExplicitMerge: true })` ниже. Веток у такого
  // ромба нет, продолжение идёт от него самого, вторая развилка не строится.
  if (opts && opts.asExplicitMerge) {
    return { head: fork, tail: fork, branches: [] };
  }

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
      // Ветка событийного шлюза — это ЛОВЯЩИЕ события: «последнее событие
      // ветки» не превращается в конец процесса, иначе ветка получает
      // endEvent и шлюз остаётся без продолжения.
      noAutoEnd: tag === 'eventBasedGateway',
    });

    if (!inner.head) {
      branchTails.push({ head: fork, tail: fork, name: branchName, empty: true });
      continue;
    }

    if (!stopFlow) {
      const flow = addSequenceFlow(fork, inner.head, ctx, opts.container || process);
      flow.name = branchName;

      const condition = childValue(branchNode, 'условие');
      if (condition !== null) flow.condition = String(condition);

      if (isFlagOn(childValue(branchNode, 'по-умолчанию'))) {
        fork.defaultFlowId = flow.id;
      }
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

  // Шлюз БЕЗ объявленных веток — развилка без альтернатив: единственный выход
  // (продолжение потока) описывается той же пустой веткой без подписи. Разметка
  // держит пару «открывающий/закрывающий» на каждый `шлюз` (README, «Ветки»),
  // поэтому закрывающий ромб нужен и здесь. Раньше такой шлюз был «пропуском
  // потока» и пары не получал: `шлюз = 3` внутри ветки молча оставался без
  // закрывающего ромба — на bpmn_nested_gateway выходило 5 ромбов вместо 6
  // (три открывающих и два закрывающих).
  const implicitExit = !branchNodes.length;
  if (implicitExit) {
    branchTails.push({ head: fork, tail: fork, empty: true });
  }

  const openTails = branchTails
    .filter(bt => bt.tail && bt.tail.tag !== 'endEvent')
    .map(bt => ({ node: bt.tail, name: bt.name, empty: !!bt.empty }));

  let gatewayTail;

  // «Явное слияние»: `шлюз` без объявленных веток сразу после развилки — это её
  // закрывающий ромб, и автор сам задал ему имя и тип (`шлюз = Слияние .тип
  // параллельный`). Авто-слияние тогда не создаётся: иначе рядом встают два
  // ромба — безымянный от конвертера и авторский. Все живые ветки сходятся в
  // ромб автора, продолжение идёт от него же. Сам узел приходит из цепочки
  // (`opts.mergeNode`): следующих сиблингов видит она, а `шлюз` — только детей.
  const explicitMergeNode = (openTails.length && opts && opts.mergeNode)
    ? opts.mergeNode : null;

  if (explicitMergeNode) {
    const merge = buildNode(explicitMergeNode, ctx, process, {
      ...opts, isFirst: false, asExplicitMerge: true,
    }).head;

    // Пара «открылся/закрылся» читается в одной полосе: ромб автора без своей
    // `.роль` встаёт в дорожку развилки, как и авто-слияние.
    if (childValue(explicitMergeNode, 'роль') === null) {
      moveNodeToLane(merge, fork.laneId, process);
    }

    for (const tail of openTails) {
      if (stopFlow) break;
      const flow = addSequenceFlow(tail.node, merge, ctx, opts.container || process);
      // Пустая ветка идёт от самого шлюза: без переноса подписи на поток
      // «нижняя» стрелка слияния оставалась безымянной.
      if (tail.empty && tail.name) flow.name = tail.name;
    }
    gatewayTail = merge;
  } else if (openTails.length === 0) {
    // Все ветки оборвались конечными событиями — продолжения нет вовсе.
    gatewayTail = null;
  } else if (openTails.length === 1 && openTails[0].node === fork && !implicitExit) {
    // Единственная ОБЪЯВЛЕННАЯ ветка пустая: продолжение — сам шлюз, догадки нет
    // и второе слияние не нужно (иначе два ромба подряд).
    gatewayTail = fork;
    // Подпись ветки достаётся потоку, который пойдёт от шлюза дальше
    // (его создаёт вызывающий код).
    if (openTails[0].empty && openTails[0].name) fork.pendingFlowName = openTails[0].name;
  } else if (openTails.length === 1 && openTails[0].node !== fork) {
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
    // Шлюз без веток (`implicitExit`) приходит сюда же: пара нужна и у развилки
    // без альтернатив — её единственный выход ведёт в закрывающий ромб.
    // Событийный шлюз — только развилка (eventBasedGateway по BPMN имеет один
    // вход): его ветви-ловящие события альтернативны, поэтому закрывающий ромб
    // — исключающий. У остальных типов пара «открылся/закрылся» одного типа.
    const join = new BpmnFlowNode({
      id: ctx.idGen.next('Gateway'),
      tag: tag === 'eventBasedGateway' ? 'exclusiveGateway' : tag,
      name: null,
    });
    join.bounds = readJoinBounds(node);
    join.position = node.position;
    registerNode(join, null, ctx, process, opts);

    // Закрывающий шлюз живёт в дорожке РАЗВИЛКИ: пара «открылся/закрылся»
    // должна читаться в одной полосе, и раскладка берёт дорожку из `laneId`.
    // Ветки делят роль по своим путям и общий `laneState` не трогают, поэтому
    // обычно слияние уже в полосе развилки; перенос — страховка для
    // контейнеров, где роль разрешилась иначе.
    moveNodeToLane(join, fork.laneId, process);

    for (const tail of openTails) {
      if (stopFlow) break;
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
    if (after.head && gatewayTail && !stopFlow) {
      addSequenceFlow(gatewayTail, after.head, ctx, opts.container || process);
    }
    restoreLaneState(laneState, forkLane);
    return {
      head: fork,
      tail: after.tails.length ? after.tails[after.tails.length - 1] : gatewayTail,
      branches: after.tails.slice(0, -1),
      // Ромб автора уже стоит в потоке: цепочка пропускает его в списке сиблингов.
      mergeConsumed: !!explicitMergeNode,
    };
  }

  restoreLaneState(laneState, forkLane);
  return {
    head: fork,
    tail: gatewayTail,
    branches: [],
    mergeConsumed: !!explicitMergeNode,
  };
}


// Ветки и содержимое подпроцесса правят общий `laneState.current`. По выходу из
// контейнера возвращаем дорожку контейнера: роль — свойство того, кто её
// объявил, а не «последнего, кого построили».
function restoreLaneState(laneState, lane) {
  if (laneState && lane) laneState.current = lane;
}


// Перенести узел в другую дорожку. Нужен закрывающему шлюзу: пара
// «открылся/закрылся» читается в одной полосе, и раскладка берёт дорожку из
// `laneId`, а не из порядка построения.
function moveNodeToLane(node, laneId, process) {
  if (!node || !laneId || node.laneId === laneId) return;

  const from = process.lanes.find(lane => lane.id === node.laneId);
  if (from) from.flowNodeRefs = from.flowNodeRefs.filter(id => id !== node.id);

  const to = process.lanes.find(lane => lane.id === laneId);
  if (to && !to.flowNodeRefs.includes(node.id)) to.flowNodeRefs.push(node.id);

  node.laneId = laneId;
}


// `шлюз` без объявленных веток: либо закрывающий ромб (его ставит конвертер
// или рисует автор — `шлюз = Слияние .тип параллельный`), либо развилка без
// альтернатив, которая закрывается авто-слиянием (см. buildGateway).
function isBranchlessGateway(node) {
  if (!node || node.nodeType !== nodeTypes.MEANING || node.key !== 'шлюз') return false;
  return !(node.children || []).some(c => c.key === 'ветка');
}


// Позиция следующего узла потока среди сиблингов (-1, если его нет).
function nextFlowIndex(nodes, from) {
  for (let i = from + 1; i < nodes.length; i += 1) {
    if (!isFlowNode(nodes[i]) || nodes[i].key === 'дорожки') continue;
    return i;
  }
  return -1;
}


function buildSubProcess(node, ctx, process, opts) {
  const name       = nodeName(node);
  const explicitId = extractExplicitId(node);
  const typeValue  = childValue(node, 'тип');

  let typeSpec = null;
  if (typeValue !== null) {
    const text = String(typeValue).trim();
    const canonical = SUBPROCESS_TYPE_ALIASES[text] || text;
    typeSpec = SUBPROCESS_TYPE_MAP[canonical] || null;
    if (!typeSpec) {
      warn(ctx, node, 'неизвестный тип подпроцесса «' + typeValue + '» — обычный по умолчанию');
    }
  }
  if (!typeSpec) typeSpec = SUBPROCESS_TYPE_MAP[DEFAULT_SUBPROCESS_TYPE];

  const tag = typeSpec.tag;
  const triggeredByEvent = !!typeSpec.triggeredByEvent;

  const id = claimId(ctx, explicitId, 'Activity');
  const self = new BpmnFlowNode({ id, tag, name });
  self.bounds = readBounds(node);
  self.position = node.position;
  self.triggeredByEvent = triggeredByEvent;

  // `.свернутый да` — подпроцесс рисуется одной фигурой, без содержимого.
  // В BPMN это `isExpanded="false"`: внутренний поток существует, но не виден,
  // поэтому дети в модель не попадают — иначе сериализатор выдал бы им DI.
  let collapsed = isFlagOn(childValue(node, 'свернутый'));
  self.isExpanded = !collapsed;

  self.loopCharacteristics = readLoopCharacteristics(node, ctx);
  if (isFlagOn(childValue(node, 'компенсация'))) self.isForCompensation = true;

  // Настройки вида: `method` у транзакции, `ordering` у ad-hoc. Ключ не к
  // своему виду не приклеивается — иначе в XML появлялся бы атрибут, которого
  // у элемента нет.
  const methodValue = childValue(node, 'метод');
  if (tag === 'transaction') {
    if (methodValue !== null && String(methodValue).trim() !== '') {
      const text = String(methodValue).trim();
      if (TRANSACTION_METHOD_MAP[text]) self.method = TRANSACTION_METHOD_MAP[text];
      else {
        warn(ctx, node, 'неизвестный .метод «' + text + '»: допустимо ' +
          Object.keys(TRANSACTION_METHOD_MAP).join(', '));
      }
    }
  } else if (methodValue !== null) {
    warn(ctx, node, '«.метод» работает только у транзакции (.тип транзакция) — пропущено');
  }

  const orderValue = childValue(node, 'порядок');
  if (tag === 'adHocSubProcess') {
    if (orderValue !== null && String(orderValue).trim() !== '') {
      const text = String(orderValue).trim();
      if (ADHOC_ORDER_MAP[text]) self.ordering = ADHOC_ORDER_MAP[text];
      else {
        warn(ctx, node, 'неизвестный .порядок «' + text + '»: допустимо ' +
          Object.keys(ADHOC_ORDER_MAP).join(', '));
      }
    }
  } else if (orderValue !== null) {
    warn(ctx, node, '«.порядок» работает только у ад-хок подпроцесса (.тип ад-хок) — пропущено');
  }

  if (triggeredByEvent && collapsed) {
    warn(ctx, node, 'событийный подпроцесс всегда развёрнут: `.свернутый` пропущен');
    collapsed = false;
    self.isExpanded = true;
  }

  applyRole(node, ctx, process, opts);
  registerNode(self, name, ctx, process, opts);
  buildNodeAssociations(node, self, ctx, process);

  // Дорожка самого подпроцесса — внешняя для его содержимого (см. buildGateway).
  const laneState = opts && opts.laneState;
  const outerLane = laneState ? laneState.current : null;

  const flowChildren = (node.children || []).filter(isFlowNode);

  if (collapsed) {
    if (flowChildren.length) {
      warn(ctx, node, 'содержимое свёрнутого подпроцесса «' + (name || id) +
        '» не рисуется: уберите `.свернутый` или вложенные узлы');
    }
    return { head: self, tail: self, branches: [] };
  }

  // `.граничное да` у события внутри подпроцесса: событие — граничное для
  // САМОГО подпроцесса, а его дети — ветка этой границы. По умолчанию `нет`:
  // событие живёт внутри потока подпроцесса, как обычный узел.
  const boundaryEvents = [];
  const innerChildren = [];
  for (const child of flowChildren) {
    if (child.key === 'событие' && isFlagOn(childValue(child, 'граничное'))) {
      if (triggeredByEvent) {
        warn(ctx, child, 'граничное событие у событийного подпроцесса не поддерживается — ' +
          'событие осталось внутренним');
        innerChildren.push(child);
      } else {
        boundaryEvents.push(child);
      }
      continue;
    }
    if (child.key !== 'событие' && childValue(child, 'граничное') !== null) {
      warn(ctx, child, '«.граничное» работает только у события внутри подпроцесса — пропущено');
    }
    innerChildren.push(child);
  }

  const branches = [];
  for (const boundaryNode of boundaryEvents) {
    branches.push(...buildSubProcessBoundary(boundaryNode, self, ctx, process, opts));
  }

  if (!innerChildren.length) {
    return { head: self, tail: triggeredByEvent ? null : self, branches, standalone: triggeredByEvent };
  }

  buildChainOfNodes(innerChildren, ctx, process, {
    isFirst: true,
    laneState: opts.laneState,
    container: self,
  });

  restoreLaneState(laneState, outerLane);

  // Событийный подпроцесс стоит вне потока: цепочку он не продолжает.
  return {
    head: self,
    tail: triggeredByEvent ? null : self,
    branches,
    standalone: triggeredByEvent,
  };
}


/**
 * Граничное событие подпроцесса: кружок на рамке, ветка — ДЕТИ события.
 *
 * Ветка регистрируется в родительском контейнере: по BPMN исходящий поток
 * граничного события живёт в потоке родителя, а не внутри подпроцесса —
 * вложенность в разметке задаёт только состав ветки.
 */
function buildSubProcessBoundary(boundaryNode, subprocess, ctx, process, opts) {
  const name = nodeName(boundaryNode);
  const explicitId = extractExplicitId(boundaryNode);
  const id = claimId(ctx, explicitId, 'BoundaryEvent');

  const boundary = new BpmnFlowNode({ id, tag: 'boundaryEvent', name });
  boundary.bounds = readBounds(boundaryNode);
  boundary.position = boundaryNode.position;
  boundary.attachedToRef = subprocess.id;

  const event = resolveEventDefinitions(boundaryNode, ctx);
  boundary.eventDefinitions = event.definitions;
  boundary.parallelMultiple = event.parallelMultiple;

  const cancelling = childValue(boundaryNode, 'прерывающее');
  if (isFlagOff(cancelling)) boundary.cancelActivity = false;

  // Ветка не меняет дорожку остального процесса: `.роль` внутри неё живёт в
  // клоне состояния, как у веток шлюза и границ задачи.
  const laneState = opts && opts.laneState;
  const branchState = laneState ? { current: laneState.current } : null;
  const branchOpts = branchState ? { ...opts, laneState: branchState } : opts;

  registerNode(boundary, null, ctx, process, branchOpts);

  const branchChildren = (boundaryNode.children || []).filter(isFlowNode);
  if (!branchChildren.length) return [];

  const inner = buildChainOfNodes(branchChildren, ctx, process, {
    isFirst: false,
    laneState: branchState,
    container: opts.container,
  });

  if (inner.head) {
    addSequenceFlow(boundary, inner.head, ctx, opts.container || process);
  }

  return inner.tails.slice();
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

// Ссылочное событие (`.тип ссылка`): пара «бросающее → ловящее» связана
// определением ссылки (BPMN linkEventDefinition), а не потоком управления.
function isLinkEvent(node) {
  return !!node && (node.eventDefinitions || [])
    .some(item => item.definition === 'linkEventDefinition');
}


// Ловящая ссылка — начало ветки: входящего потока у неё нет по смыслу,
// как у старта; предупреждение «нет входящего потока» здесь ложное.
function isCatchingLinkEvent(node) {
  return isLinkEvent(node) &&
    (node.tag === 'intermediateCatchEvent' || node.tag === 'startEvent');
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