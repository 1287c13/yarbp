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


// ==== Ортогональный маршрутизатор с обходом препятствий (D87, D90) ====
//
// Один общий маршрутизатор для трасс, которым мало «прямой по центрам граней»:
// connection-ассоциации (D90) и message flow по крайнему коридору (D87).
// Строит ортогональный путь минимальной «цены» (`число изгибов * BIG + длина`)
// по сетке Хана: линии-кандидаты — края препятствий ± зазор, якоря концов и
// (по требованию) ось коридора. Препятствия — прямоугольники; касание грани
// препятствия разрешено, проход сквозь внутренность — нет.

const ROUTE_EPS = 0.01;
const ROUTE_BEND_COST = 10000;
const ROUTE_DIRS = ['r', 'l', 'd', 'u'];

function routeAxisOf(dir) {
  return dir === 'l' || dir === 'r' ? 'h' : 'v';
}

function routeDeltaOf(dir) {
  if (dir === 'r') return [1, 0];
  if (dir === 'l') return [-1, 0];
  if (dir === 'd') return [0, 1];
  return [0, -1];
}

function roundCoord(value) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Точки-анкеры на гранях прямоугольника: центр и отступы от углов.
 * `side` — грань, на которой стоит точка ('l','r','t','b').
 */
export function facePoints(box, inset = 12) {
  const points = [];
  const w = box.width || 0;
  const h = box.height || 0;
  const add = (side, x, y) => points.push({ x, y, side });
  const ix = Math.min(inset, Math.max(1, w / 2 - 1));
  const iy = Math.min(inset, Math.max(1, h / 2 - 1));
  const xs = [box.x + ix, box.x + w / 2, box.x + w - ix];
  const ys = [box.y + iy, box.y + h / 2, box.y + h - iy];
  for (const x of xs) {
    add('t', x, box.y);
    add('b', x, box.y + h);
  }
  for (const y of ys) {
    add('l', box.x, y);
    add('r', box.x + w, y);
  }
  const seen = new Set();
  return points.filter(point => {
    const key = point.side + ':' + roundCoord(point.x) + ':' + roundCoord(point.y);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Направление движения, которым трасса входит в грань `side`. */
export function arrivalDirOfSide(side) {
  if (side === 't') return 'd';
  if (side === 'b') return 'u';
  if (side === 'l') return 'r';
  return 'l';
}

/**
 * Ортогональный маршрут между наборами стартовых и конечных якорей.
 *
 * options:
 *   starts: [{ x, y, dir? }]  — `dir` ограничивает первый шаг; без `dir` —
 *                               любой свободный (в т.ч. вдоль грани источника);
 *   ends:   [{ x, y, dir }]   — `dir` — направление последнего отрезка
 *                               (вход в грань по нормали: 'd' в верхнюю и т.п.);
 *   obstacles: [{ x1, y1, x2, y2 }] — прямоугольники (в т.ч. сами концы);
 *   clearance: зазор линий-кандидатов от препятствий (по умолчанию 12);
 *   viaX: ось вертикали, которую путь обязан пройти вертикальным отрезком.
 *
 * Возвращает массив точек [[x,y],…] от старта до конца или null.
 */
export function routeOrthogonal(options) {
  const obstacles = [];
  for (const rect of options.obstacles || []) {
    const x1 = Math.min(rect.x1, rect.x2);
    const x2 = Math.max(rect.x1, rect.x2);
    const y1 = Math.min(rect.y1, rect.y2);
    const y2 = Math.max(rect.y1, rect.y2);
    if (x2 - x1 <= ROUTE_EPS || y2 - y1 <= ROUTE_EPS) continue;
    obstacles.push({ x1, y1, x2, y2 });
  }
  const starts = (options.starts || [])
    .filter(s => s && Number.isFinite(s.x) && Number.isFinite(s.y));
  const ends = (options.ends || [])
    .filter(e => e && Number.isFinite(e.x) && Number.isFinite(e.y));
  if (!starts.length || !ends.length) return null;

  const clearance = options.clearance !== undefined ? options.clearance : 12;
  const viaX = Number.isFinite(options.viaX) ? options.viaX : null;

  const xSet = new Set();
  const ySet = new Set();
  const addX = value => xSet.add(roundCoord(value));
  const addY = value => ySet.add(roundCoord(value));
  for (const start of starts) {
    addX(start.x); addY(start.y);
    if (!start.dir) {
      addX(start.x - clearance); addX(start.x + clearance);
      addY(start.y - clearance); addY(start.y + clearance);
    }
  }
  for (const end of ends) { addX(end.x); addY(end.y); }
  for (const o of obstacles) {
    addX(o.x1 - clearance); addX(o.x2 + clearance);
    addY(o.y1 - clearance); addY(o.y2 + clearance);
  }
  if (viaX !== null) addX(viaX);

  const xs = [...xSet].sort((a, b) => a - b);
  const ys = [...ySet].sort((a, b) => a - b);
  const nx = xs.length;
  const ny = ys.length;
  if (nx < 2 || ny < 2) return null;

  const xIndex = new Map();
  xs.forEach((value, index) => xIndex.set(value, index));
  const yIndex = new Map();
  ys.forEach((value, index) => yIndex.set(value, index));

  const firstGreater = (arr, value) => {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] <= value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const lastLess = (arr, value) => firstGreater(arr, value) - 1;

  const stride = nx + 1;
  const height = ny + 1;
  const diffH = new Int32Array(stride * height);
  const diffV = new Int32Array(stride * height);
  const markRect = (diff, i1, i2, j1, j2) => {
    if (i1 < 0) i1 = 0;
    if (j1 < 0) j1 = 0;
    if (i2 > nx - 1) i2 = nx - 1;
    if (j2 > ny - 1) j2 = ny - 1;
    if (i1 > i2 || j1 > j2) return;
    diff[j1 * stride + i1] += 1;
    if (i2 + 1 < stride) diff[j1 * stride + (i2 + 1)] -= 1;
    if (j2 + 1 < height) diff[(j2 + 1) * stride + i1] -= 1;
    if (j2 + 1 < height && i2 + 1 < stride) diff[(j2 + 1) * stride + (i2 + 1)] += 1;
  };

  for (const o of obstacles) {
    // Горизонтальные рёбра: ряд iy (y строго внутри), ребро ix задевает (x1,x2).
    {
      const j1 = firstGreater(ys, o.y1 + ROUTE_EPS);
      const j2 = lastLess(ys, o.y2 - ROUTE_EPS);
      let i1 = firstGreater(xs, o.x1 + ROUTE_EPS) - 1;
      let i2 = lastLess(xs, o.x2 - ROUTE_EPS);
      i1 = Math.max(0, i1);
      i2 = Math.min(nx - 2, i2);
      markRect(diffH, i1, i2, j1, j2);
    }
    // Вертикальные рёбра: колонка ix (x строго внутри), ребро iy.
    {
      const i1 = firstGreater(xs, o.x1 + ROUTE_EPS);
      const i2 = lastLess(xs, o.x2 - ROUTE_EPS);
      let j1 = firstGreater(ys, o.y1 + ROUTE_EPS) - 1;
      let j2 = lastLess(ys, o.y2 - ROUTE_EPS);
      j1 = Math.max(0, j1);
      j2 = Math.min(ny - 2, j2);
      markRect(diffV, i1, i2, j1, j2);
    }
  }

  const blockedH = new Uint8Array(nx * ny);
  const blockedV = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let hVal = diffH[j * stride + i];
      if (j > 0) hVal += diffH[(j - 1) * stride + i];
      if (i > 0) hVal += diffH[j * stride + (i - 1)];
      if (j > 0 && i > 0) hVal -= diffH[(j - 1) * stride + (i - 1)];
      diffH[j * stride + i] = hVal;
      if (hVal > 0 && i < nx - 1) blockedH[j * nx + i] = 1;

      let vVal = diffV[j * stride + i];
      if (j > 0) vVal += diffV[(j - 1) * stride + i];
      if (i > 0) vVal += diffV[j * stride + (i - 1)];
      if (j > 0 && i > 0) vVal -= diffV[(j - 1) * stride + (i - 1)];
      diffV[j * stride + i] = vVal;
      if (vVal > 0 && j < ny - 1) blockedV[j * nx + i] = 1;
    }
  }

  const viaModes = viaX !== null ? 2 : 1;
  const dirCount = 4;
  const statesPerNode = dirCount * viaModes;
  const totalStates = nx * ny * statesPerNode;
  const dist = new Float64Array(totalStates).fill(Infinity);
  const parent = new Int32Array(totalStates).fill(-1);
  const stateIndex = (ix, iy, dirIdx, via) =>
    (((iy * nx + ix) * dirCount + dirIdx) * viaModes) + via;
  const decodeState = (state) => {
    const via = viaModes === 2 ? state & 1 : 0;
    let rest = viaModes === 2 ? (state - via) / 2 : state;
    const dirIdx = rest % dirCount;
    rest = (rest - dirIdx) / dirCount;
    const iy = Math.floor(rest / nx);
    const ix = rest - iy * nx;
    return { ix, iy, dirIdx, via };
  };
  const dirIdxOf = dir => ROUTE_DIRS.indexOf(dir);

  const heapCost = [];
  const heapState = [];
  const heapPush = (cost, state) => {
    let index = heapCost.length;
    heapCost.push(cost);
    heapState.push(state);
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      if (heapCost[parentIndex] <= heapCost[index]) break;
      const keepCost = heapCost[parentIndex];
      const keepState = heapState[parentIndex];
      heapCost[parentIndex] = heapCost[index];
      heapState[parentIndex] = heapState[index];
      heapCost[index] = keepCost;
      heapState[index] = keepState;
      index = parentIndex;
    }
  };
  const heapPop = () => {
    const state = heapState[0];
    const cost = heapCost[0];
    const lastCost = heapCost.pop();
    const lastState = heapState.pop();
    if (heapCost.length) {
      heapCost[0] = lastCost;
      heapState[0] = lastState;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < heapCost.length && heapCost[left] < heapCost[smallest]) smallest = left;
        if (right < heapCost.length && heapCost[right] < heapCost[smallest]) smallest = right;
        if (smallest === index) break;
        const keepCost = heapCost[smallest];
        const keepState = heapState[smallest];
        heapCost[smallest] = heapCost[index];
        heapState[smallest] = heapState[index];
        heapCost[index] = keepCost;
        heapState[index] = keepState;
        index = smallest;
      }
    }
    return { cost, state };
  };

  // Стартовые шаги: из якоря в соседнюю линию сетки по направлению (или по
  // любому свободному, если направление не задано).
  for (const start of starts) {
    const sx = roundCoord(start.x);
    const sy = roundCoord(start.y);
    const ix = xIndex.get(sx);
    const iy = yIndex.get(sy);
    if (ix === undefined || iy === undefined) continue;
    const dirs = start.dir ? [start.dir] : ROUTE_DIRS;
    for (const dir of dirs) {
      let nix = ix, niy = iy;
      if (dir === 'r') nix += 1;
      else if (dir === 'l') nix -= 1;
      else if (dir === 'd') niy += 1;
      else niy -= 1;
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
      let blocked;
      if (dir === 'r') blocked = blockedH[iy * nx + ix];
      else if (dir === 'l') blocked = blockedH[iy * nx + (ix - 1)];
      else if (dir === 'd') blocked = blockedV[iy * nx + ix];
      else blocked = blockedV[(iy - 1) * nx + ix];
      if (blocked) continue;
      const len = Math.abs(xs[nix] - xs[ix]) + Math.abs(ys[niy] - ys[iy]);
      if (len <= ROUTE_EPS) continue;
      const via = viaModes === 2 && (dir === 'u' || dir === 'd') &&
        Math.abs(xs[ix] - viaX) <= 0.01 ? 1 : 0;
      const state = stateIndex(nix, niy, dirIdxOf(dir), via);
      if (len < dist[state]) {
        dist[state] = len;
        parent[state] = -2;
        heapPush(len, state);
      }
    }
  }

  const endAt = new Map();
  for (const end of ends) {
    const ix = xIndex.get(roundCoord(end.x));
    const iy = yIndex.get(roundCoord(end.y));
    if (ix === undefined || iy === undefined) continue;
    if (!end.dir) continue;
    const key = ix + '|' + iy + '|' + end.dir;
    if (!endAt.has(key)) endAt.set(key, end);
  }

  let goalState = -1;
  while (heapCost.length) {
    const popped = heapPop();
    const cost = popped.cost;
    const state = popped.state;
    if (cost > dist[state] + 1e-9) continue;
    const current = decodeState(state);
    const dir = ROUTE_DIRS[current.dirIdx];
    const key = current.ix + '|' + current.iy + '|' + dir;
    if (endAt.has(key) && (viaX === null || current.via === 1)) {
      goalState = state;
      break;
    }
    for (const nextDir of ROUTE_DIRS) {
      let nix = current.ix, niy = current.iy;
      if (nextDir === 'r') nix += 1;
      else if (nextDir === 'l') nix -= 1;
      else if (nextDir === 'd') niy += 1;
      else niy -= 1;
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
      let blocked;
      if (nextDir === 'r') blocked = blockedH[current.iy * nx + current.ix];
      else if (nextDir === 'l') blocked = blockedH[current.iy * nx + (current.ix - 1)];
      else if (nextDir === 'd') blocked = blockedV[current.iy * nx + current.ix];
      else blocked = blockedV[(current.iy - 1) * nx + current.ix];
      if (blocked) continue;
      const len = Math.abs(xs[nix] - xs[current.ix]) +
        Math.abs(ys[niy] - ys[current.iy]);
      if (len <= ROUTE_EPS) continue;
      const bend = routeAxisOf(nextDir) === routeAxisOf(dir) ? 0 : ROUTE_BEND_COST;
      const nextVia = viaModes === 2 && (nextDir === 'u' || nextDir === 'd') &&
        Math.abs(xs[current.ix] - viaX) <= 0.01 ? 1 : current.via;
      const nextState = stateIndex(nix, niy, dirIdxOf(nextDir), nextVia);
      const nextCost = cost + len + bend;
      if (nextCost + 1e-9 < dist[nextState]) {
        dist[nextState] = nextCost;
        parent[nextState] = state;
        heapPush(nextCost, nextState);
      }
    }
  }

  if (goalState < 0) return null;

  const points = [];
  let state = goalState;
  let guard = 0;
  while (state >= 0 && guard++ < totalStates + 10) {
    const cur = decodeState(state);
    points.push([xs[cur.ix], ys[cur.iy]]);
    const prev = parent[state];
    if (prev === -2) {
      const delta = routeDeltaOf(ROUTE_DIRS[cur.dirIdx]);
      points.push([xs[cur.ix - delta[0]], ys[cur.iy - delta[1]]]);
      break;
    }
    if (prev < 0) break;
    state = prev;
  }
  points.reverse();

  // Подставляем точные координаты якорей (сетка округляет до 0.001).
  const exactOf = new Map();
  for (const start of starts) {
    exactOf.set(roundCoord(start.x) + '|' + roundCoord(start.y), [start.x, start.y]);
  }
  for (const end of ends) {
    exactOf.set(roundCoord(end.x) + '|' + roundCoord(end.y), [end.x, end.y]);
  }
  if (points.length) {
    const firstKey = roundCoord(points[0][0]) + '|' + roundCoord(points[0][1]);
    if (exactOf.has(firstKey)) points[0] = exactOf.get(firstKey);
    const lastPoint = points[points.length - 1];
    const lastKey = roundCoord(lastPoint[0]) + '|' + roundCoord(lastPoint[1]);
    if (exactOf.has(lastKey)) points[points.length - 1] = exactOf.get(lastKey);
  }

  return simplifyWaypoints(points);
}

/**
 * Пересекает ли ломаная внутренность какого-либо прямоугольника (касание граней
 * не считается; для тонких прямоугольников-потоков совпадение линии — считается).
 */
export function polylineHitsRects(points, rects, tolerance = 0.01) {
  if (!points || points.length < 2) return false;
  for (let i = 0; i + 1 < points.length; i++) {
    const x1 = points[i][0];
    const y1 = points[i][1];
    const x2 = points[i + 1][0];
    const y2 = points[i + 1][1];
    if (Math.abs(x1 - x2) < 0.01) {
      const yLo = Math.min(y1, y2);
      const yHi = Math.max(y1, y2);
      for (const r of rects) {
        if (x1 <= r.x1 + tolerance || x1 >= r.x2 - tolerance) continue;
        if (yHi <= r.y1 + tolerance || yLo >= r.y2 - tolerance) continue;
        return true;
      }
    } else if (Math.abs(y1 - y2) < 0.01) {
      const xLo = Math.min(x1, x2);
      const xHi = Math.max(x1, x2);
      for (const r of rects) {
        if (y1 <= r.y1 + tolerance || y1 >= r.y2 - tolerance) continue;
        if (xHi <= r.x1 + tolerance || xLo >= r.x2 - tolerance) continue;
        return true;
      }
    }
  }
  return false;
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