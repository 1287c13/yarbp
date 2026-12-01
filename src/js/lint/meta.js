// Метаданные правил: стабильные ID, severity по умолчанию, fixable.

export const LINT_RULES = Object.freeze({
  'core/syntax': { severity: 'error', fixable: false, title: 'Синтаксическая ошибка' },
  'core/unparsed': { severity: 'error', fixable: false, title: 'Неразобранный фрагмент' },
  'core/unterminated-quote': { severity: 'error', fixable: false, title: 'Незакрытая кавычка' },
  'core/unterminated-code': { severity: 'error', fixable: false, title: 'Незакрытый фрагмент кода' },
  'core/empty-key': { severity: 'error', fixable: false, title: 'Пустой ключ' },
  'core/unknown-prefix': { severity: 'error', fixable: false, title: 'Неизвестный префикс' },
  'core/invalid-char': { severity: 'error', fixable: false, title: 'Недопустимый символ' },
  'core/empty-value': { severity: 'warning', fixable: false, title: 'Ожидалось значение' },
  'core/unknown-flavor': { severity: 'error', fixable: false, title: 'Неизвестный флейвор' },
  'core/multiple-flavors': { severity: 'warning', fixable: false, title: 'Несколько директив флейвора' },
  'core/directive-scope': { severity: 'warning', fixable: false, title: 'Языковая директива не в корне' },
  'core/duplicate-id': { severity: 'warning', fixable: false, title: 'Повторяющийся #id' },
  'core/duplicate-key': { severity: 'warning', fixable: false, title: 'Повторяющийся ключ (JSON)' },
  'core/macro-recursion': { severity: 'error', fixable: false, title: 'Рекурсивный макрос' },
  'core/macro-missing-arg': { severity: 'warning', fixable: false, title: 'Нет аргумента макроса' },
  'core/substitution-missing': { severity: 'warning', fixable: false, title: 'Нет ключа для подстановки' },
  'core/substitution-cycle': { severity: 'error', fixable: false, title: 'Циклическая подстановка' },
  'core/substitution-object': { severity: 'error', fixable: false, title: 'Объект внутри строки' },
  'core/import': { severity: 'error', fixable: false, title: 'Ошибка импорта' },
  'core/sugar': { severity: 'warning', fixable: false, title: 'Проблема разбора сахара' },
  'core/parser': { severity: 'warning', fixable: false, title: 'Диагностика парсера' },
  'core/number': { severity: 'warning', fixable: false, title: 'Неоднозначное число' },
  'core/tab-in-value': {
    severity: 'warning', fixable: false, defaultOff: true,
    title: 'Таб внутри значения',
  },
  'core/bom': { severity: 'info', fixable: true, title: 'BOM в начале файла' },

  'style/trailing-whitespace': {
    severity: 'warning', fixable: true, title: 'Пробелы в конце строки',
  },
  'style/whitespace-only-line': {
    severity: 'warning', fixable: true, title: 'Строка только из пробелов',
  },
  'style/final-newline': { severity: 'warning', fixable: true, title: 'Нет перевода строки в конце' },
  'style/tab-indent': { severity: 'warning', fixable: true, title: 'Таб в отступе' },
  'style/line-length': {
    severity: 'info', fixable: false, defaultOff: true, title: 'Длинная строка',
  },
  'style/spaces': {
    severity: 'info', fixable: false, defaultOff: true, title: 'Лишние пробелы',
  },
  'style/quotes': {
    severity: 'info', fixable: false, defaultOff: true, title: 'Стиль кавычек',
  },
  'style/blank-lines': {
    severity: 'info', fixable: false, defaultOff: true, title: 'Пустые строки подряд',
  },
  'style/object-gap': {
    severity: 'warning', fixable: true, title: 'Пустые строки между объектами',
  },
  // Ширина отступа — не требование языка: `а` / ` а .б в` — валидная разметка,
  // вложенность задаёт сам факт сдвига, а не его кратность. Поэтому правило
  // выключено по умолчанию: ругаться на «не ту» ширину — шум. Включить можно
  // конфигом (`rules: { 'style/indent': 'warning' }`), выравнивание на два
  // пробела делает «Формат»/`--fix` и без правила.
  'style/indent': {
    severity: 'warning', fixable: true, defaultOff: true,
    title: 'Отступ не по вложенности',
  },
});

export const DEFAULT_INDENT = 2;
export const DEFAULT_LINE_LENGTH = 120;

export function normalizeFlavorName(value) {
  return String(value ?? '').replaceAll(/[\s\-_()]/g, '').toLowerCase();
}

export function isRuleEnabled(ruleId, config = {}) {
  const meta = LINT_RULES[ruleId];
  if (!meta) return true;
  const setting = config && config.rules ? config.rules[ruleId] : undefined;
  if (setting === 'off') return false;
  if (setting === 'error' || setting === 'warning' || setting === 'info') return true;
  return !meta.defaultOff;
}

export function ruleSeverity(ruleId, config = {}) {
  const setting = config && config.rules ? config.rules[ruleId] : undefined;
  if (setting === 'error' || setting === 'warning' || setting === 'info') return setting;
  return LINT_RULES[ruleId]?.severity || 'warning';
}
