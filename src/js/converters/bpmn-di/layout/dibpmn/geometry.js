// Геометрия порта: прямоугольники, отрезки, расстояния.
//
// Бокс везде — кортеж-массив `[x, y, w, h]`, точка — `[x, y]` (как в исходнике:
// боксы и точки там тоже кортежи). Функции — по именам исходника.

import { EPS } from './constants.js';

/** Прямоугольники пересекаются (касание — не пересечение). */
export function rectsOverlap(a, b, eps = EPS) {
  const [ ax, ay, aw, ah ] = a;
  const [ bx, by, bw, bh ] = b;
  return ax + eps < bx + bw && bx + eps < ax + aw &&
         ay + eps < by + bh && by + eps < ay + ah;
}

/** Отрезок пересекает внутренность прямоугольника (bbox-тест: отрезки осевые). */
export function segHitsRect(p, q, rect, eps = EPS) {
  const [ x, y, w, h ] = rect;
  const x0 = x + eps, y0 = y + eps, x1 = x + w - eps, y1 = y + h - eps;
  const sx0 = Math.min(p[0], q[0]), sx1 = Math.max(p[0], q[0]);
  const sy0 = Math.min(p[1], q[1]), sy1 = Math.max(p[1], q[1]);
  return sx0 < x1 && sx1 > x0 && sy0 < y1 && sy1 > y0;
}

/** Пересекает ли отрезок p–q внутренность прямоугольника (развод A14). */
export function segCrossesRect(p, q, rect, eps = 1e-6) {
  const [ x, y, w, h ] = rect;
  const x0 = x + eps, y0 = y + eps, x1 = x + w - eps, y1 = y + h - eps;
  const sx0 = Math.min(p[0], q[0]), sx1 = Math.max(p[0], q[0]);
  const sy0 = Math.min(p[1], q[1]), sy1 = Math.max(p[1], q[1]);
  return sx0 < x1 && sx1 > x0 && sy0 < y1 && sy1 > y0;
}

/** Ориентация отрезка: 'h', 'v', null (точка) или 'd' (диагональ). */
export function segOrient(p, q) {
  if (Math.abs(p[1] - q[1]) < EPS) {
    return Math.abs(p[0] - q[0]) < EPS ? null : 'h';
  }
  if (Math.abs(p[0] - q[0]) < EPS) return 'v';
  return 'd';
}

/** Расстояние между прямоугольником (x, y, w, h) и осевым отрезком p–q. */
export function rectSegDist(rect, p, q) {
  const [ x, y, w, h ] = rect;
  const x0 = x, y0 = y, x1 = x + w, y1 = y + h;
  const sx0 = Math.min(p[0], q[0]), sx1 = Math.max(p[0], q[0]);
  const sy0 = Math.min(p[1], q[1]), sy1 = Math.max(p[1], q[1]);
  const dx = Math.max(x0 - sx1, sx0 - x1, 0.0);
  const dy = Math.max(y0 - sy1, sy0 - y1, 0.0);
  return Math.sqrt(dx * dx + dy * dy);
}

/** Расстояние между прямоугольниками (0 — пересекаются или касаются). */
export function rectDist(a, b) {
  const [ ax, ay, aw, ah ] = a;
  const [ bx, by, bw, bh ] = b;
  const dx = Math.max(bx - (ax + aw), ax - (bx + bw), 0.0);
  const dy = Math.max(by - (ay + ah), ay - (by + bh), 0.0);
  return Math.sqrt(dx * dx + dy * dy);
}

/** Точка на контуре бокса: из центра по направлению (dx, dy). */
export function boxHitPoint(box, dx, dy) {
  const [ x, y, w, h ] = box;
  const cx = x + w / 2.0, cy = y + h / 2.0;
  const tx = Math.abs(dx) > EPS ? (w / 2.0) / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > EPS ? (h / 2.0) / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  return [cx + dx * t, cy + dy * t];
}

/** Пары соседних точек ломаной: `[[p0,p1],[p1,p2],…]`. */
export function segmentsOf(waypoints) {
  const out = [];
  for (let i = 0; i + 1 < waypoints.length; i += 1) {
    out.push([ waypoints[i], waypoints[i + 1] ]);
  }
  return out;
}

/** Копия точки (массив из двух чисел) — геометрия модели не должна алиасить расчёт. */
export function copyPoint(p) {
  return p ? [ p[0], p[1] ] : null;
}
