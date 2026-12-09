import { nodeTypes } from '../../core/YarbpParser.js';
import { childValue } from '../shared/bpmnModel/utils.js';

// Что можно предложить в конкретной точке документа. Статический словарь
// (`suggestions.js`) про документ ничего не знает — эти функции подключаются к
// нему как `variants: (env) => [...]`.
//
// Здесь только имена дорожек: остальные «значения из документа» (`.ид`
// процессов для `.вызывает`, объявленные message/error/signal/escalation) —
// исполняемая часть BPMN, её в меню нет (см. шапку `suggestions.js`).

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

/** Варианты из списка имён: подпись = имя, вставка = имя. */
export function namesToVariants(names, doc) {
  return (names || []).map(name => ({ label: name, insert: name, doc: doc || '' }));
}
