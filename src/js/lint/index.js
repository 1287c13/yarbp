import { YarbpLexer } from '../core/YarbpLexer.js';
import { YarbpParser } from '../core/YarbpParser.js';
import { collectCoreDiagnostics } from './core.js';
import { collectStyleDiagnostics } from './style.js';
import { normalizeFlavorName, ruleSeverity, LINT_RULES } from './meta.js';
import { buildLineStarts, positionAt } from './text.js';

export { LINT_RULES } from './meta.js';
export { formatDocument } from './formatter.js';

const FLAVOR_RE = /^\s*(?:as|как)(?=[\s\-_]|$)\s*(.+)$/i;

function parseSource(text) {
  const lexer = new YarbpLexer();
  lexer.setInitialState(text);
  lexer.tokenize();

  const parser = new YarbpParser(lexer);
  let ast = null;
  let parserError = null;

  try {
    ast = parser.getAST();
  } catch (error) {
    parserError = String(error && error.message || error);
  }

  return {
    lexer,
    parser,
    ast,
    tokens: lexer.tokens || [],
    lexerDiagnostics: lexer.diagnostics || [],
    parserDiagnostics: parser.lastDiagnostics || [],
    parserError,
  };
}

export function detectFlavor(tokens = []) {
  for (const token of tokens) {
    if (!token || token.type !== 'DIRECTIVE') continue;
    const match = String(token.value || '').match(FLAVOR_RE);
    if (match) return normalizeFlavorName(match[1]);
  }
  return null;
}

function normalizeRaw(raw, text, starts, config) {
  const offset = Math.max(0, Math.min(Number(raw.offset) || 0, text.length));
  const length = Math.max(0, Number(raw.length) || 0);
  const end = Math.min(text.length, offset + length);
  const startPosition = positionAt(starts, offset);
  const endPosition = positionAt(starts, end);
  const meta = LINT_RULES[raw.ruleId];
  const severity = raw.severityOverride || ruleSeverity(raw.ruleId, config) ||
    meta?.severity || 'warning';

  return {
    ruleId: raw.ruleId,
    severity,
    message: String(raw.message || '').trim(),
    line: startPosition.line,
    column: startPosition.column,
    endLine: endPosition.line,
    endColumn: endPosition.column,
    offset,
    length,
    path: raw.path || '',
    source: raw.source || 'rule',
    fix: raw.fix || null,
  };
}

export function lintParsed(options = {}) {
  const {
    text = '',
    tokens = [],
    ast = null,
    lexerDiagnostics = [],
    parserDiagnostics = [],
    parserError = null,
    knownFlavors = null,
    extraDiagnostics = [],
    config = {},
    hasBom = false,
  } = options;

  const starts = buildLineStarts(text);
  const flavor = detectFlavor(tokens);
  const raw = [
    ...collectCoreDiagnostics({
      text, tokens, ast, lexerDiagnostics, parserDiagnostics,
      knownFlavors, flavor, extraDiagnostics, config, hasBom,
    }),
    ...collectStyleDiagnostics({ text, tokens, ast, config }),
  ];

  if (parserError) {
    raw.push({
      ruleId: 'core/parser',
      message: 'Не удалось собрать AST: ' + parserError,
      offset: 0,
      length: 0,
      source: 'parser',
      path: '',
      fix: null,
      severityOverride: 'error',
    });
  }

  const seen = new Set();
  const diagnostics = [];
  for (const item of raw) {
    const normalized = normalizeRaw(item, text, starts, config);
    const key = normalized.ruleId + '@' + normalized.offset + '@' + normalized.message;
    if (seen.has(key)) continue;
    seen.add(key);
    diagnostics.push(normalized);
  }

  const severityRank = { error: 0, warning: 1, info: 2 };
  diagnostics.sort((first, second) =>
    first.offset - second.offset ||
    severityRank[first.severity] - severityRank[second.severity] ||
    first.ruleId.localeCompare(second.ruleId));

  const summary = { error: 0, warning: 0, info: 0, fixable: 0 };
  for (const item of diagnostics) {
    summary[item.severity] = (summary[item.severity] || 0) + 1;
    if (item.fix) summary.fixable += 1;
  }

  return {
    version: 1,
    flavor,
    diagnostics,
    summary,
  };
}

export function lintText(text, options = {}) {
  const raw = String(text ?? '');
  const hasBom = raw.startsWith('\uFEFF');
  const source = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const parsed = parseSource(source);

  return lintParsed({
    ...parsed,
    text: source,
    hasBom,
    knownFlavors: options.knownFlavors || null,
    extraDiagnostics: options.extraDiagnostics || [],
    config: options.config || {},
  });
}
