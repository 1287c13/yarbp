// Габарит содержимого раскладки и размер подпроцесса — `content_bbox`,
// `subprocess_size` исходника (шаг 3: рекурсивная раскладка подпроцесса).

import { SUBPROCESS_HEADER, SUBPROCESS_PAD } from './constants.js';

/**
 * Габарит содержимого раскладки `[x0, y0, x1, y1]`: боксы, артефакты,
 * подписи. Пустая раскладка (пустая структура) — габарит 0×0 в начале
 * координат.
 */
export function contentBbox(geom) {
  let xs0 = 1e18, ys0 = 1e18, xs1 = -1e18, ys1 = -1e18;
  for (const b of geom.boxes.values()) {
    xs0 = Math.min(xs0, b[0]); ys0 = Math.min(ys0, b[1]);
    xs1 = Math.max(xs1, b[0] + b[2]); ys1 = Math.max(ys1, b[1] + b[3]);
  }
  for (const pls of geom.places.values()) {
    for (const pl of pls) {
      const art = pl.art;
      xs0 = Math.min(xs0, pl.x); ys0 = Math.min(ys0, pl.y);
      xs1 = Math.max(xs1, pl.x + art.w); ys1 = Math.max(ys1, pl.y + art.h);
    }
  }
  for (const lab of geom.labels || []) {
    const r = lab.rect;
    xs0 = Math.min(xs0, r[0]); ys0 = Math.min(ys0, r[1]);
    xs1 = Math.max(xs1, r[0] + r[2]); ys1 = Math.max(ys1, r[1] + r[3]);
  }
  if (xs1 < xs0) return [ 0.0, 0.0, 0.0, 0.0 ];   // содержимого нет
  return [ xs0, ys0, xs1, ys1 ];
}

/**
 * Размер подпроцесса — по раскладке его структуры: габарит содержимого плюс
 * рамка (поле `SUBPROCESS_PAD` слева, справа, снизу и полоса имени
 * `SUBPROCESS_HEADER` сверху). Пустая структура — сама рамка (40 × 53.2).
 * Свёрнутый подпроцесс сюда не попадает: его размер считает `elementSize`.
 */
export function subprocessSize(geom) {
  const [ x0, y0, x1, y1 ] = contentBbox(geom);
  const w = (x1 - x0) + 2 * SUBPROCESS_PAD;
  const h = (y1 - y0) + SUBPROCESS_HEADER + SUBPROCESS_PAD;
  return { w, h, shape: { dx: 0.0, dy: 0.0, w, h }, label: null };
}
