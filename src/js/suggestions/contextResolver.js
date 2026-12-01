export function resolveContext(ast, cursorOffset, text) {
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
  if (node && isIdTail(text, node.position.end, cursorOffset)) return null;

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
        return null;
      }
    }
  }

  if (cursorOffset <= node.position.end) {
    return withMeta(
      { parentKey, childKey: null, slot: 'key', outerKey: null },
      path, node, text, cursorOffset);
  }

  // Ключ с типом (`поле:штрихкод`, `.приемник:Справочник.Номенклатура`): лексер уже отделил тип, но пользователь всё ещё…
  // Тип разбирается первым (выше), здесь остаётся только ключ.
  if (node.valueType !== 'OBJECT' && node.valueType !== 'ARRAY') {
    const segment = text.slice(node.position.end, cursorOffset);
    const cursorOnNewLine = segment.includes('\n');

    if (cursorOnNewLine) {
      return withMeta(
        { parentKey, childKey: null, slot: 'key', outerKey: null },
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

/** Позиция первого символа значения после ключа (`= ` или отступ строки). */
function valueStart(text, node) {
  let i = node?.position?.end ?? 0;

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

    const inside = cursorOffset >= pos.start && cursorOffset <= pos.end;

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

