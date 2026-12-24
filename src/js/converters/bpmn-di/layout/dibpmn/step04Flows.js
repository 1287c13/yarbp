// Шаг 4 порта: линии тока (sequence flow) и развод артефактов с линиями —
// `handle`, `first_outgoing`, `arrow_type`, `route_sequence_flows`,
// `resolve_artifacts` исходника.

import {
  ARTIFACT_GAP, ARTIFACT_RING, EPS, SPACE, VISUAL_INDENT,
} from './constants.js';
import {
  rectSegDist, rectsOverlap, segCrossesRect,
} from './geometry.js';
import { elementCenter, gridCoords, itemBoxes, offsets } from './grid.js';
import { Ring, artifactRects, requiredCell } from './ring.js';

/** Хендл (A7): середина стороны формы `[x, y, w, h]`. */
export function handle(box, side) {
  const [ x, y, w, h ] = box;
  if (side === 'r') return [ x + w, y + h / 2.0 ];
  if (side === 'l') return [ x, y + h / 2.0 ];
  if (side === 'b') return [ x + w / 2.0, y + h ];
  return [ x + w / 2.0, y ];                    // 't'
}

/** A5: первая исходящая связь узла (порядок объявления). */
export function firstOutgoing(diagram, nodeId) {
  const outs = diagram.nodes.get(nodeId).outgoing || [];
  return outs.length ? outs[0] : null;
}

/**
 * Шлюз ли элемент. В исходнике (A4) проверяется подстрока `Gateway` в id
 * элемента — в файлах bpmn.io id шлюза её содержит; здесь то же самое плюс
 * тег: разметка yarbp id по тегу не строит.
 */
function isGateway(diagram, id) {
  if (String(id).includes('Gateway')) return true;
  const node = diagram.nodes.get(id);
  return !!node && String(node.tag).includes('Gateway');
}

/**
 * A6: тип стрелки — лестница условий (первое сработавшее).
 * `src`, `tgt` — элементы с полями `id`, `c`, `r`.
 */
export function arrowType(diagram, src, tgt, flowId) {
  const right = src.c < tgt.c;
  const down = src.r < tgt.r;
  const up = src.r > tgt.r;
  const sGw = isGateway(diagram, src.id);
  const tGw = isGateway(diagram, tgt.id);
  if (right && down && sGw && flowId !== firstOutgoing(diagram, src.id)) return 'bl';
  if (right && down) return 'rt';
  if (right && up && tGw && flowId !== firstOutgoing(diagram, tgt.id)) return 'rb';
  if (right && up) return 'tl';
  if (sGw && tGw && flowId !== firstOutgoing(diagram, src.id)) return 'bb';
  if (!right) return 'tt';
  return 'rl';
}

/**
 * A1–A10: waypoints и подпись каждой sequenceFlow уровня структуры.
 * Перебор — в порядке объявления связей; связи, конец которых не в структуре
 * (внутренние связи подпроцессов), пропускаются.
 *
 * Возвращает `Map(flow_id → { id, kind, waypoints, label, name, type })`
 * в порядке объявления.
 */
export function routeSequenceFlows(diagram, grid, items, widths, heights) {
  const byId = new Map();
  for (const it of items) {
    const [ c, r ] = gridCoords(grid, it);
    byId.set(it.id, { ...it, c, r });
  }
  const boxes = itemBoxes(items, grid, widths, heights);
  const ys = offsets(heights);
  const out = new Map();

  for (const fid of diagram.flowOrder) {
    const f = diagram.flows.get(fid);
    const src = byId.get(f.source);
    const tgt = byId.get(f.target);
    if (!src || !tgt) continue;
    let aType;
    if (src.attached) {
      const sb = boxes.get(src.id), tb = boxes.get(tgt.id);
      const right = (tb[0] + tb[2] / 2.0) >= (sb[0] + sb[2] / 2.0);
      aType = right ? 'bl' : 'br';
    } else {
      aType = arrowType(diagram, src, tgt, fid);
    }
    const first = handle(boxes.get(src.id), aType[0]);
    const last = handle(boxes.get(tgt.id), aType[1]);
    let wps;
    if (aType === 'bl' || aType === 'tl' || aType === 'br') {
      wps = [ first, [ first[0], last[1] ], last ];
    } else if (aType === 'rb' || aType === 'rt') {
      wps = [ first, [ last[0], first[1] ], last ];
    } else if (aType === 'bb') {
      const lowerRow = Math.max(src.r, tgt.r);
      const yBb = ys[lowerRow];                   // нижняя граница строки lower_row
      wps = [ first, [ first[0], yBb ], [ last[0], yBb ], last ];
    } else {                                      // rl, tt
      wps = [ first, last ];
    }
    const label = [
      first[0] + VISUAL_INDENT / 2.0,
      first[1] + VISUAL_INDENT / 2.0,
    ];
    out.set(fid, {
      id: fid, kind: 'sequence', waypoints: wps, label,
      name: f.name || '', type: aType,
    });
  }
  return out;
}

/** Габарит артефакта мешает линиям: пересекают или подходят ближе `space`. */
function artBlocked(rect, segs, space = SPACE) {
  for (const [ p, q ] of segs) {
    if (segCrossesRect(p, q, rect) || rectSegDist(rect, p, q) < space - EPS) {
      return true;
    }
  }
  return false;
}

/** Габарит наезжает хоть на один из уже поставленных прямоугольников. */
function artRectsHit(rect, rects) {
  for (const r of rects) {
    if (rectsOverlap(rect, r)) return true;
  }
  return false;
}

/**
 * A14: развод артефактов с линиями — линия пересекла, артефакт в сторону.
 *
 * Артефакт лежит в нижней полосе кольца **своего элемента** (собственная
 * минимальная ячейка `required_cell`, центрированная на нём). Если линии
 * задевают габарит, артефакт сдвигается вдоль полосы (по x) на минимальный
 * сдвиг; если места нет — переносится в другую полосу кольца ('l', 't', 'r')
 * при условии, что полоса вмещает его по толщине и свободна; иначе остаётся.
 *
 * `flows` — `Map(flow_id → { waypoints })`; `slots` — `Map(id → [ci, ri])`
 * слоты после сжатия (шаг 5), если они уже не совпадают с сеткой шага 3.
 * Возвращает `Map(id элемента → [{ art, x, y }, …])` в координатах сетки.
 */
export function resolveArtifacts(grid, items, widths, heights, flows, slots = null) {
  const segs = [];
  for (const fl of flows.values()) {
    const wps = fl.waypoints;
    for (let i = 0; i + 1 < wps.length; i += 1) segs.push([ wps[i], wps[i + 1] ]);
  }
  const out = new Map();
  for (const it of items) {
    const arts = it.artifacts || [];
    if (!arts.length) continue;
    let ci, ri;
    if (slots !== null && slots.has(it.id)) {
      [ ci, ri ] = slots.get(it.id);
    } else {
      [ ci, ri ] = grid.slot(it.step, it.branch, it.role);
    }
    const [ cx, cy ] = elementCenter(widths, heights, ci, ri);
    const [ rw, rh ] = requiredCell(it);
    const ring = new Ring(cx - rw / 2.0, cy - rh / 2.0, rw, rh,
      it.ring === undefined ? ARTIFACT_RING : it.ring);
    const places = artifactRects(it, ring.x0, ring.y0, ring.w, ring.h);
    const taken = [];
    const todo = [];
    for (const pl of places) {
      const art = pl.art;
      const rect = [ pl.x, pl.y, art.w, art.h ];
      if (artBlocked(rect, segs)) todo.push(pl);
      else taken.push(rect);
    }
    for (const pl of todo) {
      const art = pl.art;
      const [ w, h ] = [ art.w, art.h ];
      const [ x, y ] = [ pl.x, pl.y ];
      // 1) сдвиг вдоль своей (нижней) полосы кольца
      const [ lo, hi ] = ring.span('b', w, h);
      let best = null;
      if (hi >= lo - 1e-9) {
        const cands = new Set([ lo, hi ]);
        for (const [ p, q ] of segs) {
          cands.add(Math.min(p[0], q[0]) - w);
          cands.add(Math.max(p[0], q[0]));
        }
        const sorted = [ ...cands ].sort((a, b) =>
          (Math.abs(a - x) - Math.abs(b - x)) || (a - b));
        for (const c of sorted) {
          if (c < lo - 1e-9 || c > hi + 1e-9) continue;
          const rect = [ c, y, w, h ];
          if (!artBlocked(rect, segs) && !artRectsHit(rect, taken)) {
            best = c;
            break;
          }
        }
      }
      if (best !== null) {
        pl.x = best;
        taken.push([ pl.x, pl.y, w, h ]);
        continue;
      }
      // 2) другая полоса кольца: левее, выше, правее
      for (const nb of [ 'l', 't', 'r' ]) {
        const across = (nb === 'l' || nb === 'r') ? w : h;
        if (ring.r < across + 2 * ARTIFACT_GAP - EPS) continue;
        const cand = ring.center(nb, w, h);
        const rect = [ cand[0], cand[1], w, h ];
        if (!artBlocked(rect, segs) && !artRectsHit(rect, taken)) {
          pl.x = cand[0];
          pl.y = cand[1];
          break;
        }
      }
      taken.push([ pl.x, pl.y, w, h ]);
    }
    out.set(it.id, places);
  }
  return out;
}
