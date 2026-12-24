// Шаг 7 порта: подписи — `geometry`, `collect_labels`, `exit_candidates`,
// `bend_candidates`, `msg_candidates`, `assoc_candidates`, `candidates`,
// `_cell_of`, `_in_grid`, `_valid`, `_conflict_growth`, `_lab_in_geo`,
// `_grow_to_fit`, `place_labels`.

import {
  EPS, FLOW_LABEL_GAP, MAX_PASSES, OFFSET,
} from './constants.js';
import { rectsOverlap, segHitsRect } from './geometry.js';
import { offsets, placementOrder } from './grid.js';
import { resolveArtifacts } from './step04Flows.js';
import { deriveGrid } from './step05Compress.js';
import {
  associationLines, nestedBoxes, routeMessageFlows,
} from './step06MessageFlows.js';
import { plateSize } from './textMetrics.js';

/**
 * Вся геометрия раскладки шага 6 по текущей сетке (state): боксы элементов,
 * линии тока (`deriveGrid`), потоки сообщений и ассоциации, артефакты в
 * кольцах (`resolveArtifacts`), отрезки всех линий, прямоугольники артефактов,
 * границы сетки.
 */
export function geometry(state, diagram, grid, items) {
  const [ boxes, flows ] = deriveGrid(state);
  const flowMap = new Map(flows.map(f => [ f.id, f ]));
  const places = resolveArtifacts(grid, items, state.widths, state.heights,
    flowMap, state.pos);
  const msgFlows = routeMessageFlows(diagram, boxes);
  const assoc = associationLines(diagram, boxes, places, {
    avoid: msgFlows.map(f => f.waypoints),
    nested: nestedBoxes(items, boxes),
  });

  const segs = [];
  const addSegs = (prefix, wps) => {
    for (let i = 0; i + 1 < wps.length; i += 1) {
      segs.push([ prefix, wps[i], wps[i + 1] ]);
    }
  };
  for (const f of flows) addSegs('seq:' + f.id, f.waypoints);
  for (const f of msgFlows) addSegs('msg:' + f.id, f.waypoints);
  for (const a of assoc) addSegs('assoc:' + a.id, a.waypoints);

  const arts = [];
  for (const pls of places.values()) {
    for (const pl of pls) arts.push([ pl.x, pl.y, pl.art.w, pl.art.h ]);
  }
  const xs = offsets(state.widths);
  const ys = offsets(state.heights);
  return {
    boxes, flows, msg_flows: msgFlows, assoc, places, segs, arts, xs, ys,
    W: xs[xs.length - 1], H: ys[ys.length - 1],
  };
}

/**
 * Подписи шага: размер (`plateSize`), вид, текст, якорь.
 * Порядок: элементы (события и шлюзы) → линии тока → потоки сообщений →
 * ассоциации.
 */
export function collectLabels(diagram, items, geo) {
  const out = [];
  for (const it of placementOrder(items)) {
    const tag = it.tag;
    if (!tag.includes('Event') && !tag.includes('Gateway')) continue;
    const name = String(diagram.nodes.get(it.id).name || '').trim();
    if (!name) continue;
    const plate = plateSize(name);
    out.push({
      kind: 'element', id: it.id, text: name,
      w: plate.w, h: plate.h, lines: plate.lines,
      attached: !!it.attached,
    });
  }
  for (const f of geo.flows) {
    const name = String(f.name || '').trim();
    if (!name) continue;
    const src = diagram.flows.get(f.id).source;
    const outs = diagram.nodes.get(src).outgoing || [];
    const first = outs.length > 0 && outs[0] === f.id;
    const plate = plateSize(name);
    out.push({
      kind: 'flow', id: f.id, text: name,
      w: plate.w, h: plate.h, lines: plate.lines,
      first, waypoints: f.waypoints,
    });
  }
  for (const f of geo.msg_flows) {
    const name = String(f.name || '').trim();
    if (!name) continue;
    const plate = plateSize(name);
    out.push({
      kind: 'message', id: f.id, text: name,
      w: plate.w, h: plate.h, lines: plate.lines, waypoints: f.waypoints,
    });
  }
  for (const a of geo.assoc) {
    const name = String(a.name || '').trim();
    if (!name) continue;
    const plate = plateSize(name);
    out.push({
      kind: 'assoc', id: a.id, text: name,
      w: plate.w, h: plate.h, lines: plate.lines,
      p0: a.p0, p1: a.p1, waypoints: a.waypoints,
    });
  }
  return out;
}

/**
 * Кандидаты «рядом с выходом»: `p` — точка выхода, `q` — следующая точка.
 * От линии — `OFFSET`; вдоль линии — `OFFSET`, но не дальше середины отрезка.
 */
export function exitCandidates(p, q, w, h) {
  const out = [];
  if (Math.abs(p[1] - q[1]) < EPS) {              // горизонтальный выход
    const along = Math.min(OFFSET, Math.max(0.0, (Math.abs(q[0] - p[0]) - w) / 2.0));
    if (q[0] > p[0]) {                            // вправо
      out.push([ 'exit-r-dn', [ p[0] + along, p[1] + OFFSET, w, h ] ]);
      out.push([ 'exit-r-up', [ p[0] + along, p[1] - OFFSET - h, w, h ] ]);
    } else {                                      // влево
      out.push([ 'exit-l-dn', [ p[0] - along - w, p[1] + OFFSET, w, h ] ]);
      out.push([ 'exit-l-up', [ p[0] - along - w, p[1] - OFFSET - h, w, h ] ]);
    }
  } else {                                        // вертикальный выход
    const along = Math.min(OFFSET, Math.max(0.0, (Math.abs(q[1] - p[1]) - h) / 2.0));
    if (q[1] < p[1]) {                            // вверх
      out.push([ 'exit-u-r', [ p[0] + OFFSET, p[1] - along - h, w, h ] ]);
      out.push([ 'exit-u-l', [ p[0] - OFFSET - w, p[1] - along - h, w, h ] ]);
    } else {                                      // вниз
      out.push([ 'exit-d-r', [ p[0] + OFFSET, p[1] + along, w, h ] ]);
      out.push([ 'exit-d-l', [ p[0] - OFFSET - w, p[1] + along, w, h ] ]);
    }
  }
  return out;
}

/** Кандидаты «рядом со вторым waypoint» (первый изгиб стрелки). */
export function bendCandidates(b, w, h) {
  const g = FLOW_LABEL_GAP;
  return [
    [ 'bend-rd', [ b[0] + g, b[1] + g, w, h ] ],
    [ 'bend-ld', [ b[0] - g - w, b[1] + g, w, h ] ],
    [ 'bend-ru', [ b[0] + g, b[1] - g - h, w, h ] ],
    [ 'bend-lu', [ b[0] - g - w, b[1] - g - h, w, h ] ],
  ];
}

/**
 * Кандидаты подписи сообщения: у маркера стрелки, затем вдоль линии
 * (горизонтальные участки — первыми, затем вертикальные).
 */
export function msgCandidates(wps, w, h) {
  const out = [];
  const p = wps[wps.length - 1], q = wps[wps.length - 2];   // последний отрезок
  const down = p[1] > q[1];
  const ty = down ? p[1] - OFFSET - h : p[1] + OFFSET;
  out.push([ 'arrow-r', [ p[0] + OFFSET, ty, w, h ] ]);
  out.push([ 'arrow-l', [ p[0] - OFFSET - w, ty, w, h ] ]);
  const mx0 = (p[0] + q[0]) / 2.0, my0 = (p[1] + q[1]) / 2.0;
  out.push([ 'mid-last-r', [ mx0 + OFFSET, my0 - h / 2.0, w, h ] ]);
  out.push([ 'mid-last-l', [ mx0 - OFFSET - w, my0 - h / 2.0, w, h ] ]);
  for (let i = 0; i + 1 < wps.length; i += 1) {            // середина коридора
    const a = wps[i], b = wps[i + 1];
    if (Math.abs(a[1] - b[1]) < EPS && Math.abs(a[0] - b[0]) > EPS) {
      const mx = (a[0] + b[0]) / 2.0;
      out.push([ 'mid-h-dn', [ mx - w / 2.0, a[1] + OFFSET, w, h ] ]);
      out.push([ 'mid-h-up', [ mx - w / 2.0, a[1] - OFFSET - h, w, h ] ]);
    }
  }
  for (let i = 0; i + 1 < wps.length; i += 1) {            // середина вертикали
    const a = wps[i], b = wps[i + 1];
    if (Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) > EPS) {
      const my = (a[1] + b[1]) / 2.0;
      out.push([ 'mid-v-r', [ a[0] + OFFSET, my - h / 2.0, w, h ] ]);
      out.push([ 'mid-v-l', [ a[0] - OFFSET - w, my - h / 2.0, w, h ] ]);
    }
  }
  return out;
}

/** Кандидаты подписи ассоциации: середина прямой, сбоку от линии. */
export function assocCandidates(p0, p1, w, h) {
  const mx = (p0[0] + p1[0]) / 2.0, my = (p0[1] + p1[1]) / 2.0;
  return [
    [ 'mid-r', [ mx + OFFSET, my - h / 2.0, w, h ] ],
    [ 'mid-l', [ mx - OFFSET - w, my - h / 2.0, w, h ] ],
    [ 'mid-dn', [ mx - w / 2.0, my + OFFSET, w, h ] ],
    [ 'mid-up', [ mx - w / 2.0, my - OFFSET - h, w, h ] ],
  ];
}

/**
 * Кандидаты места подписи (по виду) — список `[имя, прямоугольник]`.
 * Подпись элемента (событие, шлюз) — рядом с формой: снизу по центру, сверху,
 * справа, слева (первая свободная сторона); зазор `OFFSET`.
 */
export function candidates(lab, geo) {
  const kind = lab.kind;
  const w = lab.w, h = lab.h;
  if (kind === 'element') {
    const bx = geo.boxes.get(lab.id);
    const cx = bx[0] + bx[2] / 2.0;
    const cy = bx[1] + bx[3] / 2.0;
    if (lab.attached) {
      // пограничное событие: подпись — сбоку от ветки, затем общие стороны
      return [
        [ 'branch-r', [ cx + OFFSET, bx[1] + bx[3] + OFFSET, w, h ] ],
        [ 'branch-l', [ cx - OFFSET - w, bx[1] + bx[3] + OFFSET, w, h ] ],
        [ 'bottom', [ cx - w / 2.0, bx[1] + bx[3] + OFFSET, w, h ] ],
        [ 'top', [ cx - w / 2.0, bx[1] - OFFSET - h, w, h ] ],
        [ 'right', [ bx[0] + bx[2] + OFFSET, cy - h / 2.0, w, h ] ],
        [ 'left', [ bx[0] - OFFSET - w, cy - h / 2.0, w, h ] ],
      ];
    }
    return [
      [ 'bottom', [ cx - w / 2.0, bx[1] + bx[3] + OFFSET, w, h ] ],
      [ 'top', [ cx - w / 2.0, bx[1] - OFFSET - h, w, h ] ],
      [ 'right', [ bx[0] + bx[2] + OFFSET, cy - h / 2.0, w, h ] ],
      [ 'left', [ bx[0] - OFFSET - w, cy - h / 2.0, w, h ] ],
    ];
  }
  if (kind === 'flow') {
    const wps = lab.waypoints;
    if (lab.first || wps.length === 2) return exitCandidates(wps[0], wps[1], w, h);
    return bendCandidates(wps[1], w, h);
  }
  if (kind === 'message') return msgCandidates(lab.waypoints, w, h);
  if ((lab.waypoints || []).length > 2) return msgCandidates(lab.waypoints, w, h);
  return assocCandidates(lab.p0, lab.p1, w, h);
}

/** Ячейка сетки (столбец, строка), в которую попадает точка (x, y). */
function cellOf(state, x, y) {
  const xs = offsets(state.widths);
  const ys = offsets(state.heights);
  let ci = state.widths.length - 1;
  for (let i = 0; i < state.widths.length; i += 1) {
    if (xs[i] <= x && x < xs[i + 1]) { ci = i; break; }
  }
  let ri = state.heights.length - 1;
  for (let i = 0; i < state.heights.length; i += 1) {
    if (ys[i] <= y && y < ys[i + 1]) { ri = i; break; }
  }
  return [ ci, ri ];
}

/** Прямоугольник внутри габарита сетки (0…W, 0…H). */
function inGrid(geo, rect) {
  return rect[0] >= -EPS && rect[1] >= -EPS &&
         rect[0] + rect[2] <= geo.W + EPS &&
         rect[1] + rect[3] <= geo.H + EPS;
}

/**
 * Кандидат валиден: не пересекает линии, боксы, артефакты, подписи.
 * `bounded` — проверять «в пределах сетки» (шаг 7: сетка есть; на шаге 8
 * сетки уже нет). Возвращает `[ok, причина]`.
 */
export function valid(rect, geo, placed, bounded = true) {
  if (bounded && !inGrid(geo, rect)) return [ false, 'outside' ];
  for (const [ name, p, q ] of geo.segs) {
    if (segHitsRect(p, q, rect)) return [ false, 'line:' + name ];
  }
  for (const [ bid, b ] of geo.boxes) {
    if (rectsOverlap(rect, b)) return [ false, 'box:' + bid ];
  }
  for (const a of geo.arts) {
    if (rectsOverlap(rect, a)) return [ false, 'art' ];
  }
  for (const [ pid, pr ] of placed) {
    if (rectsOverlap(rect, pr)) return [ false, 'label:' + pid ];
  }
  return [ true, 'ok' ];
}

/**
 * Ячейки, которые надо вырастить, чтобы ушёл наезд плашки: удвоенный наезд
 * плашки на блокирующий прямоугольник b (бокс элемента или артефакт).
 * Возвращает `[[ci, ri, dw, dh, fromW, fromH, toW, toH], …]`.
 */
function conflictGrowth(rect, geo, state) {
  const rx1 = rect[0] + rect[2];
  const ry1 = rect[1] + rect[3];
  const rcx = rect[0] + rect[2] / 2.0;
  const rcy = rect[1] + rect[3] / 2.0;
  const grows = new Map();
  const blockers = [ ...geo.boxes.values(), ...geo.arts ];
  for (const b of blockers) {
    if (!rectsOverlap(rect, b)) continue;
    const bcx = b[0] + b[2] / 2.0;
    const bcy = b[1] + b[3] / 2.0;
    const dw = rcx < bcx ? 2.0 * (rx1 - b[0]) : 0.0;
    const dh = rcy < bcy ? 2.0 * (ry1 - b[1]) : 0.0;
    if (dw <= EPS && dh <= EPS) continue;
    const [ ci, ri ] = cellOf(state, bcx, bcy);
    const key = ci + ',' + ri;
    if (!grows.has(key)) grows.set(key, [ ci, ri, 0.0, 0.0 ]);
    const acc = grows.get(key);
    acc[2] = Math.max(acc[2], dw);
    acc[3] = Math.max(acc[3], dh);
  }
  const out = [];
  for (const [ ci, ri, dw, dh ] of grows.values()) {
    const cw = state.widths[ci];
    const ch = state.heights[ri];
    out.push([ ci, ri, dw, dh, cw, ch, cw + dw, ch + dh ]);
  }
  return out;
}

/**
 * Копия подписи со свежими якорями из геометрии `geo`: кандидаты подписи
 * линии считаются от её waypoints.
 */
function labInGeo(lab, geo) {
  const kind = lab.kind;
  if (kind === 'flow') {
    for (const f of geo.flows) {
      if (f.id === lab.id) return { ...lab, waypoints: f.waypoints };
    }
  } else if (kind === 'message') {
    for (const f of geo.msg_flows) {
      if (f.id === lab.id) return { ...lab, waypoints: f.waypoints };
    }
  } else if (kind === 'assoc') {
    for (const a of geo.assoc) {
      if (a.id === lab.id) {
        return { ...lab, p0: a.p0, p1: a.p1, waypoints: a.waypoints };
      }
    }
  }
  return lab;
}

/**
 * Кандидат невалиден — вылечит ли его рост ячейки? Плашка шире своей ячейки
 * — ячейка растёт до размера плашки; ячейка уже не меньше плашки, но плашка
 * наезжает на содержимое — растут ячейки блокирующих прямоугольников.
 * Возвращает запись роста `{ cells: [[ci, ri, nw, nh], …] }` или `null`.
 */
function growToFit(lab, name, rect, state, diagram, grid, items, geo, api) {
  const cx = rect[0] + rect[2] / 2.0;
  const cy = rect[1] + rect[3] / 2.0;
  if (!inGrid(geo, [ cx, cy, 0.0, 0.0 ])) return null;   // центра нет в сетке
  const [ ci, ri ] = cellOf(state, cx, cy);
  const cw = state.widths[ci];
  const ch = state.heights[ri];
  const addW = Math.max(0.0, lab.w - cw);
  const addH = Math.max(0.0, lab.h - ch);
  const options = [];
  if (addW > EPS || addH > EPS) {
    options.push([ [ ci, ri, cw + addW, ch + addH ] ]);
    if (addW > EPS && addH > EPS) {                      // оба — пробуем по одному
      options.push([ [ ci, ri, cw + addW, ch ] ]);
      options.push([ [ ci, ri, cw, ch + addH ] ]);
    }
  } else {
    const conflict = conflictGrowth(rect, geo, state);
    if (!conflict.length) return null;
    options.push(conflict.map(c => [ c[0], c[1], c[6], c[7] ]));
    if (conflict.length > 1) {                           // и по одной
      for (const c of conflict) options.push([ [ c[0], c[1], c[6], c[7] ] ]);
    }
  }
  for (const cells of options) {
    const wl = state.widths.slice();
    const hl = state.heights.slice();
    for (const [ cci, cri, nw, nh ] of cells) {
      wl[cci] = Math.max(wl[cci], nw);
      hl[cri] = Math.max(hl[cri], nh);
    }
    const grown = { ...state, widths: wl, heights: hl };
    const geo2 = api.geometry(grown, diagram, grid, items);
    const lab2 = labInGeo(lab, geo2);
    for (const [ name2, rect2 ] of candidates(lab2, geo2)) {
      if (name2 !== name) continue;
      if (valid(rect2, geo2, new Map())[0]) {
        return {
          id: lab.id, kind: lab.kind, text: lab.text, place: name,
          cell: [ cells[0][0], cells[0][1] ],
          cells,
        };
      }
      break;
    }
  }
  return null;
}

/**
 * Подписи шага 7: цикл до стабилизации (пересчёт сетки при росте ячеек).
 *
 * Проход: геометрия заново → подписи по порядку → для каждой перебор
 * кандидатов: невалидный пропускается; у первого валидного проверяется
 * ячейка — если она меньше подписи, столбец/строка растут, проход
 * начинается заново; иначе кандидат принят.
 *
 * Возвращает `{ state, labels, log }`.
 */
export function placeLabels(state, diagram, grid, items, api) {
  let cur = { ...state };
  const passes = [];
  let grows = 0;
  for (let passNo = 0; passNo < MAX_PASSES; passNo += 1) {
    const geo = api.geometry(cur, diagram, grid, items);
    const labels = collectLabels(diagram, items, geo);
    const placed = new Map();
    const records = [];
    let grow = null;
    for (const lab of labels) {
      let chosen = null;
      for (const [ name, rect ] of candidates(lab, geo)) {
        const [ ok ] = valid(rect, geo, placed);
        if (ok) {
          const cx = rect[0] + rect[2] / 2.0;
          const cy = rect[1] + rect[3] / 2.0;
          const [ ci, ri ] = cellOf(cur, cx, cy);
          const cw = cur.widths[ci];
          const ch = cur.heights[ri];
          if (lab.w > cw + EPS || lab.h > ch + EPS) {
            grow = {
              id: lab.id, kind: lab.kind, text: lab.text, place: name,
              cell: [ ci, ri ],
              cells: [ [ ci, ri, Math.max(cw, lab.w), Math.max(ch, lab.h) ] ],
            };
            break;                                       // ячейка мала — растёт
          }
          chosen = [ name, rect, [ ci, ri ] ];
          break;
        }
        grow = growToFit(lab, name, rect, cur, diagram, grid, items, geo, api);
        if (grow !== null) break;                        // невалиден, но рост лечит
      }
      if (grow !== null) break;
      if (chosen === null) {
        throw new Error('labels: no place for ' + lab.id + ' ' + JSON.stringify(lab.text));
      }
      const [ name, rect, cell ] = chosen;
      placed.set(lab.id, rect);
      records.push({
        kind: lab.kind, id: lab.id, text: lab.text,
        w: lab.w, h: lab.h, lines: lab.lines, rect, place: name, cell,
      });
    }
    passes.push({ placed: records, grow });
    if (grow === null) {
      return { state: cur, labels: records, log: { passes, grows } };
    }
    const wl = cur.widths.slice();
    const hl = cur.heights.slice();
    for (const [ ci, ri, nw, nh ] of grow.cells) {
      wl[ci] = Math.max(wl[ci], nw);
      hl[ri] = Math.max(hl[ri], nh);
    }
    cur = { ...cur, widths: wl, heights: hl };
    grows += 1;
  }
  throw new Error('labels: no stabilization in ' + MAX_PASSES + ' passes');
}
