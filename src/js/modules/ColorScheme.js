// Цветовая схема редактора: акцент интерфейса и палитра кода.
//
// Значения живут в CSS-переменных `--s-<имя>-light` / `--s-<имя>-dark` на
// `:root`: тема (`body.dark`) сама выбирает нужную половину, поэтому одна схема
// работает и в светлой, и в тёмной теме. Значения по умолчанию записаны в
// `editor.css` — без JS редактор уже выглядит как «IDLE Classic», а модуль
// только переопределяет то, что выбрал пользователь.
//
// Палитра описывает только роли (ключ, свойство, тип, ссылка, флейвор, код 1С и
// JS), а не конкретные селекторы: подсветка ставит классы, CSS — цвета.

import { readStored, writeStored } from '../utils/storage.js';

const STORAGE_ACCENT = 'colorSchemeAccent';
const STORAGE_PALETTE = 'colorSchemePalette';

// Всё, чем управляет схема. Не заданное схемой снимается — берётся из CSS.
const MANAGED = [
  'accent', 'tok-key', 'tok-prop', 'tok-val', 'tok-type', 'tok-ref',
  'tok-flavor-fg', 'tok-flavor-bg',
  'bsl-kw', 'bsl-id', 'bsl-com', 'bsl-pre',
  'js-kw', 'js-str',
];

export const ACCENTS = [
  {
    id: 'orange', label: 'Оранжевый', hint: 'Акцент Python IDLE Classic',
    light: '#e8590c', dark: '#ffb066',
  },
  {
    id: 'blue', label: 'Синий', hint: 'Спокойный инженерный акцент',
    light: '#0b6bcb', dark: '#7cc4ff',
  },
  {
    id: 'green', label: 'Зелёный', hint: 'Как цвет флейвора в подсветке',
    light: '#1e7d3c', dark: '#7fd6a0',
  },
  {
    id: 'berry', label: 'Ягодный', hint: 'Заметный акцент для тёмной темы',
    light: '#a3195b', dark: '#ff8fb3',
  },
];

export const PALETTES = [
  {
    id: 'idle', label: 'IDLE Classic',
    hint: 'Синие ключи, оранжевые ссылки, зелёный флейвор',
    vars: {},
  },
  {
    id: 'oneC', label: 'Классика 1С',
    hint: 'Ключи красные, идентификаторы синие, комментарии зелёные',
    vars: {
      'tok-key': { light: '#003a7d', dark: '#a8c7fa' },
      'tok-prop': { light: '#0000ff', dark: '#7fb3ff' },
      'tok-val': { light: '#003a7d', dark: '#a8c7fa' },
      'tok-type': { light: '#9a1098', dark: '#d0a6f0' },
      'tok-flavor-fg': { light: '#0b5c33', dark: '#57d38c' },
      'bsl-kw': { light: '#ff0000', dark: '#ff6b6b' },
      'bsl-id': { light: '#0000ff', dark: '#7fb3ff' },
      'bsl-com': { light: '#008000', dark: '#5fbf5f' },
      'bsl-pre': { light: '#963200', dark: '#d19a66' },
      'js-kw': { light: '#0000ff', dark: '#7fb3ff' },
      'js-str': { light: '#a31515', dark: '#ce9178' },
    },
  },
  {
    id: 'contrast', label: 'Контраст',
    hint: 'Плотный текст и яркие типы — для проектора и слабого зрения',
    vars: {
      'tok-key': { light: '#101418', dark: '#ffffff' },
      'tok-prop': { light: '#0a2fbf', dark: '#9ecbff' },
      'tok-val': { light: '#101418', dark: '#f1f3f5' },
      'tok-type': { light: '#7a12c8', dark: '#e0aaff' },
      'bsl-kw': { light: '#c40000', dark: '#ff8787' },
      'bsl-id': { light: '#0a2fbf', dark: '#9ecbff' },
      'bsl-com': { light: '#0a6b0a', dark: '#7ee787' },
      'bsl-pre': { light: '#8a2d00', dark: '#ffab70' },
      'js-kw': { light: '#c40000', dark: '#ff8787' },
      'js-str': { light: '#8a1c00', dark: '#ffab70' },
    },
  },
];

export function currentColorScheme() {
  const accent = ACCENTS.find(item => item.id === readStored(STORAGE_ACCENT)) || ACCENTS[0];
  const palette = PALETTES.find(item => item.id === readStored(STORAGE_PALETTE)) || PALETTES[0];
  return { accent, palette };
}

/**
 * Разложить схему в CSS-переменные. Акцент красит и интерфейс (`--accent`), и
 * ссылки/`#id` (`--tok-ref`): в разметке это одна и та же роль — «то, на что
 * ссылаются».
 */
export function applyColorScheme(scheme = currentColorScheme(),
  root = document.documentElement) {
  for (const name of MANAGED) {
    root.style.removeProperty('--s-' + name + '-light');
    root.style.removeProperty('--s-' + name + '-dark');
  }

  const set = (name, light, dark) => {
    if (light) root.style.setProperty('--s-' + name + '-light', light);
    if (dark) root.style.setProperty('--s-' + name + '-dark', dark);
  };

  set('accent', scheme.accent.light, scheme.accent.dark);
  set('tok-ref', scheme.accent.light, scheme.accent.dark);

  const vars = scheme.palette.vars || {};
  for (const name of Object.keys(vars)) set(name, vars[name].light, vars[name].dark);

  root.dataset.colorAccent = scheme.accent.id;
  root.dataset.colorPalette = scheme.palette.id;
  return scheme;
}

/** Применить и запомнить выбор. */
export function selectColorScheme({ accent = null, palette = null } = {}) {
  const current = currentColorScheme();
  const next = {
    accent: ACCENTS.find(item => item.id === accent) || current.accent,
    palette: PALETTES.find(item => item.id === palette) || current.palette,
  };

  writeStored(STORAGE_ACCENT, next.accent.id);
  writeStored(STORAGE_PALETTE, next.palette.id);
  applyColorScheme(next);
  return next;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * Кнопка-свотч в панели над кодом и попап выбора: фон, акцент, палитра кода.
 * `setTheme(boolean)` приходит из `app.js`: тема живёт там (класс `body.dark`,
 * иконки дня/ночи и своё сохранение), схема только дёргает переключатель.
 */
export function mountColorScheme(container, { setTheme, isDark } = {}) {
  if (!container) return null;

  const root = element('div', 'scheme');
  const button = element('button', 'scheme-btn');
  button.type = 'button';
  button.id = 'scheme-btn';
  button.title = 'Цветовая схема';
  button.setAttribute('aria-label', 'Цветовая схема');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.appendChild(element('span', 'scheme-swatch'));

  const popup = element('div', 'scheme-popup');
  popup.id = 'scheme-popup';
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', 'Цветовая схема');
  popup.hidden = true;

  root.append(button, popup);
  container.appendChild(root);

  const groups = {};
  const option = (group, attributes, text, hint) => {
    const node = element('button', 'scheme-option');
    node.type = 'button';
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text) node.appendChild(element('span', 'scheme-option-text', text));
    if (hint) node.appendChild(element('span', 'scheme-option-hint', hint));
    groups[group].appendChild(node);
    return node;
  };

  const group = (title) => {
    const node = element('div', 'scheme-group');
    node.appendChild(element('div', 'scheme-group-title', title));
    const row = element('div', 'scheme-row');
    node.appendChild(row);
    popup.appendChild(node);
    return row;
  };

  groups.theme = group('Фон');
  groups.accent = group('Акцент');
  groups.palette = group('Цвета кода');

  const themeButtons = [
    option('theme', { 'data-theme': 'light' }, 'Светлый'),
    option('theme', { 'data-theme': 'dark' }, 'Тёмный'),
  ];

  const accentButtons = ACCENTS.map(accent => {
    const node = option('accent', { 'data-accent': accent.id, title: accent.hint },
      accent.label, accent.hint);
    const swatch = element('span', 'scheme-option-swatch');
    swatch.style.background = accent.light;
    node.insertBefore(swatch, node.firstChild);
    return node;
  });

  const paletteButtons = PALETTES.map(palette =>
    option('palette', { 'data-palette': palette.id, title: palette.hint },
      palette.label, palette.hint));

  const refresh = () => {
    const scheme = currentColorScheme();
    const dark = typeof isDark === 'function' ? isDark() : false;

    button.style.setProperty('--scheme-swatch', dark ? scheme.accent.dark : scheme.accent.light);
    for (const node of themeButtons) {
      node.setAttribute('aria-pressed', String(node.dataset.theme === (dark ? 'dark' : 'light')));
    }
    for (const node of accentButtons) {
      node.setAttribute('aria-pressed', String(node.dataset.accent === scheme.accent.id));
    }
    for (const node of paletteButtons) {
      node.setAttribute('aria-pressed', String(node.dataset.palette === scheme.palette.id));
    }
  };

  const close = () => {
    popup.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };

  const open = () => {
    refresh();
    popup.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  };

  button.addEventListener('click', () => {
    if (popup.hidden) open();
    else close();
  });

  popup.addEventListener('click', (event) => {
    const target = event.target.closest('.scheme-option');
    if (!target) return;

    if (target.dataset.theme && typeof setTheme === 'function') {
      setTheme(target.dataset.theme === 'dark');
    } else if (target.dataset.accent) {
      selectColorScheme({ accent: target.dataset.accent });
    } else if (target.dataset.palette) {
      selectColorScheme({ palette: target.dataset.palette });
    }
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

  refresh();
  return { button, popup, refresh, open, close };
}
