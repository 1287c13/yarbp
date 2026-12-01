import { calcLeadingSpaces } from '../utils/utils.js';

/**
 * Enter как «продолжить строку на её уровне»: новая строка получает ровно тот
 * отступ, что был у строки, из которой её вынесли. Без этого вложенность при
 * разрыве сваливалась к нулю и абзац приходилось выравнивать `Tab`-ом вручную.
 *
 * Правила:
 *  - каретка в тексте строки — остаток уезжает на новую строку с тем же
 *    отступом, каретка встаёт на первый символ остатка;
 *  - каретка внутри самого отступа — отступ не удваивается: часть отступа
 *    после каретки «переезжает» на новую строку, а не остаётся перед ней;
 *  - выделение заменяется новой строкой с отступом строки, где оно началось;
 *  - строка без отступа даёт обычный перевод строки.
 *
 * Возвращает true, если текст изменён.
 */
export function insertIndentedNewline(textarea) {
  if (!textarea) return false;

  const value = textarea.value;
  const start = Math.min(textarea.selectionStart, textarea.selectionEnd);
  const end = Math.max(textarea.selectionStart, textarea.selectionEnd);

  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = value.indexOf('\n', start);
  if (lineEnd === -1) lineEnd = value.length;

  const indent = calcLeadingSpaces(value.slice(lineStart, lineEnd));
  const column = start - lineStart;

  // Каретка стоит внутри отступа: пробелы справа от неё уже на «новой» строке,
  // и, оставшись на месте, они дали бы двойной отступ (`  ` + `    текст`).
  const absorb = start === end && column < indent ? indent - column : 0;

  const replaceStart = start;
  const replaceEnd = end + absorb;
  const inserted = '\n' + ' '.repeat(indent);
  const caret = replaceStart + 1 + indent;

  textarea.focus();
  textarea.setSelectionRange(replaceStart, replaceEnd);

  const before = textarea.value;
  let applied = false;
  try {
    applied = document.execCommand('insertText', false, inserted);
  } catch (error) {
    applied = false;
  }

  // execCommand устарел и в некоторых окружениях (в т.ч. headless) молча
  // ничего не делает. Перевод строки обязан появиться в любом случае.
  if (!applied || textarea.value === before) {
    textarea.setRangeText(inserted, replaceStart, replaceEnd, 'end');
  }

  textarea.setSelectionRange(caret, caret);
  return true;
}
