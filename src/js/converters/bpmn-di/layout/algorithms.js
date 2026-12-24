// Каталог алгоритмов автораскладки BPMN: значения директивы конвертера
// `! алгоритм-автораскладки <значение>` и разбор самой директивы.
//
// Файл повторяет контракт `bpmn/layout/algorithms.js` проекта yarbp: из него
// строятся подсказки (`../suggestions.js`), которые подключаются к редактору
// при старте, поэтому тяжёлых импортов здесь нет. У конвертера `bpmn-di`
// единственный алгоритм — порт `bpmn-di-generator.py` (каталог `dibpmn/`),
// поэтому любое распознанное значение директивы канонизируется в `bpmn-di`.

export const DEFAULT_LAYOUT_ALGORITHM = 'bpmn-di';

// Имя директивы конвертера BPMN (`! алгоритм-автораскладки bpmn-di`).
export const LAYOUT_DIRECTIVE_NAME = 'алгоритм-автораскладки';

// Имя директивы-флага `! не-сдвигать-события-конца`. Порт её не читает
// (у него своя раскладка конечных событий), но словарь и разбор держим —
// иначе `suggestions.js` и общий движок подсказок разойдутся с контрактом.
export const END_EVENTS_DIRECTIVE_NAME = 'не-сдвигать-события-конца';

// Значения директивы и их алиасы → канонический id модуля.
export const LAYOUT_ALGORITHM_ALIASES = Object.freeze({
  'bpmn-di':      'bpmn-di',
  'bpmn.di':      'bpmn-di',
  'bpmndi':       'bpmn-di',
  'di':           'bpmn-di',
  'бпмн-ди':      'bpmn-di',
  'бпмн.ди':      'bpmn-di',
  'ди':           'bpmn-di',
});

// Канонические id модулей раскладки и их подписи (меню подсказок и заголовок
// модуля в реестре). Порядок ключей — порядок вариантов в меню.
export const LAYOUT_ALGORITHM_TITLES = Object.freeze({
  'bpmn-di': 'Раскладка bpmn-di-generator (порт)',
});

// Канонические значения директивы, отличные от алгоритма по умолчанию
// (для сообщения конвертера о неизвестном значении).
export const LAYOUT_ALGORITHM_VALUES = Object.freeze(
  Object.keys(LAYOUT_ALGORITHM_TITLES)
    .filter(id => id !== DEFAULT_LAYOUT_ALGORITHM));

const DIRECTIVE_RE = new RegExp(
  '^' + LAYOUT_DIRECTIVE_NAME + '(?:\\s+(.*))?$', 'i');

/**
 * Нормализовать значение директивы: пустое — алгоритм по умолчанию,
 * неизвестное — `null` (конвертер даст предупреждение и возьмёт алгоритм
 * по умолчанию).
 */
export function normalizeLayoutAlgorithm(value) {
  const text = String(value === null || value === undefined ? '' : value)
    .trim().toLowerCase();
  if (!text) return DEFAULT_LAYOUT_ALGORITHM;
  return LAYOUT_ALGORITHM_ALIASES[text] || null;
}

/**
 * Прочитать директиву `! алгоритм-автораскладки <значение>` из AST.
 *
 * Возвращает `{ algorithm, unknown, directive }` — как в конвертере `bpmn`.
 */
export function readLayoutDirective(ast) {
  const directives = (ast && ast.directives) || [];

  for (const directive of directives) {
    const text = String(directive && directive.value || '').trim();
    const match = text.match(DIRECTIVE_RE);
    if (!match) continue;

    const raw = (match[1] || '').trim();
    const algorithm = normalizeLayoutAlgorithm(raw);
    if (!algorithm) {
      return {
        algorithm: DEFAULT_LAYOUT_ALGORITHM,
        unknown: raw || '',
        directive,
      };
    }
    return { algorithm, unknown: null, directive };
  }

  return { algorithm: DEFAULT_LAYOUT_ALGORITHM, unknown: null, directive: null };
}

// Значения флага `не-сдвигать-события-конца`: пусто и «да» — выравнивание
// конечных событий выключено, «нет» — прежнее поведение.
const END_EVENTS_ON_VALUES = new Set(['да', 'yes', 'true', '1']);
const END_EVENTS_OFF_VALUES = new Set(['нет', 'no', 'false', '0']);

const END_EVENTS_RE = new RegExp(
  '^' + END_EVENTS_DIRECTIVE_NAME + '(?:\\s+(.*))?$', 'i');

/**
 * Прочитать директиву-флаг `! не-сдвигать-события-конца` из AST.
 *
 * Разбор оставлен ради совместимости словаря подсказок; порт
 * `bpmn-di-generator` опцию не читает — флаг на раскладку не влияет.
 */
export function readEndEventsDirective(ast) {
  const directives = (ast && ast.directives) || [];

  for (const directive of directives) {
    const text = String(directive && directive.value || '').trim();
    const match = text.match(END_EVENTS_RE);
    if (!match) continue;

    const raw = (match[1] || '').trim().toLowerCase();
    if (!raw || END_EVENTS_ON_VALUES.has(raw)) {
      return { alignEndEvents: false, unknown: null, directive };
    }
    if (END_EVENTS_OFF_VALUES.has(raw)) {
      return { alignEndEvents: true, unknown: null, directive };
    }
    return { alignEndEvents: false, unknown: raw, directive };
  }

  return { alignEndEvents: true, unknown: null, directive: null };
}
