// Кольцо резерва ячейки (шаг 2–3): `class Ring` исходника и его потребители —
// `required_cell`, `artifact_rects`.

import {
  ARTIFACT_GAP, ARTIFACT_RING, LINE_BAND,
} from './constants.js';

/** Толщина кольца под артефакт: его высота и зазор G с двух сторон. */
export function needArtifact(art) {
  return art.h + 2 * ARTIFACT_GAP;
}

/** Толщина кольца под рамку группы: отступ рамки от элемента плюс зазор G. */
export function needFrame(pad) {
  return pad + ARTIFACT_GAP;
}

/** Толщина кольца ячейки: R_min и требования объектов кольца. */
export function ringThickness(arts = [], groupPads = []) {
  let need = ARTIFACT_RING;
  for (const art of arts) need = Math.max(need, needArtifact(art));
  for (const pad of groupPads) need = Math.max(need, needFrame(pad));
  return need;
}

export class Ring {
  /** Кольцо задаётся прямоугольником ячейки (x0, y0, w, h) и толщиной r. */
  constructor(x0, y0, w, h, r) {
    this.x0 = x0;
    this.y0 = y0;
    this.w = w;
    this.h = h;
    this.r = r;
  }

  /**
   * Свободный отрезок полосы `[lo, hi]` — продольная координата начала
   * объекта `objW × objH` вне конфликтных зон (`gap` от углов ячейки).
   */
  span(band, objW, objH) {
    if (band === 'b' || band === 't') {
      return [
        this.x0 + this.r + Ring.GAP,
        this.x0 + this.w - this.r - Ring.GAP - objW,
      ];
    }
    return [
      this.y0 + this.r + Ring.GAP,
      this.y0 + this.h - this.r - Ring.GAP - objH,
    ];
  }

  /** Левый верхний угол объекта `objW × objH` в центре полосы. */
  center(band, objW, objH) {
    if (band === 'b') {
      return [
        this.x0 + (this.w - objW) / 2.0,
        this.y0 + this.h - this.r + (this.r - objH) / 2.0,
      ];
    }
    if (band === 't') {
      return [
        this.x0 + (this.w - objW) / 2.0,
        this.y0 + (this.r - objH) / 2.0,
      ];
    }
    if (band === 'r') {
      return [
        this.x0 + this.w - this.r + (this.r - objW) / 2.0,
        this.y0 + (this.h - objH) / 2.0,
      ];
    }
    return [                                    // 'l'
      this.x0 + (this.r - objW) / 2.0,
      this.y0 + (this.h - objH) / 2.0,
    ];
  }

  /**
   * Ряд объектов в полосе: по центру свободного отрезка, через `GAP`.
   * Возвращает `[{ art, x, y }]` — левый верхний угол объекта в координатах
   * ячейки.
   */
  row(band, objs) {
    const out = [];
    if (!objs || !objs.length) return out;
    const horiz = band === 'b' || band === 't';
    let total = -Ring.GAP;
    for (const o of objs) total += (horiz ? o.w : o.h) + Ring.GAP;
    const [ lo, hi ] = this.span(band, 0.0, 0.0);
    let cur = lo + Math.max(0.0, (hi - lo - total) / 2.0);
    for (const o of objs) {
      if (horiz) {
        const y = band === 'b'
          ? this.y0 + this.h - this.r + (this.r - o.h) / 2.0
          : this.y0 + (this.r - o.h) / 2.0;
        out.push({ art: o, x: cur, y });
        cur += o.w + Ring.GAP;
      } else {
        const x = band === 'r'
          ? this.x0 + this.w - this.r + (this.r - o.w) / 2.0
          : this.x0 + (this.r - o.w) / 2.0;
        out.push({ art: o, x, y: cur });
        cur += o.h + Ring.GAP;
      }
    }
    return out;
  }
}

/** Отступ от углов (конфликтных зон): `max(L, G)`. */
Ring.GAP = Math.max(LINE_BAND, ARTIFACT_GAP);

/**
 * Длина ячейки вдоль полосы под ряд объектов: сумма длин + `gap·(n+1)` +
 * `2·r` (по краям — зазор до конфликтной зоны и толщина кольца).
 */
export function ringSpanNeed(band, objs, r) {
  if (!objs || !objs.length) return 0.0;
  const horiz = band === 'b' || band === 't';
  let total = 0.0;
  for (const o of objs) total += horiz ? o.w : o.h;
  return total + Ring.GAP * (objs.length + 1) + 2 * r;
}

/** Требуемый размер ячейки: габарит элемента + резервы + объекты кольца. */
export function requiredCell(item) {
  const ring = item.ring === undefined ? ARTIFACT_RING : item.ring;
  let w = item.w + 2 * ring;
  const h = item.h + 2 * LINE_BAND + 2 * ring;
  const arts = item.artifacts || [];
  w = Math.max(w, ringSpanNeed('b', arts, ring));   // рядок в нижней полосе
  return [ w, h ];
}

/**
 * Где лежат артефакты элемента в кольце его ячейки (координаты сетки):
 * все артефакты элемента — рядком в нижней полосе кольца.
 */
export function artifactRects(item, x0, y0, cellW, cellH) {
  const ring = new Ring(x0, y0, cellW, cellH,
    item.ring === undefined ? ARTIFACT_RING : item.ring);
  return ring.row('b', (item.artifacts || []).slice());
}
