import { YarbpLexer } from '../core/YarbpLexer.js';
import { YarbpParser } from '../core/YarbpParser.js';
import { DEFAULT_INDENT } from './meta.js';
import { collectObjectGaps, collectStructure } from './structure.js';
import {
  buildLineStarts, lineBounds, lineIsProtected, protectedRanges,
} from './text.js';

function lex(text) {
  const lexer = new YarbpLexer();
  lexer.setInitialState(text);
  lexer.tokenize();
  return lexer;
}

function parse(text) {
  try {
    const lexer = lex(text);
    const parser = new YarbpParser(lexer);
    return { ast: parser.getAST(), tokens: lexer.tokens, error: null };
  } catch (error) {
    return { ast: null, tokens: [], error: String(error && error.message || error) };
  }
}

function comparable(value) {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      // Позиции — не структура: вставка пустой строки их сдвигает, а AST та же.
      if (key === 'position' || key === 'keyPosition') continue;
      result[key] = comparable(value[key]);
    }
    return result;
  }
  return value;
}

function sameAst(first, second) {
  if (!first || !second) return first === second;
  return JSON.stringify(comparable(first)) === JSON.stringify(comparable(second));
}

function applyWhitespace(text, indentWidth) {
  const tokens = lex(text).tokens;
  const ranges = protectedRanges(tokens, text);
  const starts = buildLineStarts(text);
  const lines = [];

  for (let index = 0; index < starts.length; index++) {
    const line = lineBounds(text, starts, index);
    const raw = text.slice(line.start, line.end);
    if (lineIsProtected(line, ranges)) {
      lines.push(raw);
      continue;
    }

    let value = raw.replace(/[ \t]+$/, '');
    value = value.replace(/^\t+/, match => ' '.repeat(match.length * indentWidth));
    lines.push(value);
  }

  return lines.join('\n');
}

// Недостающие пустые строки между объектами: существующие не трогаем —
// лишние (больше двух) разбирает отдельное правило style/blank-lines.
function applyObjectGaps(text) {
  const gaps = collectObjectGaps(parse(text).ast, text);
  if (!gaps.length) return text;

  const insert = new Map();
  for (const gap of gaps) {
    insert.set(gap.line, (insert.get(gap.line) || 0) + gap.missing);
  }

  const lines = text.split('\n');
  const result = [];
  for (let index = 0; index < lines.length; index++) {
    const extra = insert.get(index) || 0;
    for (let count = 0; count < extra; count++) result.push('');
    result.push(lines[index]);
  }
  return result.join('\n');
}

function reindent(text, indentWidth) {
  const parsed = parse(text);
  if (!parsed.ast) return text;

  const tokens = lex(text).tokens;
  const ranges = protectedRanges(tokens, text);
  const { starts, lineDepths } = collectStructure(parsed.ast, text);
  const lines = [];

  for (let index = 0; index < starts.length; index++) {
    const line = lineBounds(text, starts, index);
    const raw = text.slice(line.start, line.end);
    if (lineIsProtected(line, ranges)) {
      lines.push(raw);
      continue;
    }
    if (raw.trim() === '') {
      lines.push('');
      continue;
    }

    // Строки без узла (комментарии, продолжения значений) сохраняют авторский
    // отступ: пустая строка или сдвиг комментария — не то, что просил формат.
    const depth = lineDepths.get(index);
    if (depth === undefined) {
      lines.push(raw);
      continue;
    }

    const content = raw.replace(/^[ \t]+/, '');
    lines.push(' '.repeat(depth * indentWidth) + content);
  }

  return lines.join('\n');
}

function finish(text) {
  if (!text) return text;
  return text.endsWith('\n') ? text : text + '\n';
}

/**
 * Безопасное автоформатирование: пробелы в конце строк, финальный перевод
 * строки, табы в отступе, пустые строки между объектами и (по умолчанию)
 * выравнивание отступов по вложенности AST. Code-блоки, многострочные значения
 * и авторские отступы комментариев не трогаются.
 */
export function formatDocument(text, options = {}) {
  const raw = String(text ?? '');
  const indentWidth = Math.max(1, Number(options.indentWidth) || DEFAULT_INDENT);
  const reindentEnabled = options.reindent !== false;
  const verify = options.verify !== false;

  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const original = parse(normalized);
  const verifiable = !original.error && !!original.ast;
  let working = applyWhitespace(normalized, indentWidth);
  let reindented = false;

  if (reindentEnabled) {
    const candidate = finish(applyObjectGaps(reindent(working, indentWidth)));
    if (!verify || (verifiable && sameAst(original.ast, parse(candidate).ast))) {
      working = candidate;
      reindented = true;
    }
  }

  let formatted = finish(working);
  let verified = !verify || (verifiable && sameAst(original.ast, parse(formatted).ast));

  if (!verified && reindentEnabled) {
    // Откат к правкам, которые не меняют структуру: только пробелы/табы/EOF.
    formatted = finish(applyObjectGaps(applyWhitespace(normalized, indentWidth)));
    verified = !verify || (verifiable && sameAst(original.ast, parse(formatted).ast));
    reindented = false;
  }

  if (!verified && verify) {
    return {
      text: normalized,
      changed: normalized !== raw,
      verified: false,
      reindented: false,
    };
  }

  return {
    text: formatted,
    changed: formatted !== raw,
    verified: true,
    reindented,
  };
}
