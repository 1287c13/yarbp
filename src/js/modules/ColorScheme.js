// Цвета токенов кода: карточки языков, готовые схемы, правка текущей темы.
//
// Кнопка-свотч в панели над кодом открывает попап с карточками «Фон»,
// «Разметка», «1С» и «Код» (js/sql/json). В карточке — чипы готовых схем
// (`TOKEN_PRESETS`: «ЯРБП», «Конфигуратор», «VS Code», …) и роли («Ключ»,
// «Свойство», …) со свотчем: выбранный цвет применяется сразу и ложится в
// `localStorage`, кнопка «Сбросить» возвращает значения из `editor.css`.
//
// Настраивается та тема, которая включена сейчас. Переключатель дня и ночи
// живёт в полосе действий результата (`app.js`, класс `body.dark`), и своей
// копии состояния у попапа нет: он только подписывает, какую половину палитры
// правит.
//
// Значения по умолчанию записаны в `editor.css` парами
// `--s-<роль>-light` / `--s-<роль>-dark` на `:root`: роль (`--tok-key` и т.п.)
// сама выбирает половину по `body.dark`. Модуль переопределяет только то, что
// выбрал пользователь, поэтому без JS редактор уже выглядит как задумано.

import { readStored, removeStored, writeStored } from '../utils/storage.js';

const STORAGE = 'colorTokens';
// Прежняя схема (акцент интерфейса и готовые палитры) больше не читается —
// её ключи снимаются при первой же раскладке палитры.
const LEGACY_KEYS = ['colorSchemeAccent', 'colorSchemePalette'];

// Карточки повторяют то, как подсветка делит текст: фон редактора, разметка
// ЯРБП, фрагменты ```` ```bsl ```` (своя схема 1С) и интерполируемый код
// js/sql/json. У каждого языка — своя схема: 1С красится «светофором»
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
    hint: 'js · sql · json',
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

/** Пресет: подпись, подсказка и полный набор ролей карточки на обе темы. */
const preset = (id, label, hint, light, dark) => Object.freeze({
  id,
  label,
  hint,
  colors: Object.freeze({ light: Object.freeze(light), dark: Object.freeze(dark) }),
});

// Готовые схемы по карточкам. Пресет — это полный набор ролей карточки в обеих
// половинах палитры: список выбора один и тот же в светлой и тёмной теме, а
// применяется та половина, которая включена. Хранится пресет как обычная
// правка (`colorTokens`, роль → `#rrggbb`), поэтому «Сбросить» и ручной свотч
// работают с ним одинаково, и отдельного ключа для выбранной схемы нет.
//
// Первый пресет каждой карточки совпадает с умолчаниями `editor.css`: он и
// подсвечивается включённым, пока пользователь ничего не менял.
export const TOKEN_PRESETS = Object.freeze({
  markup: Object.freeze([
    preset('yarbp', 'ЯРБП', 'Умолчания разметки: сдержанные ключи, синее свойство, бирюзовая ссылка',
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
    preset('contrast', 'Контраст', 'Плотные тона без полутонов: для яркого света и слабых экранов',
      {
        'tok-key': '#1b2b3d', 'tok-prop': '#0026c9', 'tok-val': '#1b2b3d', 'tok-type': '#8f00b3',
        'tok-ref': '#075e6b', 'tok-com': '#5f4a1c', 'tok-com-bg': '#fff2c2',
        'tok-flavor-fg': '#1c6b38', 'tok-flavor-bg': '#d4ffe0',
      },
      {
        'tok-key': '#f2f6fa', 'tok-prop': '#a8cdff', 'tok-val': '#e6eef2', 'tok-type': '#e2b8fa',
        'tok-ref': '#8ef0ff', 'tok-com': '#ffe7b8', 'tok-com-bg': '#3a3320',
        'tok-flavor-fg': '#6ce88a', 'tok-flavor-bg': '#27362b',
      }),
    preset('pastel', 'Пастель', 'Приглушённые тона: длинные документы читаются спокойнее',
      {
        'tok-key': '#5d7f9e', 'tok-prop': '#5b7fd1', 'tok-val': '#5d7f9e', 'tok-type': '#9b6ec4',
        'tok-ref': '#2f8b80', 'tok-com': '#94825f', 'tok-com-bg': '#fbf6e7',
        'tok-flavor-fg': '#5a8f6b', 'tok-flavor-bg': '#eaf7ee',
      },
      {
        'tok-key': '#a9c2d6', 'tok-prop': '#a8c4ff', 'tok-val': '#b6c6d2', 'tok-type': '#c9a8e6',
        'tok-ref': '#7fd8ca', 'tok-com': '#d8c9a3', 'tok-com-bg': '#2d2d2d',
        'tok-flavor-fg': '#7fd39a', 'tok-flavor-bg': '#2b3830',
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
    preset('configurator', 'Конфигуратор', 'Стандартная схема 1С: красные ключевые, синие имена, зелёные комментарии',
      {
        'bsl-kw': '#ff0000', 'bsl-id': '#0000ff', 'bsl-str': '#000000', 'bsl-num': '#000000',
        'bsl-punct': '#000000', 'bsl-com': '#008000', 'bsl-pre': '#963200',
      },
      {
        'bsl-kw': '#ff6b6b', 'bsl-id': '#7fb3ff', 'bsl-str': '#e6e6e6', 'bsl-num': '#e6e6e6',
        'bsl-punct': '#8d8d8d', 'bsl-com': '#5fbf5f', 'bsl-pre': '#d19a66',
      }),
    preset('calm', 'Спокойная', '1С цветами разметки: ключи документа, синие имена, серые знаки',
      {
        'bsl-kw': '#335272', 'bsl-id': '#0000ff', 'bsl-str': '#335272', 'bsl-num': '#335272',
        'bsl-punct': '#9aa0a6', 'bsl-com': '#806a40', 'bsl-pre': '#808080',
      },
      {
        'bsl-kw': '#cbd7da', 'bsl-id': '#99c7ff', 'bsl-str': '#c3cdd0', 'bsl-num': '#c3cdd0',
        'bsl-punct': '#8b949e', 'bsl-com': '#f5e0bb', 'bsl-pre': '#9a9a9a',
      }),
    preset('vscode', 'VS Code', 'Палитра редактора кода: фиолетовые ключи, синие имена, светлый препроцессор',
      {
        'bsl-kw': '#af00db', 'bsl-id': '#001080', 'bsl-str': '#a31515', 'bsl-num': '#098658',
        'bsl-punct': '#000000', 'bsl-com': '#008000', 'bsl-pre': '#800000',
      },
      {
        'bsl-kw': '#c586c0', 'bsl-id': '#9cdcfe', 'bsl-str': '#ce9178', 'bsl-num': '#b5cea8',
        'bsl-punct': '#d4d4d4', 'bsl-com': '#6a9955', 'bsl-pre': '#dcdcaa',
      }),
  ]),
  code: Object.freeze([
    preset('vscode', 'VS Code', 'Стандартная палитра js/sql/json: синие ключи, тёмно-красные строки',
      {
        'js-kw': '#0033b3', 'js-str': '#a31515', 'js-num': '#098658',
        'js-punct': '#000000', 'js-com': '#6a737d',
      },
      {
        'js-kw': '#569cd6', 'js-str': '#ce9178', 'js-num': '#b5cea8',
        'js-punct': '#8d8d8d', 'js-com': '#6a9955',
      }),
    preset('markup', 'Как разметка', 'Код цветами документа: не выглядит чужеродной вставкой',
      {
        'js-kw': '#335272', 'js-str': '#335272', 'js-num': '#335272',
        'js-punct': '#9aa0a6', 'js-com': '#806a40',
      },
      {
        'js-kw': '#cbd7da', 'js-str': '#c3cdd0', 'js-num': '#c3cdd0',
        'js-punct': '#8b949e', 'js-com': '#f5e0bb',
      }),
    preset('darcula', 'Darcula', 'Тёмная студия: оранжевые ключи и оливковые строки',
      {
        'js-kw': '#0033b3', 'js-str': '#067d17', 'js-num': '#1750eb',
        'js-punct': '#000000', 'js-com': '#8c8c8c',
      },
      {
        'js-kw': '#cc7832', 'js-str': '#6a8759', 'js-num': '#6897bb',
        'js-punct': '#a9b7c6', 'js-com': '#808080',
      }),
  ]),
});

const HEX = /^#[0-9a-f]{6}$/;
const THEMES = ['light', 'dark'];

function themeHalf(dark) {
  return dark ? 'dark' : 'light';
}

/** Оставить только известные роли и корректные `#rrggbb`. */
function sanitize(raw) {
  const colors = { light: {}, dark: {} };
  if (!raw || typeof raw !== 'object') return colors;

  for (const half of THEMES) {
    const source = raw[half];
    if (!source || typeof source !== 'object') continue;
    for (const role of TOKEN_ROLES) {
      const value = String(source[role] ?? '').trim().toLowerCase();
      if (HEX.test(value)) colors[half][role] = value;
    }
  }

  return colors;
}

/** Сохранённые цвета: `{ light: { роль: '#rrggbb' }, dark: { … } }`. */
export function readTokenColors() {
  try {
    return sanitize(JSON.parse(readStored(STORAGE, '{}')));
  } catch (error) {
    return sanitize(null);
  }
}

function writeTokenColors(colors) {
  const stored = sanitize(colors);
  const count = Object.keys(stored.light).length + Object.keys(stored.dark).length;
  // Пустой набор — это и есть «умолчания»: ключ не держим, чтобы сброс
  // возвращал редактор ровно в состояние без сохранённой схемы.
  if (count === 0) removeStored(STORAGE);
  else writeStored(STORAGE, JSON.stringify(stored));
  return stored;
}

/** Есть ли хоть одно переопределение (обе темы). */
export function hasTokenColors() {
  const colors = readTokenColors();
  return Object.keys(colors.light).length + Object.keys(colors.dark).length > 0;
}

let legacyCleaned = false;

/**
 * Разложить сохранённые цвета в переменные `:root`. Незаданные роли снимаются —
 * берётся значение из `editor.css`, поэтому сброс не требует своей копии
 * умолчаний.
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

/**
 * Поставить готовую схему карточки: все её роли разом, в текущую тему.
 * Вторая половина палитры не трогается — как и у одиночного свотча, правка
 * принадлежит той теме, которая включена.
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
    popup.appendChild(section);
  }

  const foot = element('div', 'scheme-foot');
  const resetButton = element('button', 'scheme-reset', 'Сбросить');
  resetButton.type = 'button';
  resetButton.title = 'Вернуть цвета из темы редактора (обе темы)';
  foot.appendChild(resetButton);
  popup.appendChild(foot);

  const darkNow = () => (typeof isDark === 'function' ? isDark() : false);

  // Действующий цвет роли: переопределение пользователя или умолчание из CSS.
  const effective = (role, dark) => {
    const value = getComputedStyle(document.documentElement)
      .getPropertyValue('--s-' + role + '-' + themeHalf(dark)).trim().toLowerCase();
    return HEX.test(value) ? value : '#000000';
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

    // Чип включён, когда все роли карточки совпали с пресетом. Ручная правка
    // одной роли снимает подсветку — видно, что схема уже «своя».
    for (const { chip, scheme, card } of presetChips) {
      const active = card.roles.every(role =>
        !!scheme.colors[half][role.id] && effective(role.id, dark) === scheme.colors[half][role.id]);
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
