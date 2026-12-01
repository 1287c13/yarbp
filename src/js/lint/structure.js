// Структура разметки для линтера и форматтера: вложенность строк, объекты и
// положенные между ними пустые строки.
//
// Источник структуры — AST, а не scope-токены лексера. Для массивов (`..пути`
// → `путь`) лексер уровень не снимает: после вложенного `метод = get …` глубина
// остаётся на единицу больше, и строка выглядит «плохой», хотя написана верно.
// В AST элемент массива — обычный ребёнок узла, поэтому глубина там всегда та,
// которую видит автор.

import { buildLineStarts, lineBounds, lineIndexAt } from './text.js';

function astRootOf(ast) {
  if (!ast) return null;
  if (ast.nodeType === 'ROOT') return ast;
  if (ast.root && ast.root.nodeType === 'ROOT') return ast.root;
  return null;
}

// Последняя строка поддерева: по ней видно, многострочный ли объект.
function lastLineOf(node, starts, fallback) {
  let last = fallback;
  const end = node.position ? node.position.end : null;
  if (Number.isFinite(end)) last = Math.max(last, lineIndexAt(starts, end));

  for (const child of node.children || []) {
    last = Math.max(last, lastLineOf(child, starts, last));
  }
  return last;
}

// Смещение ключа: строку заголовка задаёт он, а не значение. У фрагмента кода
// и у значения со следующей строки `position` указывает на значение (п. 4.6),
// поэтому там ключ лежит в `keyPosition`.
function headerStartOf(node) {
  const key = node && node.keyPosition ? node.keyPosition.start : null;
  if (Number.isFinite(key)) return key;
  const start = node && node.position ? node.position.start : null;
  return Number.isFinite(start) ? start : null;
}

// Сколько пустых строк прямо над строкой. Внутри строкового значения пустой
// строки быть не может, поэтому отдельная защита диапазонов не нужна.
function blankLinesBefore(index, starts, text) {
  let count = 0;
  for (let line = index - 1; line >= 0; line--) {
    const bounds = lineBounds(text, starts, line);
    if (text.slice(bounds.start, bounds.end).trim() !== '') break;
    count += 1;
  }
  return count;
}

/**
 * Вложенность и объекты документа одним обходом AST.
 *
 * `lineDepths` — глубина каждой строки, на которой начинается узел. Свойства,
 * записанные в строке заголовка (`api = Заказы .версия 1.0.0`), своей глубины
 * строке не задают: строку определяет первый узел на ней.
 *
 * Строку узла задаёт строка его ключа: у фрагмента кода и у значения со
 * следующей строки `position` указывает на значение, поэтому заголовок берётся
 * из `keyPosition` (см. `headerStartOf`). Иначе пустая строка встала бы перед
 * значением — то есть внутрь code-блока.
 *
 * `objects` — те же узлы в порядке документа: `line`, `depth`, `key` (ключ без
 * `#id`/`:вид` — он же «тип объекта» для правила о пустых строках),
 * `multiline`, `blankBefore`.
 */
export function collectStructure(ast, text) {
  const root = astRootOf(ast);
  const starts = buildLineStarts(text);
  const lineDepths = new Map();
  const objects = [];

  if (!root) return { starts, lineDepths, objects };

  const walk = (node, depth) => {
    for (const child of node.children || []) {
      const start = headerStartOf(child);
      if (!Number.isFinite(start)) continue;
      const line = lineIndexAt(starts, start);

      if (!lineDepths.has(line)) {
        lineDepths.set(line, depth);
        objects.push({
          line,
          depth,
          key: objectKeyOf(child.key),
          multiline: lastLineOf(child, starts, line) > line,
          blankBefore: blankLinesBefore(line, starts, text),
        });
      }

      walk(child, depth + 1);
    }
  };

  walk(root, 0);
  return { starts, lineDepths, objects };
}

// Тип объекта для правила «разные типы — две пустые строки»: ключ без
// идентификатора `#id` и без вида `:вид`. `операция#a1` и `операция#a2` — один
// тип, `поле:штрихкод` и `поле:надпись` — тоже.
export function objectKeyOf(key) {
  const raw = String(key == null ? '' : key);
  return raw.replace(/^[.:]+/, '').split('#')[0].split(':')[0].trim().toLowerCase();
}

/**
 * Недостающие пустые строки между объектами. Правило — только там, где
 * разделение читается как разделение:
 *   - объекты верхнего уровня разделяются хотя бы одной пустой строкой, а
 *     объекты разных типов — двумя;
 *   - объекты второго уровня — одной пустой строкой, и только если
 *     предыдущий многострочный (у подряд идущих однострочных свойств пустой
 *     строки не требуем — иначе они распадаются на «абзацы»);
 *   - третий уровень и глубже не трогаем: там пустые строки — авторский выбор.
 *
 * Комментарийные строки над заголовком не «приклеиваются» к следующему
 * объекту: парсер вешает комментарии на предыдущий узел (`2_comment_types`),
 * поэтому пустая строка встаёт между блоком с комментарием и заголовком — и
 * комментарий остаётся при своём объекте.
 *
 * Возвращает `{ line, needed, missing, kind, key, previousKey, depth }`;
 * `line` — строка, перед которой не хватает `missing` пустых строк.
 */
export function collectObjectGaps(ast, text) {
  const { objects } = collectStructure(ast, text);
  const gaps = [];
  // Предыдущий объект на каждой глубине: вложенные объекты стоят между
  // соседями, и «предыдущий в списке» — это ребёнок, а не сосед.
  const lastAtDepth = new Map();

  for (const current of objects) {
    for (const depth of Array.from(lastAtDepth.keys())) {
      if (depth > current.depth) lastAtDepth.delete(depth);
    }

    const previous = lastAtDepth.get(current.depth);
    lastAtDepth.set(current.depth, current);
    if (!previous) continue;
    if (current.depth > 1) continue;

    let needed = 0;
    let kind = '';

    if (current.depth === 0) {
      const differentType = previous.key !== current.key;
      needed = differentType ? 2 : 1;
      kind = differentType ? 'top-type' : 'top';
    } else if (previous.multiline) {
      needed = 1;
      kind = 'nested';
    }

    if (!needed || current.blankBefore >= needed) continue;

    gaps.push({
      line: current.line,
      depth: current.depth,
      key: current.key,
      previousKey: previous.key,
      kind,
      needed,
      missing: needed - current.blankBefore,
    });
  }

  return gaps;
}
