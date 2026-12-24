// Шаг 8 порта: полосные сжатия — `flow_type_geo`, `waypoints_geo`,
// `derive_geo`, `artifact_offsets`, `art_rects`, `valid_geo`, `capture`,
// `shift_limit`, `_shift_boxes`, `_max_valid`, `_lane_limit`, `compact`,
// `_bands_gap`, `align_gaps`, `move_artifacts`, `label_geo`, `LabelNoPlace`,
// `place_labels_geo`, `_band_span`, `_band_of_point`, `_grow_label_band`,
// `_labels_placeable`, `geometry_geo`.

import {
  ARTIFACT_RING, EPS, EPS_SEG, MAX_PASSES, MAX_ROUNDS, LINE_BAND, SPACE,
} from './constants.js';
import {
  rectDist, rectSegDist, rectsOverlap, segHitsRect, segOrient,
} from './geometry.js';
import { handle } from './step04Flows.js';
import {
  associationLines, nestedBoxes, routeMessageFlows,
} from './step06MessageFlows.js';
import { candidates, collectLabels, valid } from './step07Labels.js';

/** Тип стрелки — заморожен с шага 4 (то же правило, что `gridFlowType`). */
export function flowTypeGeo(fd, boxes) {
  const t = fd.type;
  if (fd.from_boundary) return t;
  const bs = boxes.get(fd.src), bt = boxes.get(fd.tgt);
  const cyS = bs[1] + bs[3] / 2.0;
  const cyT = bt[1] + bt[3] / 2.0;
  if ((t === 'bl' || t === 'tl' || t === 'rb' || t === 'rt' || t === 'br') &&
      Math.abs(cyS - cyT) < EPS) {
    return (bs[0] + bs[2] / 2.0) < (bt[0] + bt[2] / 2.0) ? 'rl' : 'tt';
  }
  return t;
}

/**
 * Ломаная типа `t` по боксам (формулы A8–A9); нулевые отрезки убираются.
 * `bb` — горизонталь под всеми, кого ветка обходит, с запасом
 * `max(LINE_BAND + ARTIFACT_RING, SPACE)`.
 */
export function waypointsGeo(fd, t, boxes) {
  const src = boxes.get(fd.src), tgt = boxes.get(fd.tgt);
  const first = handle(src, t[0]);
  const last = handle(tgt, t[1]);
  let wps;
  if (t === 'bl' || t === 'tl' || t === 'br') {
    wps = [ first, [ first[0], last[1] ], last ];
  } else if (t === 'rb' || t === 'rt') {
    wps = [ first, [ last[0], first[1] ], last ];
  } else if (t === 'bb') {
    const gwBottom = Math.max(src[1] + src[3], tgt[1] + tgt[3]);
    const x0 = Math.min(first[0], last[0]);
    const x1 = Math.max(first[0], last[0]);
    let bot = gwBottom;
    for (const [ id, other ] of boxes) {
      if (id === fd.src || id === fd.tgt) continue;
      if (other[0] < x1 && other[0] + other[2] > x0 && other[1] < gwBottom) {
        bot = Math.max(bot, other[1] + other[3]);
      }
    }
    const yb = bot + Math.max(LINE_BAND + ARTIFACT_RING, SPACE);
    wps = [ first, [ first[0], yb ], [ last[0], yb ], last ];
  } else {
    wps = [ first, last ];
  }
  const out = [ wps[0] ];
  for (const p of wps.slice(1)) {
    const prev = out[out.length - 1];
    if (Math.abs(p[0] - prev[0]) < EPS_SEG && Math.abs(p[1] - prev[1]) < EPS_SEG) {
      continue;
    }
    out.push(p);
  }
  return out;
}

/** Линии тока по чистым координатам: `[{ id, kind, waypoints, name, type }]`. */
export function deriveGeo(fds, boxes) {
  const out = [];
  for (const fd of fds) {
    const t = flowTypeGeo(fd, boxes);
    out.push({
      id: fd.id, kind: 'sequence', waypoints: waypointsGeo(fd, t, boxes),
      name: fd.name || '', type: t,
    });
  }
  return out;
}

/**
 * Смещения габаритов артефактов относительно своего элемента:
 * `[[host, [dx, dy, w, h]], …]` — габарит едет вместе с элементом.
 */
export function artifactOffsets(places, boxes) {
  const out = [];
  for (const [ host, pls ] of places) {
    const b = boxes.get(host);
    for (const pl of pls) {
      out.push([ host, [ pl.x - b[0], pl.y - b[1], pl.art.w, pl.art.h ] ]);
    }
  }
  return out;
}

/** Габариты артефактов при данных боксах: `[[host, [x, y, w, h]], …]`. */
export function artRects(arts, boxes) {
  const out = [];
  for (const [ host, rel ] of arts) {
    const b = boxes.get(host);
    out.push([ host, [ b[0] + rel[0], b[1] + rel[1], rel[2], rel[3] ] ]);
  }
  return out;
}

/**
 * Геометрия корректна (как шаг 5, плюс минимальные расстояния): отрезки
 * осевые и не короче `EPS_SEG`, колено стрелки не короче `space`, боксы
 * попарно не пересекаются, отрезки не пересекают и не подходят ближе `space`
 * к чужим боксам и габаритам артефактов. Возвращает `null` или причину.
 */
export function validGeo(fds, boxes, flows, arts = [], space = SPACE, attached = new Map()) {
  const att = attached;
  const own = new Map(fds.map(fd => [ fd.id, [ fd.src, fd.tgt ] ]));
  for (const fl of flows) {
    const wps = fl.waypoints;
    if (wps.length < 2) return 'degenerate ' + fl.id;
    for (let i = 0; i + 1 < wps.length; i += 1) {
      const p = wps[i], q = wps[i + 1];
      const o = segOrient(p, q);
      if (o === null || o === 'd' ||
          Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) < EPS_SEG) {
        return 'segment ' + fl.id;
      }
      if (wps.length > 2 &&
          Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) < space - EPS) {
        return 'knee ' + fl.id;
      }
    }
  }
  const ids = [ ...boxes.keys() ];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      if (rectsOverlap(boxes.get(ids[i]), boxes.get(ids[j]))) {
        if (att.get(ids[i]) === ids[j] || att.get(ids[j]) === ids[i]) continue;
        return 'boxes ' + ids[i] + ' ' + ids[j];
      }
    }
  }
  for (const fl of flows) {
    const pair = own.get(fl.id) || [ null, null ];
    const src = pair[0], tgt = pair[1];
    const hostS = src ? att.get(src) : null;
    const hostT = tgt ? att.get(tgt) : null;
    const wps = fl.waypoints;
    for (let i = 0; i + 1 < wps.length; i += 1) {
      const p = wps[i], q = wps[i + 1];
      for (const [ bid, box ] of boxes) {
        if (segHitsRect(p, q, box)) return 'segment ' + fl.id + ' x ' + bid;
        if (bid !== src && bid !== tgt && bid !== hostS && bid !== hostT &&
            !att.has(bid) && rectSegDist(box, p, q) < space - EPS) {
          return 'clearance ' + fl.id + ' x ' + bid;
        }
      }
      for (const [ host, rect ] of arts) {
        if (segHitsRect(p, q, rect) || rectSegDist(rect, p, q) < space - EPS) {
          return 'artifact ' + fl.id + ' x ' + host;
        }
      }
    }
  }
  for (const [ bid, box ] of boxes) {
    if (att.has(bid)) continue;                   // пограничное — на хозяине
    for (const [ host, rect ] of arts) {
      if (host === bid) continue;
      if (rectsOverlap(box, rect) || rectDist(box, rect) < space - EPS) {
        return 'artifact-box ' + host + ' x ' + bid;
      }
    }
  }
  return null;
}

/**
 * Захват полос по сеточным идентификаторам: столбец и строка слота элемента
 * (`state.pos`). Возвращает `[Map(столбец → [id…]), Map(строка → [id…])]`.
 */
export function capture(state, items) {
  const cols = new Map();
  const rows = new Map();
  for (const it of items) {
    const [ ci, ri ] = state.pos.get(it.id);
    if (!cols.has(ci)) cols.set(ci, []);
    cols.get(ci).push(it.id);
    if (!rows.has(ri)) rows.set(ri, []);
    rows.get(ri).push(it.id);
  }
  return [ cols, rows ];
}

/**
 * Предел сдвига полосы влево ('h', axis 0) / вверх ('v', axis 1) по элементам:
 * зазор до соседнего статичного элемента не меньше `space`, плюс расстояние
 * до границы 0.
 */
export function shiftLimit(boxes, ids, axis, space = SPACE) {
  let lim = Math.min(...ids.map(i => boxes.get(i)[axis]));
  for (const m of ids) {
    const bm = boxes.get(m);
    for (const [ s, bs ] of boxes) {
      if (ids.includes(s)) continue;
      if (axis === 0) {
        if (bm[1] + EPS < bs[1] + bs[3] && bs[1] + EPS < bm[1] + bm[3]) {
          if (bs[0] + bs[2] <= bm[0] + EPS) {
            lim = Math.min(lim, bm[0] - (bs[0] + bs[2]) - space);
          }
        }
      } else if (bm[0] + EPS < bs[0] + bs[2] && bs[0] + EPS < bm[0] + bm[2]) {
        if (bs[1] + bs[3] <= bm[1] + EPS) {
          lim = Math.min(lim, bm[1] - (bs[1] + bs[3]) - space);
        }
      }
    }
  }
  return Math.max(lim, 0.0);
}

/** Новые боксы: полоса сдвинута на `delta` по оси (< 0 — влево/вверх). */
export function shiftBoxes(boxes, ids, axis, delta) {
  const out = new Map();
  for (const [ k, v ] of boxes) out.set(k, [ v[0], v[1], v[2], v[3] ]);
  for (const i of ids) out.get(i)[axis] += delta;
  return out;
}

/**
 * Максимальный сдвиг `|delta| ≤ lim` (влево/вверх), при котором геометрия
 * корректна (`validGeo`) и подписи размещаются (`labelsOk`). Сначала
 * проверяется сам предел; если он ломает геометрию — деление пополам.
 * Возвращает `[delta, причина отказа | null]`.
 */
export function maxValid(fds, boxes, ids, axis, lim, arts = [], space = SPACE, labelsOk = null, attached = new Map()) {
  const ok = (nb) => {
    const why = validGeo(fds, nb, deriveGeo(fds, nb), artRects(arts, nb),
      space, attached);
    if (why !== null) return why;
    if (labelsOk !== null && !labelsOk(nb)) return 'labels';
    return null;
  };

  let nb = shiftBoxes(boxes, ids, axis, -lim);
  if (ok(nb) === null) return [ lim, null ];
  let lo = 0.0, hi = lim;
  for (let i = 0; i < 60; i += 1) {
    const mid = (lo + hi) / 2.0;
    nb = shiftBoxes(boxes, ids, axis, -mid);
    if (ok(nb) === null) lo = mid;
    else hi = mid;
  }
  nb = shiftBoxes(boxes, ids, axis, -(lo + 1e-4));
  return [ lo, ok(nb) ];
}

/**
 * Предел подъёма полосы по дорожкам: не заходить в дорожки выше — полоса
 * поднимается не выше, чем на `laneGap` от низа содержимого дорожек с меньшим
 * номером роли. `null` — дорожек выше нет.
 */
export function laneLimit(boxes, ids, arts, roles, laneGap) {
  const role = roles.get(ids[0]);
  const rects = artRects(arts, boxes);
  let top = Math.min(...ids.map(i => boxes.get(i)[1]));
  for (const [ host, r ] of rects) {
    if (ids.includes(host)) top = Math.min(top, r[1]);
  }
  let bottom = null;
  for (const [ eid, rl ] of roles) {
    if (rl >= role) continue;
    const b = boxes.get(eid);
    let val = b[1] + b[3];
    for (const [ host, r ] of rects) {
      if (host === eid) val = Math.max(val, r[1] + r[3]);
    }
    bottom = bottom === null ? val : Math.max(bottom, val);
  }
  if (bottom === null) return null;
  return top - bottom - laneGap;
}

/**
 * Полосное сжатие раскладки: горизонтальный проход (столбцы слева направо,
 * полоса сдвигается влево) до стабилизации, затем вертикальный (строки
 * сверху вниз, полоса вверх) до стабилизации; внешний цикл — пока пара
 * проходов даёт сдвиги. Возвращает `[boxes, log]`.
 */
export function compact(fds, boxes0, cols, rows, arts = [], options = {}) {
  const space = options.space === undefined ? SPACE : options.space;
  const maxRounds = options.maxRounds === undefined ? MAX_ROUNDS : options.maxRounds;
  const roles = options.roles || null;
  const laneGap = options.laneGap === undefined ? 0.0 : options.laneGap;
  const labelsOk = options.labelsOk || null;
  const attached = options.attached || new Map();

  let boxes = new Map();
  for (const [ k, v ] of boxes0) boxes.set(k, [ v[0], v[1], v[2], v[3] ]);
  const log = [];
  let rnd = 0;
  while (rnd < maxRounds) {
    rnd += 1;
    const n0 = log.length;
    for (;;) {                                     // горизонталь: слева направо
      let moved = 0;
      for (const k of [ ...cols.keys() ].sort((a, b) => a - b)) {
        const ids = cols.get(k);
        const lim = shiftLimit(boxes, ids, 0, space);
        if (lim <= EPS) continue;
        const [ d, why ] = maxValid(fds, boxes, ids, 0, lim, arts, space,
          labelsOk, attached);
        if (d <= EPS) continue;
        boxes = shiftBoxes(boxes, ids, 0, -d);
        moved += 1;
        log.push({ axis: 'h', band: k, ids: ids.slice(), delta: d, why, boxes });
      }
      if (!moved) break;
    }
    for (;;) {                                     // вертикаль: сверху вниз
      let moved = 0;
      for (const k of [ ...rows.keys() ].sort((a, b) => a - b)) {
        const ids = rows.get(k);
        let lim = shiftLimit(boxes, ids, 1, space);
        if (roles !== null) {
          const laneLim = laneLimit(boxes, ids, arts, roles, laneGap);
          if (laneLim !== null) lim = Math.min(lim, laneLim);
        }
        if (lim <= EPS) continue;
        const [ d, why ] = maxValid(fds, boxes, ids, 1, lim, arts, space,
          labelsOk, attached);
        if (d <= EPS) continue;
        boxes = shiftBoxes(boxes, ids, 1, -d);
        moved += 1;
        log.push({ axis: 'v', band: k, ids: ids.slice(), delta: d, why, boxes });
      }
      if (!moved) break;
    }
    if (log.length === n0) break;
  }
  return [ boxes, log ];
}

/**
 * Минимальный зазор между соседними полосами (prev → cur) по оси: пары —
 * элементы с перекрытием проекций на другую ось, где элемент предыдущей полосы
 * левее (выше). `null` — таких пар нет.
 */
function bandsGap(boxes, prevIds, ids, axis) {
  let best = null;
  for (const m of ids) {
    const bm = boxes.get(m);
    for (const s of prevIds) {
      const bs = boxes.get(s);
      if (axis === 0) {
        if (bm[1] + EPS < bs[1] + bs[3] && bs[1] + EPS < bm[1] + bm[3] &&
            bs[0] + bs[2] <= bm[0] + EPS) {
          const gap = bm[0] - (bs[0] + bs[2]);
          best = best === null ? gap : Math.min(best, gap);
        }
      } else if (bm[0] + EPS < bs[0] + bs[2] && bs[0] + EPS < bm[0] + bm[2] &&
                 bs[1] + bs[3] <= bm[1] + EPS) {
        const gap = bm[1] - (bs[1] + bs[3]);
        best = best === null ? gap : Math.min(best, gap);
      }
    }
  }
  return best;
}

/**
 * Выравнивание зазоров после сжатия: тесный зазор (0 < gap < SPACE) между
 * видимыми объектами соседних полос раздвигается до SPACE — полоса и все
 * следующие сдвигаются вправо (столбцы) / вниз (строки).
 */
export function alignGaps(boxes0, cols, rows, space = SPACE) {
  const boxes = new Map();
  for (const [ k, v ] of boxes0) boxes.set(k, [ v[0], v[1], v[2], v[3] ]);
  for (const [ axis, maps ] of [ [ 0, cols ], [ 1, rows ] ]) {
    const keys = [ ...maps.keys() ].sort((a, b) => a - b);
    for (let i = 1; i < keys.length; i += 1) {
      let gap = null;
      for (let j = 0; j < i; j += 1) {
        const g = bandsGap(boxes, maps.get(keys[j]), maps.get(keys[i]), axis);
        if (g !== null && g > EPS) gap = gap === null ? g : Math.min(gap, g);
      }
      if (gap === null) continue;                  // соседних пар нет
      if (gap >= space - EPS) continue;            // уже не меньше SPACE
      const delta = space - gap;
      for (const kk of keys.slice(i)) {
        for (const eid of maps.get(kk)) boxes.get(eid)[axis] += delta;
      }
    }
  }
  return boxes;
}

/** Артефакты едут со своим элементом: смещение = смещению элемента. */
export function moveArtifacts(places, boxes0, boxes) {
  const out = new Map();
  for (const [ host, pls ] of places) {
    const dx = boxes.get(host)[0] - boxes0.get(host)[0];
    const dy = boxes.get(host)[1] - boxes0.get(host)[1];
    out.set(host, pls.map(pl => ({ art: pl.art, x: pl.x + dx, y: pl.y + dy })));
  }
  return out;
}

/**
 * Геометрия для подписей шага 7 по чистым координатам: тот же словарь, что
 * `geometry`, но без сетки.
 */
export function labelGeo(boxes, flows, msgFlows, assoc, places) {
  const segs = [];
  const add = (prefix, wps) => {
    for (let i = 0; i + 1 < wps.length; i += 1) segs.push([ prefix, wps[i], wps[i + 1] ]);
  };
  for (const f of flows) add('seq:' + f.id, f.waypoints);
  for (const f of msgFlows) add('msg:' + f.id, f.waypoints);
  for (const a of assoc) add('assoc:' + a.id, a.waypoints);
  const arts = [];
  for (const pls of places.values()) {
    for (const pl of pls) arts.push([ pl.x, pl.y, pl.art.w, pl.art.h ]);
  }
  const rights = [ ...boxes.values() ].map(b => b[0] + b[2]).concat(arts.map(a => a[0] + a[2]));
  const bottoms = [ ...boxes.values() ].map(b => b[1] + b[3]).concat(arts.map(a => a[1] + a[3]));
  const W = rights.length ? Math.max(...rights) : 0.0;
  const H = bottoms.length ? Math.max(...bottoms) : 0.0;
  return { boxes, flows, msg_flows: msgFlows, assoc, places, segs, arts, W, H };
}

/** Подпись не находит места на чистой геометрии (шаг 8). */
export class LabelNoPlace extends Error {
  constructor(lab) {
    super('labels: no place for ' + lab.id + ' ' + JSON.stringify(lab.text));
    this.lab = lab;
  }
}

/**
 * Подписи на чистой геометрии: те же сбор и кандидаты шага 7 (`collectLabels`,
 * `candidates`); берётся первый валидный кандидат (без проверки «в сетке»).
 * Если ни один кандидат не валиден — `LabelNoPlace`: вызывающий
 * (`geometryGeo`) раздвигает полосу подписи и повторяет проход.
 */
export function placeLabelsGeo(diagram, items, geo, kinds = null) {
  const placed = new Map();
  const out = [];
  for (const lab of collectLabels(diagram, items, geo)) {
    if (kinds !== null && !kinds.includes(lab.kind)) continue;
    let chosen = null;
    for (const [ name, rect ] of candidates(lab, geo)) {
      const [ ok ] = valid(rect, geo, placed, false);
      if (ok) {
        chosen = [ name, rect ];
        break;
      }
    }
    if (chosen === null) throw new LabelNoPlace(lab);
    placed.set(lab.id, chosen[1]);
    out.push({
      kind: lab.kind, id: lab.id, text: lab.text, w: lab.w, h: lab.h,
      lines: lab.lines, rect: chosen[1], place: chosen[0],
    });
  }
  return out;
}

/** Протяжённость полосы по оси (0 — X, 1 — Y): max(конец) − min(начало). */
export function bandSpan(ids, boxes, axis) {
  if (!ids || !ids.length) return 0.0;
  const lo = Math.min(...ids.map(i => boxes.get(i)[axis]));
  const hi = Math.max(...ids.map(i => boxes.get(i)[axis] + boxes.get(i)[axis + 2]));
  return hi - lo;
}

/** Полоса, в которую попадает координата `value` (или ближайшая к ней). */
export function bandOfPoint(idsMap, boxes, axis, value) {
  let best = null;
  let bestDist = null;
  for (const [ k, ids ] of idsMap) {
    const lo = Math.min(...ids.map(i => boxes.get(i)[axis]));
    const hi = Math.max(...ids.map(i => boxes.get(i)[axis] + boxes.get(i)[axis + 2]));
    if (lo - EPS <= value && value <= hi + EPS) return k;
    const dist = value < lo ? lo - value : value - hi;
    if (bestDist === null || dist < bestDist) {
      best = k;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Раздвинуть полосу под подпись, которой не нашлось места (`LabelNoPlace`):
 * берётся первый кандидат подписи, его центр попадает в полосу — полоса
 * растёт до размера плашки, все следующие полосы сдвигаются. `granted` —
 * уже выданные размеры полос (`'h,<k>'` → размер). `null` — растить нечего.
 */
export function growLabelBand(lab, geo, boxes, cols, rows, granted) {
  const cand = candidates(lab, geo);
  if (!cand.length) return null;
  const rect = cand[0][1];
  const cx = rect[0] + rect[2] / 2.0;
  const cy = rect[1] + rect[3] / 2.0;
  const axes = [
    [ 0, 'h', cols, cx, lab.w ],
    [ 1, 'v', rows, cy, lab.h ],
  ];
  for (const [ axis, key, maps, value, need ] of axes) {
    if (!maps || !maps.size) continue;
    const k = bandOfPoint(maps, boxes, axis, value);
    if (k === null) continue;
    const span = Math.max(bandSpan(maps.get(k), boxes, axis),
      granted.get(key + ',' + k) || 0.0);
    if (need <= span + EPS) continue;
    const delta = need - span;
    granted.set(key + ',' + k, need);
    const out = new Map();
    for (const [ i, b ] of boxes) out.set(i, [ b[0], b[1], b[2], b[3] ]);
    for (const [ kk, ids ] of maps) {
      if (kk <= k) continue;
      for (const i of ids) out.get(i)[axis] += delta;
    }
    return out;
  }
  return null;
}

/**
 * Размещаются ли подписи на геометрии `boxes` (шаг 8): линии тока заново,
 * при `lines` — потоки сообщений и ассоциации, затем `placeLabelsGeo`.
 * `LabelNoPlace` — подписи места нет.
 */
export function labelsPlaceable(diagram, items, fds, boxes, places0, boxes0, options = {}) {
  const kinds = options.kinds || null;
  const lines = options.lines !== false;
  try {
    const flows = deriveGeo(fds, boxes);
    const places = moveArtifacts(places0, boxes0, boxes);
    let msg = [], assoc = [];
    if (lines) {
      msg = routeMessageFlows(diagram, boxes);
      assoc = associationLines(diagram, boxes, places, {
        avoid: msg.map(f => f.waypoints),
        nested: nestedBoxes(items, boxes),
      });
    }
    const geo = labelGeo(boxes, flows, msg, assoc, places);
    placeLabelsGeo(diagram, items, geo, kinds);
    return true;
  } catch (error) {
    if (error instanceof LabelNoPlace) return false;
    throw error;
  }
}

/**
 * Финальная геометрия структуры по чистым координатам: линии тока, потоки
 * сообщений, ассоциации и подписи. Если подпись не находит места —
 * раздвигается её полоса (`growLabelBand`) и проход повторяется.
 */
export function geometryGeo(diagram, items, fds, boxes0, places0, baseBoxes, cols = null, rows = null, maxPasses = MAX_PASSES) {
  let boxes = new Map();
  for (const [ k, v ] of boxes0) boxes.set(k, [ v[0], v[1], v[2], v[3] ]);
  const granted = new Map();
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const flows = deriveGeo(fds, boxes);
    const places = moveArtifacts(places0, baseBoxes, boxes);
    const msg = routeMessageFlows(diagram, boxes);
    const assoc = associationLines(diagram, boxes, places, {
      avoid: msg.map(f => f.waypoints),
      nested: nestedBoxes(items, boxes),
    });
    const geo = labelGeo(boxes, flows, msg, assoc, places);
    let labels;
    try {
      labels = placeLabelsGeo(diagram, items, geo);
    } catch (error) {
      if (!(error instanceof LabelNoPlace)) throw error;
      const grown = growLabelBand(error.lab, geo, boxes, cols, rows, granted);
      if (grown === null) throw error;
      boxes = grown;
      continue;
    }
    return {
      boxes, flows, msg_flows: msg, assoc, places, labels,
    };
  }
  throw new Error('labels: no stabilization in ' + maxPasses + ' passes');
}
