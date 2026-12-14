import { escText } from '../../utils/escape.js';

// Лёгкая подсветка содержимого фрагментов кода.

const BSL_KEYWORDS = new Set([
  'процедура', 'конецпроцедуры', 'функция', 'конецфункции',
  'если', 'тогда', 'иначе', 'иначеесли', 'конецесли',
  'для', 'каждого', 'из', 'по', 'цикл', 'конеццикла', 'пока',
  'возврат', 'новый', 'попытка', 'исключение', 'конецпопытки',
  'перем', 'знач', 'экспорт', 'истина', 'ложь', 'неопределено',
  'и', 'или', 'не', 'продолжить', 'прервать', 'вызватьисключение',
  'перейти', 'добавитьобработчик', 'удалитьобработчик',
  'procedure', 'endprocedure', 'function', 'endfunction',
  'if', 'then', 'else', 'elsif', 'endif',
  'for', 'each', 'in', 'to', 'do', 'enddo', 'while',
  'return', 'new', 'try', 'except', 'endtry', 'raise',
  'var', 'val', 'export', 'true', 'false', 'undefined', 'null',
  'and', 'or', 'not', 'continue', 'break'
]);

const JS_KEYWORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'export', 'extends', 'finally',
  'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new',
  'return', 'static', 'super', 'switch', 'this', 'throw', 'try', 'typeof',
  'var', 'void', 'while', 'with', 'yield', 'async', 'await',
  'true', 'false', 'null', 'undefined'
]);

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer',
  'on', 'group', 'by', 'order', 'having', 'insert', 'into', 'values',
  'update', 'set', 'delete', 'create', 'table', 'alter', 'drop', 'index',
  'primary', 'key', 'foreign', 'references', 'and', 'or', 'not', 'null',
  'is', 'in', 'as', 'distinct', 'union', 'all', 'case', 'when', 'then',
  'else', 'end', 'limit', 'offset', 'count', 'sum', 'avg', 'min', 'max'
]);

const JSON_KEYWORDS = new Set(['true', 'false', 'null']);

const RULES = Object.freeze({
  lineComment: () => ({ type: 'com', re: /\/\/[^\n]*/y }),
  hashComment: () => ({ type: 'com', re: /#[^\n]*/y }),
  dashComment: () => ({ type: 'com', re: /--[^\n]*/y }),
  blockComment: () => ({ type: 'com', re: /\/\*[\s\S]*?\*\//y }),
  xmlComment: () => ({ type: 'com', re: /<!--[\s\S]*?-->/y }),
  bslString: () => ({ type: 'str', re: /"(?:[^"]|"")*"|'(?:[^']|'')*'/y }),
  bslPreprocessor: () => ({ type: 'pre', re: /#[\p{L}\p{N}_]+/uy }),
  bslAnnotation: () => ({ type: 'pre', re: /&[\p{L}\p{N}_]+/uy }),
  bslOperator: () => ({ type: 'oper', re: /(?:<=|>=|<>|[+\-*/=<>%])/y }),
  /* Знаки: скобки, запятые, `;`. Отдельная роль нужна, потому что иначе они
     наследовали цвет текста и оставались чёрными в обеих темах. */
  bslPunctuation: () => ({ type: 'punct', re: /[()\[\]{},;]/y }),
  jsString: () => ({ type: 'str', re: /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/y }),
  sqlString: () => ({ type: 'str', re: /(?:'(?:''|[^'])*'|"(?:""|[^"])*")/y }),
  jsonString: () => ({ type: 'str', re: /"(?:\\.|[^"\\])*"/y }),
  // В js/sql/json к скобкам и `;` добавляется `:` (ключ объекта, метка, `case`).
  punctuation: () => ({ type: 'punct', re: /[()\[\]{},;:]/y }),
  number: () => ({ type: 'num', re: /-?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/y }),
  identifier: () => ({ type: 'identifier', re: /[\p{L}_$][\p{L}\p{N}_$]*/uy })
});

const PROFILES = Object.freeze({
  bsl: {
    /* Схема 1С повторяет цвета разметки (ключ, значение, комментарий), плюс
       синие идентификаторы и серые знаки/препроцессор — см. highlighters/README.md. */
    classPrefix: 'code-bsl-',
    identifiersAsClass: true,
    keywords: BSL_KEYWORDS,
    rules: [
      RULES.lineComment(),
      RULES.bslPreprocessor(),
      RULES.bslAnnotation(),
      RULES.bslString(),
      RULES.bslOperator(),
      RULES.bslPunctuation(),
      RULES.number(),
      RULES.identifier()
    ]
  },
  js: {
    classPrefix: 'code-',
    keywords: JS_KEYWORDS,
    rules: [
      RULES.lineComment(), RULES.blockComment(), RULES.jsString(),
      RULES.punctuation(), RULES.number(), RULES.identifier()
    ]
  },
  sql: {
    classPrefix: 'code-',
    keywords: SQL_KEYWORDS,
    rules: [
      RULES.dashComment(), RULES.blockComment(), RULES.sqlString(),
      RULES.punctuation(), RULES.number(), RULES.identifier()
    ]
  },
  json: {
    classPrefix: 'code-',
    keywords: JSON_KEYWORDS,
    rules: [
      RULES.jsonString(), RULES.punctuation(), RULES.number(), RULES.identifier()
    ]
  },
  generic: {
    classPrefix: 'code-',
    keywords: JSON_KEYWORDS,
    rules: [
      RULES.lineComment(), RULES.hashComment(), RULES.dashComment(),
      RULES.blockComment(), RULES.xmlComment(), RULES.jsString(),
      RULES.punctuation(), RULES.number(), RULES.identifier()
    ]
  }
});

const LANGUAGE_ALIASES = new Map([
  ['bsl', 'bsl'], ['1c', 'bsl'], ['1с', 'bsl'], ['1c:enterprise', 'bsl'],
  ['1с:предприятие', 'bsl'], ['onec', 'bsl'], ['oneс', 'bsl'],
  ['js', 'js'], ['javascript', 'js'], ['ts', 'js'], ['typescript', 'js'],
  ['jsx', 'js'], ['tsx', 'js'],
  ['sql', 'sql'], ['mysql', 'sql'], ['postgres', 'sql'],
  ['postgresql', 'sql'], ['sqlite', 'sql'], ['mssql', 'sql'],
  ['json', 'json'], ['json5', 'json'],
  ['css', 'css'], ['scss', 'css'], ['less', 'css']
]);

// ---- CSS: токенизатор с контекстом «селектор / блок объявлений» ----------

const CSS_RULE_BLOCK_AT_RULES = new Set([
  'media', 'supports', 'keyframes', '-webkit-keyframes', 'document',
  'layer', 'container', 'scope'
]);

const CSS_STRING_RE = /^"(?:\\.|[^"\\])*"?|^'(?:\\.|[^'\\])*'?/;
const CSS_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/;
const CSS_NUMBER_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[a-zA-Z%]+)?/;
const CSS_IDENT_RE = /^(?:--|-?[a-zA-Z_])[\w-]*/;
const CSS_PUNCT_RE = /^[(),/:\[\]!]/;

function cssSpan(type, text) {
  return text ? `<span class="code-css-${type}">${escText(text)}</span>` : '';
}

function highlightCss(code) {
  const text = String(code ?? '');
  const len = text.length;
  let pos = 0;
  let result = '';
  const stack = [{ kind: 'rules' }];
  let pendingAtRule = '';

  const emitPlain = (value) => { result += escText(value); };
  const emit = (type, value) => { result += cssSpan(type, value); };

  // Кусок правила вне объявлений: до `{`, `}`, `;` или комментария.
  const readRuleChunk = () => {
    const start = pos;
    let quote = '';
    while (pos < len) {
      const c = text[pos];
      if (quote) {
        if (c === '\\') pos += 2;
        else { if (c === quote) quote = ''; pos++; }
        continue;
      }
      if (c === '"' || c === "'") { quote = c; pos++; continue; }
      if (c === '{' || c === '}' || c === ';') break;
      if (c === '/' && text[pos + 1] === '*') break;
      pos++;
    }
    return text.slice(start, pos);
  };

  // Хвостовые пробелы куска — обычным текстом, сам кусок — ролью.
  const emitTrimmed = (type, chunk) => {
    const match = chunk.match(/\s+$/);
    const tail = match ? match[0] : '';
    emit(type, tail ? chunk.slice(0, -tail.length) : chunk);
    emitPlain(tail);
  };

  const readComment = () => {
    const end = text.indexOf('*/', pos + 2);
    const stop = end === -1 ? len : end + 2;
    emit('com', text.slice(pos, stop));
    pos = stop;
  };

  // Значение свойства до `;` или `}`.
  const readValue = () => {
    while (pos < len) {
      const c = text[pos];
      if (c === ';' || c === '}') return;
      if (/\s/.test(c)) {
        const start = pos;
        while (pos < len && /\s/.test(text[pos])) pos++;
        emitPlain(text.slice(start, pos));
        continue;
      }
      if (c === '/' && text[pos + 1] === '*') { readComment(); continue; }
      if (c === '"' || c === "'") {
        const m = CSS_STRING_RE.exec(text.slice(pos));
        if (m) { emit('str', m[0]); pos += m[0].length; continue; }
      }
      const color = CSS_COLOR_RE.exec(text.slice(pos));
      if (color) { emit('color', color[0]); pos += color[0].length; continue; }
      const num = CSS_NUMBER_RE.exec(text.slice(pos));
      if (num) { emit('num', num[0]); pos += num[0].length; continue; }
      const ident = CSS_IDENT_RE.exec(text.slice(pos));
      if (ident) { emit('value', ident[0]); pos += ident[0].length; continue; }
      if (CSS_PUNCT_RE.test(c)) { emit('punct', c); pos++; continue; }
      emit('value', c);
      pos++;
    }
  };

  while (pos < len) {
    const frame = stack[stack.length - 1];
    const c = text[pos];

    if (/\s/.test(c)) {
      const start = pos;
      while (pos < len && /\s/.test(text[pos])) pos++;
      emitPlain(text.slice(start, pos));
      continue;
    }
    if (c === '/' && text[pos + 1] === '*') { readComment(); continue; }

    if (c === '}') {
      emit('punct', '}');
      pos++;
      if (stack.length > 1) stack.pop();
      pendingAtRule = '';
      continue;
    }

    if (c === '{') {
      emit('punct', '{');
      pos++;
      const atName = pendingAtRule.toLowerCase();
      const kind = pendingAtRule
        ? (CSS_RULE_BLOCK_AT_RULES.has(atName) ? 'rules' : 'decls')
        : (frame.kind === 'rules' ? 'decls' : 'decls');
      stack.push({ kind });
      pendingAtRule = '';
      continue;
    }

    if (c === ';') {
      emit('punct', ';');
      pos++;
      pendingAtRule = '';
      continue;
    }

    if (frame.kind === 'rules') {
      if (c === '@') {
        const chunk = readRuleChunk();
        const name = (/^@([\w-]+)/.exec(chunk) || [])[1] || '';
        pendingAtRule = name;
        emitTrimmed('atrule', chunk);
      } else {
        const chunk = readRuleChunk();
        emitTrimmed('selector', chunk);
      }
      continue;
    }

    // Внутри блока объявлений: `свойство: значение`.
    if (c === '@') {
      const chunk = readRuleChunk();
      const name = (/^@([\w-]+)/.exec(chunk) || [])[1] || '';
      pendingAtRule = name;
      emitTrimmed('atrule', chunk);
      continue;
    }

    const start = pos;
    let quote = '';
    while (pos < len) {
      const ch = text[pos];
      if (quote) {
        if (ch === '\\') pos += 2;
        else { if (ch === quote) quote = ''; pos++; }
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; pos++; continue; }
      if (ch === ':' || ch === ';' || ch === '}' || ch === '{') break;
      if (ch === '/' && text[pos + 1] === '*') break;
      pos++;
    }

    const chunk = text.slice(start, pos);
    if (text[pos] === ':') {
      emitTrimmed('prop', chunk);
      emit('punct', ':');
      pos++;
      readValue();
      continue;
    }

    if (text[pos] === '{') {
      emitTrimmed('selector', chunk);
      continue;
    }

    if (chunk.trim()) emitTrimmed(chunk.trim().startsWith('@') ? 'atrule' : 'prop', chunk);
  }

  return result;
}

// Язык из info-строки → канонический профиль или generic.
export function normalizeCodeLanguage(language) {
  const raw = String(language ?? '').trim().toLowerCase();
  if (!raw) return null;
  return LANGUAGE_ALIASES.get(raw) || 'generic';
}

export class CodeBlockHighlighter {
  constructor(language) {
    this.language = normalizeCodeLanguage(language);
    this.profile = PROFILES[this.language] || PROFILES.generic;
  }

  static normalizeLanguage(language) {
    return normalizeCodeLanguage(language);
  }

  // Код → HTML.
  highlight(code) {
    const text = String(code ?? '');
    if (this.language === 'css') return highlightCss(text);
    const { rules, keywords } = this.profile;
    const prefix = this.profile.classPrefix || 'code-';

    let result = '';
    let pos = 0;

    while (pos < text.length) {
      let matched = false;

      for (const rule of rules) {
        rule.re.lastIndex = pos;
        const match = rule.re.exec(text);
        if (!match || match.index !== pos) continue;

        const value = match[0];

        if (rule.type === 'identifier') {
          if (keywords.has(value.toLowerCase())) {
            result += `<span class="${prefix}kw">${escText(value)}</span>`;
          } else if (this.profile.identifiersAsClass) {
            result += `<span class="${prefix}id">${escText(value)}</span>`;
          } else {
            result += escText(value);
          }
        } else {
          result += `<span class="${prefix}${rule.type}">${escText(value)}</span>`;
        }

        pos += value.length;
        matched = true;
        break;
      }

      if (!matched) {
        result += escText(text[pos]);
        pos += 1;
      }
    }

    return result;
  }
}
