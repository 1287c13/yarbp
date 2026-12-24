// Шаг 9 порта: финальный сдвиг изолированных фрагментов — `link_catch_roots`,
// `link_fragment`, `shift_isolated_fragments`, `event_subprocess_roots`,
// `_frag_rects`, `_role_band`, `_frag_free`, `_resolve_place`, `_place_ok`,
// `find_event_places`, `apply_event_places`.

import { EPS, SPACE } from './constants.js';
import { rectDist } from './geometry.js';
import {
  boundaryChildren, incoming, linkPairs, outgoing,
} from './step01Branches.js';
import {
  artRects, maxValid, shiftBoxes, shiftLimit, validGeo, deriveGeo,
} from './step08Bands.js';

/** Корни фрагментов — ловящие ссылки (`intermediateCatchEvent` с `.связка`). */
export function linkCatchRoots(diagram, elems) {
  return elems.filter(eid => {
    const node = diagram.nodes.get(eid);
    return node.tag === 'intermediateCatchEvent' && !!node.link;
  });
}

/**
 * Фрагмент от ловящей ссылки: обход по связям потока (и boundary, и пара
 * link throw → catch) и признак изолированности — вход извне, выброс наружу,
 * хозяин граничного события снаружи. Возвращает `[order, isolated]`.
 */
export function linkFragment(diagram, root, elems) {
  const pairs = linkPairs(diagram, elems);
  const back = new Map();
  for (const [ t, c ] of pairs) back.set(c, t);
  const inside = new Set([ root ]);
  const order = [ root ];
  let i = 0;
  while (i < order.length) {
    const e = order[i];
    i += 1;
    let tg = outgoing(diagram, e).concat(boundaryChildren(diagram, e, elems));
    if (pairs.has(e)) tg = tg.concat([ pairs.get(e) ]);
    for (const t of tg) {
      if (!inside.has(t)) {
        inside.add(t);
        order.push(t);
      }
    }
  }
  let isolated = incoming(diagram, root).length === 0;
  for (const e of order) {
    if (e !== root && incoming(diagram, e).some(s => !inside.has(s))) {
      isolated = false;                            // вход в фрагмент извне
    }
    if (e !== root && back.has(e) && !inside.has(back.get(e))) {
      isolated = false;                            // ловит выброс снаружи
    }
    if (pairs.has(e) && !inside.has(pairs.get(e))) {
      isolated = false;                            // выброс ведёт наружу
    }
    const host = diagram.nodes.get(e).attached;
    if (host && !inside.has(host)) isolated = false;
  }
  return [ order, isolated ];
}

/**
 * Финальный сдвиг изолированных фрагментов (ловящие ссылки) влево: предел
 * `shiftLimit`, затем `maxValid` (геометрия + подписи). Возвращает
 * `[boxes, log]`.
 */
export function shiftIsolatedFragments(diagram, items, fds, boxes0, arts = [], options = {}) {
  const space = options.space === undefined ? SPACE : options.space;
  const labelsOk = options.labelsOk || null;
  const attached = options.attached || new Map();

  let boxes = new Map();
  for (const [ k, v ] of boxes0) boxes.set(k, [ v[0], v[1], v[2], v[3] ]);
  const log = [];
  const elems = items.map(it => it.id);
  const frags = [];
  for (const root of linkCatchRoots(diagram, elems)) {
    const [ ids, isolated ] = linkFragment(diagram, root, elems);
    if (isolated) {
      frags.push([ Math.min(...ids.map(i => boxes.get(i)[0])), root, ids ]);
    }
  }
  frags.sort((a, b) => (a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  for (const [ , root, ids ] of frags) {
    const lim = shiftLimit(boxes, ids, 0, space);
    if (lim <= EPS) continue;
    const [ d, why ] = maxValid(fds, boxes, ids, 0, lim, arts, space,
      labelsOk, attached);
    if (d <= EPS) continue;
    boxes = shiftBoxes(boxes, ids, 0, -d);
    log.push({ frag: root, ids: ids.slice(), delta: d, why, boxes });
  }
  return [ boxes, log ];
}

/** Корни событийных подпроцессов (`triggeredByEvent`). */
export function eventSubprocessRoots(diagram, elems) {
  return elems.filter(eid => !!diagram.nodes.get(eid).triggered_by_event);
}

/** Габарит фрагмента: `[xs0, ys0, xs1, ys1]`. */
export function fragRects(boxes, ids) {
  const xs0 = Math.min(...ids.map(i => boxes.get(i)[0]));
  const ys0 = Math.min(...ids.map(i => boxes.get(i)[1]));
  const xs1 = Math.max(...ids.map(i => boxes.get(i)[0] + boxes.get(i)[2]));
  const ys1 = Math.max(...ids.map(i => boxes.get(i)[1] + boxes.get(i)[3]));
  return [ xs0, ys0, xs1, ys1 ];
}

/**
 * Границы полосы дорожки `role` по видимому содержимому (боксы и габариты
 * артефактов): `[top, bottom]`; `null` — в дорожке пусто.
 */
export function roleBand(boxes, arts, roles, role) {
  let top = null, bottom = null;
  for (const [ eid, b ] of boxes) {
    if (roles.get(eid) !== role) continue;
    top = top === null ? b[1] : Math.min(top, b[1]);
    bottom = bottom === null ? b[1] + b[3] : Math.max(bottom, b[1] + b[3]);
  }
  for (const [ host, r ] of artRects(arts, boxes)) {
    if (roles.get(host) !== role) continue;
    top = top === null ? r[1] : Math.min(top, r[1]);
    bottom = bottom === null ? r[1] + r[3] : Math.max(bottom, r[1] + r[3]);
  }
  return [ top, bottom ];
}

/** Фрагмент свободен: не ближе `space` к чужому содержимому. */
export function fragFree(boxes, ids, arts, space) {
  const rects = artRects(arts, boxes);
  const own = ids.map(i => boxes.get(i))
    .concat(rects.filter(p => ids.includes(p[0])).map(p => p[1]));
  const other = [];
  for (const [ k, b ] of boxes) {
    if (!ids.includes(k)) other.push(b);
  }
  for (const [ h, r ] of rects) {
    if (!ids.includes(h)) other.push(r);
  }
  for (const a of own) {
    for (const b of other) {
      if (rectDist(a, b) < space - EPS) return false;
    }
  }
  return true;
}

/** Точка переноса кандидата: `[x, y]` по его якорям. */
export function resolvePlace(cand, boxes, arts, roles, space) {
  const w = cand.w, h = cand.h;
  const [ side, ref ] = cand.x_anchor;
  const b = boxes.get(ref);
  const x = side === 'right' ? b[0] + b[2] + space : b[0] - space - w;
  const ya = cand.y_anchor;
  let y;
  if (ya === null) {
    y = cand.y0;                                  // своё y фрагмента
  } else if (ya[0] === 'below') {
    const bb = boxes.get(ya[1]);
    y = bb[1] + bb[3] + space;
  } else if (ya[0] === 'above') {
    const bb = boxes.get(ya[1]);
    y = bb[1] - space - h;
  } else {
    y = roleBand(boxes, arts, roles, cand.role)[0];   // верх полосы своей роли
  }
  return [ x, y ];
}

/**
 * Кандидат переноса годится: фрагмент в полосе своей дорожки, не на своём
 * прежнем месте, есть чужие элементы его дорожки по x, свободен от соседей,
 * геометрия после переноса валидна и подписи размещаются.
 */
export function placeOk(cand, boxes, x, y, fds, arts, roles, space, labelsOk, attached) {
  const [ fx0, fy0, fx1, fy1 ] = fragRects(boxes, cand.ids);
  const w = cand.w, h = cand.h;
  const role = cand.role, ids = cand.ids;
  const [ top, bottom ] = roleBand(boxes, arts, roles, role);
  if (y < top - EPS || y + h > bottom + EPS) return false;
  const orig = cand.orig || [ fx0, fy0, fx1, fy1 ];
  const ox0 = orig[0], ox1 = orig[2];
  if (!(x >= ox1 + EPS || x + w <= ox0 - EPS)) return false;
  const others = [];
  for (const e of boxes.keys()) {
    if (!ids.includes(e)) others.push(e);
  }
  if (!others.some(e => roles.get(e) !== role &&
                        boxes.get(e)[0] < x + w && x < boxes.get(e)[0] + boxes.get(e)[2])) {
    return false;
  }
  const nb = new Map();
  for (const [ k, v ] of boxes) nb.set(k, [ v[0], v[1], v[2], v[3] ]);
  for (const i of ids) {
    nb.get(i)[0] += x - fx0;
    nb.get(i)[1] += y - fy0;
  }
  if (!fragFree(nb, ids, arts, space)) return false;
  if (validGeo(fds, nb, deriveGeo(fds, nb), artRects(arts, nb),
    space, attached) !== null) return false;
  if (labelsOk !== null && !labelsOk(nb)) return false;
  return true;
}

/** Ключ сортировки «значение + якорь» (как сравнение кортежей в исходнике). */
function anchorKey(anchor) {
  if (anchor === null) return '';
  return anchor[0] + '\u0000' + (anchor[1] === null || anchor[1] === undefined ? '' : anchor[1]);
}

function sortAnchors(items) {
  return items.slice().sort((a, b) =>
    (a[0] - b[0]) || (anchorKey(a[1]) < anchorKey(b[1]) ? -1
      : anchorKey(a[1]) > anchorKey(b[1]) ? 1 : 0));
}

/** Убрать повторы «значение + якорь» (аналог множества кортежей исходника). */
function dedupeAnchors(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = item[0] + '|' + anchorKey(item[1]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Куда перенести изолированный событийный подпроцесс: перебор мест
 * «справа/слева от чужого бокса» × «ниже/выше/верх полосы своей дорожки»;
 * берётся первое, где перенос валиден (`placeOk`).
 * Возвращает список кандидатов-планов `[{ frag, ids, w, h, role, y0, x, y,
 * orig, x_anchor, y_anchor }]`.
 */
export function findEventPlaces(diagram, items, fds, boxes, arts, roles, options = {}) {
  const space = options.space === undefined ? SPACE : options.space;
  const labelsOk = options.labelsOk || null;
  const attached = options.attached || new Map();

  const plans = [];
  const elems = items.map(it => it.id);
  for (const root of eventSubprocessRoots(diagram, elems)) {
    const [ ids, isolated ] = linkFragment(diagram, root, elems);
    if (!isolated) continue;
    const [ fx0, fy0, fx1, fy1 ] = fragRects(boxes, ids);
    const w = fx1 - fx0, h = fy1 - fy0;
    const role = roles.get(root);
    const [ top, bottom ] = roleBand(boxes, arts, roles, role);
    const others = [];
    for (const e of boxes.keys()) {
      if (!ids.includes(e)) others.push(e);
    }
    const xsRaw = [];
    const ysRaw = [];
    for (const e of others) {
      const b = boxes.get(e);
      xsRaw.push([ b[0] + b[2] + space, [ 'right', e ] ]);   // справа от бокса
      xsRaw.push([ b[0] - space - w, [ 'left', e ] ]);       // слева от него
      ysRaw.push([ b[1] + b[3] + space, [ 'below', e ] ]);   // ниже
      ysRaw.push([ b[1] - space - h, [ 'above', e ] ]);      // выше
    }
    ysRaw.push([ top, [ 'band', null ] ]);

    const xs = sortAnchors(dedupeAnchors(xsRaw)).filter(([ x ]) =>
      (x >= fx1 + EPS || x + w <= fx0 - EPS) &&
      others.some(e => roles.get(e) !== role &&
                       boxes.get(e)[0] < x + w && x < boxes.get(e)[0] + boxes.get(e)[2]));
    const ysRest = sortAnchors(dedupeAnchors(ysRaw)).filter(([ y ]) =>
      y >= top - EPS && y + h <= bottom + EPS && Math.abs(y - fy0) > EPS);
    const ys = [ [ fy0, null ], ...ysRest ];

    let chosen = null;
    for (const [ y, ya ] of ys) {
      for (const [ x, xa ] of xs) {
        const cand = {
          frag: root, ids: ids.slice(), w, h, role, y0: fy0, x, y,
          orig: [ fx0, fy0, fx1, fy1 ], x_anchor: xa, y_anchor: ya,
        };
        if (placeOk(cand, boxes, x, y, fds, arts, roles, space, labelsOk, attached)) {
          chosen = cand;
          break;
        }
      }
      if (chosen !== null) break;
    }
    if (chosen !== null) plans.push(chosen);
  }
  return plans;
}

/**
 * Применить планы переноса событийных подпроцессов: точка берётся по якорям
 * (`resolvePlace`), переносится фрагмент целиком. Возвращает `[boxes, log]`.
 */
export function applyEventPlaces(plans, boxes0, fds, arts, roles, options = {}) {
  const space = options.space === undefined ? SPACE : options.space;
  const labelsOk = options.labelsOk || null;
  const attached = options.attached || new Map();

  let boxes = new Map();
  for (const [ k, v ] of boxes0) boxes.set(k, [ v[0], v[1], v[2], v[3] ]);
  const log = [];
  for (const cand of plans) {
    const [ x, y ] = resolvePlace(cand, boxes, arts, roles, space);
    if (!placeOk(cand, boxes, x, y, fds, arts, roles, space, labelsOk, attached)) {
      continue;
    }
    const [ fx0, fy0 ] = fragRects(boxes, cand.ids);
    const nb = new Map();
    for (const [ k, v ] of boxes) nb.set(k, [ v[0], v[1], v[2], v[3] ]);
    for (const i of cand.ids) {                   // перенос целиком
      nb.get(i)[0] += x - fx0;
      nb.get(i)[1] += y - fy0;
    }
    boxes = nb;
    log.push({
      kind: 'event', frag: cand.frag, ids: cand.ids.slice(),
      dx: x - fx0, dy: y - fy0, to: [ x, y ], boxes,
    });
  }
  return [ boxes, log ];
}
