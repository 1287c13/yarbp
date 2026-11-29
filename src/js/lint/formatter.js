import { YarbpLexer } from '../core/YarbpLexer.js';
import { YarbpParser } from '../core/YarbpParser.js';
import { DEFAULT_INDENT } from './meta.js';
import {
  buildLineStarts, lineBounds, lineIndexAt, lineIsProtected, protectedRanges,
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
      if (key === 'position') continue;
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

function computeDepths(text, tokens) {
  const starts = buildLineStarts(text);
  const depths = new Map();
  let depth = 0;

  for (const token of tokens) {
    const index = lineIndexAt(starts, token.start ?? 0);

    if (token.type === 'SCOPE_OUT') {
      depth = Math.max(0, depth - 1);
      if (!depths.has(index)) depths.set(index, depth);
      continue;
    }

    if (token.type === 'SCOPE_IN') {
      if (!depths.has(index)) depths.set(index, depth);
      depth += 1;
      continue;
    }

    if (!depths.has(index)) depths.set(index, depth);
  }

  return { starts, depths };
}

function reindent(text, indentWidth) {
  const tokens = lex(text).tokens;
  const ranges = protectedRanges(tokens, text);
  const { starts, depths } = computeDepths(text, tokens);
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

    const content = raw.replace(/^[ \t]+/, '');
    const depth = Math.max(0, depths.get(index) || 0);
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
 * строки, табы в отступе и (по умолчанию) выравнивание отступов по глубине
 * scope-токенов. Code-блоки и многострочные значения не трогаются.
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
    const candidate = finish(reindent(working, indentWidth));
    if (!verify || (verifiable && sameAst(original.ast, parse(candidate).ast))) {
      working = candidate;
      reindented = true;
    }
  }

  let formatted = finish(working);
  let verified = !verify || (verifiable && sameAst(original.ast, parse(formatted).ast));

  if (!verified && reindentEnabled) {
    // Откат к правкам, которые не меняют структуру: только пробелы/табы/EOF.
    formatted = finish(applyWhitespace(normalized, indentWidth));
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
