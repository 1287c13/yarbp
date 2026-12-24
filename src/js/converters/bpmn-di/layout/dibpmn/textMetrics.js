// Метрики текста: `wrap_words`, `plate_size`, `text_lines` исходника.

import { CHAR_W, LABEL_MAX_W, LINE_H } from './constants.js';

/** Разбить слова на строки не длиннее `cap` символов (слово не рвётся). */
export function wrapWords(words, cap) {
  const lines = [];
  let cur = '';
  for (const word of words) {
    const trial = (cur + ' ' + word).trim();
    if (cur && trial.length > cap) {
      lines.push(cur);
      cur = word;
    } else {
      cur = trial;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Размер плашки подписи: `{ w, h, lines }`.
 *
 * Ширина ограничена `LABEL_MAX_W`: слова набиваются в строку жадно; слово не
 * разрывается (слово длиннее константы занимает строку целиком). `w` — ширина
 * самой длинной строки, `h` — число строк · LINE_H.
 */
export function plateSize(text) {
  const words = String(text === null || text === undefined ? '' : text)
    .split(/\s+/).filter(Boolean);
  if (!words.length) return { w: 0.0, h: 0.0, lines: [] };
  const cap = Math.trunc(LABEL_MAX_W / CHAR_W);
  const lines = wrapWords(words, cap);
  let longest = 0;
  for (const line of lines) longest = Math.max(longest, line.length);
  return { w: longest * CHAR_W, h: lines.length * LINE_H, lines };
}

/**
 * Строки текста, свёрнутые по ширине `maxW` (перенос по словам).
 * Слово не рвётся; `cap` — сколько символов влезает в `maxW`.
 */
export function textLines(text, maxW, charW = CHAR_W) {
  const words = String(text === null || text === undefined ? '' : text)
    .split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const cap = Math.max(1, Math.trunc(maxW / (charW || CHAR_W)));
  return wrapWords(words, cap);
}
