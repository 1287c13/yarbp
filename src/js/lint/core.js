import { isRuleEnabled, normalizeFlavorName } from './meta.js';
import { intersectsRange, protectedRanges } from './text.js';

const FLAVOR_RE = /^\s*(?:as|как)(?=[\s\-_]|$)\s*(.+)$/i;
const LANGUAGE_DIRECTIVE_RE = /^\s*(?:разбор-сахара|sugar-parsing|импорт|import|отключить[\s-]+идентификаторы|disable[\s-]+ids)(?=\s|$)/i;

// Дубли ключей — проблема только там, где объект становится JSON-объектом.
// В AST и XML повторяющиеся имена — норма (несколько одноимённых элементов).
const DUPLICATE_KEY_FLAVORS = new Set(['json', 'джейсон']);

const LEXER_RULE_BY_MESSAGE = {
  'expected value': 'core/empty-value',
  'unterminated quoted value': 'core/unterminated-quote',
  'unterminated code block': 'core/unterminated-code',
  'unknown prefix value': 'core/unknown-prefix',
  'empty key': 'core/empty-key',
  'invalid char': 'core/invalid-char',
};

const PARSER_RULE_MATCHERS = [
  [/рекурсивн/i, 'core/macro-recursion'],
  [/нет аргумента/i, 'core/macro-missing-arg'],
  [/нет ключа для подстановки/i, 'core/substitution-missing'],
  [/циклическ.*подстанов/i, 'core/substitution-cycle'],
  [/нельзя подставить объект или массив/i, 'core/substitution-object'],
  [/В файле|импорт|неоднознач|не найден/i, 'core/import'],
  [/разбор-сахара|сахар/i, 'core/sugar'],
];

function parserRule(message) {
  const text = String(message || '');
  for (const [regexp, ruleId] of PARSER_RULE_MATCHERS) {
    if (regexp.test(text)) return ruleId;
  }
  return 'core/parser';
}

function lineStartForLine(text, line) {
  const target = Math.max(1, Number(line) || 1);
  let start = 0;
  for (let index = 1; index < target; index++) {
    const next = text.indexOf('\n', start);
    if (next === -1) return text.length;
    start = next + 1;
  }
  return start;
}

function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.nodeType === 'MEANING') visit(node);
  for (const child of node.children || []) walkAst(child, visit);
}

export function collectCoreDiagnostics(options) {
  const {
    text = '',
    tokens = [],
    ast = null,
    lexerDiagnostics = [],
    parserDiagnostics = [],
    knownFlavors = null,
    flavor = null,
    extraDiagnostics = [],
    config = {},
    hasBom = false,
  } = options;

  const result = [];
  const seen = new Set();

  const add = (ruleId, message, offset, length = 0, extra = {}) => {
    if (!isRuleEnabled(ruleId, config)) return;
    const safeOffset = Math.max(0, Number(offset) || 0);
    const key = ruleId + '@' + safeOffset + '@' + message;
    if (seen.has(key)) return;
    seen.add(key);
    result.push({
      ruleId,
      message,
      offset: safeOffset,
      length: Math.max(0, Number(length) || 0),
      source: extra.source || 'rule',
      path: extra.path || '',
      fix: extra.fix || null,
      severityOverride: extra.severityOverride || null,
    });
  };

  for (const item of lexerDiagnostics || []) {
    const message = String(item && item.message || '').trim();
    if (!message) continue;
    const ruleId = LEXER_RULE_BY_MESSAGE[message] || 'core/syntax';
    add(ruleId, message, item.start ?? 0, 0, { source: 'lexer' });
  }

  for (const token of tokens) {
    if (!token || (!token.error && token.type !== 'UNPARSED')) continue;
    const message = String(token.error || 'не удалось разобрать').trim();
    const ruleId = LEXER_RULE_BY_MESSAGE[message] || 'core/unparsed';
    add(ruleId, message, token.start ?? 0,
      Math.max(1, (token.end ?? 0) - (token.start ?? 0)), { source: 'lexer' });
  }

  for (const item of parserDiagnostics || []) {
    const message = String(item && item.message || '').trim();
    if (!message) continue;
    add(parserRule(message), message, item.start ?? 0, 0, { source: 'parser' });
  }

  if (hasBom) {
    add('core/bom', 'Файл начинается с BOM (U+FEFF)', 0, 1, {
      source: 'rule',
      fix: { title: 'Убрать BOM', edits: [{ start: 0, end: 1, text: '' }] },
    });
  }

  const isKnownFlavor = typeof knownFlavors === 'function'
    ? name => Boolean(knownFlavors(name))
    : (knownFlavors
      ? (() => {
        const known = new Set([...knownFlavors].map(normalizeFlavorName));
        return name => known.has(name);
      })()
      : null);
  const flavorDirectives = [];

  for (const token of tokens) {
    if (!token || token.type !== 'DIRECTIVE') continue;
    const value = String(token.value || '');
    const flavorMatch = value.match(FLAVOR_RE);
    if (flavorMatch) {
      flavorDirectives.push({ token, name: normalizeFlavorName(flavorMatch[1]) });
    }

    if (LANGUAGE_DIRECTIVE_RE.test(value)) {
      const lineStart = text.lastIndexOf('\n', (token.start ?? 0) - 1) + 1;
      const prefix = text.slice(lineStart, token.start ?? 0);
      if (prefix.trim() !== '') {
        add('core/directive-scope',
          'Языковая директива должна стоять на нулевом отступе, иначе она не действует',
          token.start ?? 0, Math.max(1, (token.end ?? 0) - (token.start ?? 0)),
          { source: 'rule' });
      }
    }
  }

  if (flavorDirectives.length > 1) {
    const second = flavorDirectives[1].token;
    add('core/multiple-flavors',
      'Несколько директив «как/as»: работает первая, остальные игнорируются',
      second.start ?? 0, Math.max(1, (second.end ?? 0) - (second.start ?? 0)),
      { source: 'rule' });
  }

  if (isKnownFlavor && flavorDirectives.length && !isKnownFlavor(flavorDirectives[0].name)) {
    const first = flavorDirectives[0].token;
    add('core/unknown-flavor',
      'Неизвестный флейвор «' + flavorDirectives[0].name + '»: проверьте имя после ! как/as',
      first.start ?? 0, Math.max(1, (first.end ?? 0) - (first.start ?? 0)),
      { source: 'rule' });
  }

  if (ast) {
    const ids = new Map();
    walkAst(ast, (node) => {
      if (!node.id) return;
      const start = node.position && node.position.start || 0;
      if (ids.has(node.id)) {
        add('core/duplicate-id',
          'Идентификатор «' + node.id + '» уже использован — ссылки на #id станут неоднозначными',
          start, 0, { source: 'rule' });
      } else {
        ids.set(node.id, start);
      }
    });

    walkAst(ast, (node) => {
      if (node.valueType !== 'OBJECT' || !Array.isArray(node.children)) return;
      if (!DUPLICATE_KEY_FLAVORS.has(normalizeFlavorName(flavor))) return;
      const keys = new Map();
      for (const child of node.children) {
        if (!child || child.nodeType !== 'MEANING' || !child.key) continue;
        const start = child.position && child.position.start || 0;
        if (keys.has(child.key)) {
          add('core/duplicate-key',
            'Ключ «' + child.key + '» повторяется в одном объекте — JSON-конвертер оставит последнее значение',
            start, 0, { source: 'rule' });
        } else {
          keys.set(child.key, start);
        }
      }
    });
  }

  for (const token of tokens) {
    if (!token || token.type !== 'VALUE') continue;
    const raw = String(token.value || '').trim();
    if (!raw || raw[0] === '"' || raw[0] === "'" || /\s/.test(raw)) continue;

    const bad = /^[+-]?(?:infinity|nan)$/i.test(raw) ||
      /^[+-]?0[xX][0-9a-fA-F]+$/.test(raw) ||
      /^[+-]?0\d+$/.test(raw) ||
      (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(raw) && !Number.isFinite(Number(raw)));

    if (bad) {
      add('core/number',
        'Число «' + raw + '» разбирается неоднозначно (JSON может получить null или другое число)',
        token.start ?? 0, raw.length, { source: 'rule' });
    }
  }

  if (isRuleEnabled('core/tab-in-value', config)) {
    const ranges = protectedRanges(tokens, text);
    for (const match of text.matchAll(/\t/g)) {
      const offset = match.index || 0;
      const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
      const before = text.slice(lineStart, offset);
      if (before.trim() === '') continue; // отступ — это style/tab-indent
      if (intersectsRange(offset, offset + 1, ranges)) continue;
      add('core/tab-in-value',
        'Таб внутри значения может превратиться в пробел — используйте видимый разделитель',
        offset, 1, { source: 'rule' });
    }
  }

  for (const item of extraDiagnostics || []) {
    if (!item) continue;
    const source = item.source || 'converter';
    const code = String(item.code || item.ruleId || 'diagnostic');
    const ruleId = code.includes('/') ? code : source + '/' + code;
    const message = String(item.message || item.text || '').trim();
    if (!message) continue;
    const offset = Number.isFinite(item.offset)
      ? item.offset
      : (Number.isFinite(item.line) ? lineStartForLine(text, item.line) : 0);
    const severity = item.severity || item.level || null;
    add(ruleId, message, offset, 0, {
      source,
      path: item.path || '',
      severityOverride: severity,
    });
  }

  return result;
}
