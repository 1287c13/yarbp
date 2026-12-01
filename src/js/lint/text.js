// Позиции и защищённые диапазоны для линтера/форматтера.

export function buildLineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\n') starts.push(index + 1);
  }
  return starts;
}

export function lineIndexAt(starts, offset) {
  const safe = Math.max(0, Math.min(offset, starts[starts.length - 1]));
  let low = 0;
  let high = starts.length - 1;

  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= safe && (middle === starts.length - 1 || starts[middle + 1] > safe)) {
      return middle;
    }
    if (starts[middle] > safe) high = middle - 1;
    else low = middle + 1;
  }
  return starts.length - 1;
}

export function positionAt(starts, offset) {
  const safe = Math.max(0, offset);
  const line = lineIndexAt(starts, safe);
  return {
    line: line + 1,
    column: safe - starts[line] + 1,
    offset: safe,
  };
}

export function lineBounds(text, starts, lineIndex) {
  const start = starts[lineIndex] ?? 0;
  const next = starts[lineIndex + 1];
  const end = next === undefined ? text.length : next - 1;
  return { start, end };
}

function multilineRange(token, text) {
  if (!token || !Number.isFinite(token.start) || !Number.isFinite(token.end)) return null;
  if (token.end <= token.start) return null;
  const raw = text.slice(token.start, token.end);
  if (!raw.includes('\n')) return null;
  return { start: token.start, end: token.end };
}

/**
 * Строка, которую форматтер не имеет права трогать: фрагмент кода и
 * многострочная строка (их пробелы — данные, а не отступ).
 */
export function protectedRanges(tokens, text) {
  const ranges = [];
  for (const token of tokens || []) {
    if (token.type === 'CODE_BLOCK') {
      if (Number.isFinite(token.start) && Number.isFinite(token.end)) {
        ranges.push({ start: token.start, end: token.end });
      }
      continue;
    }
    if (token.type === 'VALUE' || token.type === 'STRING') {
      const range = multilineRange(token, text);
      if (range) ranges.push(range);
    }
  }
  return ranges;
}

export function lineIsProtected(line, ranges) {
  if (!line) return false;
  return ranges.some(range => range.start < line.end + 1 && range.end > line.start);
}

export function intersectsRange(start, end, ranges) {
  return ranges.some(range => range.start < end && range.end > start);
}
