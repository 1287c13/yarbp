// Словарь HTML: единственный источник правды для конвертера и подсказок.
//
// Каждый элемент и атрибут знает своё русское имя. Конвертер переводит
// русские имена в канонические HTML-имена, а словарь подсказок строит из
// этих же записей варианты на двух языках. Поэтому `input .type number`
// и `поле-ввода .тип число` дают одинаковый HTML.

export const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// Содержимое этих тегов — сырой текст: `&`, `<`, `>` не экранируются.
export const RAW_TEXT_TAGS = new Set(['script', 'style']);

const HEAD_CONTENT = ['title', 'meta', 'link', 'style', 'script', 'base'];

const PHRASING = [
  'span', 'a', 'strong', 'em', 'small', 'code', 'label', 'button',
  'input', 'select', 'textarea', 'img', 'br', 'output',
];

const FLOW = [
  'header', 'footer', 'nav', 'main', 'section', 'article', 'aside', 'div',
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'dl', 'table',
  'form', 'fieldset', 'blockquote', 'pre', 'figure', 'details', 'dialog',
  'hr', 'img', ...PHRASING,
];

// Что можно написать в самом начале документа.
export const DOCUMENT_TAGS = ['html', 'head', 'body', ...FLOW];

const GLOBAL_ATTRS = [
  'id', 'class', 'style', 'title', 'lang', 'dir', 'hidden',
  'tabindex', 'role', 'contenteditable',
];

// tag, ru — русское имя; doc/docRu — подпись в меню подсказок;
// children — допустимое содержимое; attrs — собственные атрибуты
// (глобальные добавляются всем).
export const HTML_ELEMENTS = Object.freeze([
  { tag: 'html', ru: 'страница', doc: 'Document root', docRu: 'Корень страницы',
    children: ['head', 'body'], attrs: ['lang', 'dir'] },
  { tag: 'head', ru: 'голова', doc: 'Document metadata', docRu: 'Служебная часть',
    children: HEAD_CONTENT, attrs: [] },
  { tag: 'body', ru: 'тело', doc: 'Page body', docRu: 'Содержимое страницы',
    children: FLOW, attrs: [] },
  { tag: 'title', ru: 'заголовок-окна', doc: 'Window title', docRu: 'Заголовок окна',
    children: [], attrs: [] },
  { tag: 'meta', ru: 'мета', doc: 'Metadata', docRu: 'Метаданные',
    children: [], attrs: ['name', 'content', 'charset', 'http-equiv', 'property'] },
  { tag: 'link', ru: 'подключение', doc: 'External resource', docRu: 'Подключение ресурса',
    children: [], attrs: ['rel', 'href', 'type', 'media'] },
  { tag: 'base', ru: 'база', doc: 'Base URL', docRu: 'Базовый адрес',
    children: [], attrs: ['href', 'target'] },
  { tag: 'style', ru: 'стили', doc: 'Stylesheet', docRu: 'Таблица стилей',
    children: [], attrs: ['type', 'media'] },
  { tag: 'script', ru: 'скрипт', doc: 'Script', docRu: 'Скрипт',
    children: [], attrs: ['src', 'type', 'defer', 'async'] },

  { tag: 'header', ru: 'шапка', doc: 'Page header', docRu: 'Шапка страницы',
    children: FLOW, attrs: [] },
  { tag: 'footer', ru: 'подвал', doc: 'Page footer', docRu: 'Подвал страницы',
    children: FLOW, attrs: [] },
  { tag: 'nav', ru: 'навигация', doc: 'Navigation', docRu: 'Навигация',
    children: FLOW, attrs: [] },
  { tag: 'main', ru: 'содержимое', doc: 'Main content', docRu: 'Основное содержимое',
    children: FLOW, attrs: [] },
  { tag: 'section', ru: 'раздел', doc: 'Section', docRu: 'Раздел',
    children: FLOW, attrs: [] },
  { tag: 'article', ru: 'статья', doc: 'Article', docRu: 'Статья',
    children: FLOW, attrs: [] },
  { tag: 'aside', ru: 'врезка', doc: 'Sidebar', docRu: 'Боковая врезка',
    children: FLOW, attrs: [] },
  { tag: 'div', ru: 'блок', doc: 'Block container', docRu: 'Блочный контейнер',
    children: FLOW, attrs: [] },
  { tag: 'p', ru: 'абзац', doc: 'Paragraph', docRu: 'Абзац',
    children: PHRASING, attrs: [] },
  { tag: 'h1', ru: 'заголовок1', doc: 'Heading 1', docRu: 'Заголовок 1',
    children: PHRASING, attrs: [] },
  { tag: 'h2', ru: 'заголовок2', doc: 'Heading 2', docRu: 'Заголовок 2',
    children: PHRASING, attrs: [] },
  { tag: 'h3', ru: 'заголовок3', doc: 'Heading 3', docRu: 'Заголовок 3',
    children: PHRASING, attrs: [] },
  { tag: 'h4', ru: 'заголовок4', doc: 'Heading 4', docRu: 'Заголовок 4',
    children: PHRASING, attrs: [] },
  { tag: 'h5', ru: 'заголовок5', doc: 'Heading 5', docRu: 'Заголовок 5',
    children: PHRASING, attrs: [] },
  { tag: 'h6', ru: 'заголовок6', doc: 'Heading 6', docRu: 'Заголовок 6',
    children: PHRASING, attrs: [] },

  { tag: 'a', ru: 'ссылка', doc: 'Link', docRu: 'Ссылка',
    children: PHRASING, attrs: ['href', 'target', 'rel', 'download'] },
  { tag: 'span', ru: 'строчный', doc: 'Inline container', docRu: 'Строчный контейнер',
    children: PHRASING, attrs: [] },
  { tag: 'strong', ru: 'важное', doc: 'Important text', docRu: 'Важный текст',
    children: PHRASING, attrs: [] },
  { tag: 'em', ru: 'выделение', doc: 'Emphasized text', docRu: 'Выделенный текст',
    children: PHRASING, attrs: [] },
  { tag: 'small', ru: 'мелкий', doc: 'Small print', docRu: 'Мелкий текст',
    children: PHRASING, attrs: [] },
  { tag: 'code', ru: 'код', doc: 'Inline code', docRu: 'Фрагмент кода',
    children: PHRASING, attrs: [] },
  { tag: 'pre', ru: 'форматированный', doc: 'Preformatted text', docRu: 'Форматированный текст',
    children: PHRASING, attrs: [] },
  { tag: 'blockquote', ru: 'цитата', doc: 'Quote', docRu: 'Цитата',
    children: FLOW, attrs: ['cite'] },
  { tag: 'output', ru: 'вывод', doc: 'Calculation result', docRu: 'Результат вычисления',
    children: PHRASING, attrs: ['for', 'name'] },

  { tag: 'ul', ru: 'список', doc: 'Bulleted list', docRu: 'Маркированный список',
    children: ['li'], attrs: [] },
  { tag: 'ol', ru: 'нумерованный-список', doc: 'Numbered list', docRu: 'Нумерованный список',
    children: ['li'], attrs: ['reversed', 'start', 'type'] },
  { tag: 'li', ru: 'пункт', doc: 'List item', docRu: 'Пункт списка',
    children: FLOW, attrs: ['value'] },
  { tag: 'dl', ru: 'определения', doc: 'Description list', docRu: 'Список определений',
    children: ['dt', 'dd'], attrs: [] },
  { tag: 'dt', ru: 'термин', doc: 'Term', docRu: 'Термин',
    children: PHRASING, attrs: [] },
  { tag: 'dd', ru: 'описание', doc: 'Description', docRu: 'Описание',
    children: FLOW, attrs: [] },

  { tag: 'table', ru: 'таблица', doc: 'Table', docRu: 'Таблица',
    children: ['caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr'], attrs: [] },
  { tag: 'caption', ru: 'подпись-таблицы', doc: 'Table caption', docRu: 'Подпись таблицы',
    children: PHRASING, attrs: [] },
  { tag: 'colgroup', ru: 'группа-колонок', doc: 'Column group', docRu: 'Группа колонок',
    children: ['col'], attrs: ['span'] },
  { tag: 'col', ru: 'колонка', doc: 'Column', docRu: 'Колонка',
    children: [], attrs: ['span'] },
  { tag: 'thead', ru: 'шапка-таблицы', doc: 'Table head', docRu: 'Шапка таблицы',
    children: ['tr'], attrs: [] },
  { tag: 'tbody', ru: 'тело-таблицы', doc: 'Table body', docRu: 'Тело таблицы',
    children: ['tr'], attrs: [] },
  { tag: 'tfoot', ru: 'итоги-таблицы', doc: 'Table footer', docRu: 'Итоги таблицы',
    children: ['tr'], attrs: [] },
  { tag: 'tr', ru: 'строка', doc: 'Table row', docRu: 'Строка таблицы',
    children: ['th', 'td'], attrs: [] },
  { tag: 'th', ru: 'заголовок-ячейки', doc: 'Header cell', docRu: 'Ячейка-заголовок',
    children: FLOW, attrs: ['colspan', 'rowspan', 'scope', 'headers'] },
  { tag: 'td', ru: 'ячейка', doc: 'Table cell', docRu: 'Ячейка таблицы',
    children: FLOW, attrs: ['colspan', 'rowspan', 'headers'] },

  { tag: 'form', ru: 'форма', doc: 'Form', docRu: 'Форма',
    children: FLOW, attrs: ['action', 'method', 'enctype', 'novalidate', 'autocomplete'] },
  { tag: 'fieldset', ru: 'группа-полей', doc: 'Field group', docRu: 'Группа полей',
    children: ['legend', ...FLOW], attrs: ['disabled', 'name'] },
  { tag: 'legend', ru: 'легенда', doc: 'Group caption', docRu: 'Заголовок группы',
    children: PHRASING, attrs: [] },
  { tag: 'label', ru: 'подпись-поля', doc: 'Field label', docRu: 'Подпись поля',
    children: PHRASING, attrs: ['for'] },
  { tag: 'input', ru: 'поле-ввода', doc: 'Input field', docRu: 'Поле ввода',
    children: [], attrs: ['type', 'name', 'value', 'placeholder', 'required',
      'disabled', 'readonly', 'checked', 'min', 'max', 'step', 'pattern',
      'maxlength', 'minlength', 'accept', 'autofocus', 'autocomplete', 'form',
      'list', 'size', 'multiple'] },
  { tag: 'textarea', ru: 'многострочное-поле', doc: 'Multiline input', docRu: 'Многострочное поле',
    children: [], attrs: ['name', 'rows', 'cols', 'placeholder', 'required',
      'disabled', 'readonly', 'maxlength', 'wrap'] },
  { tag: 'select', ru: 'список-выбора', doc: 'Select', docRu: 'Список выбора',
    children: ['option', 'optgroup'], attrs: ['name', 'required', 'disabled',
      'multiple', 'size', 'autofocus'] },
  { tag: 'option', ru: 'вариант', doc: 'Option', docRu: 'Вариант списка',
    children: [], attrs: ['value', 'selected', 'disabled', 'label'] },
  { tag: 'optgroup', ru: 'группа-вариантов', doc: 'Option group', docRu: 'Группа вариантов',
    children: ['option'], attrs: ['label', 'disabled'] },
  { tag: 'button', ru: 'кнопка', doc: 'Button', docRu: 'Кнопка',
    children: PHRASING, attrs: ['type', 'name', 'value', 'disabled', 'autofocus'] },
  { tag: 'img', ru: 'картинка', doc: 'Image', docRu: 'Изображение',
    children: [], attrs: ['src', 'alt', 'width', 'height', 'loading'] },
  { tag: 'figure', ru: 'рисунок', doc: 'Figure', docRu: 'Рисунок',
    children: ['figcaption', ...FLOW], attrs: [] },
  { tag: 'figcaption', ru: 'подпись-рисунка', doc: 'Figure caption', docRu: 'Подпись рисунка',
    children: FLOW, attrs: [] },
  { tag: 'details', ru: 'подробности', doc: 'Disclosure', docRu: 'Раскрывающийся блок',
    children: ['summary', ...FLOW], attrs: ['open'] },
  { tag: 'summary', ru: 'краткое', doc: 'Disclosure summary', docRu: 'Заголовок раскрытия',
    children: PHRASING, attrs: [] },
  { tag: 'dialog', ru: 'диалог', doc: 'Dialog', docRu: 'Диалоговое окно',
    children: FLOW, attrs: ['open'] },
  { tag: 'br', ru: 'перенос', doc: 'Line break', docRu: 'Перенос строки',
    children: [], attrs: [] },
  { tag: 'hr', ru: 'разделитель', doc: 'Thematic break', docRu: 'Разделитель',
    children: [], attrs: [] },
]);
// Атрибуты: `boolean` — HTML-атрибут-флаг (значение `да`/`yes` → голое имя,
// `нет`/`no` → атрибут не выводится).
export const HTML_ATTRIBUTES = Object.freeze([
  { name: 'id', ru: 'идентификатор', doc: 'Unique id', docRu: 'Уникальный идентификатор' },
  { name: 'class', ru: 'класс', doc: 'CSS classes', docRu: 'CSS-классы' },
  { name: 'style', ru: 'стиль', doc: 'Inline styles', docRu: 'Встроенные стили' },
  { name: 'title', ru: 'заголовок', doc: 'Tooltip', docRu: 'Подсказка при наведении' },
  { name: 'lang', ru: 'язык', doc: 'Language', docRu: 'Язык' },
  { name: 'dir', ru: 'направление', doc: 'Text direction', docRu: 'Направление текста' },
  { name: 'hidden', ru: 'скрыт', doc: 'Hidden element', docRu: 'Скрытый элемент', boolean: true },
  { name: 'tabindex', ru: 'порядок-фокуса', doc: 'Tab order', docRu: 'Порядок обхода по Tab' },
  { name: 'role', ru: 'роль', doc: 'ARIA role', docRu: 'ARIA-роль' },
  { name: 'contenteditable', ru: 'редактируемый', doc: 'Editable content', docRu: 'Редактируемое содержимое' },

  { name: 'href', ru: 'адрес', doc: 'Link address', docRu: 'Адрес ссылки' },
  { name: 'src', ru: 'источник', doc: 'Resource address', docRu: 'Адрес ресурса' },
  { name: 'alt', ru: 'описание', doc: 'Alternative text', docRu: 'Альтернативный текст' },
  { name: 'target', ru: 'цель', doc: 'Link target', docRu: 'Где открыть ссылку' },
  { name: 'rel', ru: 'отношение', doc: 'Link relation', docRu: 'Тип связи' },
  { name: 'download', ru: 'скачать', doc: 'Download file name', docRu: 'Имя скачиваемого файла' },
  { name: 'width', ru: 'ширина', doc: 'Width', docRu: 'Ширина' },
  { name: 'height', ru: 'высота', doc: 'Height', docRu: 'Высота' },
  { name: 'loading', ru: 'загрузка', doc: 'Loading strategy', docRu: 'Стратегия загрузки' },

  { name: 'type', ru: 'тип', doc: 'Element type', docRu: 'Тип элемента' },
  { name: 'name', ru: 'имя', doc: 'Field name', docRu: 'Имя поля' },
  { name: 'value', ru: 'значение', doc: 'Value', docRu: 'Значение' },
  { name: 'placeholder', ru: 'подсказка', doc: 'Placeholder', docRu: 'Подсказка в пустом поле' },
  { name: 'required', ru: 'обязательное', doc: 'Required field', docRu: 'Обязательное поле', boolean: true },
  { name: 'disabled', ru: 'отключено', doc: 'Disabled', docRu: 'Отключено', boolean: true },
  { name: 'readonly', ru: 'только-чтение', doc: 'Read only', docRu: 'Только для чтения', boolean: true },
  { name: 'checked', ru: 'отмечено', doc: 'Checked', docRu: 'Отмечено', boolean: true },
  { name: 'selected', ru: 'выбрано', doc: 'Selected', docRu: 'Выбрано', boolean: true },
  { name: 'multiple', ru: 'множественное', doc: 'Multiple choice', docRu: 'Множественный выбор', boolean: true },
  { name: 'autofocus', ru: 'автофокус', doc: 'Focus on load', docRu: 'Фокус при открытии', boolean: true },
  { name: 'autocomplete', ru: 'автозаполнение', doc: 'Autocomplete', docRu: 'Автозаполнение' },
  { name: 'min', ru: 'минимум', doc: 'Minimum', docRu: 'Минимум' },
  { name: 'max', ru: 'максимум', doc: 'Maximum', docRu: 'Максимум' },
  { name: 'step', ru: 'шаг', doc: 'Step', docRu: 'Шаг' },
  { name: 'pattern', ru: 'шаблон', doc: 'Validation pattern', docRu: 'Шаблон проверки' },
  { name: 'maxlength', ru: 'максимум-символов', doc: 'Max length', docRu: 'Максимум символов' },
  { name: 'minlength', ru: 'минимум-символов', doc: 'Min length', docRu: 'Минимум символов' },
  { name: 'accept', ru: 'принимать', doc: 'Accepted files', docRu: 'Принимаемые файлы' },
  { name: 'form', ru: 'форма-владелец', doc: 'Owner form id', docRu: 'Идентификатор формы-владельца' },
  { name: 'list', ru: 'список-подсказок', doc: 'Datalist id', docRu: 'Идентификатор списка подсказок' },
  { name: 'size', ru: 'размер', doc: 'Size', docRu: 'Размер' },
  { name: 'rows', ru: 'строки', doc: 'Rows', docRu: 'Строки' },
  { name: 'cols', ru: 'колонки', doc: 'Columns', docRu: 'Колонки' },
  { name: 'wrap', ru: 'перенос', doc: 'Text wrapping', docRu: 'Перенос текста' },

  { name: 'action', ru: 'действие', doc: 'Form action', docRu: 'Куда отправить форму' },
  { name: 'method', ru: 'метод', doc: 'HTTP method', docRu: 'HTTP-метод' },
  { name: 'enctype', ru: 'кодировка-формы', doc: 'Form encoding', docRu: 'Кодировка формы' },
  { name: 'novalidate', ru: 'без-проверки', doc: 'Skip validation', docRu: 'Без проверки полей', boolean: true },
  { name: 'for', ru: 'для', doc: 'Linked control id', docRu: 'Идентификатор связанного поля' },

  { name: 'colspan', ru: 'объединение-колонок', doc: 'Columns spanned', docRu: 'Объединение колонок' },
  { name: 'rowspan', ru: 'объединение-строк', doc: 'Rows spanned', docRu: 'Объединение строк' },
  { name: 'scope', ru: 'область', doc: 'Header scope', docRu: 'Область заголовка' },
  { name: 'headers', ru: 'заголовки', doc: 'Header cell ids', docRu: 'Идентификаторы ячеек-заголовков' },

  { name: 'content', ru: 'содержание', doc: 'Meta content', docRu: 'Содержание метаданных' },
  { name: 'charset', ru: 'кодировка', doc: 'Character set', docRu: 'Кодировка' },
  { name: 'http-equiv', ru: 'http-заголовок', doc: 'HTTP header name', docRu: 'Имя HTTP-заголовка' },
  { name: 'property', ru: 'свойство', doc: 'Open Graph property', docRu: 'Свойство Open Graph' },
  { name: 'media', ru: 'носитель', doc: 'Media query', docRu: 'Медиазапрос' },
  { name: 'cite', ru: 'цитируемый-адрес', doc: 'Source URL', docRu: 'Адрес источника' },
  { name: 'label', ru: 'подпись-варианта', doc: 'Option label', docRu: 'Подпись варианта' },
  { name: 'open', ru: 'открыто', doc: 'Open by default', docRu: 'Открыто по умолчанию', boolean: true },
  { name: 'reversed', ru: 'обратный-порядок', doc: 'Reversed list', docRu: 'Обратный порядок', boolean: true },
  { name: 'start', ru: 'начало', doc: 'Start number', docRu: 'Начальное число' },
  { name: 'defer', ru: 'отложенно', doc: 'Defer script', docRu: 'Отложенный скрипт', boolean: true },
  { name: 'async', ru: 'асинхронно', doc: 'Async script', docRu: 'Асинхронный скрипт', boolean: true },
]);


// Перечислимые значения атрибутов. `ru` — русское написание (его понимает
// конвертер); технические значения без перевода показываются как есть и
// validны в обоих языках.
export const ATTRIBUTE_VALUES = Object.freeze([
  { name: 'type', values: [
    { value: 'text', ru: 'текст' },
    { value: 'number', ru: 'число' },
    { value: 'email', ru: 'почта' },
    { value: 'password', ru: 'пароль' },
    { value: 'tel', ru: 'телефон' },
    { value: 'url', ru: 'ссылка' },
    { value: 'search', ru: 'поиск' },
    { value: 'date', ru: 'дата' },
    { value: 'time', ru: 'время' },
    { value: 'datetime-local', ru: 'дата-время' },
    { value: 'month', ru: 'месяц' },
    { value: 'week', ru: 'неделя' },
    { value: 'color', ru: 'цвет' },
    { value: 'range', ru: 'диапазон' },
    { value: 'checkbox', ru: 'флажок' },
    { value: 'radio', ru: 'переключатель' },
    { value: 'file', ru: 'файл' },
    { value: 'hidden', ru: 'скрытое' },
    { value: 'submit', ru: 'отправить' },
    { value: 'reset', ru: 'сбросить' },
    { value: 'button', ru: 'кнопка' },
    { value: 'image', ru: 'картинка-кнопка' },
    { value: 'text/css' },
    { value: 'module' },
  ] },
  { name: 'method', values: [
    { value: 'get', ru: 'получить' },
    { value: 'post', ru: 'отправить' },
    { value: 'dialog', ru: 'диалог' },
  ] },
  { name: 'target', values: [
    { value: '_self', ru: 'это-окно' },
    { value: '_blank', ru: 'новое-окно' },
    { value: '_parent', ru: 'родительское-окно' },
    { value: '_top', ru: 'всё-окно' },
  ] },
  { name: 'rel', values: [
    { value: 'stylesheet', ru: 'стили' },
    { value: 'icon', ru: 'значок' },
    { value: 'noopener', ru: 'без-доступа' },
    { value: 'noreferrer', ru: 'без-реферера' },
    { value: 'nofollow', ru: 'не-следовать' },
    { value: 'alternate', ru: 'альтернатива' },
  ] },
  { name: 'enctype', values: [
    { value: 'application/x-www-form-urlencoded', ru: 'обычная' },
    { value: 'multipart/form-data', ru: 'файлы' },
    { value: 'text/plain', ru: 'простой-текст' },
  ] },
  { name: 'autocomplete', values: [
    { value: 'on', ru: 'включено' },
    { value: 'off', ru: 'выключено' },
  ] },
  { name: 'loading', values: [
    { value: 'lazy', ru: 'ленивая' },
    { value: 'eager', ru: 'сразу' },
  ] },
  { name: 'scope', values: [
    { value: 'col', ru: 'колонка' },
    { value: 'row', ru: 'строка' },
    { value: 'colgroup', ru: 'группа-колонок' },
    { value: 'rowgroup', ru: 'группа-строк' },
  ] },
  { name: 'dir', values: [
    { value: 'ltr', ru: 'слева-направо' },
    { value: 'rtl', ru: 'справа-налево' },
    { value: 'auto', ru: 'авто' },
  ] },
  { name: 'wrap', values: [
    { value: 'soft', ru: 'мягкий' },
    { value: 'hard', ru: 'жёсткий' },
  ] },
  { name: 'http-equiv', values: [
    { value: 'content-type', ru: 'тип-содержимого' },
    { value: 'refresh', ru: 'обновление' },
  ] },
  { name: 'charset', values: [
    { value: 'utf-8', ru: 'юникод' },
    { value: 'windows-1251', ru: 'виндовс-1251' },
  ] },
  { name: 'media', values: [
    { value: 'screen', ru: 'экран' },
    { value: 'print', ru: 'печать' },
    { value: 'all', ru: 'все' },
  ] },
]);


// ---- индексы и перевод имён ----------------------------------------------

const ELEMENT_BY_KEY = new Map();
for (const element of HTML_ELEMENTS) {
  ELEMENT_BY_KEY.set(element.tag, element);
  ELEMENT_BY_KEY.set(element.ru, element);
}
const ELEMENT_BY_TAG = new Map(HTML_ELEMENTS.map(element => [element.tag, element]));

/** Элемент словаря по каноническому или русскому имени (регистр не важен). */
export function resolveTag(key) {
  const text = String(key ?? '');
  if (!text) return null;
  return ELEMENT_BY_KEY.get(text) ||
    ELEMENT_BY_KEY.get(text.toLowerCase()) ||
    null;
}

/** Каноническое имя тега; неизвестный ключ остаётся как есть. */
export function canonicalTag(key) {
  const element = resolveTag(key);
  return element ? element.tag : String(key ?? '');
}

export function childrenForTag(tag) {
  const element = ELEMENT_BY_TAG.get(tag);
  return element ? element.children : [];
}

const ATTRIBUTE_BY_KEY = new Map();
const ATTRIBUTE_BY_NAME = new Map();
for (const attribute of HTML_ATTRIBUTES) {
  ATTRIBUTE_BY_KEY.set(attribute.name, attribute);
  ATTRIBUTE_BY_KEY.set(attribute.ru, attribute);
  ATTRIBUTE_BY_NAME.set(attribute.name, attribute);
}

/** Атрибут словаря по каноническому или русскому имени. */
export function resolveAttribute(key) {
  const text = String(key ?? '');
  if (!text) return null;
  return ATTRIBUTE_BY_KEY.get(text) ||
    ATTRIBUTE_BY_KEY.get(text.toLowerCase()) ||
    null;
}

export function isBooleanAttribute(name) {
  const attribute = ATTRIBUTE_BY_NAME.get(name);
  return !!(attribute && attribute.boolean);
}

/** Глобальные + собственные атрибуты тега, без дублей. */
export function attributesForTag(tag) {
  const element = ELEMENT_BY_TAG.get(tag);
  const names = [
    ...(element ? element.attrs : []),
    ...GLOBAL_ATTRS,
  ];
  const seen = new Set();
  const result = [];
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const attribute = ATTRIBUTE_BY_NAME.get(name);
    if (attribute) result.push(attribute);
  }
  return result;
}

// Значение атрибута → каноническое. Русское написание понимается всегда,
// независимо от выбранной директивы (`! как` / `! as`).
const ATTRIBUTE_VALUE_MAP = new Map();
const ATTRIBUTE_VALUES_BY_NAME = new Map();
for (const entry of ATTRIBUTE_VALUES) {
  const values = new Map();
  for (const item of entry.values) {
    values.set(item.value, item.value);
    if (item.ru) values.set(item.ru, item.value);
  }
  ATTRIBUTE_VALUE_MAP.set(entry.name, values);
  ATTRIBUTE_VALUES_BY_NAME.set(entry.name, entry.values);
}

export function translateAttributeValue(attributeName, raw) {
  const map = ATTRIBUTE_VALUE_MAP.get(attributeName);
  if (!map) return raw;
  const key = String(raw ?? '');
  if (map.has(key)) return map.get(key);
  const lower = key.toLowerCase();
  if (map.has(lower)) return map.get(lower);
  return raw;
}

export function valuesForAttribute(name) {
  return ATTRIBUTE_VALUES_BY_NAME.get(name) || null;
}

export const YES_VALUES = new Set(['да', 'yes', 'true']);
export const NO_VALUES = new Set(['нет', 'no', 'false']);

