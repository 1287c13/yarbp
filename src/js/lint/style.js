import { DEFAULT_INDENT, DEFAULT_LINE_LENGTH, isRuleEnabled } from './meta.js';
import { collectObjectGaps, collectStructure } from './structure.js';
import { buildLineStarts, lineBounds, lineIsProtected, protectedRanges } from './text.js';

// Почему не хватает пустых строк — формулировка зависит от вида разделения.
function gapMessage(gap) {
  if (gap.kind === 'top-type') {
    return 'Между объектами верхнего уровня разных типов — две пустые строки';
  }
  if (gap.kind === 'top') {
    return 'Между объектами верхнего уровня нужна пустая строка';
  }
  return 'После многострочного объекта второго уровня нужна пустая строка';
}

function gapTitle(gap) {
  if (gap.missing > 1) return 'Вставить пустые строки';
  return 'Вставить пустую строку';
}

export function collectStyleDiagnostics(options) {
  const { text = '', tokens = [], ast = null, config = {} } = options;
  const result = [];
  const starts = buildLineStarts(text);
  const ranges = protectedRanges(tokens, text);
  const indentWidth = Math.max(1, Number(config.indentWidth) || DEFAULT_INDENT);
  const lineLength = Math.max(20, Number(config.lineLength) || DEFAULT_LINE_LENGTH);

  const add = (ruleId, message, offset, length = 0, fix = null) => {
    if (!isRuleEnabled(ruleId, config)) return;
    result.push({
      ruleId,
      message,
      offset: Math.max(0, offset),
      length: Math.max(0, length),
      source: 'rule',
      path: '',
      fix,
      severityOverride: null,
    });
  };

  if (isRuleEnabled('style/final-newline', config) && text.length > 0 && !text.endsWith('\n')) {
    add('style/final-newline', 'Файл должен заканчиваться переводом строки', text.length, 0, {
      title: 'Добавить перевод строки',
      edits: [{ start: text.length, end: text.length, text: '\n' }],
    });
  }

  for (let index = 0; index < starts.length; index++) {
    const line = lineBounds(text, starts, index);
    const raw = text.slice(line.start, line.end);
    const protectedLine = lineIsProtected(line, ranges);
    if (protectedLine) continue;

    if (raw.trim() === '') {
      if (raw.length > 0 && isRuleEnabled('style/whitespace-only-line', config)) {
        add('style/whitespace-only-line',
          'Строка состоит только из пробельных символов',
          line.start, raw.length,
          {
            title: 'Удалить пробелы в пустой строке',
            edits: [{ start: line.start, end: line.end, text: '' }],
          });
      }
      continue;
    }

    if (isRuleEnabled('style/trailing-whitespace', config)) {
      const match = /[ \t]+$/.exec(raw);
      if (match) {
        const offset = line.start + match.index;
        add('style/trailing-whitespace',
          'Пробелы в конце строки',
          offset, match[0].length,
          {
            title: 'Убрать пробелы в конце строки',
            edits: [{ start: offset, end: offset + match[0].length, text: '' }],
          });
      }
    }

    if (isRuleEnabled('style/tab-indent', config)) {
      const match = /^\t+/.exec(raw);
      if (match) {
        add('style/tab-indent',
          'В отступе используются табы — замените на пробелы',
          line.start, match[0].length,
          {
            title: 'Заменить табы в отступе на пробелы',
            edits: [{ start: line.start, end: line.start + match[0].length,
              text: ' '.repeat(match[0].length * indentWidth) }],
          });
      }
    }

    if (isRuleEnabled('style/line-length', config) && raw.length > lineLength) {
      add('style/line-length',
        'Строка длиннее ' + lineLength + ' символов',
        line.start, raw.length);
    }

    if (isRuleEnabled('style/spaces', config)) {
      const match = /\S {2,}\S/.exec(raw);
      if (match) {
        add('style/spaces',
          'Несколько пробелов между словами (это может быть выравнивание)',
          line.start + match.index, match[0].length);
      }
    }
  }

  if (isRuleEnabled('style/blank-lines', config)) {
    let blankRun = 0;
    for (let index = 0; index < starts.length; index++) {
      const line = lineBounds(text, starts, index);
      if (text.slice(line.start, line.end).trim() === '') {
        blankRun += 1;
        if (blankRun > 2) {
          add('style/blank-lines', 'Больше двух пустых строк подряд', line.start, 0);
        }
      } else {
        blankRun = 0;
      }
    }
  }

  if (isRuleEnabled('style/object-gap', config)) {
    for (const gap of collectObjectGaps(ast, text)) {
      const offset = lineBounds(text, starts, gap.line).start;
      add('style/object-gap', gapMessage(gap), offset, 0, {
        title: gapTitle(gap),
        edits: [{ start: offset, end: offset, text: '\n'.repeat(gap.missing) }],
      });
    }
  }

  // Правило opt-in (defaultOff в meta.js): ширина отступа языком не задана,
  // `а` / ` а .б в` — нормальная разметка, и предупреждать о ней не за что.
  // «Формат»/`--fix` выравнивает отступы на indentWidth независимо от правила.
  if (isRuleEnabled('style/indent', config)) {
    const { lineDepths } = collectStructure(ast, text);
    for (let index = 0; index < starts.length; index++) {
      const depth = lineDepths.get(index);
      if (depth === undefined) continue;

      const line = lineBounds(text, starts, index);
      const raw = text.slice(line.start, line.end);
      if (raw.trim() === '' || lineIsProtected(line, ranges)) continue;

      const indent = /^[ \t]*/.exec(raw)[0];
      // Табы — предмет правила style/tab-indent: два отчёта об одном месте
      // только мешают.
      if (indent.includes('\t')) continue;

      const expected = depth * indentWidth;
      if (indent.length === expected) continue;

      add('style/indent',
        'Отступ не по вложенности: на глубине ' + depth + ' ожидается ' +
          expected + ' ' + (expected === 1 ? 'пробел' : 'пробелов'),
        line.start, indent.length,
        {
          title: 'Выровнять отступ',
          edits: [{
            start: line.start, end: line.start + indent.length,
            text: ' '.repeat(expected),
          }],
        });
    }
  }

  return result;
}
