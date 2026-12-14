// Цвета токенов кода: карточки языков, готовые схемы, правка текущей темы.
//
// Кнопка-свотч в панели над кодом открывает попап с карточками «Фон»,
// «Разметка», «1С» и «Код» (js/sql/json/css). В карточке — чипы готовых схем
// (`TOKEN_PRESETS`: «ЯРБП», «Сепия», «Сталь»; «Конфигуратор» и «Спокойная»;
// «VS Code») и роли («Ключ», «Свойство», …) со свотчем: выбранный цвет
// применяется сразу и ложится в `localStorage`, кнопка «Сбросить» возвращает
// значения из `editor.css`.
//
// Готовых схем намеренно мало: каждая отличается от классических («ЯРБП» для
// разметки, «Конфигуратор» для 1С, VS Code для js/sql/json) и друг от друга
// обеими половинами палитры. Копии умолчаний под другими именами («Контраст»,
// «Пастель», бледнее и темнее того же рисунка) и «1С в цветах VS Code» убраны:
// выбор из шести похожих схем — не выбор.
//
// Настраивается та тема, которая включена сейчас. Переключатель дня и ночи
// живёт в полосе действий результата (`app.js`, класс `body.dark`), и своей
// копии состояния у попапа нет: он только подписывает, какую половину палитры
// правит.
//
// Кроме цветов карточка 1С правит насыщенность шрифта: ключевые слова и
// идентификаторы (`WEIGHT_ROLES`). Это тоже роль схемы — «Конфигуратор» рисует
// красные ключевые слова обычным весом, «Спокойная» — жирным; ручной
// переключатель в карточке снимает подсветку пресета так же, как правка цвета.
// Вес не делится на светлую и тёмную половины: он один на обе темы.
//
// Значения по умолчанию записаны в `editor.css` парами
// `--s-<роль>-light` / `--s-<роль>-dark` на `:root` (и `--s-bsl-kw-weight` /
// `--s-bsl-id-weight`): роль (`--tok-key` и т.п.) сама выбирает половину по
// `body.dark`. Модуль переопределяет только то, что выбрал пользователь,
// поэтому без JS редактор уже выглядит как задумано.

import { readStored, removeStored, writeStored } from '../utils/storage.js';

const STORAGE = 'colorTokens';
// Прежняя схема (акцент интерфейса и готовые палитры) больше не читается —
// её ключи снимаются при первой же раскладке палитры.
const LEGACY_KEYS = ['colorSchemeAccent', 'colorSchemePalette'];

// Карточки повторяют то, как подсветка делит текст: фон редактора, разметка
// ЯРБП, фрагменты ```` ```bsl ```` (своя схема 1С) и интерполируемый код
// js/sql/json/css. У каждого языка — своя схема: 1С красится «светофором»
// конфигуратора, код — палитрой VS-редактора, разметка — своей палитрой IDLE.
// `preview` — роли, по которым чип готовой схемы рисует точки-подсказки.
export const TOKEN_CARDS = Object.freeze([
  {
    id: 'editor',
    label: 'Фон',
    hint: 'редактор',
    roles: [
      { id: 'bg', label: 'Фон редактора' },
    ],
  },
  {
    id: 'markup',
    label: 'Разметка',
    hint: 'ЯРБП',
    preview: ['tok-key', 'tok-prop', 'tok-ref'],
    roles: [
      { id: 'tok-key', label: 'Ключ и объект' },
      { id: 'tok-prop', label: 'Свойство' },
      { id: 'tok-val', label: 'Значение' },
      { id: 'tok-type', label: 'Тип' },
      { id: 'tok-ref', label: 'Ссылка и #id' },
      { id: 'tok-com', label: 'Комментарий' },
      { id: 'tok-com-bg', label: 'Фон комментария' },
      { id: 'tok-flavor-fg', label: 'Флейвор' },
      { id: 'tok-flavor-bg', label: 'Фон флейвора' },
    ],
  },
  {
    id: 'bsl',
    label: '1С',
    hint: 'bsl',
    preview: ['bsl-kw', 'bsl-id', 'bsl-com'],
    roles: [
      { id: 'bsl-kw', label: 'Ключевые слова' },
      { id: 'bsl-id', label: 'Идентификаторы' },
      { id: 'bsl-str', label: 'Строки' },
      { id: 'bsl-num', label: 'Числа и даты' },
      { id: 'bsl-punct', label: 'Скобки и ;' },
      { id: 'bsl-com', label: 'Комментарии' },
      { id: 'bsl-pre', label: 'Препроцессор' },
    ],
  },
  {
    id: 'code',
    label: 'Код',
    hint: 'js · sql · json · css',
    preview: ['js-kw', 'js-str', 'js-com'],
    roles: [
      { id: 'js-kw', label: 'Ключевые слова' },
      { id: 'js-str', label: 'Строки' },
      { id: 'js-num', label: 'Числа' },
      { id: 'js-punct', label: 'Скобки и ;' },
      { id: 'js-com', label: 'Комментарии' },
    ],
  },
]);

export const TOKEN_ROLES = Object.freeze(TOKEN_CARDS.flatMap(card => card.roles.map(role => role.id)));

/** Пресет: подпись, подсказка, полный набор ролей на обе темы и (для 1С) вес шрифта. */
const preset = (id, label, hint, light, dark, weights = null) => Object.freeze({
  id,
  label,
  hint,
  colors: Object.freeze({ light: Object.freeze(light), dark: Object.freeze(dark) }),
  weights: weights ? Object.freeze(weights) : null,
});

// Готовые схемы по карточкам. Пресет — это полный набор ролей карточки в обеих
// половинах палитры: список выбора один и тот же в светлой и тёмной теме, а
// применяется та половина, которая включена. Хранится пресет как обычная
// правка (`colorTokens`, роль → `#rrggbb`), поэтому «Сбросить» и ручной свотч
// работают с ним одинаково, и отдельного ключа для выбранной схемы нет.
//
// Первый пресет каждой карточки совпадает с умолчаниями `editor.css`: он и
// подсвечивается включённым, пока пользователь ничего не менял.
//
// Список короткий и без близнецов: «Контраст»/«Пастель» были тем же рисунком
// ЯРБП, только плотнее и бледнее, а «1С в цветах VS Code» — чужой схемой,
// которую уже представляет карточка «Код». Остались классика ЯРБП (умолчания),
// тёплая «Сепия», северная «Сталь», классический «Конфигуратор» (умолчания 1С),
// «Спокойная» 1С и классическая схема редактора для js/sql/json.
export const TOKEN_PRESETS = Object.freeze({
  markup: Object.freeze([
    preset('yarbp', 'ЯРБП', 'Классика разметки: сдержанные ключи, синее свойство, бирюзовая ссылка',
      {
        'tok-key': '#335272', 'tok-prop': '#0000ff', 'tok-val': '#335272', 'tok-type': '#b800d5',
        'tok-ref': '#0b7285', 'tok-com': '#806a40', 'tok-com-bg': '#fff8dd',
        'tok-flavor-fg': '#408055', 'tok-flavor-bg': '#ddffe9',
      },
      {
        'tok-key': '#cbd7da', 'tok-prop': '#99c7ff', 'tok-val': '#c3cdd0', 'tok-type': '#b997de',
        'tok-ref': '#8ec3ab', 'tok-com': '#f5e0bb', 'tok-com-bg': '#2d2d2d',
        'tok-flavor-fg': '#39bd5f', 'tok-flavor-bg': '#2e3826',
      }),
    // Тёплая и холодная альтернативы умолчаниям: обе сдержанные, но с разным
    // характером. «Сепия» уводит всю разметку в бумажные тона (кофейные ключи,
    // ржавое свойство), «Сталь» — в северный графит (стальное свойство,
    // терракотовая ссылка). У обеих контраст каждой роли к своему полотну не
    // ниже 4.6:1 — проверено, иначе на слабых экранах схемы нечитаемы.
    preset('sepia', 'Сепия', 'Тёплая бумага: кофейные ключи, ржавое свойство, хвойная ссылка',
      {
        'tok-key': '#4a3a2c', 'tok-prop': '#9c4a1e', 'tok-val': '#5b4a3a', 'tok-type': '#7a4a86',
        'tok-ref': '#2f6b62', 'tok-com': '#855f2f', 'tok-com-bg': '#faf2df',
        'tok-flavor-fg': '#4a7a44', 'tok-flavor-bg': '#eaf3e2',
      },
      {
        'tok-key': '#dccfbe', 'tok-prop': '#dd9f6a', 'tok-val': '#c3b5a5', 'tok-type': '#c9a2d2',
        'tok-ref': '#9cc7a8', 'tok-com': '#ecd8b0', 'tok-com-bg': '#332f28',
        'tok-flavor-fg': '#79c283', 'tok-flavor-bg': '#2b352a',
      }),
    preset('steel', 'Сталь', 'Северный Nord: графит и сталь, тёплые акценты ссылки и типа',
      {
        'tok-key': '#3b4252', 'tok-prop': '#4b6f99', 'tok-val': '#4c566a', 'tok-type': '#8a5b85',
        'tok-ref': '#a8434c', 'tok-com': '#666f7c', 'tok-com-bg': '#f2f4f8',
        'tok-flavor-fg': '#5c7a3f', 'tok-flavor-bg': '#eef2e6',
      },
      {
        'tok-key': '#d8dee9', 'tok-prop': '#8fb0d4', 'tok-val': '#b9c2d0', 'tok-type': '#c8a2c0',
        'tok-ref': '#e09a72', 'tok-com': '#9ca8b7', 'tok-com-bg': '#333a44',
        'tok-flavor-fg': '#a3be8c', 'tok-flavor-bg': '#333b2f',
      }),
  ]),
  bsl: Object.freeze([
    // Классика 1С: красные ключевые слова обычной насыщенности — так их рисует
    // сам конфигуратор; жирные красные в строке кода выглядят громче, чем
    // задумано схемой. «Спокойная» ниже оставляет ключи жирными: они там того
    // же цвета, что и ключи документа, и вес — единственное, что их выделяет.
    preset('configurator', 'Конфигуратор', 'Классика 1С: красные ключевые без жирности, синие имена, зелёные комментарии',
      {
        'bsl-kw': '#ff0000', 'bsl-id': '#0000ff', 'bsl-str': '#000000', 'bsl-num': '#000000',
        'bsl-punct': '#000000', 'bsl-com': '#008000', 'bsl-pre': '#963200',
      },
      {
        'bsl-kw': '#ff6b6b', 'bsl-id': '#7fb3ff', 'bsl-str': '#e6e6e6', 'bsl-num': '#e6e6e6',
        'bsl-punct': '#8d8d8d', 'bsl-com': '#5fbf5f', 'bsl-pre': '#d19a66',
      },
      { 'bsl-kw': 'normal', 'bsl-id': 'normal' }),
    preset('calm', 'Спокойная', '1С цветами разметки: жирные ключи документа, синие имена, серые знаки',
      {
        'bsl-kw': '#335272', 'bsl-id': '#0000ff', 'bsl-str': '#335272', 'bsl-num': '#335272',
        'bsl-punct': '#9aa0a6', 'bsl-com': '#806a40', 'bsl-pre': '#808080',
      },
      {
        'bsl-kw': '#cbd7da', 'bsl-id': '#99c7ff', 'bsl-str': '#c3cdd0', 'bsl-num': '#c3cdd0',
        'bsl-punct': '#8b949e', 'bsl-com': '#f5e0bb', 'bsl-pre': '#9a9a9a',
      },
      { 'bsl-kw': 'bold', 'bsl-id': 'normal' }),
  ]),
  code: Object.freeze([
    preset('vscode', 'VS Code', 'Классика редактора для js/sql/json/css: синие ключи, тёмно-красные строки',
      {
        'js-kw': '#0033b3', 'js-str': '#a31515', 'js-num': '#098658',
        'js-punct': '#000000', 'js-com': '#6a737d',
      },
      {
        'js-kw': '#569cd6', 'js-str': '#ce9178', 'js-num': '#b5cea8',
        'js-punct': '#8d8d8d', 'js-com': '#6a9955',
      }),
  ]),
});

const HEX = /^#[0-9a-f]{6}$/;
const THEMES = ['light', 'dark'];

// Насыщенность шрифта — вторая половина схемы 1С. Роли те же, что у цвета
// ключевых слов и идентификаторов, но значение — `normal` или `bold`, и оно
// одно на обе темы: жирность не «светлая» и не «тёмная».
export const WEIGHT_ROLES = Object.freeze(['bsl-kw', 'bsl-id']);
const WEIGHTS = ['normal', 'bold'];

// Подписи переключателей в карточке 1С. Ручная правка веса снимает подсветку
// пресета так же, как правка цвета: схема перестаёт быть той, что в чипе.
const WEIGHT_OPTIONS = Object.freeze([
  { id: 'bsl-kw', label: 'Жирные ключевые слова', hint: 'Красные ключи «Конфигуратора» — обычные, у «Спокойной» — жирные' },
  { id: 'bsl-id', label: 'Жирные идентификаторы', hint: 'Имена процедур, переменных и свойств' },
]);

function themeHalf(dark) {
  return dark ? 'dark' : 'light';
}

/**
 * Оставить только известные роли, корректные `#rrggbb` и допустимый вес.
 * Формат: `{ light: { роль: '#rrggbb' }, dark: { … }, weights: { роль: 'bold' } }`.
 */
function sanitize(raw) {
  const colors = { light: {}, dark: {}, weights: {} };
  if (!raw || typeof raw !== 'object') return colors;

  for (const half of THEMES) {
    const source = raw[half];
    if (!source || typeof source !== 'object') continue;
    for (const role of TOKEN_ROLES) {
      const value = String(source[role] ?? '').trim().toLowerCase();
      if (HEX.test(value)) colors[half][role] = value;
    }
  }

  const weights = raw.weights;
  if (weights && typeof weights === 'object') {
    for (const role of WEIGHT_ROLES) {
      const value = String(weights[role] ?? '').trim().toLowerCase();
      if (WEIGHTS.includes(value)) colors.weights[role] = value;
    }
  }

  return colors;
}

/** Сохранённые цвета и вес: `{ light: {…}, dark: {…}, weights: {…} }`. */
export function readTokenColors() {
  try {
    return sanitize(JSON.parse(readStored(STORAGE, '{}')));
  } catch (error) {
    return sanitize(null);
  }
}

function countOverrides(stored) {
  return Object.keys(stored.light).length + Object.keys(stored.dark).length +
    Object.keys(stored.weights).length;
}

function writeTokenColors(colors) {
  const stored = sanitize(colors);
  // Пустой набор — это и есть «умолчания»: ключ не держим, чтобы сброс
  // возвращал редактор ровно в состояние без сохранённой схемы.
  if (countOverrides(stored) === 0) removeStored(STORAGE);
  else writeStored(STORAGE, JSON.stringify(stored));
  return stored;
}

/** Есть ли хоть одно переопределение (цвета обеих тем или вес 1С). */
export function hasTokenColors() {
  return countOverrides(readTokenColors()) > 0;
}

let legacyCleaned = false;

/**
 * Разложить сохранённые цвета и вес в переменные `:root`. Незаданные роли
 * снимаются — берётся значение из `editor.css`, поэтому сброс не требует своей
 * копии умолчаний.
 */
export function applyColorScheme(root = document.documentElement) {
  if (!legacyCleaned) {
    legacyCleaned = true;
    for (const key of LEGACY_KEYS) removeStored(key);
  }

  const colors = readTokenColors();

  for (const role of TOKEN_ROLES) {
    for (const half of THEMES) {
      const name = '--s-' + role + '-' + half;
      const value = colors[half][role];
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    }
  }

  for (const role of WEIGHT_ROLES) {
    const name = '--s-' + role + '-weight';
    const value = colors.weights[role];
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }

  root.dataset.colorTokens = hasTokenColors() ? 'custom' : 'default';
  return colors;
}

/** Применить и запомнить один цвет. Пустое значение снимает переопределение. */
export function setTokenColor(role, value, { dark = false, root = document.documentElement } = {}) {
  if (!TOKEN_ROLES.includes(role)) return null;

  const colors = readTokenColors();
  const half = themeHalf(dark);
  const hex = String(value ?? '').trim().toLowerCase();

  if (HEX.test(hex)) colors[half][role] = hex;
  else delete colors[half][role];

  writeTokenColors(colors);
  applyColorScheme(root);
  return colors[half][role] || null;
}

/** Применить и запомнить насыщенность шрифта роли 1С. `null` снимает правку. */
export function setTokenWeight(role, value, { root = document.documentElement } = {}) {
  if (!WEIGHT_ROLES.includes(role)) return null;

  const colors = readTokenColors();
  const weight = String(value ?? '').trim().toLowerCase();

  if (WEIGHTS.includes(weight)) colors.weights[role] = weight;
  else delete colors.weights[role];

  writeTokenColors(colors);
  applyColorScheme(root);
  return colors.weights[role] || null;
}

/**
 * Поставить готовую схему карточки: все её роли разом, в текущую тему.
 * Вторая половина палитры не трогается — как и у одиночного свотча, правка
 * принадлежит той теме, которая включена. Вес шрифта, если он у схемы задан,
 * ставится вместе с цветами и принадлежит обеим темам.
 */
export function applyTokenPreset(cardId, presetId, { dark = false, root = document.documentElement } = {}) {
  const card = TOKEN_CARDS.find(item => item.id === cardId);
  const scheme = (TOKEN_PRESETS[cardId] || []).find(item => item.id === presetId);
  if (!card || !scheme) return null;

  const colors = readTokenColors();
  const half = themeHalf(dark);
  const source = scheme.colors[half];

  for (const role of card.roles) {
    const value = String(source[role.id] ?? '').trim().toLowerCase();
    if (HEX.test(value)) colors[half][role.id] = value;
  }

  for (const role of WEIGHT_ROLES) {
    if (!card.roles.some(item => item.id === role)) continue;
    const value = String((scheme.weights || {})[role] ?? '').trim().toLowerCase();
    if (WEIGHTS.includes(value)) colors.weights[role] = value;
  }

  writeTokenColors(colors);
  applyColorScheme(root);
  return colors[half];
}

/** Сброс: снять переопределения обеих тем. */
export function resetTokenColors({ root = document.documentElement } = {}) {
  removeStored(STORAGE);
  return applyColorScheme(root);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * Кнопка-свотч в панели над кодом и попап с карточками языков.
 * `isDark()` приходит из `app.js`: тема живёт там (класс `body.dark`, иконки
 * дня/ночи и своё сохранение), попап только читает её, чтобы править нужную
 * половину палитры.
 */
export function mountColorScheme(container, { isDark } = {}) {
  if (!container) return null;

  const root = element('div', 'scheme');
  const button = element('button', 'scheme-btn');
  button.type = 'button';
  button.id = 'scheme-btn';
  button.title = 'Цвета токенов';
  button.setAttribute('aria-label', 'Цвета токенов');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.appendChild(element('span', 'scheme-swatch'));

  const popup = element('div', 'scheme-popup');
  popup.id = 'scheme-popup';
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', 'Цвета токенов');
  popup.hidden = true;

  const head = element('div', 'scheme-head');
  head.appendChild(element('span', 'scheme-title', 'Цвета токенов'));
  // Тема — не переключатель: день и ночь переключаются кнопкой в полосе
  // действий результата, здесь только подпись, какую половину палитры правит
  // попап.
  const themeChip = element('span', 'scheme-theme');
  head.appendChild(themeChip);
  popup.appendChild(head);

  root.append(button, popup);
  container.appendChild(root);

  const inputs = new Map();
  const weightInputs = new Map();
  const presetChips = [];

  for (const card of TOKEN_CARDS) {
    const section = element('section', 'scheme-card');
    section.dataset.card = card.id;

    const cardHead = element('div', 'scheme-card-head');
    cardHead.appendChild(element('span', 'scheme-card-title', card.label));
    if (card.hint) cardHead.appendChild(element('span', 'scheme-card-hint', card.hint));
    section.appendChild(cardHead);

    // Готовые схемы: чип ставит все роли карточки текущей темы. Список один на
    // обе темы — пресет знает обе половины, видно и применяется та, что включена.
    const presets = TOKEN_PRESETS[card.id] || [];
    if (presets.length) {
      const strip = element('div', 'scheme-presets');
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', card.label + ': готовые схемы');
      for (const scheme of presets) {
        const chip = element('button', 'scheme-preset');
        chip.type = 'button';
        chip.dataset.card = card.id;
        chip.dataset.preset = scheme.id;

        const dots = element('span', 'scheme-preset-dots');
        for (const role of card.preview || []) {
          const dot = element('span', 'scheme-preset-dot');
          // Свой атрибут, а не `data-role`: так точки не путаются со свотчами
          // ролей, которые ищут по `data-role`.
          dot.dataset.dotRole = role;
          dots.appendChild(dot);
        }

        chip.append(dots, element('span', 'scheme-preset-label', scheme.label));
        strip.appendChild(chip);
        presetChips.push({ chip, scheme, card });
      }
      section.appendChild(strip);
    }

    const rows = element('div', 'scheme-card-rows');
    for (const role of card.roles) {
      const row = element('label', 'scheme-color');
      const input = document.createElement('input');
      input.type = 'color';
      input.className = 'scheme-color-input';
      input.dataset.role = role.id;
      input.setAttribute('aria-label', card.label + ': ' + role.label);
      row.append(input, element('span', 'scheme-color-label', role.label));
      rows.appendChild(row);
      inputs.set(role.id, input);
    }

    section.appendChild(rows);

    // Вес шрифта — только у 1С: у разметки ключи всегда жирные, у js/sql/json
    // вес не роль схемы. Переключатель живёт под свотчами и правит обе темы
    // сразу: жирность не «светлая» и не «тёмная».
    if (card.id === 'bsl') {
      const weights = element('div', 'scheme-weights');
      weights.setAttribute('role', 'group');
      weights.setAttribute('aria-label', 'Насыщенность шрифта 1С');
      for (const option of WEIGHT_OPTIONS) {
        const row = element('label', 'scheme-weight');
        row.title = option.hint;
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.className = 'scheme-weight-input';
        input.dataset.weight = option.id;
        input.setAttribute('aria-label', '1С: ' + option.label);
        row.append(input, element('span', 'scheme-weight-label', option.label));
        weights.appendChild(row);
        weightInputs.set(option.id, input);
      }
      section.appendChild(weights);
    }

    popup.appendChild(section);
  }

  const foot = element('div', 'scheme-foot');
  const resetButton = element('button', 'scheme-reset', 'Сбросить');
  resetButton.type = 'button';
  resetButton.title = 'Вернуть цвета и насыщенность шрифта из темы редактора (обе темы)';
  foot.appendChild(resetButton);
  popup.appendChild(foot);

  const darkNow = () => (typeof isDark === 'function' ? isDark() : false);

  // Действующий цвет роли: переопределение пользователя или умолчание из CSS.
  const effective = (role, dark) => {
    const value = getComputedStyle(document.documentElement)
      .getPropertyValue('--s-' + role + '-' + themeHalf(dark)).trim().toLowerCase();
    return HEX.test(value) ? value : '#000000';
  };

  // Действующая насыщенность роли 1С: своё значение или умолчание из CSS.
  const effectiveWeight = (role) => {
    const value = getComputedStyle(document.documentElement)
      .getPropertyValue('--s-' + role + '-weight').trim().toLowerCase();
    return value === 'bold' ? 'bold' : 'normal';
  };

  const refresh = () => {
    const dark = darkNow();
    const half = themeHalf(dark);
    const colors = readTokenColors();

    themeChip.textContent = dark ? 'тёмная тема' : 'светлая тема';
    themeChip.title = 'Правки применяются к текущей теме';
    button.style.setProperty('--scheme-swatch', effective('tok-key', dark));

    for (const [role, input] of inputs) {
      const value = effective(role, dark);
      input.value = value;
      input.title = role in colors[half] ? value + ' — своё значение' : value;
      const row = input.closest('.scheme-color');
      if (row) row.classList.toggle('is-custom', role in colors[half]);
    }

    // Флажки веса: отмечено — роль жирная. Своё значение (не из пресета)
    // помечается так же, как своя правка цвета.
    for (const [role, input] of weightInputs) {
      const bold = effectiveWeight(role) === 'bold';
      input.checked = bold;
      input.title = (bold ? 'жирный' : 'обычный') +
        (role in colors.weights ? ' — своё значение' : '');
      const row = input.closest('.scheme-weight');
      if (row) row.classList.toggle('is-custom', role in colors.weights);
    }

    // Чип включён, когда все роли карточки совпали с пресетом — и цветом, и
    // весом. Ручная правка одной роли снимает подсветку: схема уже «своя».
    for (const { chip, scheme, card } of presetChips) {
      const colorsMatch = card.roles.every(role =>
        !!scheme.colors[half][role.id] && effective(role.id, dark) === scheme.colors[half][role.id]);
      const weightsMatch = !scheme.weights || Object.keys(scheme.weights).every(role =>
        card.roles.some(item => item.id === role) &&
          effectiveWeight(role) === scheme.weights[role]);
      const active = colorsMatch && weightsMatch;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      chip.title = scheme.hint + (active ? ' — включена' : '');
      for (const dot of chip.querySelectorAll('.scheme-preset-dot')) {
        dot.style.background = scheme.colors[half][dot.dataset.dotRole] || 'transparent';
      }
    }

    resetButton.disabled = !hasTokenColors();
  };

  const close = () => {
    popup.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };

  /**
   * Поставить попап под кнопкой. `fixed` — потому что панель кода обрезает
   * наезжающие элементы, а попап шире узкой панели. От правого края кнопки он
   * растёт влево (как рос бы `right: 0`), но в окно обязан влезть.
   */
  const place = () => {
    const rect = button.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const width = popup.offsetWidth;

    const top = Math.round(rect.bottom + gap);
    const left = Math.round(Math.max(margin,
      Math.min(rect.right - width, window.innerWidth - width - margin)));

    popup.style.top = top + 'px';
    popup.style.left = left + 'px';
    // Высота ограничена не только окном, но и местом под кнопкой: иначе попап
    // уходил бы под нижний край и прокручивался бы целиком.
    popup.style.maxHeight = Math.max(160, window.innerHeight - top - margin) + 'px';
  };

  const open = () => {
    refresh();
    popup.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    place();
  };

  button.addEventListener('click', () => {
    if (popup.hidden) open();
    else close();
  });

  // Готовая схема: один клик ставит все роли карточки (см. `applyTokenPreset`).
  popup.addEventListener('click', (event) => {
    const chip = event.target.closest('.scheme-preset');
    if (!chip) return;
    applyTokenPreset(chip.dataset.card, chip.dataset.preset, { dark: darkNow() });
    refresh();
  });

  // Живая правка: пока пользователь ведёт ползунок в системном выборе цвета,
  // переменная меняется сразу, а в память цвет пишется по `change` — иначе
  // перетаскивание сделало бы сотни записей в localStorage.
  popup.addEventListener('input', (event) => {
    const input = event.target.closest('.scheme-color-input');
    if (!input) return;
    document.documentElement.style.setProperty(
      '--s-' + input.dataset.role + '-' + themeHalf(darkNow()), input.value);
  });

  popup.addEventListener('change', (event) => {
    const input = event.target.closest('.scheme-color-input');
    if (!input) return;
    setTokenColor(input.dataset.role, input.value, { dark: darkNow() });
    refresh();
  });

  // Насыщенность шрифта 1С: флажок сразу пишется в память и перекрашивает
  // подсветку. Вес общий для обеих тем, поэтому `dark` здесь не нужен.
  popup.addEventListener('change', (event) => {
    const input = event.target.closest('.scheme-weight-input');
    if (!input) return;
    setTokenWeight(input.dataset.weight, input.checked ? 'bold' : 'normal');
    refresh();
  });

  resetButton.addEventListener('click', () => {
    resetTokenColors();
    refresh();
  });

  popup.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      button.focus();
    }
  });

  document.addEventListener('click', (event) => {
    if (popup.hidden || root.contains(event.target)) return;
    close();
  });

  // Раскладка привязана к кнопке: при изменении окна или панели попап
  // пересчитывается, а не остаётся висеть над старым местом.
  window.addEventListener('resize', () => {
    if (!popup.hidden) place();
  });

  refresh();
  return { button, popup, refresh, place, open, close };
}
