/**
 * Контекст под кареткой. `options.afterNameKeys` разрешает отдать свойства
 * узла, когда каретка стоит на строке его имени (`шлюз = Вопрос?|`): по
 * умолчанию такая позиция молчит, чтобы меню не мешало набору имени, но по
 * явному вызову (Alt) список полей нужен именно здесь.
 */
export function resolveContext(ast, cursorOffset, text, options = {}) {
  const root = ast?.nodeType === 'ROOT' ? ast : ast?.root;
  if (!root || root.nodeType !== 'ROOT') return null;

  const cursorInd = cursorIndent(text, cursorOffset);

  const found = findNode(root, cursorOffset, text, cursorInd);
  const node = found?.node ?? null;
  const path = found?.path ?? [root];

  // Каретка внутри типа — второй части ключа (`поле:штрих|`): это отдельный
  // слот, а не ключ. Иначе подсказки склеивают ключ с типом и `=`.
  const type = typeSlotAt(text, cursorOffset);
  if (type) {
    return withMeta(
      { parentKey: null, childKey: null, slot: 'type', outerKey: null, ...type },
      path, node, text, cursorOffset);
  }

  // Ид в ключе (`поле#a1_f1`): каретка всё ещё в ключе, а не в значении. Подсказывать
  // нечего — иначе вариант «значения» заменит уже набранный ид.
  if (node && isIdTail(text, keyEndOf(node), cursorOffset)) return null;

  let parentNode = null;
  if (node) {
    parentNode = findObjectParent(path, node);
  } else {
    parentNode = findLastObjectInPath(path);
  }

  const parentKey = parentNode?.key ?? null;

  if (!node) {
    return withMeta(
      { parentKey, childKey: null, slot: 'key', outerKey: null },
      path, node, text, cursorOffset);
  }

  if (!node.key && node.valueType !== 'OBJECT' && node.valueType !== 'ARRAY') {
    let arrayParent = null;
    let arrayParentIdx = -1;
    for (let i = path.length - 2; i >= 0; i--) {
      const a = path[i];
      if (a.nodeType === 'MEANING' && a.valueType === 'ARRAY') {
        arrayParent = a;
        arrayParentIdx = i;
        break;
      }
    }

    if (arrayParent) {
      const ownerPath = path.slice(0, arrayParentIdx + 1);
      const owner = findObjectParent(ownerPath, arrayParent);

      return withMeta({
        parentKey: owner?.key ?? null,
        childKey: (arrayParent.prefix || '') + arrayParent.key,
        slot: 'value',
        outerKey: null,
      }, path, node, text, cursorOffset);
    }
  }

  if ((node.valueType === 'OBJECT' || node.valueType === 'ARRAY')
      && node.value != null) {
    const segment = text.slice(node.position.end, cursorOffset);
    const cursorOnNewLine = segment.includes('\n');

    if (!cursorOnNewLine) {
      const firstChild = node.children?.[0];
      const childrenStart = firstChild ? firstChild.position.start : null;
      const afterName = cursorOffset > node.position.end;
      const beforeChildren = childrenStart === null || cursorOffset < childrenStart;

      if (afterName && beforeChildren) {
        if (options.afterNameKeys || danglingKeyAt(text, cursorOffset)) {
          // Свойства узла встают после имени через пробел (см. SuggestionProvider):
          // слот отдаём как ключевой, но помечаем, что имя уже написано. Плюс
          // « » + `.`: пользователь уже начал ключ, и молчать здесь нельзя —
          // он набирал бы имя ключа вслепую.
          return withMeta(
            { parentKey: node.key, childKey: null, slot: 'key', outerKey: null,
              afterName: true },
            path, node, text, cursorOffset);
        }
        return null;
      }
    }
  }

  const keyEnd = keyEndOf(node);

  if (cursorOffset <= keyEnd) {
    // Имя ключа под кареткой и признак «дописан до конца»: следующий токен здесь —
    // значение ключа, а не соседнее свойство. Решает словарь: если значений для
    // ключа нет, поставщик подсказок покажет ключи, как раньше.
    return withMeta(
      {
        parentKey, childKey: null, slot: 'key', outerKey: null,
        nodeKey: (node.prefix || '') + node.key,
        atKeyEnd: cursorOffset === keyEnd,
        // Значение уже написано строкой ниже: каретка в конце ключа должна знать,
        // где кончается это значение, чтобы подстановка заменила его, а не
        // добавила второе.
        nextLineValueEnd: node.keyPosition ? node.position.end : null,
      },
      path, node, text, cursorOffset);
  }

  // Ключ с типом (`поле:штрихкод`, `.приемник:Справочник.Номенклатура`): лексер уже отделил тип, но пользователь всё ещё…
  // Тип разбирается первым (выше), здесь остаётся только ключ.
  if (node.valueType !== 'OBJECT' && node.valueType !== 'ARRAY') {
    // Значение с новой строки (`keyPosition`): перенос случился до значения,
    // поэтому каретка правее ключа — уже внутри значения. Считать её ключом
    // значило бы предлагать соседние свойства посреди значения (в том числе
    // произвольного, набранного строкой ниже).
    const valueOnNextLine = !!node.keyPosition;
    const segment = text.slice(keyEnd, cursorOffset);
    const cursorOnNewLine = !valueOnNextLine && segment.includes('\n');

    // ` .` / ` ..` в конце строки после значения — начало НОВОГО ключа того
    // же объекта (`задача .тип ручная .`): подсказываем свойства владельца, а
    // не значения текущего ключа. Лексер тоже считает такой хвост ключом —
    // см. NEXT_KEY_ENCOUNTERED в YarbpLexer.
    if (danglingKeyAt(text, cursorOffset)) {
      return withMeta(
        { parentKey, childKey: null, slot: 'key', outerKey: null },
        path, node, text, cursorOffset);
    }

    if (cursorOnNewLine) {
      // Новая строка ГЛУБЖЕ узла — это его дети: `задача` → `событие`,
      // `данные`, `связь -->`; `событие` → `задача`/`шлюз`. Раньше родителем
      // всегда считался ближайший OBJECT-предок, и дети листового узла не
      // предлагались никогда — `связь` у задачи было не найти. Строка того же
      // уровня — наоборот, соседи: там родитель остаётся прежним.
      const nodeInd = cursorIndent(text,
        node.keyPosition?.start ?? node.position.start);
      const owner = cursorInd > nodeInd && node.key ? node.key : parentKey;
      return withMeta(
        { parentKey: owner, childKey: null, slot: 'key', outerKey: null },
        path, node, text, cursorOffset);
    }

    return withMeta({
      parentKey,
      childKey: (node.prefix || '') + node.key,
      slot: 'value',
      outerKey: null,
    }, path, node, text, cursorOffset);
  }

  const segment = text.slice(node.position.end, cursorOffset);
  const cursorOnNewLine = segment.includes('\n');

  if (!cursorOnNewLine) {
    return withMeta({
      parentKey,
      childKey: (node.prefix || '') + node.key,
      slot: 'value',
      outerKey: null,
    }, path, node, text, cursorOffset);
  }

  const nodeInd = cursorIndent(text, node.position.start);

  if (cursorInd > nodeInd) {
    return withMeta(
      { parentKey: node.key, childKey: null, slot: 'key', outerKey: null },
      path, node, text, cursorOffset);
  }

  return withMeta(
    { parentKey, childKey: null, slot: 'key', outerKey: null },
    path, node, text, cursorOffset);
}

// Дополняет контекст тем, что нужно словарю подсказок: - `anonymous` — курсор внутри анонимного объекта (`:` в колонке…
function withMeta(ctx, path, node, text, cursorOffset) {
  if (!ctx) return ctx;

  const anonymousNode = findAnonymousObject(path, node);
  const anonymous = !!anonymousNode;

  let ownerKey = null;
  let ownerIndent = null;
  if (anonymous) {
    const index = path.lastIndexOf(anonymousNode);
    const owner = nearestNamedNode(path, index - 1);
    ownerKey = owner ? owner.key : null;
    ownerIndent = owner ? cursorIndent(text, owner.position.start) : null;
  }

  const meta = { ...ctx, anonymous, ownerKey, ownerIndent };

  if (meta.slot === 'value' && node) {
    meta.valueStart = valueStart(text, node);
    meta.rawValue = text.slice(meta.valueStart, cursorOffset).trim();
  }

  return meta;
}

function findAnonymousObject(path, node) {
  const nodeIndex = node ? path.lastIndexOf(node) : path.length - 1;

  for (let i = nodeIndex; i >= 0; i--) {
    const item = path[i];
    if (item.nodeType !== 'MEANING' || item.valueType !== 'OBJECT') continue;
    if (!item.key) return item;
    return null;
  }

  return null;
}

function nearestNamedNode(path, startIndex) {
  for (let i = startIndex; i >= 0; i--) {
    const item = path[i];
    if (item.nodeType === 'MEANING' && item.key) return item;
  }
  return null;
}

// Хвост ключа с идом: `#a1_f1` — без пробелов, `=` и типа.
const ID_TAIL = /^#[^\s=:]*$/u;

/**
 * Каретка сразу после ` .` / ` ..` в конце строки: ключ уже начат. Такой
 * хвост — не продолжение имени узла (`задача = Собрать .`): молчать здесь
 * значит заставлять пользователя набирать ключ вслепую.
 */
const DANGLING_KEY_TAIL = /(?:^|\s)(\.{1,2})$/u;

function danglingKeyAt(text, cursorOffset) {
  const lineStart = text.lastIndexOf('\n', cursorOffset - 1) + 1;
  return DANGLING_KEY_TAIL.test(text.slice(lineStart, cursorOffset));
}

/** Каретка внутри ида ключа (`поле#a1|`), а не в значении. */
function isIdTail(text, from, to) {
  if (from == null || to <= from) return false;
  return ID_TAIL.test(text.slice(from, to));
}

// `<ключ>:<тип>` — ключ одним словом (без пробелов и `=`), тип без пробелов и `=`.
const TYPE_LINE = /^[ \t]*([^\s=:#][^\s=:]*)(?::([^\s=:]*))$/u;

/**
 * Ключ с типом в начале строки: `<отступ><ключ>:<тип>`, где после `:` нет
 * пробелов и `=` — каретка ещё внутри типа. Такая позиция отдаётся отдельным
 * слотом `type`: тип — самостоятельный токен разметки (`поле:штрихкод`,
 * `.приемник:Справочник.Номенклатура`), и подсказывать нужно только его.
 */
function typeSlotAt(text, cursorOffset) {
  const lineStart = text.lastIndexOf('\n', cursorOffset - 1) + 1;
  const lineBefore = text.slice(lineStart, cursorOffset);
  const match = lineBefore.match(TYPE_LINE);
  if (!match) return null;

  // `поле#a1_f1:штрихкод` — ид живёт в ключе, словарю нужен сам ключ;
  // без букв (`12:30`) это значение, а не ключ с типом.
  const key = match[1].replace(/#.*$/, '');
  if (!/[A-Za-zА-Яа-яЁё]/.test(key)) return null;

  // Тип начинается сразу после `:`; отступ строки уже внутри match[0].
  const tail = match[2] ?? '';
  return { typeKey: key, typeStart: lineStart + match[0].length - tail.length };
}

/**
 * Конец имени ключа. У значения с новой строки `position` узла указывает на
 * строку значения, а сам ключ лежит в `keyPosition` (см. `YarbpParser`).
 * Поэтому сравнивать каретку с `position.end` там нельзя: позиция внутри
 * значения выглядела бы как следующий ключ, и вместо `да`/`нет` приезжал бы
 * список соседних свойств.
 */
function keyEndOf(node) {
  return node?.keyPosition?.end ?? node?.position?.end ?? 0;
}

/** Позиция первого символа значения после ключа (`= ` или отступ строки). */
function valueStart(text, node) {
  let i = keyEndOf(node);

  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;

  if (text[i] === '=') {
    i++;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  } else if (text[i] === '\n') {
    i++;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  }

  return i;
}

function cursorIndent(text, pos) {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  let i = lineStart;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
  return i - lineStart;
}

function findNode(parent, cursorOffset, text, cursorInd) {
  return findNodeRec(parent, cursorOffset, text, cursorInd, [parent]);
}

function findNodeRec(parent, cursorOffset, text, cursorInd, path) {
  const children = parent.children ?? [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const pos = child.position;
    if (!pos) continue;

    // Значение с новой строки: `position` узла указывает на строку значения, а
    // ключ лежит в `keyPosition`. Каретка в конце ключа — ещё внутри узла.
    const childStart = child.keyPosition
      ? Math.min(child.keyPosition.start, pos.start)
      : pos.start;

    const inside = cursorOffset >= childStart && cursorOffset <= pos.end;

    if (inside) {
      const deeper = findNodeRec(child, cursorOffset, text, cursorInd, [...path, child]);
      if (deeper.node) return deeper;
      return { node: child, path: [...path, child] };
    }

    const nextStart = (i < children.length - 1) ? children[i + 1].position.start : Infinity;
    if (cursorOffset > pos.end && cursorOffset < nextStart) {
      const childInd = cursorIndent(text, pos.start);
      const cursorLineStart = text.lastIndexOf('\n', cursorOffset - 1);
      const childLineStart = text.lastIndexOf('\n', pos.end - 1);
      const sameLine = cursorLineStart === childLineStart;

      if (sameLine || cursorInd > childInd) {
        const deeper = findNodeRec(child, cursorOffset, text, cursorInd, [...path, child]);
        if (deeper.node) return deeper;
        return { node: child, path: [...path, child] };
      }
      return { node: null, path };
    }
  }

  return { node: null, path };
}

function findObjectParent(path, node) {
  for (let i = path.length - 2; i >= 0; i--) {
    const a = path[i];
    if (a.nodeType === 'MEANING' && a.valueType === 'OBJECT') return a;
  }
  return null;
}

function findLastObjectInPath(path) {
  for (let i = path.length - 1; i >= 0; i--) {
    const a = path[i];
    if (a.nodeType === 'MEANING' && a.valueType === 'OBJECT') return a;
  }
  return null;
}

