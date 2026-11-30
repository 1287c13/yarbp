import { calcLeadingSpaces } from '../utils/utils.js';

export const COMMENT_PREFIX = '--/';

function getLines(text) {
  const lines = [];
  let position = 0;

  for (const lineText of text.split('\n')) {
    lines.push({
      start: position,
      end: position + lineText.length,
      text: lineText
    });
    position += lineText.length + 1;
  }

  return lines;
}

/**
 * Индекс строки, содержащей позицию. Позиция на конце строки (перед \n)
 * относится к этой же строке.
 */
function findLineIndex(lines, offset) {
  let low = 0;
  let high = lines.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const line = lines[mid];

    if (offset < line.start) {
      high = mid - 1;
    } else if (offset > line.end) {
      low = mid + 1;
    } else {
      return mid;
    }
  }

  return Math.max(0, Math.min(low, lines.length - 1));
}

// Строки, которые затрагивает выделение.
function getAffectedRange(lines, start, end) {
  const first = findLineIndex(lines, start);
  let last = findLineIndex(lines, end);

  if (last > first && end === lines[last].start) last--;

  return { first, last };
}

// Массовое комментирование/раскомментирование строк маркером "--/".
//
// При добавлении маркеры выравниваются по самому левому отступу среди
// непустых строк выделения: `--/` ставится на эту колонку, а разница
// исходных отступов остаётся после маркера. Блок выглядит цельным, а
// повторное снятие возвращает строки к их исходным отступам.
export function toggleLineComments(textarea, prefix = COMMENT_PREFIX) {
  if (!textarea) return false;

  const value = textarea.value;
  const selectionStart = textarea.selectionStart;
  const selectionEnd = textarea.selectionEnd;
  const lines = getLines(value);
  const { first, last } = getAffectedRange(lines, selectionStart, selectionEnd);

  const targets = [];
  for (let i = first; i <= last; i++) {
    const lineText = lines[i].text;
    const indent = calcLeadingSpaces(lineText);
    const content = lineText.slice(indent);

    if (content.trim() === '') continue;

    targets.push({
      index: i,
      indent,
      content,
      commented: content.startsWith(prefix)
    });
  }

  if (!targets.length) return false;

  const removeMode = targets.every(item => item.commented);
  const minIndent = removeMode
    ? null
    : Math.min(...targets.map(item => item.indent));
  const changes = new Map();

  for (const item of targets) {
    const lineText = lines[item.index].text;
    const separator = item.commented && item.content[prefix.length] === ' ' ? 1 : 0;
    const oldBodyStart = item.indent +
      (item.commented ? prefix.length + separator : 0);
    const body = lineText.slice(oldBodyStart);

    if (removeMode) {
      const newText = ' '.repeat(item.indent) + body;
      changes.set(item.index, {
        oldAnchor: item.indent,
        oldBodyStart,
        newBodyStart: item.indent,
        newText,
        delta: newText.length - lineText.length
      });
    } else {
      const relativeIndent = item.indent - minIndent;
      const newText = ' '.repeat(minIndent) + prefix + ' ' +
        ' '.repeat(relativeIndent) + body;
      changes.set(item.index, {
        oldAnchor: minIndent,
        oldBodyStart,
        newBodyStart: item.indent + prefix.length + 1,
        newText,
        delta: newText.length - lineText.length
      });
    }
  }

  if (!changes.size) return false;

  const blockStart = lines[first].start;
  const blockEnd = lines[last].end;
  const blockLines = value.slice(blockStart, blockEnd).split('\n');

  const cumulativeBefore = new Map();
  let cumulative = 0;
  for (let i = first; i <= last; i++) {
    cumulativeBefore.set(i, cumulative);
    cumulative += changes.get(i)?.delta ?? 0;
  }

  for (let i = 0; i < blockLines.length; i++) {
    const change = changes.get(first + i);
    if (change) blockLines[i] = change.newText;
  }

  const newBlock = blockLines.join('\n');
  if (newBlock === value.slice(blockStart, blockEnd)) return false;

  const mapColumn = (change, column) => {
    if (!change || column < change.oldAnchor) return column;
    if (column < change.oldBodyStart) return change.newBodyStart;
    return change.newBodyStart + (column - change.oldBodyStart);
  };

  const mapOffset = (offset) => {
    const lineIndex = findLineIndex(lines, offset);

    if (lineIndex < first) return offset;
    if (lineIndex > last) return offset + cumulative;

    const line = lines[lineIndex];
    const change = changes.get(lineIndex);
    const column = offset - line.start;
    return line.start + cumulativeBefore.get(lineIndex) +
      mapColumn(change, column);
  };

  const newStart = mapOffset(selectionStart);
  const newEnd = mapOffset(selectionEnd);

  textarea.focus();
  textarea.setSelectionRange(blockStart, blockEnd);

  let applied = false;
  try {
    applied = document.execCommand('insertText', false, newBlock);
  } catch (e) {
    applied = false;
  }

  if (!applied) {
    textarea.setRangeText(newBlock, blockStart, blockEnd, 'end');
  }

  textarea.setSelectionRange(newStart, newEnd);
  return true;
}
