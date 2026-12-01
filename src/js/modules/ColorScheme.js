// Цвета токенов кода: карточки языков, правка текущей темы.
//
// Кнопка-свотч в панели над кодом открывает попап с карточками «Фон»,
// «Разметка», «1С» и «Код» (js/sql/json). В карточке — роли («Ключ»,
// «Свойство», …) со свотчем: выбранный цвет применяется сразу и ложится в
// `localStorage`, кнопка «Сбросить» возвращает значения из `editor.css`.
//
// Настраивается та тема, которая включена сейчас. Переключатель дня и ночи
// живёт в верхней панели (`app.js`, класс `body.dark`), и своей копии состояния
// у попапа нет: он только подписывает, какую половину палитры правит.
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
// js/sql/json. У кода своя карточка, но по умолчанию его цвета — цвета
// разметки (ключевые слова — ключ, строки и числа — значение, комментарии —
// комментарий): вставка другого языка не должна выглядеть чужеродной.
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
  // Тема — не переключатель: день и ночь живут в верхней панели, здесь только
  // подпись, какую половину палитры правит попап.
  const themeChip = element('span', 'scheme-theme');
  head.appendChild(themeChip);
  popup.appendChild(head);

  root.append(button, popup);
  container.appendChild(root);

  const inputs = new Map();

  for (const card of TOKEN_CARDS) {
    const section = element('section', 'scheme-card');
    section.dataset.card = card.id;

    const cardHead = element('div', 'scheme-card-head');
    cardHead.appendChild(element('span', 'scheme-card-title', card.label));
    if (card.hint) cardHead.appendChild(element('span', 'scheme-card-hint', card.hint));
    section.appendChild(cardHead);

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
