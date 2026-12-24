// DI-записи одной структуры: порт `_add_structure_di` исходника.
//
// В исходнике результат — два словаря (`shapes`, `edges`), которые потом
// переписываются в XML (`BpmnXmlManager.generate_di_layer_xml`). В yarbp ту же
// роль играет сериализатор `serializeBpmn`: он пишет DI по геометрии модели
// (`node.bounds`, `flow.waypoints`, `labelPos`), поэтому порт `_add_structure_di`
// складывает геометрию в те же два словаря, а `BpmnDiLayoutGenerator` переносит
// её в модель.

import { SUBPROCESS_HEADER, SUBPROCESS_PAD } from './constants.js';
import { contentBbox } from './frame.js';
import { groupFrames } from './sizes.js';

/** Прямоугольник в словарь `{ x, y, w, h }` со смещением (ox, oy). */
function rectDict(rect, ox, oy) {
  return { x: rect[0] + ox, y: rect[1] + oy, w: rect[2], h: rect[3] };
}

/**
 * DI-записи одной структуры (со смещением `ox`, `oy`) и её подпроцессов.
 *
 * `ox`, `oy` — куда в координатах схемы встаёт левый верхний угол содержимого
 * структуры. Фигуры — боксы элементов, рамки групп, артефакты (форма и
 * подпись); рёбра — линии тока, потоки сообщений, ассоциации и их подписи.
 * Вложенные подпроцессы — рекурсивно: содержимое их структуры ставится в бокс
 * подпроцесса с отступом рамки (`SUBPROCESS_PAD` слева, `SUBPROCESS_HEADER`
 * сверху).
 */
export function addStructureDi(layout, ox, oy, shapes, edges) {
  const geom = layout.geom;

  for (const [ eid, b ] of geom.boxes) {
    shapes.set(eid, { x: b[0] + ox, y: b[1] + oy, w: b[2], h: b[3] });
  }
  for (const g of groupFrames(layout.items, geom.boxes)) {
    const entry = { x: g.x + ox, y: g.y + oy, w: g.w, h: g.h };
    if (g.label) {
      entry.label = { x: g.label.x + ox, y: g.label.y + oy, w: g.label.w, h: g.label.h };
    }
    shapes.set(g.id, entry);
  }
  for (const lab of geom.labels) {
    if (lab.kind !== 'element') continue;
    const shape = shapes.get(lab.id);
    if (shape) shape.label = rectDict(lab.rect, ox, oy);
  }
  for (const pls of geom.places.values()) {
    for (const pl of pls) {
      const art = pl.art;
      const sh = art.shape;
      const entry = {
        x: pl.x + ox + sh.dx, y: pl.y + oy + sh.dy, w: sh.w, h: sh.h,
      };
      const lb = art.label;
      if (lb) {
        entry.label = {
          x: pl.x + ox + lb.dx, y: pl.y + oy + lb.dy, w: lb.w, h: lb.h,
        };
      }
      shapes.set(art.id, entry);
    }
  }

  const addEdge = (id, waypoints) => {
    edges.set(id, {
      waypoints: waypoints.map(p => [ p[0] + ox, p[1] + oy ]),
    });
  };
  for (const f of geom.flows || []) addEdge(f.id, f.waypoints);
  for (const f of geom.msg_flows || []) addEdge(f.id, f.waypoints);
  for (const a of geom.assoc || []) addEdge(a.id, a.waypoints);
  for (const lab of geom.labels) {
    if (lab.kind === 'flow' || lab.kind === 'message' || lab.kind === 'assoc') {
      const edge = edges.get(lab.id);
      if (edge) edge.label = rectDict(lab.rect, ox, oy);
    }
  }

  for (const [ eid, child ] of Object.entries(layout.parts || {})) {
    const b = geom.boxes.get(eid);
    if (!b) continue;
    const [ cx0, cy0 ] = contentBbox(child.geom);
    addStructureDi(child,
      ox + b[0] + SUBPROCESS_PAD - cx0,
      oy + b[1] + SUBPROCESS_HEADER - cy0,
      shapes, edges);
  }
}
