// Шаг 3: размеры элементов, роли (дорожки), артефакты и группы структуры.
// Порт `element_size`, `is_collapsed`, `role_of`, `assign_roles`,
// `artifact_size`, `element_artifacts`, `element_groups`, `group_frames`.

import {
  ARTIFACT_LABEL_GAP, ARTIFACT_TEXT_PAD, ANNOT_CHAR_W, ANNOT_LINE_H,
  CONTAINER_TAGS, GROUP_PAD, LABEL_MAX_W, LINE_H, TEXT_INSIDE_TAGS, TEXT_PAD,
} from './constants.js';
import { laneIndex } from './diagram.js';
import { plateSize, textLines } from './textMetrics.js';

/** Подпроцесс-контейнер свёрнут в исходном DI (`isExpanded="false"`). */
export function isCollapsed(diagram, eid) {
  const shape = diagram.di_shapes.get(eid);
  return !!shape && shape.isExpanded === 'false';
}

/** Роль элемента — номер его дорожки (с 1); вне дорожек — роль 1. */
export function roleOf(diagram, eid) {
  const idx = laneIndex(diagram, eid);
  return idx === null ? 1 : idx + 1;
}

/**
 * Роли (дорожки) элементов структуры — правило P4 (шаг 4).
 *
 * База — дорожка элемента. Шлюзы переназначаются: если ветка шлюза совпадает
 * с веткой ПЕРВОГО входящего источника, роль = роль этого источника (из кэша
 * — если источник сам переназначен, — иначе его дорожка). События остаются в
 * своей дорожке.
 */
export function assignRoles(diagram, elems, branch) {
  const cache = new Map();
  const roles = new Map();
  for (const eid of elems) {                     // порядок объявления
    const node = diagram.nodes.get(eid);
    const base = roleOf(diagram, eid);
    let role = base;
    if (String(node.tag).includes('Gateway')) {
      const srcs = (node.incoming || [])
        .filter(fid => diagram.flows.has(fid))
        .map(fid => diagram.flows.get(fid).source);
      const b = branch.get(eid);
      if (srcs.length && b !== undefined && b === branch.get(srcs[0])) {
        const srcRole = cache.get(srcs[0]) || roleOf(diagram, srcs[0]);
        if (srcRole !== null && srcRole !== undefined) {
          role = srcRole;
          cache.set(eid, role);
        }
      }
    }
    roles.set(eid, role);
  }
  return roles;
}

/**
 * Габарит артефакта (форма + подпись) по тексту — для кольца резерва.
 * `{ w, h, shape: {dx, dy, w, h}, label: {dx, dy, w, h} | null }`.
 */
export function artifactSize(diagram, aid) {
  const art = diagram.artifacts.get(aid);
  const b = diagram.di_shapes.get(aid) || { w: 100, h: 30 };
  if (art.tag === 'textAnnotation') {
    const text = String(art.text || '').trim();
    if (text) {
      const lines = textLines(text, LABEL_MAX_W, ANNOT_CHAR_W);
      let longest = 0;
      for (const ln of lines) longest = Math.max(longest, ln.length);
      const sw = longest * ANNOT_CHAR_W + 2 * ARTIFACT_TEXT_PAD;
      const sh = lines.length * ANNOT_LINE_H + 2 * ARTIFACT_TEXT_PAD;
      return { w: sw, h: sh, shape: { dx: 0.0, dy: 0.0, w: sw, h: sh }, label: null };
    }
    return {                                     // пустая сноска — как в DI
      w: b.w, h: b.h,
      shape: { dx: 0.0, dy: 0.0, w: b.w, h: b.h },
      label: null,
    };
  }
  const sw = b.w, sh = b.h;                      // значок объекта данных — из DI
  const name = String(art.name || '').trim();
  if (!name) {
    return { w: sw, h: sh, shape: { dx: 0.0, dy: 0.0, w: sw, h: sh }, label: null };
  }
  const plate = plateSize(name);
  const lw = plate.w, lh = plate.h;
  const ldx = (sw - lw) / 2.0;                   // подпись — по центру под фигурой
  const ldy = sh + ARTIFACT_LABEL_GAP;
  const x0 = Math.min(0.0, ldx);
  const w = Math.max(sw, ldx + lw) - x0;
  const h = ldy + lh;
  return {
    w, h,
    shape: { dx: -x0, dy: 0.0, w: sw, h: sh },
    label: { dx: ldx - x0, dy: ldy, w: lw, h: lh },
  };
}

/**
 * Артефакты структуры, привязанные ассоциациями к её элементам:
 * `Map(id элемента → [артефакт, …])`.
 */
export function elementArtifacts(diagram, elems) {
  const hosts = new Set(elems);
  const out = new Map();
  for (const assocId of diagram.associationOrder) {
    const assoc = diagram.associations.get(assocId);
    let host = null, artId = null;
    if (hosts.has(assoc.source) && diagram.artifacts.has(assoc.target)) {
      host = assoc.source; artId = assoc.target;
    } else if (hosts.has(assoc.target) && diagram.artifacts.has(assoc.source)) {
      host = assoc.target; artId = assoc.source;
    } else {
      continue;
    }
    const art = { ...diagram.artifacts.get(artId), ...artifactSize(diagram, artId) };
    if (art.label !== null && art.label !== undefined) {
      art.label = { ...art.label, text: art.name };
    }
    art.horizontal = art.w >= art.h;
    art.thickness = art.horizontal ? art.h : art.w;
    if (!out.has(host)) out.set(host, []);
    out.get(host).push(art);
  }
  return out;
}

/**
 * Группы структуры: `Map(id элемента → [группа, …])`.
 *
 * В исходнике группа захватывает узлы с тем же `<bpmn:categoryValueRef>`; в
 * модели yarbp у группы есть список владельцев (`owners`) — по нему и
 * строится членство.
 */
export function elementGroups(diagram, elems) {
  const out = new Map();
  for (const eid of elems) {
    const gs = [];
    for (const gid of diagram.groupOrder) {
      const group = diagram.groups.get(gid);
      if ((group.owners || []).includes(eid)) gs.push(group);
    }
    if (gs.length) out.set(eid, gs);
  }
  return out;
}

/**
 * Рамки групп: габарит элементов группы плюс `GROUP_PAD` по сторонам;
 * подпись — имя группы плашкой сверху по центру рамки.
 * Возвращает `[{ id, x, y, w, h, label? }]`.
 */
export function groupFrames(items, boxes) {
  const bb = new Map();
  for (const it of items) {
    for (const g of it.groups || []) {
      if (!bb.has(g.id)) {
        bb.set(g.id, { name: g.name || '', x0: 1e18, y0: 1e18, x1: -1e18, y1: -1e18 });
      }
      const acc = bb.get(g.id);
      const b = boxes.get(it.id);
      if (!b) continue;
      acc.x0 = Math.min(acc.x0, b[0]);
      acc.y0 = Math.min(acc.y0, b[1]);
      acc.x1 = Math.max(acc.x1, b[0] + b[2]);
      acc.y1 = Math.max(acc.y1, b[1] + b[3]);
    }
  }
  const out = [];
  for (const [ gid, acc ] of bb) {
    if (acc.x0 > acc.x1) continue;
    const rect = {
      id: gid,
      x: acc.x0 - GROUP_PAD,
      y: acc.y0 - GROUP_PAD,
      w: (acc.x1 - acc.x0) + 2 * GROUP_PAD,
      h: (acc.y1 - acc.y0) + 2 * GROUP_PAD,
    };
    const name = String(acc.name || '').trim();
    if (name) {
      const plate = plateSize(name);
      rect.label = {
        x: rect.x + (rect.w - plate.w) / 2.0,
        y: rect.y, w: plate.w, h: plate.h,
      };
    }
    out.push(rect);
  }
  return out;
}

/**
 * Размер элемента — его форма (габарит = форма).
 *
 * Развёрнутый подпроцесс-контейнер: раскладка его структуры (рекурсивный
 * вызов `layoutStructure`) → габарит содержимого плюс рамка. Задача: ширина
 * из формы, высота растёт по имени внутри фигуры. Свёрнутый подпроцесс —
 * форма (как задача), его внутренности не раскладываются.
 */
export function elementSize(diagram, eid, layoutStructure, subprocessSize) {
  const node = diagram.nodes.get(eid);
  const tag = node.tag;
  if (CONTAINER_TAGS.has(tag) && !isCollapsed(diagram, eid)) {
    const child = layoutStructure(diagram, eid);
    const size = subprocessSize(child.geom);
    return { ...size, layout: child };
  }
  const b = diagram.di_shapes.get(eid) || { w: 100, h: 80 };
  const w = b.w;
  let h = b.h;
  // имя внутри фигуры: задача или свёрнутый подпроцесс
  const nameInside = TEXT_INSIDE_TAGS.has(tag) || CONTAINER_TAGS.has(tag);
  const name = String(node.name || '').trim();
  if (nameInside && name) {
    const lines = textLines(name, w - 2 * TEXT_PAD);
    h = Math.max(h, lines.length * LINE_H + 2 * TEXT_PAD);
  }
  return { w, h, shape: { dx: 0.0, dy: 0.0, w, h }, label: null };
}
