// Шаг 6 порта: потоки сообщений и ассоциации — `stub_l`, `stub_r`,
// `_v_clear`, `_h_clear`, `route_ports`, `_level_clear`, `_h_segments`,
// `_corridor_conflict`, `_v_overlap`, `_nudge_verticals`, `_overlap_len`,
// `_detour_search`, `route_detour`, `message_route`, `route_message_flows`,
// `nested_boxes`, `association_lines`, `association_route`.

import {
  BAND, CONFLICT_SHIFT, CONFLICT_TRIES, DETOUR_OVERLAP, DETOUR_TURN, EPS,
  PORT, SUBPROCESS_HEADER, SUBPROCESS_PAD, VERT_SHIFT,
} from './constants.js';
import { contentBbox } from './frame.js';
import { boxHitPoint } from './geometry.js';

/** Ось левого створа элемента: `x + PORT`. */
export function stubL(box) {
  return box[0] + PORT;
}

/** Ось правого створа элемента: `x + w − PORT`. */
export function stubR(box) {
  return box[0] + box[2] - PORT;
}

/** Вертикальный отрезок `x, y0..y1` не пересекает внутренности боксов. */
function vClear(x, y0, y1, boxes, skip) {
  const lo = Math.min(y0, y1), hi = Math.max(y0, y1);
  for (const [ bid, box ] of boxes) {
    if (skip.has(bid)) continue;
    const [ bx, by, bw, bh ] = box;
    if (bx + EPS < x && x < bx + bw - EPS &&
        lo < by + bh - EPS && hi > by + EPS) return false;
  }
  return true;
}

/** Горизонтальный отрезок `y, x0..x1` не пересекает внутренности боксов. */
function hClear(x0, x1, y, boxes, skip) {
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  for (const [ bid, box ] of boxes) {
    if (skip.has(bid)) continue;
    const [ bx, by, bw, bh ] = box;
    if (by + EPS < y && y < by + bh - EPS &&
        lo < bx + bw - EPS && hi > bx + EPS) return false;
  }
  return true;
}

/**
 * Порты линии сообщения/ассоциации: `[xs, y_s, xt, y_t, режим]`.
 * Створ выбирается по положению цели (сравнение центров по вертикали):
 * цель ниже ('down'), выше ('up') или на уровне ('level').
 */
export function routePorts(srcId, tgtId, boxes) {
  const src = boxes.get(srcId), tgt = boxes.get(tgtId);
  const [ sx, sy, sw, sh ] = src;
  const [ tx, ty, tw, th ] = tgt;
  const dy = (ty + th / 2.0) - (sy + sh / 2.0);
  if (dy > EPS) {                                // цель ниже
    return [ stubL(src), sy + sh, stubL(tgt), ty, 'down' ];
  }
  if (dy < -EPS) {                               // цель выше
    return [ stubR(src), sy, stubR(tgt), ty + th, 'up' ];
  }
  return [ stubL(src), sy + sh, stubR(tgt), ty + th, 'level' ];
}

/** Уровень коридора `Y` чист: вертикали и горизонталь свободны. */
function levelClear(xs, ys0, xt, yt, Y, boxes, skip) {
  return vClear(xs, ys0, Y, boxes, skip) &&
         hClear(xs, xt, Y, boxes, skip) &&
         vClear(xt, Y, yt, boxes, skip);
}

/** Горизонтальные (коридорные) отрезки ломаной. */
function hSegments(wps, eps = EPS) {
  const out = [];
  for (let i = 0; i + 1 < wps.length; i += 1) {
    const a = wps[i], b = wps[i + 1];
    if (Math.abs(a[1] - b[1]) <= eps && Math.abs(a[0] - b[0]) > eps) out.push([ a, b ]);
  }
  return out;
}

/** Коридор новой линии накладывается на коридор уже проложенной. */
function corridorConflict(wps, others, eps = EPS) {
  const mine = hSegments(wps, eps);
  for (const ow of others) {
    for (const a of mine) {
      for (const b of hSegments(ow, eps)) {
        if (Math.abs(a[0][1] - b[0][1]) > eps) continue;
        const lo = Math.max(Math.min(a[0][0], a[1][0]), Math.min(b[0][0], b[1][0]));
        const hi = Math.min(Math.max(a[0][0], a[1][0]), Math.max(b[0][0], b[1][0]));
        if (hi - lo > eps) return true;
      }
    }
  }
  return false;
}

/** Вертикаль `x, y0..y1` перекрывается с вертикалью уже проложенной линии. */
function vOverlap(x, y0, y1, others, eps = EPS) {
  const lo = Math.min(y0, y1), hi = Math.max(y0, y1);
  for (const ow of others) {
    for (let i = 0; i + 1 < ow.length; i += 1) {
      const a = ow[i], b = ow[i + 1];
      if (Math.abs(a[0] - b[0]) > eps || Math.abs(a[1] - b[1]) <= eps) continue;
      if (Math.abs(a[0] - x) > eps) continue;
      const olo = Math.min(a[1], b[1]), ohi = Math.max(a[1], b[1]);
      if (Math.min(hi, ohi) - Math.max(lo, olo) > eps) return true;
    }
  }
  return false;
}

/**
 * Развод вертикалей: вертикаль новой линии, наложившаяся на вертикаль уже
 * проложенной, сдвигается на `VERT_SHIFT` в сторону от чужой вертикали.
 */
function nudgeVerticals(wps, others, eps = EPS) {
  if (!others.length) return wps;
  const xs = wps[0][0], ys0 = wps[0][1];
  const Y = wps[1][1];
  const xt = wps[wps.length - 1][0], yt = wps[wps.length - 1][1];
  const dx = xt > xs ? VERT_SHIFT : -VERT_SHIFT;
  let x0 = xs, x1 = xt;
  if (vOverlap(xs, ys0, Y, others, eps)) x0 = xs + dx;
  if (vOverlap(xt, Y, yt, others, eps)) x1 = xt - dx;
  if (x0 === xs && x1 === xt) return wps;
  return [ [ x0, ys0 ], [ x0, Y ], [ x1, Y ], [ x1, yt ] ];
}

/** Длина наложения осевого отрезка p–q на уже проложенные линии. */
function overlapLen(p, q, avoid) {
  let tot = 0.0;
  for (const wps of avoid || []) {
    for (let i = 0; i + 1 < wps.length; i += 1) {
      const a = wps[i], b = wps[i + 1];
      let lo, hi;
      if (Math.abs(p[0] - q[0]) < EPS && Math.abs(a[0] - b[0]) < EPS &&
          Math.abs(p[0] - a[0]) < EPS) {          // обе вертикали
        lo = Math.max(Math.min(p[1], q[1]), Math.min(a[1], b[1]));
        hi = Math.min(Math.max(p[1], q[1]), Math.max(a[1], b[1]));
      } else if (Math.abs(p[1] - q[1]) < EPS && Math.abs(a[1] - b[1]) < EPS &&
                 Math.abs(p[1] - a[1]) < EPS) {   // обе горизонтали
        lo = Math.max(Math.min(p[0], q[0]), Math.min(a[0], b[0]));
        hi = Math.min(Math.max(p[0], q[0]), Math.max(a[0], b[0]));
      } else {
        continue;
      }
      if (hi > lo) tot += hi - lo;
    }
  }
  return tot;
}

/** Двоичная пирамида над массивами (аналог `heapq` с кортежами-ключами). */
class Heap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  static less(a, b) {
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] < b[i]) return true;
      if (a[i] > b[i]) return false;
    }
    return false;
  }

  push(value) {
    const items = this.items;
    items.push(value);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!Heap.less(items[i], items[parent])) break;
      const tmp = items[i];
      items[i] = items[parent];
      items[parent] = tmp;
      i = parent;
    }
  }

  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let best = i;
        if (l < items.length && Heap.less(items[l], items[best])) best = l;
        if (r < items.length && Heap.less(items[r], items[best])) best = r;
        if (best === i) break;
        const tmp = items[i];
        items[i] = items[best];
        items[best] = tmp;
        i = best;
      }
    }
    return top;
  }
}

/** Число элементов массива, меньших значения (аналог `bisect_left`). */
function bisectLeft(values, value) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Число элементов массива, не больших значения (аналог `bisect_right`). */
function bisectRight(values, value) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (value < values[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Поиск обходного пути по сетке Ханана (Дейкстра по `(узел, направление)`).
 * `obs` — `Map(id → бокс)`; возвращает waypoints или `null`.
 */
function detourSearch(obs, xs0, ys0, xt, yt, first, last, avoid) {
  const xset = new Set([ xs0, xt ]);
  const yset = new Set([ ys0, yt ]);
  for (const b of obs.values()) {
    xset.add(b[0] - BAND);
    xset.add(b[0] + b[2] + BAND);
    yset.add(b[1] - BAND);
    yset.add(b[1] + b[3] + BAND);
  }
  const xs = [ ...xset ].sort((a, b) => a - b);
  const ys = [ ...yset ].sort((a, b) => a - b);
  const nx = xs.length, ny = ys.length;
  const okp = Array.from({ length: nx }, () => new Array(ny).fill(true));
  const hok = Array.from({ length: ny }, () => new Array(Math.max(0, nx - 1)).fill(true));
  const vok = Array.from({ length: nx }, () => new Array(ny).fill(true));

  for (const b of obs.values()) {
    const [ bx, by, bw, bh ] = b;
    const i0 = bisectRight(xs, bx + EPS);
    const i1 = bisectLeft(xs, bx + bw - EPS);
    const j0 = bisectRight(ys, by + EPS);
    const j1 = bisectLeft(ys, by + bh - EPS);
    for (let i = i0; i < i1; i += 1) {
      const row = okp[i];
      for (let j = j0; j < j1; j += 1) row[j] = false;
    }
    const ii0 = Math.max(0, bisectRight(xs, bx + EPS) - 1);
    const ii1 = Math.min(nx - 2, bisectLeft(xs, bx + bw - EPS) - 1);
    for (let j = j0; j < j1; j += 1) {
      const row = hok[j];
      for (let i = ii0; i <= ii1; i += 1) row[i] = false;
    }
    const jj0 = Math.max(0, bisectRight(ys, by + EPS) - 1);
    const jj1 = Math.min(ny - 2, bisectLeft(ys, by + bh - EPS) - 1);
    for (let i = i0; i < i1; i += 1) {
      const col = vok[i];
      for (let j = jj0; j <= jj1; j += 1) col[j] = false;
    }
  }

  const sx = bisectLeft(xs, xs0), sy = bisectLeft(ys, ys0);
  const gx = bisectLeft(xs, xt), gy = bisectLeft(ys, yt);

  const step = (i, j, d) => {
    if (d === 0) {                                 // +x
      const ni = i + 1;
      return (ni < nx && okp[ni][j] && hok[j][i]) ? [ ni, j ] : null;
    }
    if (d === 1) {                                 // -x
      const ni = i - 1;
      return (ni >= 0 && okp[ni][j] && hok[j][ni]) ? [ ni, j ] : null;
    }
    if (d === 2) {                                 // +y (вниз)
      const nj = j + 1;
      return (nj < ny && okp[i][nj] && vok[i][j]) ? [ i, nj ] : null;
    }
    const nj = j - 1;                              // -y (вверх)
    return (nj >= 0 && okp[i][nj] && vok[i][nj]) ? [ i, nj ] : null;
  };

  const key = (i, j, d) => i + ',' + j + ',' + d;
  const start = key(sx, sy, -1);
  const best = new Map([ [ start, 0.0 ] ]);
  const prev = new Map();
  const heap = new Heap();
  heap.push([ Math.abs(xs0 - xt) + Math.abs(ys0 - yt), 0.0, sx, sy, -1 ]);
  let goal = null;
  while (heap.size) {
    const [ , cost, i, j, d ] = heap.pop();
    const cur = best.get(key(i, j, d));
    if (cur === undefined || cost > cur + EPS) continue;
    if (i === gx && j === gy && d === last) {
      goal = key(i, j, d);
      break;
    }
    const dirs = d === -1 ? [ first ] : [ 0, 1, 2, 3 ];
    for (const nd of dirs) {
      const res = step(i, j, nd);
      if (res === null) continue;
      const [ ni, nj ] = res;
      let add = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]);
      if (d !== -1 && nd !== d) add += DETOUR_TURN;
      if (avoid && avoid.length) {
        add += DETOUR_OVERLAP * overlapLen([ xs[i], ys[j] ], [ xs[ni], ys[nj] ], avoid);
      }
      const ncost = cost + add;
      const nkey = key(ni, nj, nd);
      const known = best.get(nkey);
      if (known === undefined || ncost < known - EPS) {
        best.set(nkey, ncost);
        prev.set(nkey, key(i, j, d));
        const h = Math.abs(xs[ni] - xt) + Math.abs(ys[nj] - yt);
        heap.push([ ncost + h, ncost, ni, nj, nd ]);
      }
    }
  }
  if (goal === null) return null;

  const path = [];
  let at = goal;
  while (at !== start) {
    const [ i, j ] = at.split(',').map(Number);
    path.push([ xs[i], ys[j] ]);
    at = prev.get(at);
  }
  path.push([ xs0, ys0 ]);
  path.reverse();

  const out = [ path[0] ];
  for (const p of path.slice(1)) {
    const lastPt = out[out.length - 1];
    if (Math.abs(p[0] - lastPt[0]) > EPS || Math.abs(p[1] - lastPt[1]) > EPS) out.push(p);
  }
  const res = [ out[0] ];
  for (let k = 1; k < out.length - 1; k += 1) {
    const a = res[res.length - 1], b = out[k], c = out[k + 1];
    if ((Math.abs(a[0] - b[0]) < EPS && Math.abs(b[0] - c[0]) < EPS) ||
        (Math.abs(a[1] - b[1]) < EPS && Math.abs(b[1] - c[1]) < EPS)) continue;
    res.push(b);
  }
  res.push(out[out.length - 1]);
  return res.length >= 2 ? res : null;
}

/**
 * Обходной маршрут «створ → … → створ» — перебор по сетке Ханана.
 * Сначала поиск в окне «габарит створов ± 2·BAND», не нашлось — полный перебор.
 * Возвращает waypoints `[порт источника, …, порт цели]` или `null`.
 */
export function routeDetour(srcId, tgtId, boxes, through = [], avoid = []) {
  const [ xs0, ys0, xt, yt, mode ] = routePorts(srcId, tgtId, boxes);
  const skip = new Set(through);
  const obsAll = new Map();
  for (const [ k, v ] of boxes) {
    if (!skip.has(k)) obsAll.set(k, v);
  }
  const first = (mode === 'down' || mode === 'level') ? 2 : 3;
  const last = mode === 'down' ? 2 : 3;
  const pad = 2 * BAND;
  const near = new Map();
  for (const [ k, b ] of obsAll) {
    if (b[0] < Math.max(xs0, xt) + pad && b[0] + b[2] > Math.min(xs0, xt) - pad &&
        b[1] < Math.max(ys0, yt) + pad &&
        b[1] + b[3] > Math.min(ys0, yt) - pad) {
      near.set(k, b);
    }
  }
  const res = detourSearch(near, xs0, ys0, xt, yt, first, last, avoid);
  if (res !== null || near.size === obsAll.size) return res;
  return detourSearch(obsAll, xs0, ys0, xt, yt, first, last, avoid);
}

/**
 * Трасса message flow (и ассоциации «элемент ↔ элемент»): порты + коридор.
 *
 * `boxes` — `Map(id → бокс)`; `avoid` — трассы уже проложенных линий;
 * `drop` — множество id «чёрных ящиков» (у конца нет створа); `through` — id
 * рамок, которые линия проходит (вложенные структуры).
 */
export function messageRoute(srcId, tgtId, boxes, options = {}) {
  const avoid = options.avoid || [];
  const drop = options.drop || new Set();
  const through = options.through || [];

  if (drop.has(srcId) !== drop.has(tgtId)) {     // элемент ↔ чёрный ящик
    const boxId = drop.has(srcId) ? srcId : tgtId;
    const elemId = boxId === srcId ? tgtId : srcId;
    const [ sx, sy, sw, sh ] = boxes.get(srcId);
    const [ tx, ty, tw, th ] = boxes.get(tgtId);
    const [ ex, ey, ew, eh ] = boxes.get(elemId);
    const [ bx, by, bw, bh ] = boxes.get(boxId);
    const down = (ty + th / 2.0) - (sy + sh / 2.0) > EPS;
    const x = down ? stubL(boxes.get(elemId)) : stubR(boxes.get(elemId));
    const boxBelow = (by + bh / 2.0) > (ey + eh / 2.0);
    const pElem = boxBelow ? [ x, ey + eh ] : [ x, ey ];   // край элемента к ящику
    const pBox = boxBelow ? [ x, by ] : [ x, by + bh ];    // край ящика к элементу
    return srcId === elemId ? [ pElem, pBox ] : [ pBox, pElem ];
  }

  const [ xs, ys0, xt, yt, mode ] = routePorts(srcId, tgtId, boxes);
  const skip = new Set([ srcId, tgtId, ...through ]);
  if (Math.abs(xs - xt) < EPS) return [ [ xt, ys0 ], [ xt, yt ] ];

  const cands = new Set();
  if (mode === 'down') {                          // цель ниже: падение сверху вниз
    cands.add(ys0 + BAND);
    cands.add(yt - BAND);
  } else if (mode === 'up') {                     // цель выше
    cands.add(ys0 - BAND);
    cands.add(yt + BAND);
  } else {                                        // цель на уровне: полоса под обоими
    cands.add(Math.max(ys0, yt) + BAND);
  }
  for (const [ bid, box ] of boxes) {
    if (skip.has(bid)) continue;
    const [ bx, by, bw, bh ] = box;
    if (bx < xt && xt < bx + bw) {
      if (mode === 'down' && by + bh <= yt + EPS) cands.add(by + bh + BAND);
      else if (mode === 'up' && by >= yt - EPS) cands.add(by - BAND);
      else if (mode === 'level' && by >= yt - EPS) cands.add(by - BAND);
    }
  }

  const ys = [ ...cands ].sort((a, b) => (mode === 'up' ? b - a : a - b));
  for (const Y of ys) {
    if (mode === 'down') {
      if (Y < ys0 + BAND - EPS || Y > yt + EPS) continue;
    } else if (mode === 'up') {
      if (Y > ys0 - BAND + EPS || Y < yt - EPS) continue;
    } else if (Y < Math.max(ys0, yt) + BAND - EPS) {
      continue;
    }
    if (!levelClear(xs, ys0, xt, yt, Y, boxes, skip)) continue;
    const wps = [ [ xs, ys0 ], [ xs, Y ], [ xt, Y ], [ xt, yt ] ];
    if (!avoid.length || !corridorConflict(wps, avoid)) {
      return nudgeVerticals(wps, avoid);
    }
    const step = mode === 'up' ? -CONFLICT_SHIFT : CONFLICT_SHIFT;
    for (let k = 1; k <= CONFLICT_TRIES; k += 1) {
      const Y2 = Y + step * k;
      if (mode === 'down' && Y2 > yt + EPS) break;
      if (mode === 'up' && Y2 < yt - EPS) break;
      if (!levelClear(xs, ys0, xt, yt, Y2, boxes, skip)) continue;
      const wps2 = [ [ xs, ys0 ], [ xs, Y2 ], [ xt, Y2 ], [ xt, yt ] ];
      if (!corridorConflict(wps2, avoid)) return nudgeVerticals(wps2, avoid);
    }
    return nudgeVerticals(wps, avoid);
  }
  const detour = routeDetour(srcId, tgtId, boxes, through, avoid);
  if (detour !== null) return detour;             // обход препятствий (перебор)
  return [ [ xs, ys0 ], [ xt, yt ] ];
}

/** Все потоки сообщений диаграммы по порядку объявления, с разводом наложений. */
export function routeMessageFlows(diagram, boxes) {
  const out = [];
  const routed = [];
  for (const fid of diagram.messageOrder) {
    const mf = diagram.message_flows.get(fid);
    const src = mf.source, tgt = mf.target;
    if (!boxes.has(src) || !boxes.has(tgt)) continue;
    const wps = messageRoute(src, tgt, boxes, { avoid: routed });
    routed.push(wps);
    out.push({
      id: fid, waypoints: wps, name: mf.name || '', source: src, target: tgt,
    });
  }
  return out;
}

/**
 * Боксы элементов, вложенных в подпроцессы структуры, в её координатах.
 * Возвращает `Map(id → [бокс, Set(рамки)])`: рамки — подпроцессы-контейнеры
 * вложенного элемента (их рамка для линии к нему проходима). Рекурсивно.
 */
export function nestedBoxes(items, boxes) {
  const out = new Map();
  for (const it of items) {
    const child = it.layout;
    const b = boxes.get(it.id);
    if (!child || !b) continue;
    const [ cx0, cy0 ] = contentBbox(child.geom);
    const dx = b[0] + SUBPROCESS_PAD - cx0;
    const dy = b[1] + SUBPROCESS_HEADER - cy0;
    const sub = new Map();
    for (const [ nid, nb ] of child.geom.boxes) {
      sub.set(nid, [ [ nb[0] + dx, nb[1] + dy, nb[2], nb[3] ], new Set() ]);
    }
    for (const [ nid, pair ] of nestedBoxes(child.items, child.geom.boxes)) {
      const [ nb, fr ] = pair;
      sub.set(nid, [ [ nb[0] + dx, nb[1] + dy, nb[2], nb[3] ], new Set(fr) ]);
    }
    for (const [ nid, pair ] of sub) {
      const [ nb, fr ] = pair;
      const frames = new Set(fr);
      frames.add(it.id);
      out.set(nid, [ nb, frames ]);
    }
  }
  return out;
}

/**
 * Линии ассоциаций по порядку объявления: `[{ id, waypoints, ... }]`.
 *
 * `places` — `Map(id элемента → [{ art, x, y }, …])`. Ассоциация
 * «элемент ↔ артефакт» — прямая от контура элемента к контуру артефакта;
 * «элемент ↔ элемент» — трасса как у потока сообщений; конец внутри
 * подпроцесса (`nested`) — та же трасса, но рамка контейнера проходима.
 */
export function associationLines(diagram, boxes, places, options = {}) {
  const avoid = options.avoid || [];
  const nested = options.nested || new Map();
  const out = [];
  const routed = avoid.slice();

  for (const aid of diagram.associationOrder) {
    const a = diagram.associations.get(aid);
    const src = a.source, tgt = a.target;
    let elem = null, art = null;

    if (boxes.has(src) && diagram.artifacts.has(tgt)) {
      elem = src; art = tgt;
    } else if (boxes.has(tgt) && diagram.artifacts.has(src)) {
      elem = tgt; art = src;
    } else if (boxes.has(src) && boxes.has(tgt) &&
               !nested.has(src) && !nested.has(tgt)) {
      // элемент ↔ элемент: геометрия как у потока сообщений
      const wps = messageRoute(src, tgt, boxes, { avoid: routed });
      routed.push(wps);
      out.push({
        id: aid, waypoints: wps, p0: wps[0], p1: wps[wps.length - 1],
        name: a.name || '', source: src, target: tgt,
      });
      continue;
    } else if ((boxes.has(src) && nested.has(tgt)) ||
               (boxes.has(tgt) && nested.has(src)) ||
               (nested.has(src) && nested.has(tgt))) {
      // конец — элемент внутри подпроцесса: рамка контейнера проходима
      const view = new Map(boxes);
      for (const [ nid, pair ] of nested) view.set(nid, pair[0]);
      const frames = new Set();
      for (const end of [ src, tgt ]) {
        if (nested.has(end)) {
          for (const f of nested.get(end)[1]) frames.add(f);
        }
      }
      const wps = messageRoute(src, tgt, view, {
        avoid: routed, through: [ ...frames ],
      });
      routed.push(wps);
      out.push({
        id: aid, waypoints: wps, p0: wps[0], p1: wps[wps.length - 1],
        name: a.name || '', source: src, target: tgt,
      });
      continue;
    } else {
      continue;
    }

    let rect = null;
    for (const pl of places.get(elem) || []) {
      if (pl.art.id === art) {
        rect = [ pl.x, pl.y, pl.art.w, pl.art.h ];
        break;
      }
    }
    if (rect === null) continue;
    const [ p0, p1 ] = associationRoute(boxes.get(elem), rect);
    out.push({
      id: aid, p0, p1, waypoints: [ p0, p1 ],
      name: a.name || '', element: elem, artifact: art,
    });
  }
  return out;
}

/** Ассоциация — прямая: от контура элемента к контуру артефакта. */
export function associationRoute(elemBox, artRect) {
  const [ ex, ey, ew, eh ] = elemBox;
  const [ ax, ay, aw, ah ] = artRect;
  const ecx = ex + ew / 2.0, ecy = ey + eh / 2.0;
  const acx = ax + aw / 2.0, acy = ay + ah / 2.0;
  const p0 = boxHitPoint(elemBox, acx - ecx, acy - ecy);
  const p1 = boxHitPoint(artRect, ecx - acx, ecy - acy);
  return [ p0, p1 ];
}
