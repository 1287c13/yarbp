import { nodeTypes } from '../../core/YarbpParser.js';
import { childValue, nodeName } from '../shared/bpmnModel/utils.js';

// Что можно предложить в конкретной точке документа: имена ролей процесса,
// `.ид` процессов, уже объявленные сообщения/ошибки/сигналы. Статический
// словарь (`suggestions.js`) про документ ничего не знает — эти функции
// подключаются к нему как `variants: (env) => [...]`.

function childrenOf(node) {
  return node && node.children ? node.children : [];
}

function span(node) {
  const position = node && node.position;
  if (!position) return Infinity;
  return (position.end ?? 0) - (position.start ?? 0);
}

function containsCursor(node, cursorOffset) {
  const position = node && node.position;
  if (!position) return false;
  return (position.start ?? 0) <= cursorOffset &&
    cursorOffset <= (position.end ?? 0);
}

function walk(node, visit) {
  for (const child of childrenOf(node)) {
    visit(child);
    walk(child, visit);
  }
}

function collectByKey(ast, key, cursorOffset) {
  const found = [];
  const visit = (node) => {
    if (node.nodeType === nodeTypes.MEANING && node.key === key) found.push(node);
  };
  walk(ast, visit);
  if (cursorOffset === undefined) return found;
  // Только те, что содержат каретку; если ни один — все (каретка могла встать
  // на пустую строку сразу после узла).
  const inside = found.filter(node => containsCursor(node, cursorOffset));
  return inside.length ? inside : found;
}

function unique(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Имена ролей-дорожек — из `.роль` узлов; первое упоминание задаёт порядок. */
export function roles(ast, cursorOffset) {
  const processes = collectByKey(ast, 'процесс', cursorOffset);
  const scope = processes.length === 1 ? processes[0] : ast;

  const names = [];
  const visit = (node) => {
    if (node.nodeType !== nodeTypes.MEANING || !node.key) return;
    const role = childValue(node, 'роль');
    if (role === null) return;
    const name = String(role).trim();
    if (name) names.push(name);
  };
  walk(scope, visit);
  return unique(names);
}

/** Процессы с явным `.ид` — цель `.вызывает`. */
export function processIds(ast) {
  const ids = [];
  const visit = (node) => {
    if (node.nodeType !== nodeTypes.MEANING || node.key !== 'процесс') return;
    const id = childValue(node, 'ид');
    if (id === null || String(id).trim() === '') return;
    ids.push({ id: String(id).trim(), label: nodeName(node) });
  };
  walk(ast, visit);
  return ids;
}

/** Значения ключа по всему документу: объявленные `.сообщение`, `.ошибка`… */
export function declaredNames(ast, key) {
  const names = [];
  const visit = (node) => {
    if (node.nodeType !== nodeTypes.MEANING) return;
    const value = childValue(node, key);
    if (value !== null) names.push(String(value).trim());
  };
  walk(ast, visit);
  return unique(names);
}

/** Варианты из списка имён: подпись = имя, вставка = имя. */
export function namesToVariants(names, doc) {
  return (names || []).map(name => ({ label: name, insert: name, doc: doc || '' }));
}

/** Варианты по `.ид`: подпись — имя узла, вставка — идентификатор. */
export function refsToVariants(refs, doc) {
  return (refs || []).map(ref => ({
    label: ref.label ? ref.id + ' — ' + ref.label : ref.id,
    insert: ref.id,
    doc: doc || '',
  }));
}
