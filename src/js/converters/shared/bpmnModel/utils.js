import { nodeTypes } from '../../../core/YarbpParser.js';
import { findChildrenByKeyValue, IdGenerator } from '../../../utils/utils.js';


// Номер строки (1-based) по смещению в исходнике: общий для сборки модели и
// предупреждений конвертера.
export function lineAt(source, offset) {
  if (!source || !Number.isFinite(offset)) return 0;
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let index = 0; index < limit; index++) {
    if (source[index] === '\n') line++;
  }
  return line;
}

export function childValue(node, key) {
  const found = findChildrenByKeyValue(node, 'key', key)
    .filter(c => c.nodeType === nodeTypes.MEANING);
  return found.length ? found[0].value : null;
}

// Явный идентификатор узла: свойство конвертера `.ид` (перекрывает) или
// стандартный `#id` в ключе (`задача#WaitConfirm = ...` — парсер кладёт его в
// поле AST `id`).
export function extractExplicitId(node) {
  const value = childValue(node, 'ид');
  if (value !== null && String(value).trim() !== '') return String(value).trim();
  const keyId = node && node.id !== undefined && node.id !== null
    ? String(node.id).trim()
    : '';
  return keyId === '' ? null : keyId;
}

// Имя узла: явное `.имя` (а также `.лэйбл`/`.название`) важнее значения после «=».
export function nodeName(node) {
  for (const key of ['имя', 'лэйбл', 'название']) {
    const value = childValue(node, key);
    if (value !== null && value !== '') return value;
  }
  return node && node.value !== undefined ? node.value : null;
}

export function nodeText(node) {
  for (const key of ['текст', 'имя', 'лэйбл']) {
    const value = childValue(node, key);
    if (value !== null && value !== '') return value;
  }
  return node && node.value !== undefined && node.value !== null ? node.value : '';
}

// Читает .х / .у.
export function readBounds(node) {
  const x = childValue(node, 'х');
  const y = childValue(node, 'у');
  const w = childValue(node, 'ш');
  const h = childValue(node, 'в');
  if (x === null && y === null && w === null && h === null) return null;
  return {
    x: x === null ? 0 : Number(x),
    y: y === null ? 0 : Number(y),
    width:  w === null ? undefined : Number(w),
    height: h === null ? undefined : Number(h),
  };
}

export function readJoinBounds(node) {
  const x = childValue(node, 'х-закр');
  const y = childValue(node, 'у-закр');
  if (x === null && y === null) return null;
  return {
    x: x === null ? 0 : Number(x),
    y: y === null ? 0 : Number(y),
  };
}

// Читает .вход → [[x, y], [x, y], ...].
export function readWaypoints(node) {
  const value = childValue(node, 'вход');
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  if (!str) return null;
  const parts = str.split(/\s+/);
  const points = [];
  for (const part of parts) {
    const [xs, ys] = part.split(',');
    const x = Number(xs);
    const y = Number(ys);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      points.push([x, y]);
    }
  }
  return points.length ? points : null;
}


export { IdGenerator };