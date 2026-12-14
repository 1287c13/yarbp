// Языковые директивы ЯРБП, которые меняют AST до конвертеров.

const MEANING = 'MEANING';
const OBJECT = 'OBJECT';

const SUGAR_RE = /^\s*(?:разбор-сахара|sugar-parsing)\s*\(\s*([^()]*)\s*\)\s*([\s\S]*)$/iu;
const SUGAR_GLOBAL_RE = /^\s*(?:разбор-сахара|sugar-parsing)(?=\s|$)\s*([\s\S]+)$/iu;
const IDS_OFF_RE = /^\s*(?:отключить[\s-]+идентификаторы|disable[\s-]+ids)\s*$/iu;
const NAME_RE = /^[\p{L}\p{N}_-]+$/u;
const PART_RE = /[\p{L}\p{N}_-]+|[^\s\p{L}\p{N}_-]+/gu;

function isDirectiveToken(token) {
  return token && token.type === 'DIRECTIVE' && typeof token.value === 'string';
}

function isRootDirective(sourceText, start) {
  if (!sourceText || !Number.isFinite(start)) return true;
  const lineStart = sourceText.lastIndexOf('\n', start - 1) + 1;
  return sourceText.slice(lineStart, start) === '';
}

export function collectDirectives(tokens, sourceText = '') {
  return (tokens || [])
    .filter(isDirectiveToken)
    .map(token => ({
      value: token.value,
      start: token.start,
      end: token.end,
      atRoot: isRootDirective(sourceText, token.start),
    }));
}

// `! отключить идентификаторы` / `! disable ids` → true.
export function parseIdsDirective(value) {
  return IDS_OFF_RE.test(String(value ?? ''));
}

// Отключены ли идентификаторы узлов (`#id`) в документе.
export function idsDisabled(tokens, sourceText = '') {
  return collectDirectives(tokens, sourceText)
    .some(directive => directive.atRoot && parseIdsDirective(directive.value));
}

// Имена свойств и разделитель из правой части директивы.
function parseSugarNames(rest) {
  const text = String(rest ?? '').trim();
  if (!text) return null;

  const names = [];
  const separators = [];
  for (const part of text.matchAll(PART_RE)) {
    const token = part[0];
    if (NAME_RE.test(token)) names.push(token);
    else separators.push(token);
  }

  if (!names.length) return null;

  if (!separators.length) {
    if (names.length !== 1) return null;
    return { names, separator: null };
  }

  const separator = separators[0];
  if (separators.some(item => item !== separator)) return null;
  if (separators.length !== names.length - 1) return null;

  return { names, separator };
}

// Правил три вида, и вид задаёт сама запись:
//   `разбор-сахара имя / имя`       — общее: все узлы документа;
//   `разбор-сахара(имя) имя / имя`  — имя: все узлы с этим именем;
//   `разбор-сахара(путь) имя / имя` — путь: звенья от узла к предкам.
// Точечная нотация в скобках делает правило путём (`в.о` — ключ `о` в `в`,
// `в.` — анонимный узел внутри `в`, `в..` — анонимный внутри анонимного),
// слово без точек — это имя, а пустые скобки `()` адресуют сам документ.
export function parseSugarDirective(value) {
  const text = String(value ?? '');
  const scoped = text.match(SUGAR_RE);
  if (scoped) {
    const rawScope = scoped[1].trim();
    const names = parseSugarNames(scoped[2]);
    if (!names) return null;

    // В скобках — один селектор или их список через запятую: `(div, span)`.
    const selectors = rawScope === ''
      ? ['']
      : Array.from(new Set(rawScope.split(',').map(item => item.trim()).filter(Boolean)));
    if (!selectors.length) return null;

    const specs = selectors.map(scope => ({
      kind: !scope ? 'root' : (scope.includes('.') ? 'path' : 'name'),
      scope,
      ...names,
    }));
    return specs.length === 1
      ? specs[0]
      : { kind: 'multi', scope: rawScope, selectors: specs, ...names };
  }

  const global = text.match(SUGAR_GLOBAL_RE);
  if (!global) return null;
  const names = parseSugarNames(global[1]);
  return names ? { kind: 'global', scope: null, ...names } : null;
}

// Правило → узел дерева звеньев. Имя и путь живут в одном дереве: имя — это
// звено без предков, поэтому поиск у них общий. Дерево, а не строки: путь
// узла проверяется `Map.get` на звено, без склейки и сравнения строк, а
// глубина правил обычно 1–2, поэтому правила по путям не утяжеляют большие
// документы.
function createRuleNode() {
  return { children: new Map(), spec: null };
}

function ruleNodeFor(root, scope) {
  let node = root;
  for (const segment of ruleSegments(scope)) {
    let next = node.children.get(segment);
    if (!next) {
      next = createRuleNode();
      node.children.set(segment, next);
    }
    node = next;
  }
  return node;
}

// Звенья правила в порядке поиска: от имени узла к его предкам. Правило
// `(в.о)` ищется как `о` → `в`, поэтому имя `(в)` само собой ловит все узлы
// с именем `в`, где бы они ни лежали.
function ruleSegments(scope) {
  return String(scope).split('.').reverse();
}

function nodeKey(node) {
  return String(node.key ?? '');
}

// Подпись области правила для диагностики: «для всех ключей», «для имени
// «поле»», «для пути «в.о»», «для корня документа».
function sugarScope(spec) {
  if (spec.kind === 'global') return 'всех ключей';
  if (spec.kind === 'root') return 'корня документа';
  if (spec.kind === 'name') return 'имени «' + spec.scope + '»';
  return 'пути «' + spec.scope + '»';
}

// Подпись узла в диагностике: у правила по имени или пути — само правило,
// иначе ключ (у анонимного узла ключа нет).
function sugarNodeLabel(node, spec) {
  if (spec.scope) return spec.scope;
  return node.key || ':';
}

// Делит значение сахара по объявленному разделителю.
export function splitSugarValue(value, separator) {
  const text = String(value ?? '');
  if (!separator) return [text.trim()];

  let body = text;
  let prefix = '';
  if (separator.length === 1 && text.startsWith(separator)) {
    prefix = separator;
    body = text.slice(separator.length);
  }

  const parts = body.split(separator).map(part => part.trim());
  if (prefix) parts[0] = prefix + parts[0];
  return parts;
}

// Тег без вида (`:`).
export function baseKey(key) {
  if (key === undefined || key === null) return '';
  return String(key).split(/[:#]/, 1)[0];
}

function hasDirectChild(node, key) {
  return (node.children || []).some(child =>
    child && child.nodeType === MEANING && child.key === key);
}

function makeProperty(part, key, position, resolveType, resolveValue) {
  return {
    nodeType: MEANING,
    key,
    prefix: '.',
    valueType: resolveType(part),
    value: resolveValue(part),
    position,
  };
}

// Разворачивает объявленный сахар в явные свойства.
export function applySugarTyping(ast, options = {}) {
  const {
    tokens = [],
    sourceText = '',
    resolveType,
    resolveValue,
    diagnostics = [],
    macroCallsOnly = false,
  } = options;

  if (!ast || typeof resolveType !== 'function' || typeof resolveValue !== 'function') {
    return ast;
  }

  // Правил три вида (общее, имя, путь), и раскрытие идёт в порядке объявления:
  // общее правило — базовый слой, оно применяется первым («order» = -1) и
  // разворачивает все узлы, а правила имён и путей идут следом и каждое
  // следующее затирает то, что уже досталось конкретному узлу. Поэтому итог
  // узла определяет последнее подошедшее правило: общее проигрывает любому
  // имени или пути, а из них побеждает объявленное ниже.
  const rules = createRuleNode();
  let rootRule = null;
  let fallback = null;
  let order = 0;

  const reportDuplicate = (directive, spec) => diagnostics.push({
    message: 'директива «разбор-сахара» для ' + sugarScope(spec) +
      ' объявлена повторно — используется последняя',
    start: directive.start,
  });

  for (const directive of collectDirectives(tokens, sourceText)) {
    if (!directive.atRoot) continue;
    const parsed = parseSugarDirective(directive.value);
    if (!parsed) continue;
    const specs = parsed.kind === 'multi' ? parsed.selectors : [parsed];

    for (const spec of specs) {
      if (spec.kind === 'global') {
        if (fallback) reportDuplicate(directive, spec);
        spec.order = -1;
        fallback = spec;
        continue;
      }

      if (spec.kind === 'root') {
        // `()` — сам документ; хранится отдельно, чтобы не ловить анонимные узлы
        // на любой глубине (их адресует путь вроде `в.` или `в..`).
        if (rootRule) reportDuplicate(directive, spec);
        spec.order = order++;
        rootRule = spec;
        continue;
      }

      const node = ruleNodeFor(rules, spec.scope);
      if (node.spec) reportDuplicate(directive, spec);
      spec.order = order++;
      node.spec = spec;
    }
  }

  if (!fallback && !rootRule && rules.children.size === 0) return ast;

  const synthetic = new WeakSet();

  // Правило узла — последнее, под которое он попал. Поиск идёт по дереву
  // звеньев от имени узла вверх по предкам: `Map.get` на шаг, а шагов не
  // больше глубины ветки правил, поэтому большой документ не замедляется.
  const matchSpec = (node, ancestors, keyOverride = null) => {
    let best = fallback;
    let bestOrder = -1;

    const consider = spec => {
      if (spec && spec.order > bestOrder) {
        best = spec;
        bestOrder = spec.order;
      }
    };

    const key = keyOverride !== null ? keyOverride : nodeKey(node);
    // `()` — сам документ: узел верхнего уровня без имени.
    if (!key && ancestors.length === 0) consider(rootRule);

    let branch = rules.children.get(key);
    let index = ancestors.length - 1;
    while (branch) {
      consider(branch.spec);
      if (index < 0) break;
      branch = branch.children.get(ancestors[index--]);
    }

    return best;
  };

  const applySpec = (node, spec) => {
    const clean = node.value.replace(/^=\s*/, '');
    const parts = splitSugarValue(clean, spec.separator);
    const position = node.position || {};
    const label = sugarNodeLabel(node, spec);

    if (parts.length > spec.names.length &&
        parts.slice(spec.names.length).some(part => part.trim() !== '')) {
      diagnostics.push({
        message: 'сахар «' + label + '»: сегментов больше, чем имён в ' +
          '«разбор-сахара» — лишние проигнорированы',
        start: position.start ?? 0,
      });
    }

    if (!Array.isArray(node.children)) node.children = [];
    const count = Math.min(parts.length, spec.names.length);
    for (let index = 0; index < count; index++) {
      const part = parts[index].trim();
      if (!part) continue;
      const key = spec.names[index];
      if (hasDirectChild(node, key)) {
        diagnostics.push({
          message: 'сахар «' + label + '»: свойство «' + key +
            '» уже задано явно — явное значение важнее',
          start: position.start ?? 0,
        });
        continue;
      }
      const property = makeProperty(part, key, position, resolveType, resolveValue);
      synthetic.add(property);
      node.children.push(property);
    }

    delete node.value;
    // Значение примитива было строкой (`о = a , b`): после разворота у узла
    // есть только дети, и конвертеры должны видеть объект, а не строку.
    node.valueType = OBJECT;
  };

  // `ancestors` — ключи предков от корня к родителю текущего узла. Стек один
  // на обход (push/pop), чтобы не аллоцировать цепочку на каждый узел.
  // `arrayItem` — узел лежит элементом массива (`..приемник f2 f3 f4`).
  // Вызов макроса `тег(макрос)` до раскрытия: сахар по имени тега разбирает
  // его shorthand-value в аргументы макроса (`id, name, type`).
  const macroCallTagKey = (key) => {
    const match = String(key ?? '').match(
      /^(?:([\p{L}\p{N}_-]+)\(([\p{L}\p{N}_-]+)\)|\(([\p{L}\p{N}_-]+)\))$/u);
    if (!match) return null;
    return match[2] !== undefined ? match[1] : '';
  };

  const ancestors = [];
  const visit = (node, arrayItem, insideMacro = false) => {
    if (!node || typeof node !== 'object' || synthetic.has(node)) return;

    if (node.nodeType === MEANING && isSugarNode(node)) {
      const macroTag = macroCallTagKey(node.key);
      if (!macroCallsOnly || macroTag !== null) {
        let spec = matchSpec(node, ancestors, macroTag);
        // Узлы, созданные раскрытием макроса (включая его корень), не разбираем
        // именными/путевыми правилами: сахар для `тег(макрос)` уже разобрал
        // аргументы до раскрытия, а тело макроса — готовая разметка (иначе
        // `label` и `button` из @field/@button ловятся правилом `(label)`/`(button)`
        // и их текст превращается в атрибут).
        if ((insideMacro || node.__macroExpanded) && spec
            && (spec.kind === 'name' || spec.kind === 'path')) {
          spec = null;
        }
        // Значение элемента массива — ДАННЫЕ, а не подпись: общее правило
        // `! разбор-сахара имя` его не разворачивает (иначе `..приемник f2`
        // стало бы `{приемник: [{имя: 'f2'}]}`). Явное правило — путь, имя узла
        // или `()` для самого документа — по-прежнему сильнее общего.
        if (spec && !(arrayItem && spec === fallback)) applySpec(node, spec);
      }
    }

    const children = node.children;
    if (!Array.isArray(children)) return;

    const childIsArrayItem = node.valueType === 'ARRAY';
    const childInsideMacro = insideMacro || Boolean(node.__macroExpanded);
    ancestors.push(nodeKey(node));
    for (const child of children) {
      if (!child || typeof child !== 'object') continue;
      visit(child, childIsArrayItem, childInsideMacro);
    }
    ancestors.pop();
  };

  const topNodes = Array.isArray(ast.children) ? ast.children : [ast];
  for (const node of topNodes) {
    if (!node || typeof node !== 'object') continue;
    visit(node, ast.valueType === 'ARRAY');
  }

  return ast;
}

// Сахар — значение строкой, а не фрагмент кода и не свойство с точкой
// (кроме `=`, который и означает сокращённую запись).
function isSugarNode(node) {
  return node.valueType !== 'CODE' &&
    typeof node.value === 'string' &&
    (node.prefix !== '.' || node.value.startsWith('='));
}

const IMPORT_FROM_RE = /^\s*(?:импорт|import)\s+(\S+)\s+(?:из|from)\s+(?:"([^"]+)"|(\S+))\s*$/iu;
const IMPORT_FILE_RE = /^\s*(?:импорт|import)\s+(?:"([^"]+)"|(\S+))\s*$/iu;

// `! импорт <объект> из <файл>` / `! import <object> from <file>`
// или `! import <файл>` — все объекты файла → {object, file}; object === null.
export function parseImportDirective(value) {
  const text = String(value ?? '');

  const fromMatch = text.match(IMPORT_FROM_RE);
  if (fromMatch) {
    const objectName = fromMatch[1].trim();
    const fileName = (fromMatch[2] !== undefined ? fromMatch[2] : fromMatch[3] || '').trim();
    if (!objectName || !fileName) return null;
    return { object: objectName, file: fileName };
  }

  const fileMatch = text.match(IMPORT_FILE_RE);
  if (fileMatch) {
    const fileName = (fileMatch[1] !== undefined ? fileMatch[1] : fileMatch[2] || '').trim();
    if (!fileName) return null;
    return { object: null, file: fileName };
  }

  return null;
}

function importDiagnostic(diagnostics, directive, message) {
  diagnostics.push({ message, start: directive.start });
}

// Импортирует объекты из других документов песочницы.
export function applyImports(ast, options = {}) {
  const {
    tokens = [],
    sourceText = '',
    resolveImport,
    parseFile,
    diagnostics = [],
    importedNames = null,
  } = options;

  if (!ast || typeof resolveImport !== 'function' || typeof parseFile !== 'function') {
    return ast;
  }

  const imports = collectDirectives(tokens, sourceText)
    .filter(directive => directive.atRoot)
    .map(directive => ({ directive, parsed: parseImportDirective(directive.value) }))
    .filter(item => !!item.parsed);

  if (!imports.length) return ast;

  if (!Array.isArray(ast.children)) ast.children = [];
  const children = ast.children;

  for (const { directive, parsed } of imports) {
    const resolved = resolveImport(parsed.file);

    if (!resolved || resolved.ok === false) {
      const reason = resolved && resolved.reason;
      const candidates = resolved && Array.isArray(resolved.candidates)
        ? resolved.candidates.filter(Boolean)
        : [];
      if (reason === 'self') {
        importDiagnostic(diagnostics, directive,
          'нельзя импортировать «' + parsed.object + '» из текущего файла');
      } else if (reason === 'ambiguous') {
        importDiagnostic(diagnostics, directive,
          'файл «' + parsed.file + '» неоднозначен: ' + candidates.join(', '));
      } else {
        importDiagnostic(diagnostics, directive,
          'файл «' + parsed.file + '» не найден' +
          (candidates.length ? '; доступны: ' + candidates.join(', ') : ''));
      }
      continue;
    }

    let parsedFile;
    try {
      parsedFile = parseFile(resolved.content);
    } catch (error) {
      importDiagnostic(diagnostics, directive,
        'файл «' + resolved.name + '» не удалось разобрать: ' +
        String(error && error.message || error));
      continue;
    }

    const sourceAst = parsedFile && parsedFile.ast ? parsedFile.ast : parsedFile;
    if (!sourceAst || !Array.isArray(sourceAst.children)) {
      importDiagnostic(diagnostics, directive,
        'файл «' + resolved.name + '» не содержит объектов');
      continue;
    }

    (parsedFile && parsedFile.diagnostics || []).forEach(item => {
      diagnostics.push({
        message: 'В файле «' + resolved.name + '»: ' + item.message,
        start: directive.start,
      });
    });

    const sourceChildren = sourceAst.children.filter(child =>
      child && child.nodeType === MEANING && child.key);
    let matches;
    if (!parsed.object) {
      matches = sourceChildren;
      if (!matches.length) {
        importDiagnostic(diagnostics, directive,
          'файл «' + resolved.name + '» не содержит объектов');
        continue;
      }
    } else {
      matches = sourceChildren.filter(child => child.key === parsed.object);
      if (!matches.length) {
        matches = sourceChildren.filter(child => baseKey(child.key) === parsed.object);
      }

      if (!matches.length) {
        importDiagnostic(diagnostics, directive,
          'в файле «' + resolved.name + '» нет объекта «' + parsed.object + '»' +
          (sourceChildren.length
            ? '; доступны: ' + sourceChildren.map(child => child.key).join(', ')
            : ''));
        continue;
      }
      if (matches.length > 1) {
        importDiagnostic(diagnostics, directive,
          'в файле «' + resolved.name + '» несколько объектов «' + parsed.object +
          '» — импорт неоднозначен');
        continue;
      }
    }

    for (const source of matches) {
      if (children.some(child => child && child.key === source.key)) {
        importDiagnostic(diagnostics, directive,
          'объект «' + source.key + '» уже есть в документе — импорт пропущен');
        continue;
      }

      const clone = JSON.parse(JSON.stringify(source));
      clone.origin = {
        fileId: resolved.id,
        fileName: resolved.name,
        object: parsed.object || source.key,
        position: clone.position ? { ...clone.position } : null,
      };
      clone.position = { start: directive.start, end: directive.end };
      // Ключ импортированного объекта живёт в другом файле: в этом тексте
      // строка заголовка — строка самой директивы импорта.
      if (clone.keyPosition) {
        clone.keyPosition = { start: directive.start, end: directive.end };
      }

      const index = children.findIndex(child =>
        child && child.position && child.position.start > directive.start);
      children.splice(index === -1 ? children.length : index, 0, clone);
      if (Array.isArray(importedNames)) importedNames.push(clone.key);
    }
  }

  return ast;
}


