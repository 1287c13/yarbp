import { sizeFor, LABEL_CHAR_WIDTH } from '../../shared/bpmnModel/definitions.js';
import { LAYOUT } from './layoutConfig.js';

// Поля подписи внутри задачи: эталонные координаты — в кейсах
// `notes/cases/bpmn-golden/` (сверка `tests/bpmn_golden.py`). Ширина переноса —
// `width - 2 * TASK_LABEL_PADDING`, высота — строки × строка + столько же.
const TASK_LABEL_PADDING = 8;

/**
 * Теги событий, у которых подпись стоит под кружком и является контентом.
 *
 * Набор нужен двум сторонам: раскладке (резерв под подписью, `eventLabelReserve`)
 * и ключу кэша раскладки (новая подпись меняет резерв — см. `structuralKey`).
 */
export const LABELED_EVENT_TAGS = new Set([
  'startEvent', 'endEvent', 'intermediateCatchEvent', 'intermediateThrowEvent',
]);


export function collectAllNodes(nodes) {
  const result = [];
  for (const node of nodes) {
    result.push(node);
    if (node.children && node.children.length) {
      result.push(...collectAllNodes(node.children));
    }
  }
  return result;
}

export function collectNodesById(nodes, map) {
  for (const node of nodes) {
    map.set(node.id, node);
    if (node.children && node.children.length) {
      collectNodesById(node.children, map);
    }
  }
}

export function collectNodeIds(nodes, out) {
  for (const node of nodes) {
    out.add(node.id);
    if (node.children && node.children.length) {
      collectNodeIds(node.children, out);
    }
  }
}

export function findNodeById(nodes, id) {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.children && n.children.length) {
      const r = findNodeById(n.children, id);
      if (r) return r;
    }
  }
  return null;
}


export function findAssocOwner(process, targetRef) {
  const check = (nodes) => {
    for (const n of nodes) {
      for (const a of n.dataOutputAssocs || []) {
        if (a.targetRef === targetRef) return n;
      }
      for (const a of n.dataInputAssocs || []) {
        if (a.sourceRef === targetRef) return n;
      }
      if (n.children && n.children.length) {
        const r = check(n.children);
        if (r) return r;
      }
    }
    return null;
  };
  return check(process.flowNodes);
}

export function findAssocOwnerAll(model, targetRef) {
  for (const proc of model.processes) {
    const owner = findAssocOwner(proc, targetRef);
    if (owner) return owner;
  }
  const collab = model.collaboration;
  if (collab) {
    for (const a of collab.associations) {
      if (a.targetRef === targetRef) {
        for (const proc of model.processes) {
          const found = findNodeById(proc.flowNodes, a.sourceRef);
          if (found) return found;
        }
      }
    }
  }
  return null;
}


/**
 * Разбивает текст на строки шириной `perLine` символов.
 *
 * Перенос по словам; слово длиннее строки рвётся по символам — иначе одна
 * «строка» уводит плашку далеко за предел и наезжает на соседей.
 */
function wrapLines(text, perLine) {
  const limit = Math.max(1, perLine);
  const lines = [];

  for (const paragraph of String(text === null || text === undefined ? '' : text)
    .split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }

    let line = '';
    for (const word of words) {
      const pieces = word.length > limit
        ? word.match(new RegExp('.{1,' + limit + '}', 'g'))
        : [word];
      for (const piece of pieces) {
        if (!line) {
          line = piece;
        } else if (line.length + 1 + piece.length <= limit) {
          line += ' ' + piece;
        } else {
          lines.push(line);
          line = piece;
        }
      }
    }
    if (line) lines.push(line);
  }

  return lines;
}


/**
 * Имя участника в одну-две строки.
 *
 * bpmn.io переносит сам, но по своим метрикам и без баланса: на нашем имени
 * получалось «…занимающим больше двух» / «строк». Режем по словам ближе к
 * половине — так обе строки читаются.
 */
export function splitPoolName(name, availableHeight) {
  const text = String(name === null || name === undefined ? '' : name).trim();
  if (!text) return [];

  // Влезает в одну строку по высоте пула — не трогаем: режем только то, что
  // действительно не помещается.
  const singleWidth = text.length * LABEL_CHAR_WIDTH + 2 * POOL_LABEL_PAD;
  if (singleWidth <= availableHeight) return [text];

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2) return [text];

  const target = Math.ceil(text.length / 2);

  const lines = [];
  let current = '';
  for (const word of words) {
    if (current && current.length + 1 + word.length > target && lines.length === 0) {
      lines.push(current);
      current = word;
      continue;
    }
    current = current ? current + ' ' + word : word;
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Высота пула под имя участника.
 *
 * bpmn.io рисует имя ПОВЁРНУТЫМ в жёсткой полосе 30 px (`renderLaneLabel`,
 * `height: 30`) и переносит текст по **высоте** пула (`box.width =
 * getHeight(element)`). Значит место под длинное имя добавляется высотой пула,
 * а не шириной шапки: расширение контура влево давало только пустую полосу.
 *
 * Две строки — максимум, который читается в полосе 30 px (2 × 19 = 38 px, чуть
 * больше полосы). Поэтому высота = ширина самой длинной строки.
 */
export const POOL_LABEL_LINE = 19;   // строка имени пула в bpmn-js (замер)
export const POOL_LABEL_PAD = 6;

export function poolNameHeight(lines, minHeight) {
  if (!lines.length) return minHeight;
  const longest = lines.reduce((acc, line) => Math.max(acc, line.length), 0);
  return Math.max(minHeight, longest * LABEL_CHAR_WIDTH + 2 * POOL_LABEL_PAD);
}

/**
 * Высота задачи по её подписи.
 *
 * Ширина задачи фиксированная (100 px, как в bpmn.io): длинный текст не
 * растягивает фигуру и всю схему вширь, а переносится внутри. Но и обрезать
 * его нельзя — поэтому высота растёт на столько строк, сколько нужно тексту.
 * Ширина при этом не меняется.
 *
 * Оценщик тот же, что у плашек (`LABEL_CHAR_WIDTH`, тот же `wrapLines`), и
 * те же поля, что проверяет раскладка: 8 px с каждой стороны по горизонтали и
 * 8 px по вертикали.
 */
export function taskLabelHeight(text, width) {
  const source = String(text === null || text === undefined ? '' : text).trim();
  if (!source) return 0;

  const perLine = Math.max(1,
    Math.floor((width - 2 * TASK_LABEL_PADDING) / LABEL_CHAR_WIDTH));
  const lines = wrapLines(source, perLine).length;
  return lines * LAYOUT.labelLineHeight + 2 * (TASK_LABEL_PADDING / 2);
}

/**
 * Размер текстовой плашки: длинный текст переносится, ширина не растёт.
 *
 * Перебираем, во сколько строк плашку сверстать, и берём вариант с наименьшей
 * площадью (при равенстве — с меньшим числом строк): «одна широкая строка» и
 * «три узких» дают разную площадь, а для схемы выгоднее компактная плашка.
 *
 * `minWidth` — нижняя граница ширины (комментарий не уже 100 px),
 * `maxWidth` — верхняя: шире плашку не делаем ни при каком тексте.
 */
export function textBlockSize(text, options = {}) {
  const charWidth  = options.charWidth  || LABEL_CHAR_WIDTH;
  const lineHeight = options.lineHeight || LAYOUT.labelLineHeight;
  const padX       = options.paddingX   || 0;
  const padY       = options.paddingY   || 0;
  const minWidth   = options.minWidth   || 0;
  const maxWidth   = options.maxWidth   || LAYOUT.edgeLabelMaxWidth;
  // Подписи на схеме верстаются «широко»: меньше строк важнее компактной
  // площади. Минимум площади выбирал узкую колонку для коротких повторяющихся
  // слов — «тест тест тест» превращалось в столбик 36×49 и ломало рендер.
  const preferFewLines = options.preferFewLines === true;

  const perLineMax = Math.max(1, Math.floor((maxWidth - 2 * padX) / charWidth));
  const source = String(text === null || text === undefined ? '' : text);

  // Перебираем ширину переноса, а не число строк: так слово, которое влезает
  // целиком, никогда не рвётся посередине («тестовы / й текст»). Режем по
  // символам только если самое длинное слово шире предела.
  const words = source.split(/\s+/).filter(Boolean);
  const longestWord = words.reduce((acc, word) => Math.max(acc, word.length), 1);
  const firstPerLine = longestWord > perLineMax ? 1 : Math.min(longestWord, perLineMax);

  let best = null;
  for (let perLine = firstPerLine; perLine <= perLineMax; perLine++) {
    const wrapped = wrapLines(source, perLine);
    const longest = wrapped.reduce((acc, line) => Math.max(acc, line.length), 1);
    const width  = Math.max(minWidth, Math.ceil(longest * charWidth) + 2 * padX);
    const height = wrapped.length * lineHeight + 2 * padY;
    const area = width * height;

    const better = !best || (preferFewLines
      ? (wrapped.length < best.lines ||
         (wrapped.length === best.lines && width < best.width - 0.5))
      : (area < best.area - 0.5 ||
         (Math.abs(area - best.area) <= 0.5 && wrapped.length < best.lines)));

    if (better) {
      best = { area, width, height, lines: wrapped.length };
    }
  }

  return { width: best.width, height: best.height, lines: best.lines };
}


/**
 * Размер текстовой аннотации по её тексту.
 *
 * Раньше рамка комментария была фиксированной (100×30), и текст длиннее
 * «Заказ собран» либо вылезал за рамку, либо обрезался: bpmn.io рисует
 * аннотацию строго по `dc:Bounds`. Теперь рамка верстается по тексту.
 *
 * Перенос выбирается перебором (`textBlockSize`), а не «по пределу ширины»:
 * перенос по `textAnnotationMaxWidth` набивал первую строку под завязку и
 * оставлял во второй одно слово — рамка 231 px при тексте «Срок согласования —
 * два рабочих дня» (`bpmn_travel_booking`) на две строки, где вторая — «дня»,
 * и весь правый низ плашки был пустым. Перебор даёт две РАВНЫЕ строки и рамку
 * по самой длинной из них (136 px).
 *
 * Строки важнее площади: `preferFewLines` держит минимальное число строк и
 * лишь внутри него сжимает ширину. Узкая высокая плашка читается хуже и растит
 * пул в высоту, поэтому «минимум площади» здесь не годится.
 */
export function annotationSize(text) {
  const size = textBlockSize(text, {
    charWidth:    LABEL_CHAR_WIDTH,
    lineHeight:   LAYOUT.textAnnotationLineHeight,
    paddingX:     LAYOUT.textAnnotationPaddingX,
    paddingY:     LAYOUT.textAnnotationPaddingY,
    minWidth:     LAYOUT.textAnnotationWidth,
    maxWidth:     LAYOUT.textAnnotationMaxWidth,
    preferFewLines: true,
  });

  return {
    width: Math.min(LAYOUT.textAnnotationMaxWidth,
      Math.max(LAYOUT.textAnnotationWidth, size.width)),
    height: Math.max(LAYOUT.textAnnotationHeight, size.height),
    lines: size.lines,
  };
}


/** Размер плашки подписи потока (подпись ветки/условия на стрелке). */
export function edgeLabelSize(text) {
  return textBlockSize(text, {
    lineHeight: LAYOUT.labelLineHeight,
    paddingX:   LAYOUT.edgeLabelPaddingX,
    paddingY:   LAYOUT.edgeLabelPaddingY,
    maxWidth:   LAYOUT.edgeLabelMaxWidth,
    preferFewLines: true,
  });
}


/** Размер плашки подписи шлюза (bpmn.io рисует её над ромбом). */
export function gatewayLabelSize(text) {
  return textBlockSize(text, {
    lineHeight: LAYOUT.labelLineHeight,
    paddingX:   2,
    paddingY:   1,
    maxWidth:   LAYOUT.gatewayLabelMaxWidth,
    preferFewLines: true,
  });
}


/**
 * Размер подписи события.
 *
 * bpmn.io ставит подпись события ПОД кружком, вне его габарита, поэтому рамка
 * подписи считается заранее и уходит в `dc:Bounds` — иначе позицию выбирает
 * просмотрщик и текст ложится на линию-разделитель дорожки. Ширина без
 * внутренних полей: подпись события полей не получает (как и подпись задачи).
 *
 * `maxWidth` — предел ширины по месту (промежуток между соседом и рамкой
 * контейнера): подпись, которой места в одну строку не хватает, переносится,
 * а не выезжает за контур подпроцесса. По умолчанию — `eventLabelMaxWidth`.
 */
export function eventLabelSize(text, maxWidth) {
  return textBlockSize(text, {
    lineHeight: LAYOUT.labelLineHeight,
    paddingX:   0,
    paddingY:   0,
    maxWidth:   maxWidth || LAYOUT.eventLabelMaxWidth,
    preferFewLines: true,
  });
}



/**
 * Сторона подписи артефакта относительно его фигуры.
 *
 * Вход ассоциации и подпись не должны делить одну грань: если линия входит в
 * нижнюю грань (артефакт стоит над владельцем), подпись уходит наверх, иначе
 * bpmn.io рисует её под фигурой и текст перечёркивается линией. Для входа
 * сверху и сбоку подпись остаётся под фигурой — там она линии не мешает.
 */
export function artifactLabelSide(jointSide) {
  if (jointSide === 'b') return 't';
  return 'b';
}

function sidePoint(box, side) {
  if (side === 'l') return [box.x, box.y + box.height / 2];
  if (side === 'r') return [box.x + box.width, box.y + box.height / 2];
  if (side === 't') return [box.x + box.width / 2, box.y];
  return [box.x + box.width / 2, box.y + box.height];
}

function isVerticalSide(side) {
  return side === 't' || side === 'b';
}

function centerOf(box) {
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Сторона `box`, обращённая к точке `point`. */
function facingSide(box, point) {
  const [cx, cy] = centerOf(box);
  const dx = point[0] - cx;
  const dy = point[1] - cy;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'r' : 'l';
  return dy >= 0 ? 'b' : 't';
}

/**
 * Точка входа ассоциации на артефакте — середина грани, обращённой к владельцу.
 *
 * Нужна и трассе (`assocWaypoints`), и подписи артефакта: подпись ставится на
 * противоположную сторону, поэтому вход и текст не пересекаются.
 */
export function artifactJointSide(artifactBox, ownerBox) {
  return facingSide(artifactBox, centerOf(ownerBox));
}

/** Убирает повторы и средние точки на прямой: три отрезка вместо одного не нужны. */
export function simplifyWaypoints(points) {
  const result = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && Math.abs(last[0] - point[0]) < 0.01 && Math.abs(last[1] - point[1]) < 0.01) {
      continue;
    }
    result.push(point);
  }

  let index = 1;
  while (index < result.length - 1) {
    const prev = result[index - 1];
    const current = result[index];
    const next = result[index + 1];
    const sameX = Math.abs(prev[0] - current[0]) < 0.01 && Math.abs(current[0] - next[0]) < 0.01;
    const sameY = Math.abs(prev[1] - current[1]) < 0.01 && Math.abs(current[1] - next[1]) < 0.01;
    if (sameX || sameY) result.splice(index, 1);
    else index++;
  }

  return result;
}


function routeAssoc(exit, exitSide, anchor, anchorSide) {
  if (isVerticalSide(exitSide) && isVerticalSide(anchorSide)) {
    const midY = (exit[1] + anchor[1]) / 2;
    return simplifyWaypoints([exit, [exit[0], midY], [anchor[0], midY], anchor]);
  }
  if (!isVerticalSide(exitSide) && !isVerticalSide(anchorSide)) {
    const midX = (exit[0] + anchor[0]) / 2;
    return simplifyWaypoints([exit, [midX, exit[1]], [midX, anchor[1]], anchor]);
  }
  if (isVerticalSide(exitSide)) {
    return simplifyWaypoints([exit, [exit[0], anchor[1]], anchor]);
  }
  return simplifyWaypoints([exit, [anchor[0], exit[1]], anchor]);
}


/**
 * Трасса message flow между пулами.
 *
 * Связь объявлена на задаче, а пул-приёмник выставлен под её колонку
 * (`alignMessageFlowTargets` в `layout/pipeline/stages.js`), поэтому линия идёт **строго
 * вниз** (или вверх) по центру колонки источника. Если концы не совпали по X
 * (несколько связей, ручная геометрия), остаётся прежняя ортогональная трасса.
 */
export function messageFlowWaypoints(source, target) {
  const s = boundsOf(source);
  const t = boundsOf(target);
  const sx = s.x + s.width / 2;
  const tx = t.x + t.width / 2;

  if (Math.abs(sx - tx) < 0.5) {
    if (t.y >= s.y + s.height) return [[sx, s.y + s.height], [sx, t.y]];
    if (t.y + t.height <= s.y) return [[sx, s.y], [sx, t.y + t.height]];
  }
  return simpleWaypoints(source, target);
}


/**
 * Прямая вертикаль «артефакт ↔ фигура», если артефакт стоит над/под её гранью.
 *
 * Артефакт уводят с осевой линии, когда по центру грани идёт поток
 * (`hasVerticalPort` в `layout/pipeline/stages.js`). Тогда линия «артефакт ↔ задача» шла
 * излому: от артефакта вниз, поперёк и снова вниз в ЦЕНТР грани. Из-за этого
 * ассоциация к одиночному объекту данных выходила то прямой, то ломаной — при
 * одинаковой разметке.
 *
 * Анкер ассоциации (в отличие от sequence flow) не обязан быть центром грани:
 * линия входит в грань владельца там, где стоит сам артефакт. Поэтому если X
 * артефакта попадает на грань владельца, трасса — одна вертикаль нужной длины
 * (ровно `dataObjectAbove` / `dataStoreBelow`), а излом остаётся только для
 * артефакта, вынесенного за пределы грани. Направление трассы сохраняется:
 * первая точка — источник, последняя — приёмник (по последней bpmn.io рисует
 * стрелку).
 */
function straightArtifactRoute(from, to, exitSide, anchorSide, artifactX) {
  if (!isVerticalSide(exitSide) || !isVerticalSide(anchorSide)) return null;
  return [
    [artifactX, sidePoint(from, exitSide)[1]],
    [artifactX, sidePoint(to, anchorSide)[1]],
  ];
}

/** Артефакт (объект данных, база данных) — фигура, у которой ассоциация гибкая. */
function isArtifact(node) {
  const tag = node && node.tag;
  return tag === 'dataObjectReference' || tag === 'dataStoreReference';
}


/**
 * Трасса ассоциации «узел ↔ артефакт».
 *
 * Линия входит в артефакт со стороны, обращённой к владельцу: объект данных
 * стоит над задачей — ассоциация приходит в нижнюю грань, база данных под
 * пулом — в верхнюю. Раньше сторона выбиралась «ближайшей, кроме запрещённой»
 * (запрещена была та, где bpmn.io рисует подпись), и объект данных сверху
 * получал вход справа. Теперь подпись уводится на противоположную сторону
 * (`placeArtifactLabel` в `layout/pipeline/stages.js`), а вход остаётся естественным.
 *
 * `simpleWaypoints` для этой пары не годится: он входит в ближайшую сторону и
 * не знает про подпись, а `routeAssoc` строит ортогональный обход.
 */
export function assocWaypoints(source, target) {
  const s = boundsOf(source);
  const t = boundsOf(target);

  const exitSide   = facingSide(s, centerOf(t));
  const anchorSide = facingSide(t, centerOf(s));

  // Один конец — артефакт, другой — его владелец: если артефакт стоит над/под
  // гранью владельца, трасса — одна вертикаль (см. `straightArtifactRoute`).
  if (isArtifact(source) !== isArtifact(target)) {
    const artifact = isArtifact(source) ? s : t;
    const owner = isArtifact(source) ? t : s;
    const x = artifact.x + artifact.width / 2;
    const inset = 5;
    if (x >= owner.x + inset && x <= owner.x + owner.width - inset) {
      const straight = straightArtifactRoute(s, t, exitSide, anchorSide, x);
      if (straight) return straight;
    }
  }

  return routeAssoc(sidePoint(s, exitSide), exitSide,
                    sidePoint(t, anchorSide), anchorSide);
}


/** Габарит фигуры: из DI, иначе — стандартный размер по тегу. */
export function boundsOf(node) {
  const size = sizeFor(node.tag);
  const b = node.bounds || { x: 0, y: 0 };
  return {
    x: b.x, y: b.y,
    width:  b.width  !== undefined ? b.width  : size.width,
    height: b.height !== undefined ? b.height : size.height,
  };
}

// Простая ортогональная трасса между двумя прямоугольниками: выходит из ближайшей стороны источника, входит в…
export function simpleWaypoints(source, target) {
  const s = boundsOf(source);
  const t = boundsOf(target);

  const sx = s.x + s.width / 2;
  const sy = s.y + s.height / 2;
  const tx = t.x + t.width / 2;
  const ty = t.y + t.height / 2;

  const dx = tx - sx;
  const dy = ty - sy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) return [[s.x + s.width, sy], [t.x, ty]];
    return [[s.x, sy], [t.x + t.width, ty]];
  } else {
    if (dy >= 0) return [[sx, s.y + s.height], [tx, t.y]];
    return [[sx, s.y], [tx, t.y + t.height]];
  }
}