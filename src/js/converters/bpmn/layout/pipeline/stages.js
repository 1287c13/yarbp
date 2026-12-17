// Этапы общего конвейера BPMN после раскладки: артефакты, message flow,
// пулы, группы, ассоциации. Сюда попадает всё, что НЕ является алгоритмом
// автораскладки: модуль раскладки (`layout/index.js`) отвечает только за
// геометрию своих фигур и потоков, а слои этого модуля достраивают и
// выравнивают остальное. Для модулей, раскладывающих схему целиком
// (`pipeline: false`, порт bpmn-auto-layout 2.0), `applyPipeline` не зовётся.

import { LAYOUT } from '../layoutConfig.js';
import { isSubProcessTag } from '../../../shared/bpmnModel/definitions.js';
import {
  collectAllNodes, collectNodesById, collectNodeIds,
  findAssocOwner, findAssocOwnerAll,
  assocWaypoints,
  annotationSize, artifactLabelSide, artifactJointSide, eventLabelSize,
  routeOrthogonal, facePoints, arrivalDirOfSide, polylineHitsRects,
  simplifyWaypoints,
} from '../layoutUtils.js';
import { DEFAULT_LAYOUT_ALGORITHM } from '../algorithms.js';

/**
 * Прогнать общий конвейер по модели после модуля раскладки.
 *
 * Порядок этапов важен: артефакты могут поднять верхнюю границу пула,
 * участник получает итоговые размеры до message flow, чёрные ящики — после
 * выравнивания связей, группы — после всех сдвигов пулов.
 */
export function applyPipeline(model, algorithm) {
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
    // Позиция кружка граничного события — часть раскладки: у алгоритма ЯРБП
    // это `attachBoundaryParams` (`boundaryUp`, правый сдвиг 12.5), у портов
    // bpmn.io кружок уже поставлен модулем по модельным правилам.
    if (algorithm !== DEFAULT_LAYOUT_ALGORITHM) continue;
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

  // D93: артефакт, вынесенный ЗА пределы процесса (`.внутри-дорожки нет`),
  // встаёт под стрелку ассоциации — последний отрезок «вдоль уровня артефакта»
  // исчезает. Артефакты ВНУТРИ процесса этот пасс не трогает.
  for (const process of model.processes) {
    alignOutsideArtifacts(model, process);
  }

  for (const process of model.processes) {
    refreshAssocWaypoints(process, model);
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
function artifactLabelPos(ref, owner, box) {
  if (!ref || !ref.name || !box || !owner || !owner.bounds) return null;
  const joint = artifactJointSide(box, owner.bounds);
  const side = artifactLabelSide(joint);
  const size = eventLabelSize(ref.name);
  return {
    x: box.x + box.width / 2 - size.width / 2,
    y: side === 't'
      ? box.y - size.height - LAYOUT.artifactLabelGap
      : box.y + box.height + LAYOUT.artifactLabelGap,
    width: size.width,
    height: size.height,
  };
}

function placeArtifactLabel(ref, owner) {
  const label = artifactLabelPos(ref, owner, ref && ref.bounds);
  if (!label) return;
  ref.labelPos = label;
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
      // D89: резерв над задачей нужен только комментарию, который стоит НАД
      // владельцем (`annotationSpace` поднимает объект данных выше текста).
      // Комментарий сбоку (`.положение лево/право`) или снизу текст над
      // задачей не занимает — иначе объект данных «Заявление» уезжал на 108 px
      // вверх, в дорожку соседней роли (КАСКО).
      if ((ta.side || 't') !== 't') continue;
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
  for (const mf of collab.messageFlows) {
    if (routes.has(mf.id)) mf.waypoints = routes.get(mf.id);
  }
}


/**
 * D91: препятствия для выбора точки входа в пул-приёмник — фигуры (включая
 * рамки подпроцессов), их подписи и подписи потоков. Пулы и дорожки — не
 * препятствия; источник и цель исключены (линия начинается/кончается на их
 * гранях).
 */
function poolEntryObstacles(model, source, target, nodesById) {
  const rects = [];
  const addBox = (box) => {
    if (!box || !box.width || !box.height) return;
    rects.push({ x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height });
  };
  for (const node of nodesById.values()) {
    if (!node || !node.bounds) continue;
    if (node.id === source.id || node.id === target.id) continue;
    if (node.tag === 'participant') continue;
    addBox(node.bounds);
    if (node.labelPos) addBox(node.labelPos);
  }
  for (const process of model.processes) {
    for (const sequenceFlow of process.sequenceFlows || []) {
      if (sequenceFlow && sequenceFlow.labelPos) addBox(sequenceFlow.labelPos);
    }
    const walk = (nodes) => {
      for (const node of nodes) {
        for (const sequenceFlow of node.sequenceFlows || []) {
          if (sequenceFlow && sequenceFlow.labelPos) addBox(sequenceFlow.labelPos);
        }
        if (node.children && node.children.length) walk(node.children);
      }
    };
    walk(process.flowNodes);
  }
  return rects;
}

/**
 * D91: маршрут message flow — короткий вертикальный штырёк от нижней/верхней
 * грани источника на половину стандартного отступа (`visualIndent / 2`) →
 * горизонталь до оси приёмника → вертикаль в верхнюю или нижнюю грань
 * приёмника. Для пула-приёмника (чёрный ящик во всю ширину) ось входа
 * выбирается в ближайшей к источнику свободной от фигур и подписей полосе;
 * для узла-приёмника — центр его грани.
 */
function edgeMessageRoute(model, flow, source, target, nodesById) {
  if (!source.bounds || !target.bounds) return null;
  const direction = messageDirection(source, target);
  if (direction !== 'down' && direction !== 'up') return null;
  const sb = source.bounds;
  const tb = target.bounds;
  const down = direction === 'down';
  const stub = LAYOUT.visualIndent / 2;
  const sx = sb.x + sb.width / 2;
  const sy = down ? sb.y + sb.height : sb.y;
  const stubY = down ? sy + stub : sy - stub;
  const ty = down ? tb.y : tb.y + tb.height;

  let tx;
  if (target.tag === 'participant') {
    tx = choosePoolEntryX(model, source, target, nodesById, sx, stubY, ty);
  } else {
    tx = tb.x + tb.width / 2;
  }

  return simplifyWaypoints([
    [sx, sy],
    [sx, stubY],
    [tx, stubY],
    [tx, ty],
  ]);
}

/**
 * D91: X точки входа в пул-приёмник — ближайшая к оси источника полоса, где
 * и штырёк/полка, и вертикаль не пересекают фигуры и подписи.
 */
function choosePoolEntryX(model, source, target, nodesById, sx, stubY, ty) {
  const tb = target.bounds;
  const obstacles = poolEntryObstacles(model, source, target, nodesById);
  const clear = (x) => {
    if (polylineHitsRects([[sx, stubY], [x, stubY]], obstacles, -0.5)) return false;
    if (polylineHitsRects([[x, stubY], [x, ty]], obstacles, -0.5)) return false;
    return true;
  };
  const lo = tb.x + 1;
  const hi = tb.x + tb.width - 1;
  const clamp = (value) => Math.min(Math.max(value, lo), hi);
  const runs = [];
  let current = null;
  for (let x = Math.ceil(lo * 2) / 2; x <= hi; x += 0.5) {
    if (clear(x)) {
      if (!current) current = { start: x, end: x };
      else current.end = x;
    } else if (current) {
      runs.push(current);
      current = null;
    }
  }
  if (current) runs.push(current);
  if (!runs.length) return clamp(sx);
  let best = null;
  let bestDist = Infinity;
  for (const run of runs) {
    const inside = sx >= run.start && sx <= run.end;
    const dist = inside ? 0 : (sx < run.start ? run.start - sx : sx - run.end);
    if (dist < bestDist - 1e-9) {
      bestDist = dist;
      best = run;
    }
  }
  if (sx >= best.start && sx <= best.end) return sx;
  return (best.start + best.end) / 2;
}

/**
 * D98: единая форма стрелки message flow — эталон КАСКО (19.txt).
 *
 * Короткий вертикальный штырёк от грани источника (центр грани) на
 * `visualIndent / 2` → полка в сторону до выхода на линию цели → вертикаль
 * вдоль неё в грань цели. «Линия цели» — анкер её грани: у события/задачи это
 * точка входа (общая для группы связей, `assignMessageAnchors`), у
 * пула-приёмника — свободная полоса внутри его рамки (`choosePoolEntryX`).
 * Если полка или вертикаль режут чужие фигуры, возвращается `null`, и связь
 * остаётся на прежних правилах (коридор/обход, `legacyMessageRoute`).
 */
function canonicalMessageRoute(model, flow, source, target, nodesById, anchor) {
  if (!source.bounds || !target.bounds) return null;
  const direction = messageDirection(source, target);
  if (direction !== 'down' && direction !== 'up') return null;

  const sb = source.bounds;
  const tb = target.bounds;
  const down = direction === 'down';
  const stub = LAYOUT.visualIndent / 2;
  const sx = sb.x + sb.width / 2;
  const sy = down ? sb.y + sb.height : sb.y;
  const stubY = down ? sy + stub : sy - stub;
  const ty = down ? tb.y : tb.y + tb.height;

  let tx;
  if (target.tag === 'participant') {
    tx = choosePoolEntryX(model, source, target, nodesById, sx, stubY, ty);
  } else {
    tx = anchor;
  }
  if (!Number.isFinite(tx)) return null;

  const points = simplifyWaypoints([
    [sx, sy],
    [sx, stubY],
    [tx, stubY],
    [tx, ty],
  ]);

  // Препятствия — фигуры с зазором `messageEdgeClearance`: линия не только не
  // пересекает чужую задачу, но и не идёт вдоль её стенки (иначе вертикаль
  // касается края фигуры и сливается с контуром).
  const rects = messageObstacles(nodesById)
    .filter(node => node.bounds && node.id !== flow.sourceRef && node.id !== flow.targetRef)
    .map(node => ({
      x1: node.bounds.x - MESSAGE_EDGE_CLEARANCE,
      y1: node.bounds.y - MESSAGE_EDGE_CLEARANCE,
      x2: node.bounds.x + node.bounds.width + MESSAGE_EDGE_CLEARANCE,
      y2: node.bounds.y + node.bounds.height + MESSAGE_EDGE_CLEARANCE,
    }));
  if (polylineHitsRects(points, rects, MESSAGE_BLOCK_TOUCH)) return null;
  return points;
}


/**
 * D98: обход, когда линия цели перекрыта фигурой.
 *
 * Та же форма, что у канона, но вертикаль уходит в свободный коридор:
 * штырёк `visualIndent / 2` → полка в коридор источника (`messageCorridorX`,
 * иначе ближайший свободный бок препятствия) → вертикаль вдоль коридора до
 * ближайшей полосы над/под препятствием (на тот же штырёк) → полка на линию
 * цели → вертикаль в её грань. Нужен, когда прямой вертикали по анкеру мешает
 * сосед в той же колонке: 7.txt `Flow_37` (Activity_17 → WaitConfirm, над
 * источником стоит Activity_16).
 */
function corridorCanonicalRoute(model, flow, source, target, nodesById, anchor) {
  if (!source.bounds || !target.bounds || !Number.isFinite(anchor)) return null;
  if (target.tag === 'participant') return null;
  const direction = messageDirection(source, target);
  if (direction !== 'down' && direction !== 'up') return null;

  const sb = source.bounds;
  const tb = target.bounds;
  const down = direction === 'down';
  const stub = LAYOUT.visualIndent / 2;
  const sx = sb.x + sb.width / 2;
  const sy = down ? sb.y + sb.height : sb.y;
  const stubY = down ? sy + stub : sy - stub;
  const ty = down ? tb.y : tb.y + tb.height;

  const nodes = messageObstacles(nodesById)
    .filter(node => node.bounds && node.id !== flow.sourceRef && node.id !== flow.targetRef);
  const pad = MESSAGE_EDGE_CLEARANCE;
  const rects = nodes.map(node => ({
    x1: node.bounds.x - pad,
    y1: node.bounds.y - pad,
    x2: node.bounds.x + node.bounds.width + pad,
    y2: node.bounds.y + node.bounds.height + pad,
  }));
  const clear = (points) => !polylineHitsRects(points, rects, MESSAGE_BLOCK_TOUCH);

  const yLo = Math.min(stubY, ty);
  const yHi = Math.max(stubY, ty);
  const blockers = nodes.filter(node => {
    const b = node.bounds;
    return anchor > b.x - pad && anchor < b.x + b.width + pad &&
      b.y < yHi && b.y + b.height > yLo;
  });
  if (!blockers.length) return null;

  const lanes = [];
  const addLane = (x) => {
    if (!Number.isFinite(x) || lanes.some(value => Math.abs(value - x) < 0.5)) return;
    lanes.push(x);
  };
  addLane(source.messageCorridorX);
  for (const node of blockers) {
    addLane(node.bounds.x - pad);
    addLane(node.bounds.x + node.bounds.width + pad);
  }

  const corridor = source.messageCorridorX;
  let best = null;
  let bestLength = Infinity;
  let corridorRoute = null;
  for (const lane of lanes) {
    if (Math.abs(lane - anchor) < 0.5) continue;
    for (const node of blockers) {
      const b = node.bounds;
      const level = down ? b.y + b.height + stub : b.y - stub;
      const points = simplifyWaypoints([
        [sx, sy],
        [sx, stubY],
        [lane, stubY],
        [lane, level],
        [anchor, level],
        [anchor, ty],
      ]);
      if (points.length < 6) continue;
      if (!clear(points)) continue;
      // Коридор, назначенный раскладкой источнику, предпочтительнее полки
      // вплотную к стенке препятствия — даже если она короче.
      if (Number.isFinite(corridor) && Math.abs(lane - corridor) < 0.5) {
        corridorRoute = points;
        break;
      }
      let length = 0;
      for (let i = 1; i < points.length; i++) {
        length += Math.abs(points[i][0] - points[i - 1][0]) +
          Math.abs(points[i][1] - points[i - 1][1]);
      }
      if (length < bestLength - 1e-9) {
        bestLength = length;
        best = points;
      }
    }
    if (corridorRoute) break;
  }
  return corridorRoute || best;
}


/**
 * D82/D87: прежние правила маршрута message flow — коридор сетки, вынесенная
 * полоса у края пула, прямая к пулу-чёрному-ящику, обход по свободной полосе.
 * Остаются запасным вариантом для связей, которым канон (`canonicalMessageRoute`)
 * недоступен: вертикаль по линии цели режет фигуру.
 */
function legacyMessageRoute(model, flow, source, target, nodesById, plan, obstacles, takenLanes) {
  if (source.messageCorridorMode === 'edge') {
    const edgeRoute = edgeMessageRoute(model, flow, source, target, nodesById);
    if (edgeRoute) return edgeRoute;
  }
  const corridor = corridorMessageRoute(model, flow, source, target);
  if (corridor) return corridor;
  if (source.tag === 'participant' || target.tag === 'participant') {
    const poolRoute = participantFlowWaypoints(source, target);
    if (poolRoute) return poolRoute;
  }
  return buildMessageRoute(model, plan, obstacles, takenLanes);
}


/**
 * D82: маршрут связи по выделенному коридору.
 *
 * Ось коридора даёт генератор раскладки (`node.messageCorridorX`): это
 * середина пустого канала сбоку от колонки узла. Для связи между процессами
 * пул-приёмник выровнен по этой же оси (`alignMessageFlowTargets`), поэтому
 * вертикаль идёт по пустым каналам обоих пулов, а не сквозь фигуры.
 * Форма — «полка от грани источника → вертикаль по коридору → полка к
 * анкеру цели → вход в грань по нормали». Для пула-чёрного-ящика последняя
 * полка заканчивается на его грани.
 */
function corridorMessageRoute(model, flow, source, target) {
  const axis = source.messageCorridorX;
  if (!Number.isFinite(axis)) return null;
  const sb = source.bounds;
  const tb = target && target.bounds;
  if (!sb || !tb) return null;

  const direction = messageDirection(source, target);
  if (messageAxisOf(direction) !== 'v') return null;

  const targetIsPool = target.tag === 'participant';
  let targetAxis = target.messageTargetCorridorX;
  if (!targetIsPool && flow && flow.id !== undefined &&
      target.messageTargetCorridorXByFlow &&
      target.messageTargetCorridorXByFlow[flow.id] !== undefined) {
    targetAxis = target.messageTargetCorridorXByFlow[flow.id];
  }
  if (!targetIsPool) {
    if (!Number.isFinite(targetAxis)) return null;
    if (Math.abs(targetAxis - axis) > 0.5) return null;
  }

  const forward = messageForwardOf(direction);
  const inset = Math.min(MESSAGE_AXIS_INSET, Math.max(1, sb.width - 1));
  const srcCross = source.messageCorridorSide === 'left'
    ? sb.x + inset
    : sb.x + sb.width - inset;
  const fromAlong = forward ? sb.y + sb.height : sb.y;

  if (targetIsPool) {
    const clamped = Math.min(Math.max(axis, tb.x + 10), tb.x + tb.width - 10);
    const toAlong = forward ? tb.y : tb.y + tb.height;
    return [
      [srcCross, fromAlong],
      [clamped, fromAlong],
      [clamped, toAlong],
    ];
  }

  const toAlong = forward ? tb.y : tb.y + tb.height;

  // D82-fix: ось цели — анкер её грани (`messageTargetCorridorSide === 'center'`),
  // а пул-приёмник выровнен так, что анкер стоит на оси источника. Значит
  // вертикаль входит в грань цели по нормали: полка только у источника,
  // затем одна вертикаль до грани (2–3 точки, без «полки» у цели).
  if (target.messageTargetCorridorSide === 'center') {
    const points = [
      [srcCross, fromAlong],
      [axis, fromAlong],
      [axis, toAlong],
    ];
    return points.filter((p, i) => i === 0 ||
      Math.abs(p[0] - points[i - 1][0]) > 0.01 ||
      Math.abs(p[1] - points[i - 1][1]) > 0.01);
  }

  // Запасной вариант — цель получила канал сбоку колонки: полка перед гранью
  // на `messageAxisInset` от неё, последний отрезок входит в грань по нормали.
  const tInset = Math.min(MESSAGE_AXIS_INSET, Math.max(1, tb.width - 1));
  const tgtCross = target.messageTargetCorridorSide === 'left'
    ? tb.x + tInset
    : tb.x + tb.width - tInset;
  const shelfAlong = forward
    ? toAlong - MESSAGE_AXIS_INSET
    : toAlong + MESSAGE_AXIS_INSET;

  const points = [
    [srcCross, fromAlong],
    [axis, fromAlong],
    [axis, shelfAlong],
    [tgtCross, shelfAlong],
    [tgtCross, toAlong],
  ];
  return points.filter((p, i) => i === 0 ||
    Math.abs(p[0] - points[i - 1][0]) > 0.01 ||
    Math.abs(p[1] - points[i - 1][1]) > 0.01);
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


// Числа message flow — из `layoutConfig.js` (там же их правила и смысл).
const MESSAGE_AXIS_INSET = LAYOUT.messageAxisInset;
const MESSAGE_AXIS_INSET_MIN = LAYOUT.messageAxisInsetMin;
const MESSAGE_ANCHOR_CLEARANCE = LAYOUT.messageAnchorClearance;
const MESSAGE_ANCHOR_GAP = LAYOUT.messageAnchorGap;
const MESSAGE_EDGE_CLEARANCE = LAYOUT.messageEdgeClearance;
const MESSAGE_EXIT_CLEARANCE = LAYOUT.messageExitClearance;
const MESSAGE_LANE_STEP = LAYOUT.messageLaneStep;
const MESSAGE_LANE_INSET = LAYOUT.messageLaneInset;
// Допуск пересечения: касание отрезка и грани фигуры — не пересечение.
const MESSAGE_BLOCK_TOUCH = 0.5;


/** Координаты фигуры в осях трассы: вдоль движения и поперёк (анкер). */
function messageAlongStart(rect, axis) {
  return axis === 'v' ? rect.y : rect.x;
}
function messageAlongSize(rect, axis) {
  return axis === 'v' ? rect.height : rect.width;
}
function messageCrossStart(rect, axis) {
  return axis === 'v' ? rect.x : rect.y;
}
function messageCrossSize(rect, axis) {
  return axis === 'v' ? rect.width : rect.height;
}
/** Точка трассы (поперёк, вдоль) в обычных координатах. */
function messagePoint(cross, along, axis) {
  return axis === 'v' ? [cross, along] : [along, cross];
}


/**
 * Направление связи.
 *
 * Пулы стоят друг под другом, поэтому связь между процессами вертикальна;
 * внутри процесса фигуры одного ряда соединяются горизонталью
 * (влево/вправо), разных рядов — вертикалью. Вертикальное направление
 * сохраняет прежнее правило: цель ниже центра источника — вниз.
 */
function messageDirection(source, target) {
  const s = source.bounds;
  const t = target.bounds;
  const verticalOverlap = s.y < t.y + t.height && t.y < s.y + s.height;
  if (verticalOverlap) {
    const right = (t.x + t.width / 2) >= (s.x + s.width / 2);
    return right ? 'right' : 'left';
  }
  return (t.y >= s.y + s.height / 2) ? 'down' : 'up';
}


function messageAxisOf(direction) {
  return direction === 'down' || direction === 'up' ? 'v' : 'h';
}


function messageForwardOf(direction) {
  return direction === 'down' || direction === 'right';
}


/**
 * Маршруты message flow: у каждой связи своя точка входа и свободный путь.
 *
 * Несколько связей в ОДИН узел входят в разные точки его грани — общий сдвиг δ
 * держит линии параллельными, пока грань приёмника это позволяет; когда не
 * позволяет, анкеры разводятся по грани, а линия, которой прямая недоступна
 * (или её перечёркивает чужая фигура), выходит из источника прямой за габарит
 * (или за границу процесса, если связь уходит из процесса) и дальше идёт
 * ломаной с минимальным числом сгибов.
 *
 * Связь «в пул-чёрный-ящик» остаётся частным случаем: её конец — рамка пула, а
 * не узел (`participantFlowWaypoints`).
 */
function messageFlowRoutes(model, nodesById) {
  const routes = new Map();
  const collab = model.collaboration;
  if (!collab || !collab.messageFlows.length) return routes;

  const boundaryRanges = messageBoundaryRanges(model);
  const obstacles = messageObstacles(nodesById);

  // Группа = цель + грань входа: связи в разные грани одного узла делят его
  // порознь, поэтому грань — часть ключа.
  const groups = new Map();
  for (const flow of collab.messageFlows) {
    const source = nodesById.get(flow.sourceRef);
    const target = nodesById.get(flow.targetRef);
    if (!source || !target || !source.bounds || !target.bounds) continue;

    // D98: связь в пул (процесс или чёрный ящик) — сразу канон: штырёк →
    // полка до свободной полосы пула → вертикаль в его грань.
    if (target.tag === 'participant') {
      const canonical = canonicalMessageRoute(model, flow, source, target, nodesById, null);
      if (canonical) {
        routes.set(flow.id, canonical);
        continue;
      }
    }

    const direction = messageDirection(source, target);
    const axis = messageAxisOf(direction);
    const key = flow.targetRef + '|' + direction;
    if (!groups.has(key)) groups.set(key, []);
    const forward = messageForwardOf(direction);
    // Расстояние от источника до грани цели вдоль трассы: при равном X (два
    // источника в одной колонке) ближний к цели получает левый анкер, дальний —
    // правый, и вертикаль дальнего обходит колонку снаружи (8.txt: Flow_10 идёт
    // справа от Activity_4, а не поверх неё).
    const sourceNear = forward
      ? messageAlongStart(source.bounds, axis) + messageAlongSize(source.bounds, axis)
      : messageAlongStart(source.bounds, axis);
    const targetFace = forward
      ? messageAlongStart(target.bounds, axis)
      : messageAlongStart(target.bounds, axis) + messageAlongSize(target.bounds, axis);
    groups.get(key).push({
      flow,
      source,
      target,
      axis,
      forward,
      scross: messageCrossStart(source.bounds, axis) +
        messageCrossSize(source.bounds, axis) / 2,
      targetDist: forward ? targetFace - sourceNear : sourceNear - targetFace,
    });
  }

  for (const [, items] of groups) {
    // Порядок источников — слева направо (или сверху вниз): левый источник
    // получает левый (верхний) анкер цели.
    items.sort((one, two) => (one.scross - two.scross) ||
      (one.targetDist - two.targetDist) ||
      String(one.flow.id).localeCompare(String(two.flow.id)));

    const sample = items[0];
    const target = sample.target;
    const axis = sample.axis;
    const blocked = projectBlocked(boundaryRanges.get(target.id) || [], axis);
    const anchors = assignMessageAnchors(items, target, blocked, axis);

    // Полосы обхода, уже занятые связями группы: вторая линия идёт по своей
    // полосе, а не поверх первой.
    const takenLanes = [];
    for (const item of items) {
      const plan = { ...item, anchor: anchors.get(item.flow.id) };
      // D98: канон формы стрелки — тот же для всех связей; прежние правила
      // (коридор/обход) остаются запасным вариантом, когда линия цели занята
      // фигурой.
      const canonical = canonicalMessageRoute(model, item.flow, item.source, item.target,
        nodesById, plan.anchor) ||
        corridorCanonicalRoute(model, item.flow, item.source, item.target,
          nodesById, plan.anchor);
      const route = canonical || legacyMessageRoute(model, item.flow, item.source,
        item.target, nodesById, plan, obstacles, takenLanes);
      routes.set(item.flow.id, route);
      if (route && route.length > 2) takenLanes.push(route[1][axis === 'v' ? 1 : 0]);
    }
  }

  return routes;
}

/** Полосы граничных событий владельца: в них точка входа не ставится. */
function messageBoundaryRanges(model) {
  const ranges = new Map();
  for (const process of model.processes) {
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node.tag === 'boundaryEvent' && node.attachedToRef && node.bounds) {
          const rect = node.bounds;
          if (!ranges.has(node.attachedToRef)) ranges.set(node.attachedToRef, []);
          ranges.get(node.attachedToRef).push({
            x: rect.x, y: rect.y, width: rect.width, height: rect.height,
          });
        }
        if (node.children && node.children.length) walk(node.children);
      }
    };
    walk(process.flowNodes);
  }
  return ranges;
}


/** Запрещённые полосы грани в осях трассы (поперёк движения). */
function projectBlocked(rects, axis) {
  return rects.map(rect => ({
    from: messageCrossStart(rect, axis),
    to: messageCrossStart(rect, axis) + messageCrossSize(rect, axis),
  }));
}


/**
 * Препятствия для трасс message flow: фигуры, но не контейнеры.
 *
 * Рамка развёрнутого подпроцесса и пул — контейнеры: линия из задачи внутри
 * подпроцесса выходит через его рамку, это не пересечение. Свёрнутый
 * подпроцесс — обычная фигура и препятствием остаётся.
 */
function messageObstacles(nodesById) {
  const list = [];
  for (const node of nodesById.values()) {
    if (!node.bounds) continue;
    if (node.tag === 'participant') continue;
    if (isSubProcessTag(node.tag) && node.isExpanded !== false) continue;
    list.push(node);
  }
  return list;
}


/**
 * Интервал, в котором может стоять анкер связи: общий для грани источника и
 * грани приёмника, из него вычтены полосы граничных событий приёмника.
 */
function allowedAxisRange(item, target, blocked, axis) {
  const s = item.source.bounds;
  const t = target.bounds;
  const sLo = messageCrossStart(s, axis);
  const sSize = messageCrossSize(s, axis);
  const tLo = messageCrossStart(t, axis);
  const tSize = messageCrossSize(t, axis);

  const build = (inset, axisInset) => {
    const lo = Math.max(sLo + inset, tLo + axisInset);
    const hi = Math.min(sLo + sSize - inset, tLo + tSize - axisInset);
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
    const own = pieces.find(([start, end]) => item.scross >= start && item.scross <= end);
    if (own) return own;
    return pieces.reduce((acc, piece) =>
      (piece[1] - piece[0] > acc[1] - acc[0] ? piece : acc));
  };

  return build(1, MESSAGE_AXIS_INSET) || build(1, MESSAGE_AXIS_INSET_MIN);
}


/**
 * Общий сдвиг δ для группы связей в один узел (`null` — общего нет).
 *
 * Интервал сначала считается с комфортным отступом от грани приёмника, затем с
 * минимальным: граничное событие на этой грани часто оставляет узкую полосу.
 */
function messageGroupDelta(items, target, blocked, axis) {
  const t = target.bounds;
  const tLo = messageCrossStart(t, axis);
  const tSize = messageCrossSize(t, axis);
  const fits = (delta) => items.every(item => {
    const cross = item.scross + delta;
    return !blocked.some(range => cross > range.from - MESSAGE_ANCHOR_CLEARANCE &&
      cross < range.to + MESSAGE_ANCHOR_CLEARANCE);
  });

  for (const inset of [MESSAGE_AXIS_INSET, MESSAGE_AXIS_INSET_MIN]) {
    let lo = -Infinity;
    let hi = Infinity;
    for (const item of items) {
      const s = item.source.bounds;
      const sLo = messageCrossStart(s, axis);
      const sSize = messageCrossSize(s, axis);
      lo = Math.max(lo, sLo + 1 - item.scross, tLo + inset - item.scross);
      hi = Math.min(hi, sLo + sSize - 1 - item.scross,
        tLo + tSize - inset - item.scross);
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

/**
 * Точки входа группы связей в цель: у каждой связи свой анкер на грани.
 *
 * Порядок попыток — от «линии прямые» к «анкеры разведены по грани»:
 *  1) общий сдвиг δ (D56): линии параллельны, грань приёмника достаточно
 *     широкая;
 *  2) те же параллельные линии, сжатые по ширине грани — анкеры не совпадают;
 *  3) грани не хватило — точки входа раскладываются по её свободной части.
 */
function assignMessageAnchors(items, target, blocked, axis) {
  const anchors = new Map();

  // Событие — круглая фигура: связи входят в него по центру грани, а не по
  // колонке источника. Один поток — центр события; несколько — веером
  // симметрично центру (8.txt: 478 и 490 при центре 484).
  if (/Event$/.test(String(target.tag || ''))) {
    const spread = spreadMessageAnchors(items.length, target, blocked, axis);
    items.forEach((item, index) => anchors.set(item.flow.id, spread[index]));
    return anchors;
  }

  const delta = messageGroupDelta(items, target, blocked, axis);
  if (delta !== null) {
    const axes = items.map(item => item.scross + delta);
    if (distinctAxes(axes)) {
      items.forEach((item, index) => anchors.set(item.flow.id, axes[index]));
      return anchors;
    }
  }

  // Источники в одной колонке (общий сдвиг δ линии не разводит): анкеры —
  // симметрично относительно их оси с шагом `2 * messageAxisInset`, а не
  // пачкой у левого края свободной части грани. 7.txt `WaitConfirm`: две связи
  // из Activity_16/Activity_17 слипались (1211 и 1215, зазор 4) — стало 1237 и
  // 1261. Если грань тесная и симметрия не влезает — прежний жадный расклад.
  const sameCross = items.every(item => Math.abs(item.scross - items[0].scross) < 0.5);
  if (sameCross && items.length > 1) {
    const symmetric = items.map(item => allowedAxisRange(item, target, blocked, axis));
    if (symmetric.every(range => range)) {
      const step = MESSAGE_AXIS_INSET * 2;
      const center = items[0].scross;
      const axes = items.map((item, index) => {
        const wanted = center + (index - (items.length - 1) / 2) * step;
        const range = symmetric[index];
        return Math.min(Math.max(wanted, range[0]), range[1]);
      });
      const ordered = axes.every((value, index) => index === 0 || value > axes[index - 1] + 0.5);
      if (ordered && distinctAxes(axes)) {
        items.forEach((item, index) => anchors.set(item.flow.id, axes[index]));
        return anchors;
      }
    }
  }

  const ranges = items.map(item => allowedAxisRange(item, target, blocked, axis));
  if (ranges.every(range => range)) {
    const axes = [];
    let ok = true;
    let previousAxis = null;
    let previousScross = null;
    items.forEach((item, index) => {
      const range = ranges[index];
      let wanted = previousAxis === null ? range[0]
        : Math.max(range[0], previousAxis + Math.max(0, item.scross - previousScross));
      if (previousAxis !== null) wanted = Math.max(wanted, previousAxis + MESSAGE_ANCHOR_GAP);
      const axisValue = Math.min(Math.max(wanted, range[0]), range[1]);
      if (previousAxis !== null && axisValue <= previousAxis + 0.5) ok = false;
      axes.push(axisValue);
      previousAxis = axisValue;
      previousScross = item.scross;
    });
    if (ok && distinctAxes(axes)) {
      items.forEach((item, index) => anchors.set(item.flow.id, axes[index]));
      return anchors;
    }
  }

  const spread = spreadMessageAnchors(items.length, target, blocked, axis);
  items.forEach((item, index) => anchors.set(item.flow.id, spread[index]));
  return anchors;
}


/** Все анкеры различны (точки входа не совпадают). */
function distinctAxes(axes) {
  for (let i = 1; i < axes.length; i++) {
    if (Math.abs(axes[i] - axes[i - 1]) < MESSAGE_ANCHOR_GAP - 0.01) return false;
  }
  return true;
}


/** Свободные куски грани приёмника под точки входа (в осях трассы). */
function messageFacePieces(target, blocked, axis) {
  const t = target.bounds;
  const tLo = messageCrossStart(t, axis);
  const tSize = messageCrossSize(t, axis);
  const inset = Math.min(MESSAGE_AXIS_INSET, tSize / 2 - 1);
  const build = (axisInset) => {
    const lo = tLo + axisInset;
    const hi = tLo + tSize - axisInset;
    if (lo > hi) return [];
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
    return pieces;
  };
  const comfortable = build(inset);
  return comfortable.length ? comfortable : build(Math.min(MESSAGE_AXIS_INSET_MIN, inset));
}


/** Точки входа по свободной части грани: одна — центр, несколько — веером. */
function spreadMessageAnchors(count, target, blocked, axis) {
  const pieces = messageFacePieces(target, blocked, axis);
  if (!pieces.length) {
    const t = target.bounds;
    const center = messageCrossStart(t, axis) + messageCrossSize(t, axis) / 2;
    return Array.from({ length: count }, (value, index) => center + index);
  }
  if (count === 1) {
    const widest = pieces.reduce((acc, piece) =>
      (piece[1] - piece[0] > acc[1] - acc[0] ? piece : acc));
    return [(widest[0] + widest[1]) / 2];
  }

  // Точки веером по свободной части грани: сквозная шкала длины свободных
  // кусков, чтобы равные интервалы сохранялись и при разрезанной грани.
  const total = pieces.reduce((sum, piece) => sum + (piece[1] - piece[0]), 0);
  const result = [];
  for (let i = 0; i < count; i++) {
    const point = total * i / (count - 1);
    let acc = 0;
    for (let index = 0; index < pieces.length; index += 1) {
      const [start, end] = pieces[index];
      const width = end - start;
      const last = index === pieces.length - 1;
      if (point <= acc + width || last) {
        result.push(start + Math.max(0, Math.min(width, point - acc)));
        break;
      }
      acc += width;
    }
  }
  return result;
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


/** Свободен ли отрезок ВДОЛЬ движения (cross — фиксированный анкер). */
function segmentClearAlong(cross, from, to, blockers, axis, gap) {
  const extra = gap || 0;
  const lo = Math.min(from, to) + MESSAGE_BLOCK_TOUCH;
  const hi = Math.max(from, to) - MESSAGE_BLOCK_TOUCH;
  if (hi <= lo) return true;
  return !blockers.some(rect => {
    const c0 = messageCrossStart(rect, axis) - extra;
    const c1 = messageCrossStart(rect, axis) + messageCrossSize(rect, axis) + extra;
    const a0 = messageAlongStart(rect, axis);
    const a1 = a0 + messageAlongSize(rect, axis);
    return cross > c0 && cross < c1 && lo < a1 && hi > a0;
  });
}


/** Свободен ли отрезок ПОПЕРЁК движения (along — фиксированная полоса). */
function segmentClearAcross(along, from, to, blockers, axis, gap) {
  const extra = gap || 0;
  const lo = Math.min(from, to) + MESSAGE_BLOCK_TOUCH;
  const hi = Math.max(from, to) - MESSAGE_BLOCK_TOUCH;
  if (hi <= lo) return true;
  return !blockers.some(rect => {
    const a0 = messageAlongStart(rect, axis) - extra;
    const a1 = messageAlongStart(rect, axis) + messageAlongSize(rect, axis) + extra;
    const c0 = messageCrossStart(rect, axis);
    const c1 = c0 + messageCrossSize(rect, axis);
    return along > a0 && along < a1 && lo < c1 && hi > c0;
  });
}


/**
 * Полосы, где может пройти поперечный отрезок обхода.
 *
 * Связь уходит из процесса — полоса в ЗАЗОРЕ между пулами концов: прямой
 * выход из источника пересекает границу своего пула и разворачивается уже за
 * ней. Связь внутри процесса — полоса между гранями источника и цели, начиная
 * от габарита источника. Перебор от пула источника вглубь зазора.
 */
function messageLaneCandidates(model, flow, plan) {
  const axis = plan.axis;
  const sourcePool = poolFrameOf(model, flow.sourceRef);
  const targetPool = poolFrameOf(model, flow.targetRef);

  let lo = -Infinity;
  let hi = Infinity;
  const pooled = !!(sourcePool && targetPool && sourcePool !== targetPool);
  if (pooled) {
    if (plan.forward) {
      lo = messageAlongStart(sourcePool, axis) + messageAlongSize(sourcePool, axis);
      hi = messageAlongStart(targetPool, axis);
    } else {
      lo = messageAlongStart(targetPool, axis) + messageAlongSize(targetPool, axis);
      hi = messageAlongStart(sourcePool, axis);
    }
  }
  if (!(pooled && lo < hi)) {
    const s = plan.source.bounds;
    const t = plan.target.bounds;
    const fromAlong = plan.forward
      ? messageAlongStart(s, axis) + messageAlongSize(s, axis)
      : messageAlongStart(s, axis);
    const toAlong = plan.forward
      ? messageAlongStart(t, axis)
      : messageAlongStart(t, axis) + messageAlongSize(t, axis);
    lo = Math.min(fromAlong, toAlong);
    hi = Math.max(fromAlong, toAlong);
  }
  if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi)) return [];

  const lanes = [];
  const limit = Math.ceil((hi - lo) / MESSAGE_LANE_STEP);
  for (let k = 0; k <= limit; k++) {
    const value = plan.forward
      ? lo + MESSAGE_LANE_INSET + k * MESSAGE_LANE_STEP
      : hi - MESSAGE_LANE_INSET - k * MESSAGE_LANE_STEP;
    if (value <= lo || value >= hi) break;
    lanes.push(value);
  }
  return lanes;
}

/**
 * Точка выхода из источника: грань, от которой прямой отрезок до полосы
 * свободен. Сначала центр грани (историческая колонка связи), затем —
 * ближайшая к анкеру цели свободная точка: поперечный отрезок короткий,
 * сгибов по-прежнему два.
 */
function pickMessageExitCross(plan, fromAlong, lane, blockers) {
  const s = plan.source.bounds;
  const axis = plan.axis;
  const lo = messageCrossStart(s, axis) + 1;
  const hi = messageCrossStart(s, axis) + messageCrossSize(s, axis) - 1;
  const clear = (value) =>
    segmentClearAlong(value, fromAlong, lane, blockers, axis, MESSAGE_EXIT_CLEARANCE);

  if (plan.scross >= lo && plan.scross <= hi && clear(plan.scross)) return plan.scross;

  let best = null;
  for (let value = lo; value <= hi; value += 1) {
    if (!clear(value)) continue;
    if (best === null || Math.abs(value - plan.anchor) < Math.abs(best - plan.anchor)) {
      best = value;
    }
  }
  return best;
}


/**
 * Аварийная полоса для поперечного отрезка, когда свободной не нашлось:
 * середина зазора между пулами. Прежний L-обход остаётся ортогональным и
 * связывает те же грани — линия не пропадает.
 */
function messageGapLane(model, flow, plan, c1, c2, obstacles) {
  const axis = plan.axis;
  const sourcePool = poolFrameOf(model, flow.sourceRef);
  const targetPool = poolFrameOf(model, flow.targetRef);

  let lo = -Infinity;
  let hi = Infinity;
  if (sourcePool && targetPool && sourcePool !== targetPool) {
    if (plan.forward) {
      lo = messageAlongStart(sourcePool, axis) + messageAlongSize(sourcePool, axis);
      hi = messageAlongStart(targetPool, axis);
    } else {
      lo = messageAlongStart(targetPool, axis) + messageAlongSize(targetPool, axis);
      hi = messageAlongStart(sourcePool, axis);
    }
  }
  if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi)) return null;

  const cLo = Math.min(c1, c2);
  const cHi = Math.max(c1, c2);
  const rects = obstacles.map(node => node.bounds).filter(Boolean);
  const free = (value) => !rects.some(rect => {
    const a0 = messageAlongStart(rect, axis);
    const a1 = a0 + messageAlongSize(rect, axis);
    const rLo = messageCrossStart(rect, axis);
    const rHi = rLo + messageCrossSize(rect, axis);
    return value > a0 - 1 && value < a1 + 1 && cLo < rHi && cHi > rLo;
  });

  const limit = Math.ceil((hi - lo) / MESSAGE_LANE_STEP);
  for (let k = 0; k <= limit; k++) {
    const value = plan.forward
      ? lo + MESSAGE_LANE_INSET + k * MESSAGE_LANE_STEP
      : hi - MESSAGE_LANE_INSET - k * MESSAGE_LANE_STEP;
    if (value <= lo || value >= hi) break;
    if (free(value)) return value;
  }
  return (lo + hi) / 2;
}


function buildMessageRoute(model, plan, obstacles, takenLanes) {
  const flow = plan.flow;
  const s = plan.source.bounds;
  const t = plan.target.bounds;
  const axis = plan.axis;
  const anchor = plan.anchor;

  const fromAlong = plan.forward
    ? messageAlongStart(s, axis) + messageAlongSize(s, axis)
    : messageAlongStart(s, axis);
  const toAlong = plan.forward
    ? messageAlongStart(t, axis)
    : messageAlongStart(t, axis) + messageAlongSize(t, axis);
  const blockers = obstacles
    .filter(node => node.id !== flow.sourceRef && node.id !== flow.targetRef)
    .map(node => node.bounds);

  const sLo = messageCrossStart(s, axis);
  const sHi = sLo + messageCrossSize(s, axis);
  const anchorInsideSource = anchor > sLo + 1 && anchor < sHi - 1;

  // Прямая: анкер лежит на грани источника и путь свободен (с зазором от
  // чужих фигур `messageEdgeClearance` — линия не сливается со стенкой).
  if (anchorInsideSource &&
      segmentClearAlong(anchor, fromAlong, toAlong, blockers, axis, MESSAGE_EDGE_CLEARANCE)) {
    return [
      messagePoint(anchor, fromAlong, axis),
      messagePoint(anchor, toAlong, axis),
    ];
  }

  // Ломаная: прямой выход из источника за габарит (или за границу процесса),
  // поворот в свободной полосе, вход в цель по её анкеру.
  const taken = takenLanes || [];
  for (const lane of messageLaneCandidates(model, flow, plan)) {
    if (taken.some(value => Math.abs(value - lane) < 1)) continue;
    if (!segmentClearAlong(anchor, lane, toAlong, blockers, axis, MESSAGE_EDGE_CLEARANCE)) continue;
    const exit = pickMessageExitCross(plan, fromAlong, lane, blockers);
    if (exit === null) continue;
    if (!segmentClearAcross(lane, exit, anchor, blockers, axis, MESSAGE_EDGE_CLEARANCE)) continue;
    return [
      messagePoint(exit, fromAlong, axis),
      messagePoint(exit, lane, axis),
      messagePoint(anchor, lane, axis),
      messagePoint(anchor, toAlong, axis),
    ];
  }

  // Свободной полосы нет — прежний L-обход по центру источника.
  const departure = plan.scross;
  const lane = messageGapLane(model, flow, plan, departure, anchor, obstacles);
  const value = lane === null ? (fromAlong + toAlong) / 2 : lane;
  return [
    messagePoint(departure, fromAlong, axis),
    messagePoint(departure, value, axis),
    messagePoint(anchor, value, axis),
    messagePoint(anchor, toAlong, axis),
  ];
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

    // D82: пул-приёмник встаёт по ОСИ КОРИДОРА: канал приёмника совпадает с
    // каналом источника, и вертикаль связи идёт по пустой полосе обоих пулов.
    // Старое выравнивание по центрам узлов вело вертикаль сквозь соседей по
    // столбцу цели.
    const sourceAxis = source.messageCorridorX;
    let targetAxis = target.messageTargetCorridorX;
    if (flow.id !== undefined && target.messageTargetCorridorXByFlow &&
        target.messageTargetCorridorXByFlow[flow.id] !== undefined) {
      targetAxis = target.messageTargetCorridorXByFlow[flow.id];
    }
    const dx = Number.isFinite(sourceAxis) && Number.isFinite(targetAxis)
      ? sourceAxis - targetAxis
      : (source.bounds.x + source.bounds.width / 2) -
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
    // D82: ось коридора message flow — координата процесса, едет вместе с ним.
    if (node.messageCorridorX !== undefined) node.messageCorridorX += dx;
    if (node.messageTargetCorridorX !== undefined) node.messageTargetCorridorX += dx;
    if (node.messageTargetCorridorXByFlow) {
      for (const id of Object.keys(node.messageTargetCorridorXByFlow)) {
        node.messageTargetCorridorXByFlow[id] += dx;
      }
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


// Группа — рамка вокруг задачи (D81: вокруг ОБЪЕДИНЕНИЯ всех владельцев
// группы одного имени; отсутствующих владельцев пропускаем).
function applyGroupBounds(process) {
  const nodesById = new Map();
  collectNodesById(process.flowNodes, nodesById);

  for (const group of process.groups || []) {
    const ownerIds = group.owners && group.owners.length
      ? group.owners
      : (group.ownerId ? [group.ownerId] : []);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of ownerIds) {
      const owner = nodesById.get(id);
      if (!owner || !owner.bounds) continue;
      minX = Math.min(minX, owner.bounds.x);
      minY = Math.min(minY, owner.bounds.y);
      maxX = Math.max(maxX, owner.bounds.x + owner.bounds.width);
      maxY = Math.max(maxY, owner.bounds.y + owner.bounds.height);
    }
    if (!Number.isFinite(minX)) continue;
    const pad = LAYOUT.groupPadding;
    group.bounds = {
      x: minX - pad,
      y: minY - pad,
      width: maxX - minX + 2 * pad,
      height: maxY - minY + 2 * pad,
    };
  }
}


/** Контейнеры (предки) узла в дереве процесса. */
function ancestorIdsOf(process, nodeId) {
  const trail = [];
  const walk = (nodes, ancestors) => {
    for (const node of nodes) {
      if (node.id === nodeId) {
        for (const id of ancestors) trail.push(id);
        return true;
      }
      if (node.children && node.children.length) {
        if (walk(node.children, [...ancestors, node.id])) return true;
      }
    }
    return false;
  };
  walk(process.flowNodes, []);
  return trail;
}

/**
 * D90: препятствия для ассоциации — фигуры, артефакты, подписи, рамки/группы
 * (кроме источника, цели, владельца и их контейнеров) и отрезки sequenceFlow
 * (тонкими прямоугольниками: на них нельзя лечь коллинеарно).
 *
 * Возвращает { solid, flows }: `solid` — прямоугольники, сквозь которые нельзя
 * идти; `flows` — тонкие отрезки потоков для проверки коллинеарности и обхода.
 */
function associationObstacles(model, process, refs) {
  const solid = [];
  const flows = [];
  const addBox = (box) => {
    if (!box || !box.width || !box.height) return;
    solid.push({ x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height });
  };
  const excluded = new Set();
  const excludedFrames = new Set();
  for (const ref of refs) {
    if (!ref || !ref.id) continue;
    excluded.add(ref.id);
    for (const id of ancestorIdsOf(process, ref.id)) excludedFrames.add(id);
  }
  const allNodes = collectAllNodes(process.flowNodes);
  for (const node of allNodes) {
    if (excluded.has(node.id) || excludedFrames.has(node.id)) continue;
    if (!node.bounds) continue;
    addBox(node.bounds);
    if (node.labelPos) addBox(node.labelPos);
  }
  for (const ref of [...(process.dataObjectRefs || []), ...(process.dataStores || [])]) {
    if (excluded.has(ref.id)) continue;
    addBox(ref.bounds);
    if (ref.labelPos) addBox(ref.labelPos);
  }
  if (model.collaboration) {
    for (const ta of model.collaboration.textAnnotations) {
      if (excluded.has(ta.id)) continue;
      addBox(ta.bounds);
    }
  }
  for (const group of process.groups || []) {
    if (!group.bounds) continue;
    const owners = group.owners && group.owners.length
      ? group.owners
      : (group.ownerId ? [group.ownerId] : []);
    if (owners.some(id => excluded.has(id))) continue;
    addBox(group.bounds);
  }
  const addFlow = (sequenceFlow) => {
    if (!sequenceFlow || !sequenceFlow.waypoints) return;
    const points = sequenceFlow.waypoints;
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      flows.push({
        x1: Math.min(a[0], b[0]) - 0.5, x2: Math.max(a[0], b[0]) + 0.5,
        y1: Math.min(a[1], b[1]) - 0.5, y2: Math.max(a[1], b[1]) + 0.5,
      });
    }
    if (sequenceFlow.labelPos) addBox(sequenceFlow.labelPos);
  };
  for (const sequenceFlow of process.sequenceFlows || []) addFlow(sequenceFlow);
  for (const node of allNodes) {
    for (const sequenceFlow of node.sequenceFlows || []) addFlow(sequenceFlow);
  }
  return { solid, flows };
}

/** D90: лежит ли отрезок ломаной коллинеарно на каком-либо отрезке потока. */
function polylineColinearWithFlows(points, flows) {
  if (!points || points.length < 2) return false;
  for (let i = 0; i + 1 < points.length; i++) {
    const x1 = points[i][0];
    const y1 = points[i][1];
    const x2 = points[i + 1][0];
    const y2 = points[i + 1][1];
    if (Math.abs(y1 - y2) < 0.01) {
      const xLo = Math.min(x1, x2);
      const xHi = Math.max(x1, x2);
      for (const f of flows) {
        if (f.y2 - f.y1 > 2) continue;                    // вертикальный поток
        if (Math.abs(y1 - (f.y1 + f.y2) / 2) >= 0.5) continue;
        if (Math.min(xHi, f.x2) - Math.max(xLo, f.x1) > 1) return true;
      }
    } else if (Math.abs(x1 - x2) < 0.01) {
      const yLo = Math.min(y1, y2);
      const yHi = Math.max(y1, y2);
      for (const f of flows) {
        if (f.x2 - f.x1 > 2) continue;                    // горизонтальный поток
        if (Math.abs(x1 - (f.x1 + f.x2) / 2) >= 0.5) continue;
        if (Math.min(yHi, f.y2) - Math.max(yLo, f.y1) > 1) return true;
      }
    }
  }
  return false;
}

/**
 * D90: трасса ассоциации. Если «прямая по центрам граней» чиста — остаётся
 * прежней (`assocWaypoints`, эталоны без конфликтов не меняются). Если она
 * режет фигуру/подпись/артефакт или ложится на sequenceFlow — ищется
 * ортогональный обход `routeOrthogonal` (минимальное число изгибов, якоря —
 * центры/отступы граней, вход в грань цели по нормали).
 */
function routeAssociation(model, process, source, target, owner, extraRefs) {
  const legacy = assocWaypoints(source, target);
  const refs = [source, target, owner, ...(extraRefs || [])];
  const { solid, flows } = associationObstacles(model, process, refs);
  const conflict = polylineHitsRects(legacy, solid) ||
    polylineColinearWithFlows(legacy, flows);
  if (!conflict) return legacy;
  if (!source.bounds || !target.bounds) return legacy;
  const boxRect = (box) => ({
    x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height,
  });
  const obstacles = solid.concat(flows, [boxRect(source.bounds), boxRect(target.bounds)]);
  // Якоря ассоциации — ЦЕНТРЫ граней (инвариант §4.5 п.10): обход строится
  // полками от центра грани, а не сдвигом точки входа вдоль грани.
  const faceCentersOf = (box) => [
    { x: box.x + box.width / 2, y: box.y, side: 't' },
    { x: box.x + box.width / 2, y: box.y + box.height, side: 'b' },
    { x: box.x, y: box.y + box.height / 2, side: 'l' },
    { x: box.x + box.width, y: box.y + box.height / 2, side: 'r' },
  ];
  const outwardDirOfSide = (side) => {
    if (side === 't') return 'u';
    if (side === 'b') return 'd';
    if (side === 'l') return 'l';
    return 'r';
  };
  // Выход из грани — по нормали наружу; иначе прямая «по нижней грани» шла бы
  // вдоль контура фигуры и давала ложный маршрут в две точки.
  const starts = faceCentersOf(source.bounds).map(point => ({
    x: point.x, y: point.y, dir: outwardDirOfSide(point.side),
  }));
  const ends = faceCentersOf(target.bounds).map(point => ({
    x: point.x, y: point.y, dir: arrivalDirOfSide(point.side),
  }));
  for (const clearance of [12, 6, 3, 1.5]) {
    const route = routeOrthogonal({ starts, ends, obstacles, clearance });
    if (route && route.length >= 2) return widenAssociationDetour(route, obstacles);
  }
  return legacy;
}

/**
 * D97: вылет «полки» обхода ассоциации.
 *
 * Обход «низ-лево-верх» (оба крайних звена вертикальны и в одну сторону —
 * вниз; зеркальный «верх-лево-низ» — вверх) идёт полкой ПОД (над) обеими
 * фигурами. Маршрутизатор минимизирует длину, поэтому полка встаёт на первую
 * же линию сетки за контуром: в КАСКО это 5.5 px (`Association_2`
 * `(437,806)→(437,811.5)→(219,811.5)→(219,806)`), и наконечник стрелки
 * (~10 px) не помещается на последнем вертикальном звене. Полку отодвигаем от
 * крайней точки не меньше чем на `assocDetourInset`; если на новом месте
 * полка задевает препятствие — оставляем маршрут как есть.
 */
function widenAssociationDetour(points, obstacles) {
  if (!points || points.length !== 4) return points;
  const [p0, p1, p2, p3] = points;
  const firstVertical = Math.abs(p0[0] - p1[0]) < 0.5;
  const lastVertical = Math.abs(p2[0] - p3[0]) < 0.5;
  const middleHorizontal = Math.abs(p1[1] - p2[1]) < 0.5;
  if (!firstVertical || !lastVertical || !middleHorizontal) return points;
  const fromStart = p1[1] - p0[1];
  const fromEnd = p2[1] - p3[1];
  if (fromStart * fromEnd <= 0) return points;            // крайние звенья в разные стороны
  const dir = fromStart > 0 ? 1 : -1;                      // 1 — обход снизу, -1 — сверху
  const edgeY = dir > 0 ? Math.max(p0[1], p3[1]) : Math.min(p0[1], p3[1]);
  const lead = Math.abs(p1[1] - edgeY);
  if (lead >= LAYOUT.assocDetourInset - 0.01) return points;
  const y = edgeY + dir * LAYOUT.assocDetourInset;
  const widened = [[p0[0], p0[1]], [p1[0], y], [p2[0], y], [p3[0], p3[1]]];
  return polylineHitsRects(widened, obstacles) ? points : widened;
}

/**
 * Грань артефакта, обращённая к процессу: у вынесенного за пул артефакта это
 * сторона, противоположная `.положение` (`b` — база под пулом — встречает
 * стрелку ВЕРХНЕЙ гранью).
 */
const ARTIFACT_FACING_SIDE = Object.freeze({ t: 'b', b: 't', l: 'r', r: 'l' });

/** Центр грани `side` прямоугольника `box` — якорь ассоциации. */
function faceCenterOf(box, side) {
  if (side === 't') return [box.x + box.width / 2, box.y];
  if (side === 'b') return [box.x + box.width / 2, box.y + box.height];
  if (side === 'l') return [box.x, box.y + box.height / 2];
  return [box.x + box.width, box.y + box.height / 2];
}

/** Ассоциация артефакта и её владелец: `dataOutputAssocs` и `dataInputAssocs`. */
function artifactAssocLink(process, refId) {
  for (const node of collectAllNodes(process.flowNodes)) {
    for (const assoc of node.dataOutputAssocs || []) {
      if (assoc.targetRef === refId) return { owner: node, assoc, artifactIsSource: false };
    }
    for (const assoc of node.dataInputAssocs || []) {
      if (assoc.sourceRef === refId) return { owner: node, assoc, artifactIsSource: true };
    }
  }
  return null;
}

/**
 * Не наезжает ли перенесённый артефакт (фигура или подпись) на другой
 * артефакт/комментарий: вынесенные артефакты делят борт пула, и сдвиг одного
 * не имеет права лечь на соседа.
 */
function artifactShiftBlocked(model, process, refId, box, label) {
  const others = [];
  for (const other of [...(process.dataObjectRefs || []), ...(process.dataStores || [])]) {
    if (!other || other.id === refId || !other.bounds) continue;
    others.push(other.bounds);
    if (other.labelPos) others.push(other.labelPos);
  }
  if (model.collaboration) {
    for (const ta of model.collaboration.textAnnotations || []) {
      if (ta && ta.bounds) others.push(ta.bounds);
    }
  }
  const rects = label ? [box, label] : [box];
  const hit = (a, b) => a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
  return rects.some(a => others.some(b => hit(a, b)));
}

/**
 * D93: артефакт, вынесенный ЗА пределы процесса, встаёт туда, куда пришла
 * стрелка ассоциации.
 *
 * Пока артефакт стоит под центром владельца, стрелка обходит препятствия и,
 * выйдя на уровень артефакта, идёт вдоль его грани ещё одним отрезком
 * (КАСКО: `DataOutputAssociation_2` — `… → (58.5;1535.5) → (288;1535.5)`).
 * Вынесенный артефакт ничем не закреплён: сдвигаем его вдоль борта пула на ту
 * ось, по которой пришла стрелка (угол `corner` перед последним отрезком:
 * `x` для низа/верха, `y` для левого/правого борта). Последний отрезок
 * исчезает — стрелка входит в грань, обращённую к процессу, по нормали.
 *
 * Артефакт ВНУТРИ процесса (`.внутри-дорожки да` — так ставятся данные и
 * комментарий по умолчанию) пасс не трогает: там своё правило (D57).
 */
function alignOutsideArtifacts(model, process) {
  if (!process || !process.bounds) return;
  const nodeById = new Map();
  for (const node of collectAllNodes(process.flowNodes)) nodeById.set(node.id, node);

  const artifacts = [
    ...(process.dataObjectRefs || []).map(ref => ({ ref, tag: 'dataObjectReference' })),
    ...(process.dataStores || []).map(ref => ({ ref, tag: 'dataStoreReference' })),
  ];

  for (const { ref, tag } of artifacts) {
    if (!ref || !ref.bounds || ref.insideLane !== false) continue;
    const link = artifactAssocLink(process, ref.id);
    if (!link || !link.owner || !link.owner.bounds) continue;

    const side = ref.side || (tag === 'dataStoreReference' ? 'b' : 't');
    const facing = ARTIFACT_FACING_SIDE[side];
    if (!facing) continue;
    const vertical = facing === 't' || facing === 'b';

    const ownerNode = nodeById.get(link.owner.id) || link.owner;
    const refNode = { id: ref.id, tag, bounds: ref.bounds };
    const seen = new Set();

    // До четырёх проб: сдвиг меняет сетку линий маршрутизатора, и стрелка
    // может «вернуться» на другую полосу.
    for (let step = 0; step < 4; step++) {
      const box = ref.bounds;
      seen.add(Math.round(box.x * 1000) + ':' + Math.round(box.y * 1000));
      const source = link.artifactIsSource ? refNode : ownerNode;
      const target = link.artifactIsSource ? ownerNode : refNode;
      const route = routeAssociation(model, process, source, target, ownerNode);
      if (!route || route.length < 2) break;

      const end = link.artifactIsSource ? route[0] : route[route.length - 1];
      const corner = link.artifactIsSource ? route[1] : route[route.length - 2];
      const face = faceCenterOf(box, facing);
      const onFace = Math.abs(end[0] - face[0]) < 0.5 && Math.abs(end[1] - face[1]) < 0.5;
      const normal = vertical
        ? Math.abs(corner[0] - end[0]) < 0.5
        : Math.abs(corner[1] - end[1]) < 0.5;
      if (onFace && normal) break;

      // Ось, по которой стрелка пришла на уровень артефакта.
      const dx = vertical ? corner[0] - (box.x + box.width / 2) : 0;
      const dy = vertical ? 0 : corner[1] - (box.y + box.height / 2);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) break;

      const next = { x: box.x + dx, y: box.y + dy, width: box.width, height: box.height };
      const key = Math.round(next.x * 1000) + ':' + Math.round(next.y * 1000);
      if (seen.has(key)) break;
      const label = artifactLabelPos(ref, ownerNode, next);
      if (artifactShiftBlocked(model, process, ref.id, next, label)) break;

      box.x = next.x;
      box.y = next.y;
      placeArtifactLabel(ref, ownerNode);
    }
  }
}

function refreshAssocWaypoints(process, model) {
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
      a.waypoints = routeAssociation(model, process, source, target, source);
    }
    for (const a of node.dataInputAssocs || []) {
      const source = nodesById.get(a.sourceRef);
      const target = nodesById.get(node.id);
      if (!source || !target || !source.bounds || !target.bounds) continue;
      a.waypoints = routeAssociation(model, process, source, target, target);
    }
  }

  // Ассоциации между узлами процесса (`ассоциация = --> <ид>`).
  for (const a of process.associations || []) {
    const source = nodesById.get(a.sourceRef);
    const target = nodesById.get(a.targetRef);
    if (!source || !target || !source.bounds || !target.bounds) continue;
    a.waypoints = routeAssociation(model, process, source, target, null);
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

  // Отрезки, перечёркивающие подпись в позиции `x`.
  const blockingAt = (label, x) => {
    const box = labelBox(label, x);
    return segments.filter(segment => intersects(box, segmentBox(segment)));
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
          ? Math.max(...blocking.map(segment => segmentBox(segment).x + segmentBox(segment).width + GAP))
          : Math.min(...blocking.map(segment => segmentBox(segment).x - GAP - label.width));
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

  const processOfNode = (nodeId) => {
    for (const process of model.processes) {
      const ids = new Set();
      collectNodeIds(process.flowNodes, ids);
      if (ids.has(nodeId)) return process;
    }
    return null;
  };
  const ownerOfNode = (node) => (node && node.tag !== 'textAnnotation' &&
    node.tag !== 'participant') ? node : null;
  for (const a of collab.associations) {
    const s = nodesById.get(a.sourceRef);
    const t = nodesById.get(a.targetRef);
    if (!s || !t || !s.bounds || !t.bounds) continue;
    const process = processOfNode(a.sourceRef) || processOfNode(a.targetRef) ||
      model.processes[0] || null;
    if (!process) {
      a.waypoints = assocWaypoints(s, t);
      continue;
    }
    const owner = ownerOfNode(s) || ownerOfNode(t);
    a.waypoints = routeAssociation(model, process, s, t, owner);
  }

  const routes = messageFlowRoutes(model, nodesById);
  for (const mf of collab.messageFlows) {
    if (routes.has(mf.id)) mf.waypoints = routes.get(mf.id);
  }
}
