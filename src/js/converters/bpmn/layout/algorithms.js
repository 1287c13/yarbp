// Каталог алгоритмов автораскладки BPMN: значения директивы конвертера
// `! алгоритм-автораскладки <значение>` и разбор самой директивы.
//
// Модуль намеренно без тяжёлых импортов: из него строятся подсказки
// (`../suggestions.js`), которые подключаются к редактору при старте. Генераторы
// раскладки грузятся лениво вместе с рендерером BPMN — их реестр в `index.js`.
//
// Выбор модуля — директивой конвертера (доступна при `! как БПМН`):
//   без директивы — `yarbp` (собственная раскладка ЯРБП);
//   `bpmn-io-2`   — порт `bpmn-io/bpmn-auto-layout` 2.0.0-alpha.2 (`bpmnio2/`).
// Неизвестное значение — предупреждение конвертера и раскладка ЯРБП.

export const DEFAULT_LAYOUT_ALGORITHM = 'yarbp';

// Имя директивы конвертера BPMN (`! алгоритм-автораскладки bpmn-io-2`).
export const LAYOUT_DIRECTIVE_NAME = 'алгоритм-автораскладки';

// Имя директивы-флага `! не-сдвигать-события-конца`: конечные события не
// выравниваются по правому краю процесса (`alignEndEventRight`).
export const END_EVENTS_DIRECTIVE_NAME = 'не-сдвигать-события-конца';

// Значения директивы и их алиасы → канонический id модуля.
export const LAYOUT_ALGORITHM_ALIASES = Object.freeze({
  'yarbp':      'yarbp',
  'ярбп':       'yarbp',
  'bpmn-io-2':  'bpmn-io-2',
  'bpmn.io-2':  'bpmn-io-2',
  'bpmn-io2':   'bpmn-io-2',
  'bpmnio-2':   'bpmn-io-2',
  'bpmnio2':    'bpmn-io-2',
  'бпмн-ио-2':  'bpmn-io-2',
  'бпмн.ио-2':  'bpmn-io-2',
});

// Канонические id модулей раскладки и их подписи (меню подсказок и заголовок
// модуля в реестре). Порядок ключей — порядок вариантов в меню.
export const LAYOUT_ALGORITHM_TITLES = Object.freeze({
  'yarbp':     'Раскладка ЯРБП (по умолчанию)',
  'bpmn-io-2': 'Порт bpmn-auto-layout 2.0',
});

// Канонические значения директивы, отличные от алгоритма по умолчанию
// (для сообщения конвертера об неизвестном значении).
export const LAYOUT_ALGORITHM_VALUES = Object.freeze(
  Object.keys(LAYOUT_ALGORITHM_TITLES)
    .filter(id => id !== DEFAULT_LAYOUT_ALGORITHM));

const DIRECTIVE_RE = new RegExp(
  '^' + LAYOUT_DIRECTIVE_NAME + '(?:\\s+(.*))?$', 'i');

/**
 * Нормализовать значение директивы: пустое — алгоритм ЯРБП, неизвестное —
 * `null` (конвертер даст предупреждение и возьмёт алгоритм по умолчанию).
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
 * Возвращает `{ algorithm, unknown, directive }`: `algorithm` — канонический
 * id модуля (по умолчанию `yarbp`), `unknown` — исходное значение, если оно не
 * распознано (тогда конвертер предупреждает и раскладывает алгоритмом ЯРБП),
 * `directive` — узел AST (для номера строки предупреждения).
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
 * Директива документная: без значения (или `да`) выравнивание конечных событий
 * по правому краю процесса выключено (`alignEndEvents: false`), `нет` —
 * возвращает поведение по умолчанию. Неизвестное значение — предупреждение
 * конвертера, директива при этом считается включённой.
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
