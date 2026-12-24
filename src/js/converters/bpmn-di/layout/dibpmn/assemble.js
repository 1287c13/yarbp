// Сборка DI-слоя схемы: порт `pool_shapes`, `scheme_blocks`,
// `route_cross_message_flows`, `place_cross_message_labels`, `build_di_layer`.

import {
  BLACKBOX_H, POOL_GAP, POOL_HEADER, POOL_PAD,
} from './constants.js';
import { addStructureDi } from './convertDi.js';
import { poolParticipant } from './diagram.js';
import { contentBbox } from './frame.js';
import { candidates, valid } from './step07Labels.js';
import { messageRoute } from './step06MessageFlows.js';
import { plateSize } from './textMetrics.js';

/** Прямоугольник в словарь `{ x, y, w, h }` со смещением (ox, oy). */
export function rectDict(rect, ox = 0.0, oy = 0.0) {
  return { x: rect[0] + ox, y: rect[1] + oy, w: rect[2], h: rect[3] };
}

/**
 * Рамки пула и дорожек структуры по её финальной раскладке:
 * `Map(id пула/дорожки → { x, y, w, h })`. Содержимое отстоит от линий пула и
 * дорожек на `POOL_PAD`, границы дорожек — по середине зазора.
 */
export function poolShapes(diagram, items, geom, processId = null) {
  const pid = processId === null ? diagram.processes[0] : processId;
  const lanes = diagram.lanes_by_process.get(pid) || [];
  if (!lanes.length) return new Map();
  const roles = new Map();
  for (const it of items) {
    const b = geom.boxes.get(it.id);
    if (!b) continue;
    if (!roles.has(it.role)) roles.set(it.role, [ b[1], b[1] + b[3] ]);
    const band = roles.get(it.role);
    band[0] = Math.min(band[0], b[1]);
    band[1] = Math.max(band[1], b[1] + b[3]);
    for (const pl of geom.places.get(it.id) || []) {
      band[0] = Math.min(band[0], pl.y);
      band[1] = Math.max(band[1], pl.y + pl.art.h);
    }
  }
  const roleOf = new Map(items.map(it => [ it.id, it.role ]));
  for (const lab of geom.labels) {                // подписи элементов — в дорожку
    if (lab.kind !== 'element' || !roleOf.has(lab.id)) continue;
    const r = lab.rect;
    const band = roles.get(roleOf.get(lab.id));
    band[0] = Math.min(band[0], r[1]);
    band[1] = Math.max(band[1], r[1] + r[3]);
  }
  const [ xs0, ys0, xs1, ys1 ] = contentBbox(geom);
  const n = lanes.length;
  const bands = [];
  for (let k = 1; k <= n; k += 1) {
    if (roles.has(k)) {
      bands.push(roles.get(k).slice());
    } else {                                      // пустая дорожка — нулевой высоты
      const edge = bands.length ? bands[bands.length - 1][1] : ys0;
      bands.push([ edge, edge ]);
    }
  }
  const bounds = [ ys0 - POOL_PAD ];
  for (let k = 0; k < n - 1; k += 1) {
    bounds.push((bands[k][1] + bands[k + 1][0]) / 2.0);
  }
  bounds.push(ys1 + POOL_PAD);
  const laneX = xs0 - POOL_PAD;
  const laneW = (xs1 - xs0) + 2 * POOL_PAD;
  const out = new Map();
  const pool = poolParticipant(diagram, pid);
  if (pool !== null) {
    out.set(pool, {
      x: laneX - POOL_HEADER, y: bounds[0],
      w: laneW + POOL_HEADER, h: bounds[bounds.length - 1] - bounds[0],
    });
  }
  lanes.forEach((lane, k) => {
    out.set(lane.id, {
      x: laneX, y: bounds[k], w: laneW, h: bounds[k + 1] - bounds[k],
    });
  });
  return out;
}

/**
 * Блоки схемы: процессы со своими раскладками и смещениями, их пулы и
 * дорожки — рамками, «чёрные ящики» — пустыми рамками. Порядок — порядок
 * участников collaboration, затем оставшиеся процессы.
 */
export function schemeBlocks(diagram, layoutFn) {
  const layouts = new Map();
  for (const pid of diagram.processes) layouts.set(pid, layoutFn(diagram, pid));

  const order = [];
  const used = new Set();
  for (const partId of diagram.participantOrder) {
    const part = diagram.participants.get(partId);
    const pref = part.processRef;
    if (pref && layouts.has(pref) && !used.has(pref)) {
      used.add(pref);
      order.push({ kind: 'process', process: pref, pool: partId });
    } else if (!pref || !layouts.has(pref)) {      // чёрный ящик (или чужой процесс)
      order.push({ kind: 'box', participant: partId });
    }
  }
  for (const pid of diagram.processes) {
    if (!used.has(pid)) order.push({ kind: 'process', process: pid, pool: null });
  }
  const single = order.length === 1 && order[0].kind === 'process';

  for (const b of order) {
    if (b.kind !== 'process') continue;
    const lay = layouts.get(b.process);
    b.layout = lay;
    const shapes = poolShapes(diagram, lay.items, lay.geom, b.process);
    b.shapesLocal = shapes;
    const pool = b.pool ? shapes.get(b.pool) : undefined;
    let frame;
    if (pool) {
      frame = pool;
    } else if (shapes.size) {                      // дорожки без пула
      const xs0 = Math.min(...[ ...shapes.values() ].map(r => r.x));
      const ys0 = Math.min(...[ ...shapes.values() ].map(r => r.y));
      const xs1 = Math.max(...[ ...shapes.values() ].map(r => r.x + r.w));
      const ys1 = Math.max(...[ ...shapes.values() ].map(r => r.y + r.h));
      frame = { x: xs0, y: ys0, w: xs1 - xs0, h: ys1 - ys0 };
    } else {                                       // без пула и дорожек — контент
      const [ x0, y0, x1, y1 ] = contentBbox(lay.geom);
      frame = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    b.frameLocal = frame;
  }

  let pools = order
    .filter(b => b.kind === 'process' && b.pool && b.shapesLocal.has(b.pool))
    .map(b => b.frameLocal);
  if (!pools.length) {
    pools = order.filter(b => b.kind === 'process').map(b => b.frameLocal);
  }
  let big = null;
  for (const r of pools) {
    if (big === null || r.w * r.h > big.w * big.h) big = r;
  }
  const boxW = big ? big.w : 0.0;                 // ширина — по самому большому пулу
  const boxH = BLACKBOX_H;                        // высота — фиксированная

  let cursor = 0.0;
  for (const b of order) {
    if (b.kind === 'process') {
      const fr = b.frameLocal;
      if (single) {                                // одна структура — как есть
        b.ox = 0.0;
        b.oy = 0.0;
      } else {                                     // пулы — по левому краю схемы
        b.ox = -fr.x;
        b.oy = cursor - fr.y;
      }
      b.frame = { x: fr.x + b.ox, y: fr.y + b.oy, w: fr.w, h: fr.h };
      b.shapes = new Map();
      for (const [ sid, r ] of b.shapesLocal) {
        b.shapes.set(sid, { x: r.x + b.ox, y: r.y + b.oy, w: r.w, h: r.h });
      }
      cursor = b.frame.y + fr.h + POOL_GAP;
    } else {                                       // чёрный ящик — по левому краю
      b.rect = { x: 0.0, y: cursor, w: boxW, h: boxH };
      cursor += boxH + POOL_GAP;
    }
  }
  return order;
}

/**
 * Потоки сообщений между процессами и на пул: трассы в общей системе
 * координат (элементы — боксы своих процессов, пулы и «чёрные ящики» — рамки).
 */
export function routeCrossMessageFlows(diagram, blocks) {
  const boxes = new Map();
  const routed = [];
  const done = new Set();
  for (const b of blocks) {
    if (b.kind !== 'process') continue;
    const ox = b.ox, oy = b.oy;
    for (const [ eid, box ] of b.layout.geom.boxes) {
      boxes.set(eid, [ box[0] + ox, box[1] + oy, box[2], box[3] ]);
    }
    for (const f of b.layout.geom.msg_flows) {
      done.add(f.id);
      routed.push(f.waypoints.map(p => [ p[0] + ox, p[1] + oy ]));
    }
  }
  const pools = new Map();
  for (const b of blocks) {
    if (b.kind === 'process') {
      if (b.pool && b.shapes && b.shapes.has(b.pool)) {
        const r = b.shapes.get(b.pool);
        pools.set(b.pool, [ r.x, r.y, r.w, r.h ]);
      }
    } else {
      const r = b.rect;
      pools.set(b.participant, [ r.x, r.y, r.w, r.h ]);
    }
  }
  const out = [];
  const black = new Set(blocks.filter(b => b.kind === 'box').map(b => b.participant));
  for (const fid of diagram.messageOrder) {
    if (done.has(fid)) continue;
    const mf = diagram.message_flows.get(fid);
    const src = mf.source, tgt = mf.target;
    const view = new Map(boxes);
    if (pools.has(src)) view.set(src, pools.get(src));
    if (pools.has(tgt)) view.set(tgt, pools.get(tgt));
    if (!view.has(src) || !view.has(tgt)) continue;
    const wps = messageRoute(src, tgt, view, { avoid: routed, drop: black });
    routed.push(wps);
    out.push({
      id: fid, waypoints: wps, name: mf.name || '', source: src, target: tgt,
    });
  }
  return out;
}

/**
 * Подписи межпроцессных потоков сообщений: геометрия схемы целиком —
 * боксы, линии тока, потоки сообщений, ассоциации и артефакты всех процессов
 * (со смещениями), плюс уже расставленные подписи.
 */
export function placeCrossMessageLabels(diagram, blocks, cross) {
  const geo = { boxes: new Map(), segs: [], arts: [], W: 0.0, H: 0.0 };
  const placed = new Map();
  for (const b of blocks) {
    if (b.kind !== 'process') continue;
    const ox = b.ox, oy = b.oy;
    const geom = b.layout.geom;
    for (const [ eid, box ] of geom.boxes) {
      geo.boxes.set(eid, [ box[0] + ox, box[1] + oy, box[2], box[3] ]);
    }
    const addSegs = (prefix, wps) => {
      for (let i = 0; i + 1 < wps.length; i += 1) {
        geo.segs.push([ prefix, wps[i], wps[i + 1] ]);
      }
    };
    for (const f of geom.flows) {
      addSegs('seq:' + f.id, f.waypoints.map(p => [ p[0] + ox, p[1] + oy ]));
    }
    for (const f of geom.msg_flows) {
      addSegs('msg:' + f.id, f.waypoints.map(p => [ p[0] + ox, p[1] + oy ]));
    }
    for (const a of geom.assoc) {
      addSegs('assoc:' + a.id, a.waypoints.map(p => [ p[0] + ox, p[1] + oy ]));
    }
    for (const pls of geom.places.values()) {
      for (const pl of pls) {
        geo.arts.push([ pl.x + ox, pl.y + oy, pl.art.w, pl.art.h ]);
      }
    }
    for (const lab of geom.labels) {
      const r = lab.rect;
      placed.set(lab.id, [ r[0] + ox, r[1] + oy, r[2], r[3] ]);
    }
  }
  for (const f of cross) {
    for (let i = 0; i + 1 < f.waypoints.length; i += 1) {
      geo.segs.push([ 'msg:' + f.id, f.waypoints[i], f.waypoints[i + 1] ]);
    }
  }
  const out = [];
  for (const f of cross) {
    const name = String(f.name || '').trim();
    if (!name) continue;
    const plate = plateSize(name);
    const lab = {
      kind: 'message', id: f.id, text: name,
      w: plate.w, h: plate.h, lines: plate.lines, waypoints: f.waypoints,
    };
    let chosen = null;
    for (const [ cname, rect ] of candidates(lab, geo)) {
      const [ ok ] = valid(rect, geo, placed, false);
      if (ok) {
        chosen = [ cname, rect ];
        break;
      }
    }
    if (chosen === null) {
      throw new Error('labels: no place for ' + f.id + ' ' + JSON.stringify(name));
    }
    placed.set(f.id, chosen[1]);
    out.push({
      kind: 'message', id: f.id, text: name,
      w: plate.w, h: plate.h, lines: plate.lines,
      rect: chosen[1], place: chosen[0],
    });
  }
  return out;
}

/**
 * DI-словарь по блокам схемы: `{ shapes: Map, edges: Map }`.
 *
 * `shapes` — фигуры: элементы (боксы) и подписи, рамки групп, артефакты
 * (форма и подпись), пул и дорожки; `edges` — рёбра: линии тока, потоки
 * сообщений (внутри процессов и межпроцессные), ассоциации и их подписи.
 * Подпроцессы — рекурсивно (`addStructureDi`).
 */
export function buildDiLayer(diagram, blocks) {
  const shapes = new Map();
  const edges = new Map();
  for (const b of blocks) {
    if (b.kind === 'process') {
      addStructureDi(b.layout, b.ox, b.oy, shapes, edges);
      for (const [ sid, r ] of b.shapes) {
        shapes.set(sid, { x: r.x, y: r.y, w: r.w, h: r.h });
      }
    } else {                                       // чёрный ящик — пустая рамка
      const r = b.rect;
      shapes.set(b.participant, { x: r.x, y: r.y, w: r.w, h: r.h });
    }
  }
  const cross = routeCrossMessageFlows(diagram, blocks);
  for (const f of cross) {
    edges.set(f.id, { waypoints: f.waypoints.map(p => [ p[0], p[1] ]) });
  }
  for (const lab of placeCrossMessageLabels(diagram, blocks, cross)) {
    const edge = edges.get(lab.id);
    if (edge) edge.label = rectDict(lab.rect);
  }
  return { shapes, edges };
}
