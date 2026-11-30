// Подсказки флейвора «форма» (`! как форма`).
//
// Принцип: подсказываем ровно следующий токен. Никаких `форма#id`,
// `группа:тип`, готовых многострочных конструкций и списка видов поля —
// пользователь пишет тип/id сам. Словарь намеренно маленький.

const YES_NO = [
  { label: 'да',  insert: 'да',  doc: 'Включено' },
  { label: 'нет', insert: 'нет', doc: 'Выключено' },
];

const CODE_PROPS = [
  { label: '.код',     insert: '.код ',     doc: 'Фрагмент ```js: обработчик события' },
  { label: '.событие', insert: '.событие ', doc: 'Событие обработчика' },
];

const CODE_EVENTS = {
  blockDoc: 'Событие обработчика',
  variants: [
    { label: 'клик', insert: 'клик', doc: 'click' },
    { label: 'ввод', insert: 'ввод', doc: 'input' },
    { label: 'изменение', insert: 'изменение', doc: 'change' },
    { label: 'отправка', insert: 'отправка', doc: 'submit' },
    { label: 'загрузка', insert: 'загрузка', doc: 'load' },
  ],
};

const CONTAINER_ITEMS = [
  { label: 'группа', insert: 'группа', doc: 'Группа/карточка формы' },
  { label: 'поле',   insert: 'поле',   doc: 'Поле формы' },
  { label: 'надпись', insert: 'надпись', doc: 'Текст без поля ввода' },
  { label: 'табы',   insert: 'табы',   doc: 'Панели формы' },
  { label: 'кнопка', insert: 'кнопка', doc: 'Кнопка действия' },
];

const FIELD_PROPS = [
  { label: '.лэйбл',        insert: '.лэйбл ',        doc: 'Подпись поля' },
  { label: '.плейсхолдер',  insert: '.плейсхолдер ',  doc: 'Подсказка в пустом поле' },
  { label: '.обязательный', insert: '.обязательный ', doc: 'Обязательное поле' },
  { label: '.постфикс',     insert: '.постфикс ',     doc: 'Единица справа (шт., ₽)' },
  { label: '.значение',     insert: '.значение ',     doc: 'Значение по умолчанию' },
  { label: '.тип-данных',   insert: '.тип-данных ',   doc: 'Тип данных 1С' },
  { label: '.ширина',       insert: '.ширина ',       doc: 'Ширина поля' },
  { label: '..доп-функционал', insert: '..доп-функционал ', doc: 'Флаги: очистить, ряд, итог' },
];

const GROUP_PROPS = [
  { label: '.заголовок',   insert: '.заголовок ',   doc: 'Заголовок группы' },
  { label: '.направление', insert: '.направление ', doc: 'Как раскладывать содержимое' },
  { label: '.колонки',     insert: '.колонки ',     doc: 'Сколько колонок сетки' },
  { label: '.колонка',     insert: '.колонка ',     doc: 'Имя колонки' },
  { label: '.доля',        insert: '.доля ',        doc: 'Доля ширины колонки' },
  { label: '.класс',       insert: '.класс ',       doc: 'Дополнительный CSS-класс' },
  { label: '..доп-функционал', insert: '..доп-функционал ', doc: 'Флаги группы' },
];

const BUTTON_PROPS = [
  { label: '.подпись',      insert: '.подпись ',      doc: 'Текст кнопки' },
  { label: '.отправить',    insert: '.отправить ',    doc: 'Отправка формы' },
  { label: '.навигация',    insert: '.навигация ',    doc: 'Переход к табу' },
  { label: '.источник',     insert: '.источник ',     doc: 'Откуда переносить значения' },
  { label: '.приемник',     insert: '.приемник ',     doc: 'Куда добавить строку' },
  { label: '.проверить',    insert: '.проверить ',    doc: 'Поле для проверки' },
  { label: '.тип-проверки', insert: '.тип-проверки ', doc: 'Вид проверки' },
  { label: '.цель-проверки', insert: '.цель-проверки ', doc: 'Поведение при неуспехе' },
  { label: '.диалог',       insert: '.диалог ',       doc: 'Модальное окно' },
];

export const uiFormSuggestions = {
  root: {
    blockDoc: 'Корень формы',
    variants: [
      { label: 'форма', insert: 'форма\n  ', doc: 'Форма: свойства и содержимое' },
    ],
  },

  nodes: {
    'форма': {
      blockDoc: 'Свойства формы',
      variants: [
        { label: '.заголовок', insert: '.заголовок ', doc: 'Заголовок страницы' },
        { label: '.адрес',     insert: '.адрес ',     doc: 'Куда отправлять данные' },
        { label: '.метод',     insert: '.метод ',     doc: 'HTTP-метод' },
        ...CODE_PROPS,
        ...CONTAINER_ITEMS,
      ],
      values: {
        '.событие': CODE_EVENTS,
        '.метод': {
          blockDoc: 'Метод отправки',
          variants: [
            { label: 'post', insert: 'post', doc: 'Тело запроса (по умолчанию)' },
            { label: 'get',  insert: 'get',  doc: 'Параметры в адресе' },
          ],
        },
      },
    },

    'группа': {
      blockDoc: 'Содержимое группы',
      variants: [...GROUP_PROPS, ...CODE_PROPS, ...CONTAINER_ITEMS],
      values: {
        '.событие': CODE_EVENTS,
        '.колонка': {
          blockDoc: 'Имя колонки',
          variants: [
            { label: 'левая', insert: 'левая', doc: 'Левая колонка' },
            { label: 'правая', insert: 'правая', doc: 'Правая колонка' },
            { label: 'боковая', insert: 'боковая', doc: 'Боковая колонка' },
            { label: 'центральная', insert: 'центральная', doc: 'Центральная колонка' },
          ],
        },
        '.направление': {
          blockDoc: 'Направление вывода',
          variants: [
            { label: 'вертикально', insert: 'вертикально', doc: 'Друг под другом' },
            { label: 'горизонтально', insert: 'горизонтально', doc: 'В ряд' },
          ],
        },
        '..доп-функционал': {
          blockDoc: 'Флаги группы',
          variants: [
            { label: 'очистить', insert: 'очистить', doc: 'Кнопка очистки' },
            { label: 'ряд', insert: 'ряд', doc: 'В один ряд' },
            { label: 'итог', insert: 'итог', doc: 'Строка итогов' },
          ],
        },
      },
    },

    'поле': {
      blockDoc: 'Свойства поля',
      variants: [
        { label: 'опция', insert: 'опция', doc: 'Вариант списка' },
        ...FIELD_PROPS,
        ...CODE_PROPS,
      ],
      values: {
        '.событие': CODE_EVENTS,
        '.обязательный': { blockDoc: 'Обязательное поле', variants: YES_NO },
        '.ширина': {
          blockDoc: 'Ширина поля',
          variants: [{ label: 'полностью', insert: 'полностью', doc: 'На всю ширину' }],
        },
        '..доп-функционал': {
          blockDoc: 'Флаги поля',
          variants: [
            { label: 'очистить', insert: 'очистить', doc: 'Кнопка очистки' },
            { label: 'ряд', insert: 'ряд', doc: 'В общий ряд' },
            { label: 'итог', insert: 'итог', doc: 'Строка итогов' },
            { label: 'полностью', insert: 'полностью', doc: 'На всю ширину' },
          ],
        },
      },
    },

    'опция': {
      blockDoc: 'Свойства варианта',
      variants: [
        { label: '.представление', insert: '.представление ', doc: 'Подпись варианта' },
        { label: '.значение',      insert: '.значение ',      doc: 'Значение варианта' },
      ],
    },

    'надпись': {
      blockDoc: 'Текст без поля ввода',
      variants: [
        { label: '.текст', insert: '.текст ', doc: 'Текст надписи' },
        ...CODE_PROPS,
      ],
      values: { '.событие': CODE_EVENTS },
    },

    'кнопка': {
      blockDoc: 'Действия кнопки',
      variants: [...BUTTON_PROPS, ...CODE_PROPS],
      values: {
        '.событие': CODE_EVENTS,
        '.отправить': { blockDoc: 'Отправка формы', variants: YES_NO },
        '.тип-проверки': {
          blockDoc: 'Вид проверки',
          variants: [{ label: 'пусто', insert: 'пусто', doc: 'Поле пустое' }],
        },
        '.цель-проверки': {
          blockDoc: 'Поведение при неуспехе',
          variants: [{ label: 'запретить', insert: 'запретить', doc: 'Не выполнять действие' }],
        },
      },
    },

    'табы': {
      blockDoc: 'Панели формы',
      variants: [
        { label: '.ид', insert: '.ид ', doc: 'Общий id контейнера табов' },
        { label: 'таб', insert: 'таб', doc: 'Таб' },
        ...CODE_PROPS,
      ],
      values: { '.событие': CODE_EVENTS },
    },

    'таб': {
      blockDoc: 'Содержимое таба',
      variants: [
        { label: '.заголовок', insert: '.заголовок ', doc: 'Подпись таба' },
        ...CODE_PROPS,
        ...CONTAINER_ITEMS,
      ],
      values: { '.событие': CODE_EVENTS },
    },
  },
};
