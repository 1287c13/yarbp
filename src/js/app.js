import { YarbpFlavor, prefetchFlavors, findConverter } from './converters/registry.js';
import { YarbpLexer, TokenTypes } from './core/YarbpLexer.js';
import { YarbpParser } from './core/YarbpParser.js';
import { lintParsed, formatDocument } from './lint/index.js';
import { YarbpHighlighter } from './classes/highlighters/YarbpHighlighter.js';
import { CodeBlockHighlightPass } from './classes/highlighters/CodeBlockHighlightPass.js';
import { drawFlavorFrames } from './classes/highlighters/FlavorFrames.js';
import { FileManager } from './modules/FileManager.js';
import { toggleLineComments } from './modules/CommentToggler.js';
import { moveLines } from './modules/LineMover.js';
import { insertIndentedNewline } from './modules/AutoIndent.js';
import { applyColorScheme, mountColorScheme } from './modules/ColorScheme.js';
import { AppUpdate } from './modules/AppUpdate.js';
import { SettingsMenu } from './modules/SettingsMenu.js';

import { SuggestionProvider } from './suggestions/SuggestionProvider.js';
import { SuggestionUI } from './suggestions/SuggestionUI.js';
import { Ticker } from './utils/Ticker.js';
import { IndentGuides } from './classes/highlighters/IndentGuides.js';
import { readStored, writeStored } from './utils/storage.js';

const MIN_SIZE_PERCENT = 1;
const MAX_SIDEBAR_PERCENT = 80;
const MAX_PANE_PERCENT = 99;

const STORAGE_SIDEBAR = 'cachedSidebarWidth';
const STORAGE_CODE_PANE_WIDTH = 'codePaneWidth';
const STORAGE_CODE_PANE_HEIGHT = 'codePaneHeight';
const STORAGE_LAYOUT_MODE = 'layoutMode';

const LAYOUT_MODES = ['auto', 'horizontal', 'vertical'];

// Предзагрузка флейворов. Простой (requestIdleCallback) ждём не дольше
// PREFETCH_IDLE_TIMEOUT_MS, а страховочный таймер нужен там, где кадров нет
// вовсе — скрытая вкладка, iframe в тестах.
const PREFETCH_IDLE_TIMEOUT_MS = 500;
const PREFETCH_FALLBACK_MS = 1200;

// Плашку «загрузка предпросмотра» показываем, только если модуль рендерера не
// пришёл за это время: на кэшированном переключении она иначе мигала бы.
const RENDER_LOADING_DELAY_MS = 150;

function getSavedLayoutMode() {
  const saved = readStored(STORAGE_LAYOUT_MODE);
  return LAYOUT_MODES.includes(saved) ? saved : 'auto';
}

let layoutMode = getSavedLayoutMode();

const sidebar = document.getElementById('sidebar');
const resizer = document.getElementById('sidebar-resizer-first');
const app = document.getElementById('app');
const textarea = document.getElementById('code-textarea');
const renderHighlightDiv = document.getElementById('render-highlight-div');
const highlightDiv = document.getElementById('highlight-div');
const codePane = document.getElementById('code-pane');
const paneResizer = document.getElementById('pane-resizer');
const workArea = document.getElementById('work-area');
const renderTextarea = document.getElementById('render-textarea');
const editorStatus = document.getElementById('editor-status');
const editorLint = document.getElementById('editor-lint');
const themeBtn = document.querySelector('.theme-btn');
const layoutSwitch = document.getElementById('layout-switch');

const isKnownFlavor = name => Boolean(findConverter(name));

// Сохранённые цвета токенов встают до первого кадра подсветки: умолчания уже
// записаны в editor.css, модуль накладывает только выбор пользователя.
applyColorScheme();
const EDITOR_LINT_CONFIG = Object.freeze({
  // В редакторе не шумим отсутствием финального перевода строки: контент
  // примеров и localStorage исторически хранится без него.
  rules: Object.freeze({ 'style/final-newline': 'off' }),
});

if (!app || !sidebar || !resizer || !codePane || !paneResizer || !workArea) {
  console.error('Missing required DOM elements. Some features may not work.');
}

if (workArea) workArea.dataset.layout = layoutMode;

function setAppHeight() {
  const vh = window.innerHeight * 0.01;
  document.documentElement.style.setProperty('--vh', `${vh}px`);
}

function updateCodePaneBorder() {
  if (!codePane) return;

  const orient = getOrientation();
  if (orient === 'landscape') {
    codePane.style.borderBottom = 'none';
    codePane.style.borderRight = '1px solid #cccccc';
  } else {
    codePane.style.borderBottom = '1px solid #cccccc';
    codePane.style.borderRight = 'none';
  }
}

function createResizer(config) {
  const {
    element,
    container,
    direction,
    minPercent = MIN_SIZE_PERCENT,
    maxPercent = MAX_SIDEBAR_PERCENT,
    storageKey,
    onResize,
  } = config;

  let isResizing = false;
  let startPos = 0;
  let startSize = 0;

  const getClientPos = (e) => (direction === 'horizontal' ? e.clientX : e.clientY);

  const getContainerSize = () => {
    return direction === 'horizontal' ? container.clientWidth : container.clientHeight;
  };

  const getElementSize = () => {
    return direction === 'horizontal' ? element.offsetWidth : element.offsetHeight;
  };

  const applySize = (percent) => {
    percent = Math.min(maxPercent, Math.max(minPercent, percent));

    if (direction === 'horizontal') {
      element.style.width = percent + '%';
      element.style.height = '';
    } else {
      element.style.height = percent + '%';
      element.style.width = '';
    }

    element.style.flex = `0 0 ${percent}%`;

    if (onResize) onResize(percent);
    if (storageKey) writeStored(storageKey, percent);
  };

  const onMouseMove = (e) => {
    if (!isResizing) return;
    e.preventDefault();

    const currentPos = getClientPos(e);
    const delta = currentPos - startPos;

    const currentParentSize = getContainerSize();
    const newSize = startSize + delta;
    const percent = (newSize / currentParentSize) * 100;

    if (percent >= minPercent && percent <= maxPercent) {
      applySize(percent);
    }
  };

  const onMouseUp = () => {
    if (isResizing) {
      isResizing = false;
      document.body.classList.remove('is-resizing');
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', onMouseUp);

      const finalSize = getElementSize();
      const parentSize = getContainerSize();
      const percent = (finalSize / parentSize) * 100;

      if (storageKey) {
        writeStored(storageKey, Math.round(percent * 100) / 100);
      }
    }
  };

  const startResize = (e) => {
    e.preventDefault();
    isResizing = true;
    startPos = getClientPos(e);
    startSize = getElementSize();

    // Пока тянем разделитель, iframe предпросмотра (HTML-страница, форма ТСД)
    // не должен забирать mousemove/mouseup: иначе mouseup не доходит до
    // document, и ресайзер «залипает». Класс снимает с iframe pointer-events
    // на время перетаскивания (см. editor.css).
    document.body.classList.add('is-resizing');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = direction === 'horizontal' ? 'col-resize' : 'row-resize';

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    // Страховка: отпускание мыши вне окна или потеря фокуса.
    window.addEventListener('blur', onMouseUp);
  };

  const loadSavedSize = () => {
    if (!storageKey) return;
    const saved = readStored(storageKey);

    if (saved !== null) {
      const parsed = parseFloat(saved);
      if (!isNaN(parsed) && parsed >= minPercent && parsed <= maxPercent) {
        setTimeout(() => {
          applySize(parsed);
        }, 10);
      }
    } else {
      setTimeout(() => {
        if (element.id === 'sidebar') {
          applySize(12);
        } else if (element.id === 'code-pane') {
          applySize(25);
        }
      }, 10);
    }
  };

  return {
    startResize,
    loadSavedSize,
  };
}

function setupPaneResizer() {
  if (!codePane || !workArea || !paneResizer) return;

  if (paneResizerHandler) {
    paneResizer.removeEventListener('mousedown', paneResizerHandler);
  }

  const orient = getOrientation();
  currentOrientation = orient;
  const direction = orient === 'landscape' ? 'horizontal' : 'vertical';
  const storageKey = orient === 'landscape' ? STORAGE_CODE_PANE_WIDTH : STORAGE_CODE_PANE_HEIGHT;

  const paneResizerControl = createResizer({
    element: codePane,
    container: workArea,
    direction: direction,
    minPercent: MIN_SIZE_PERCENT,
    maxPercent: MAX_PANE_PERCENT,
    storageKey: storageKey,
  });

  paneResizerHandler = paneResizerControl.startResize;
  paneResizer.addEventListener('mousedown', paneResizerHandler);

  paneResizerControl.loadSavedSize();
  updateCodePaneBorder();
}

function syncScroll() {
  if (textarea && highlightDiv) {
    highlightDiv.scrollTop = textarea.scrollTop;
    highlightDiv.scrollLeft = textarea.scrollLeft;
  }
}

function syncRenderScroll() {
  if (renderTextarea && renderHighlightDiv) {
    renderHighlightDiv.scrollTop = renderTextarea.scrollTop;
    renderHighlightDiv.scrollLeft = renderTextarea.scrollLeft;
  }
}

/* region code & render */

const LEXER_ERROR_TEXT = {
  'unterminated quoted value': 'незакрытая кавычка',
  'unterminated code block': 'незакрытый фрагмент кода',
  'expected value': 'ожидалось значение',
  'unknown prefix value': 'неизвестный префикс',
  'empty key': 'пустой ключ',
  'invalid char': 'недопустимый символ'
};

/** Смещение в тексте → номер строки и позиция в строке (с единицы). */
function lineColumnAt(text, offset) {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  const lines = text.slice(0, safeOffset).split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

// Первая проблема разбора — в строку статуса.
function describeSyntaxError(code, tokens, parserDiagnostics = []) {
  const broken = tokens.find(token => token.error || token.type === TokenTypes.UNPARSED);
  if (broken) {
    const { line, column } = lineColumnAt(code, broken.start);
    const raw = String(broken.error || '').trim();
    const reason = LEXER_ERROR_TEXT[raw] || raw || 'не удалось разобрать';

    const fragment = String(broken.value ?? '').trim();
    const tail = fragment
      ? ': «' + (fragment.length > 24 ? fragment.slice(0, 24) + '…' : fragment) + '»'
      : '';

    return 'строка ' + line + ', позиция ' + column + ' — ' + reason + tail;
  }

  const firstDiagnostic = (parserDiagnostics || [])[0];
  if (firstDiagnostic) {
    const { line, column } = lineColumnAt(code, firstDiagnostic.start ?? 0);
    return 'строка ' + line + ', позиция ' + column + ' — ' + firstDiagnostic.message;
  }

  return '';
}

function updateStatus(code, parserDiagnostics = []) {
  if (!editorStatus) return;

  const message = describeSyntaxError(
    code, YarbpAppGlobals.lexer.tokens, parserDiagnostics);
  editorStatus.hidden = !message;
  editorStatus.textContent = message;
  editorStatus.title = message;
}

// Плашка «Загрузка предпросмотра…» в панели результата.
//
// Пока модуль рендерера едет, панель пустая: переключение на тяжёлый флейвор
// выглядит как зависание, хотя редактор просто ждёт сеть. Плашка говорит, что
// происходит, и снимается сама, когда рендерер пришёл (или упал).
let renderLoadingToken = 0;

function clearRenderStatus() {
  renderLoadingToken++;
  const renderPane = renderTextarea ? renderTextarea.closest('#render-pane') : null;
  if (!renderPane) return;
  renderPane.querySelectorAll('.render-status').forEach(element => element.remove());
}

function showRenderLoading() {
  const renderPane = renderTextarea ? renderTextarea.closest('#render-pane') : null;
  if (!renderPane) return () => {};

  // Токен: быстрое переключение флейворов не должно оставлять чужую плашку —
  // таймер прошлого запроса проверяет, что он всё ещё актуален.
  const token = ++renderLoadingToken;
  let box = null;
  const timer = setTimeout(() => {
    if (token !== renderLoadingToken) return;
    box = document.createElement('div');
    box.className = 'render-status';
    box.setAttribute('role', 'status');
    box.textContent = 'Загрузка предпросмотра…';
    renderPane.appendChild(box);
  }, RENDER_LOADING_DELAY_MS);

  return () => {
    clearTimeout(timer);
    if (box && box.parentNode) box.parentNode.removeChild(box);
    box = null;
  };
}

function cleanupRenderer() {
  rendererLoadGeneration++;
  pendingRendererName = null;
  clearRenderStatus();

  const renderer = YarbpAppGlobals.renderer;
  if (renderer && typeof renderer.destroy === 'function') {
    try { renderer.destroy(); } catch (e) { console.error('[app] renderer cleanup failed:', e); }
  }
  YarbpAppGlobals.renderer = null;

  // Страховка для флейворов, которые рисуют кнопки/контейнеры вне редактора: после смены флейвора в панели результата не…
  const renderPane = renderTextarea ? renderTextarea.closest('#render-pane') : null;
  if (renderPane) {
    // Кнопки выгрузки живут в полосе действий панели результата: чистим группу
    // действий, иначе у нового флейвора остались бы действия прошлого. Глобальные
    // переключатели (`#render-globals`: тема, раскладка, GitHub, «Настройки») —
    // в той же полосе, но их смена флейвора не касается.
    const actions = renderPane.querySelector('#render-actions');
    if (actions) {
      actions.replaceChildren();
    } else {
      const toolbar = renderPane.querySelector('#render-toolbar');
      if (toolbar) toolbar.replaceChildren();
    }
    renderPane.querySelectorAll('.ui-render-container, .bpmn-status')
      .forEach(element => element.remove());
  }
}

// Пересчёт панелей — раз в кадр, а не на каждое нажатие: rAF склеивает серию событий `input` в одну отрисовку.
let pendingUpdateFrame = 0;
let lastRenderedCode = null;
let lastAST = null;
let rendererLoadGeneration = 0;
let pendingRendererName = null;
let flavorPrefetchStarted = false;

// Табуляция — это отступ, а не ввод.
let skipSuggestionsOnce = false;

// Фоновая догрузка остальных флейворов. Выбранный конвертер уже отрисован;
// остальные приходят фоном после первой отрисовки — не по событию `load`:
// `load` ждёт ещё и шрифты с картинками, и на медленной сети клик по «Форма ТСД»
// успевал обогнать предзагрузку. Панель оставалась пустой, пока ехали ~300 КБ
// модулей самого тяжёлого флейвора.
function scheduleFlavorPrefetch(flavor) {
  if (flavorPrefetchStarted) return;
  flavorPrefetchStarted = true;

  const exclude = flavor && flavor.flavorData ? flavor.flavorData.id : '';
  const connection = typeof navigator !== 'undefined'
    ? (navigator.connection || navigator.mozConnection || navigator.webkitConnection)
    : null;

  if (connection && (connection.saveData ||
      /(^|-)2g$/.test(String(connection.effectiveType || '')))) {
    document.documentElement.dataset.flavorPrefetch = 'skipped';
    return;
  }

  document.documentElement.dataset.flavorPrefetch = 'waiting';

  const start = () => {
    if (document.documentElement.dataset.flavorPrefetch !== 'waiting') return;
    // Метка для замеров: по ней startup-стенд отличает ресурсы первого экрана от
    // фоновых (см. tests/perf/perf.html).
    document.documentElement.dataset.flavorPrefetchStart =
      String(Math.round(performance.now()));
    document.documentElement.dataset.flavorPrefetch = 'loading';

    prefetchFlavors({ exclude })
      .then(results => {
        const failed = results.filter(result => result.status === 'rejected');
        document.documentElement.dataset.flavorPrefetch = failed.length ? 'partial' : 'done';
        if (failed.length) {
          console.warn('[app] flavor prefetch incomplete:', failed.length);
        }
      })
      .catch(error => {
        document.documentElement.dataset.flavorPrefetch = 'error';
        console.warn('[app] flavor prefetch failed:', error);
      });
  };

  const startWhenIdle = () => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(start, { timeout: PREFETCH_IDLE_TIMEOUT_MS });
    } else {
      window.setTimeout(start, 100);
    }
  };

  // Два кадра: первый ещё не гарантирует, что отрисовка состоялась, второй идёт
  // уже после неё. Страховка таймером — для скрытой вкладки и iframe: там кадров
  // может не быть вовсе, а предзагрузка обязана случиться.
  requestAnimationFrame(() => requestAnimationFrame(startWhenIdle));
  window.setTimeout(start, PREFETCH_FALLBACK_MS);
}

function instantiateRenderer(flavor, RendererClass) {
  const renderer = new RendererClass(
    YarbpAppGlobals.lexer, YarbpAppGlobals.parser,
    renderTextarea, renderHighlightDiv, syncRenderScroll
  );
  YarbpAppGlobals.renderer = renderer;
  YarbpAppGlobals.lexer.setObserver(renderer);
  YarbpAppGlobals.lexer.callRendererObserver();
  scheduleFlavorPrefetch(flavor);
}

// Выбранный тяжёлый флейвор грузится первым (без него нечего рисовать), а остальные — фоном после первого рендера.
function startRenderer(flavor, RendererClass) {
  if (RendererClass) {
    instantiateRenderer(flavor, RendererClass);
    return;
  }

  if (!flavor.flavorData.loadRenderer) return;
  if (pendingRendererName === flavor.flavorName) return;

  pendingRendererName = flavor.flavorName;
  const generation = ++rendererLoadGeneration;
  // Обычно модуль уже предзагружен и плашка не успевает появиться; она нужна
  // тому, кто кликнул раньше фоновой догрузки.
  const hideLoading = showRenderLoading();

  flavor.loadRenderer()
    .then(LoadedRenderer => {
      hideLoading();
      if (generation !== rendererLoadGeneration) return;
      if (YarbpAppGlobals.flavor !== flavor || YarbpAppGlobals.renderer) return;
      pendingRendererName = null;
      instantiateRenderer(flavor, LoadedRenderer);
    })
    .catch(error => {
      hideLoading();
      if (generation === rendererLoadGeneration) pendingRendererName = null;
      console.error('[app] renderer load failed:', error);
    });
}

function scheduleUpdateViews() {
  if (pendingUpdateFrame) return;

  pendingUpdateFrame = requestAnimationFrame(() => {
    pendingUpdateFrame = 0;
    updateViews();
  });

  // Страховка: в фоновой вкладке и в скрытом iframe кадры могут не приходить.
  setTimeout(() => {
    if (!pendingUpdateFrame) return;
    cancelAnimationFrame(pendingUpdateFrame);
    pendingUpdateFrame = 0;
    updateViews();
  }, 100);
}

// Проход подсказок, вызванный табуляцией, пропускается: меню закрывается и не открывается заново.
function tabbedSuggestionsSkipped() {
  if (!skipSuggestionsOnce) return false;
  skipSuggestionsOnce = false;
  return true;
}

// Последний выполненный проход подсказок: текст, каретка и флейвор. Поводов
// для пересчёта больше, чем правок: `selectionchange` приходит и от тяжёлого
// рендера, который пишет XML в панель результата, и от кликов по самому меню.
// Пока текст и каретка не менялись, меню уже описывает эту позицию — повторный
// проход только перестраивал бы список и сбрасывал выбранный пункт («моргание»).
let lastSuggestionPass = { text: null, caret: -1, flavor: '' };

function runSuggestionPass({ flavor, ast, force = false }) {
  const text = textarea.value;
  const caret = textarea.selectionStart;
  const flavorName = flavor && flavor.flavorName ? flavor.flavorName : '';

  // Текст уже изменился, а лексер/AST ещё нет (ждём кадр `updateViews`):
  // проход по устаревшим токенам показал бы меню не для той позиции. Свежий
  // проход запланирует сам `updateViews`.
  if (!force && text !== lastRenderedCode) return;

  if (!force && text === lastSuggestionPass.text &&
      caret === lastSuggestionPass.caret &&
      flavorName === lastSuggestionPass.flavor) {
    return;
  }
  lastSuggestionPass = { text, caret, flavor: flavorName };

  const result = YarbpAppGlobals.suggestionProvider.update({
    tokens: YarbpAppGlobals.lexer.tokens,
    ast,
    cursorOffset: caret,
    text,
    flavor,
    force,
    // Пока меню не раскрыто явно, провайдер отдаёт чип «▼ Alt» вместо списка.
    expanded: YarbpAppGlobals.suggestionUI.isExpanded(),
  });
  if (result) YarbpAppGlobals.suggestionUI.show(result);
  else YarbpAppGlobals.suggestionUI.hide();
}

function scheduleSuggestions(flavor, ast) {
  YarbpAppGlobals.suggestionTicker.schedule(() => {
    if (tabbedSuggestionsSkipped()) {
      YarbpAppGlobals.suggestionUI.hide();
      return;
    }

    runSuggestionPass({ flavor, ast });
  });
}

// Каретка перемещена без ввода (клик мышью или `selectionchange`): подсказки относятся к позиции каретки, поэтому меню…
function resuggestForCaret() {
  if (document.activeElement !== textarea) return;
  if (!YarbpAppGlobals.suggestionUI.isOpen()) return;
  scheduleSuggestions(YarbpAppGlobals.flavor, lastAST);
}

function lintSummaryText(summary) {
  const parts = [];
  if (summary.error) parts.push('ошибок: ' + summary.error);
  if (summary.warning) parts.push('предупреждений: ' + summary.warning);
  if (summary.info) parts.push('подсказок: ' + summary.info);
  return parts.length ? parts.join(' · ') : 'нет проблем';
}

function focusLintDiagnostic(diagnostic) {
  if (!textarea || !diagnostic) return;
  const length = textarea.value.length;
  const start = Math.max(0, Math.min(diagnostic.offset, length));
  const end = Math.max(start, Math.min(start + (diagnostic.length || 0), length));

  textarea.focus();
  textarea.setSelectionRange(start, end);

  const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 18;
  textarea.scrollTop = Math.max(0, (diagnostic.line - 1) * lineHeight - lineHeight * 2);
}

function renderLintReport(report) {
  if (!editorLint) return;

  const diagnostics = report && report.diagnostics ? report.diagnostics : [];
  editorLint.textContent = '';
  editorLint.hidden = diagnostics.length === 0;
  if (!diagnostics.length) return;

  const header = document.createElement('div');
  header.className = 'editor-lint-header';
  header.textContent = 'Проблемы: ' + lintSummaryText(report.summary);
  editorLint.appendChild(header);

  const list = document.createElement('ul');
  list.className = 'editor-lint-list';

  for (const diagnostic of diagnostics.slice(0, 30)) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'editor-lint-item editor-lint-' + diagnostic.severity;
    button.textContent = diagnostic.line + ':' + diagnostic.column + ' ' +
      diagnostic.ruleId + ' — ' + diagnostic.message;
    button.title = diagnostic.message + '\nПравило: ' + diagnostic.ruleId;
    button.addEventListener('click', () => focusLintDiagnostic(diagnostic));
    item.appendChild(button);
    list.appendChild(item);
  }

  editorLint.appendChild(list);

  if (diagnostics.length > 30) {
    const rest = document.createElement('div');
    rest.className = 'editor-lint-rest';
    rest.textContent = 'и ещё ' + (diagnostics.length - 30);
    editorLint.appendChild(rest);
  }
}

function scheduleLint(code, ast, parserError) {
  if (!YarbpAppGlobals.lintTicker) return;

  YarbpAppGlobals.lintTicker.schedule(() => {
    if (!textarea || textarea.value !== code) return;

    const report = lintParsed({
      text: code,
      tokens: YarbpAppGlobals.lexer.tokens,
      ast,
      lexerDiagnostics: YarbpAppGlobals.lexer.diagnostics,
      parserDiagnostics: YarbpAppGlobals.parser.lastDiagnostics || [],
      parserError,
      knownFlavors: isKnownFlavor,
      config: EDITOR_LINT_CONFIG,
    });
    renderLintReport(report);
  });
}

function updateViews() {
  if (!textarea || !highlightDiv) return;

  const code = textarea.value;

  if (code === lastRenderedCode && YarbpAppGlobals.flavor) {
    scheduleSuggestions(YarbpAppGlobals.flavor, lastAST);
    return;
  }

  lastRenderedCode = code;
  YarbpAppGlobals.lexer.setInitialState(code);
  YarbpAppGlobals.lexer.tokenize();

  let ast = null;
  let parserError = null;
  try {
    ast = YarbpAppGlobals.parser.getAST();
  } catch (e) {
    parserError = String(e && e.message || e);
    console.error('[app] AST build failed:', e);
  }
  lastAST = ast;
  updateStatus(code, YarbpAppGlobals.parser.lastDiagnostics || []);
  scheduleLint(code, ast, parserError);

  YarbpAppGlobals.highlighter.code = code;
  YarbpAppGlobals.highlighter.tokens = YarbpAppGlobals.lexer.tokens;
  YarbpAppGlobals.highlighter.importedNames = YarbpAppGlobals.parser.lastImportNames || [];
  highlightDiv.innerHTML = YarbpAppGlobals.highlighter.highlight();

  // Рамки директив: соседние строки получают одну общую рамку.
  drawFlavorFrames(highlightDiv);

  YarbpAppGlobals.codeBlockHighlightPass.schedule(
    code, YarbpAppGlobals.lexer.tokens);

  YarbpAppGlobals.indentGuides?.invalidate();

  const flavorDirective = YarbpAppGlobals.lexer.tokens.find(token =>
    token.type === TokenTypes.DIRECTIVE && YarbpFlavor.isFlavorDirective(token.value));

  let flavor;
  if (!flavorDirective) {
    flavor = new YarbpFlavor('as lexer');
  } else {
    flavor = new YarbpFlavor(flavorDirective.value);
  }

  scheduleSuggestions(flavor, ast);

  const flavorChanged = !!YarbpAppGlobals.flavor &&
    YarbpAppGlobals.flavor.flavorName !== flavor.flavorName;

  // Сначала убираем UI прошлого рендерера (BPMN-кнопку и т.п.), иначе его действия остаются в панели результата после…
  if (flavorChanged) cleanupRenderer();

  if (!flavor.flavorData) {
    renderHighlightDiv.innerHTML = `<div>Unknown flavor!</div>`;
    return;
  }

  if (!YarbpAppGlobals.flavor || flavorChanged || !YarbpAppGlobals.renderer) {
    if (!flavor.flavorData.renderer && pendingRendererName === flavor.flavorName) {
      return;
    }

    const renderPane = renderTextarea.closest('#render-pane');

    if (renderPane) {
      const uiContainer = renderPane.querySelector('.ui-render-container');
      if (uiContainer) uiContainer.remove();
    }

    const editorContainer = renderTextarea.closest('.editor-container');
    if (editorContainer) editorContainer.style.display = '';

    YarbpAppGlobals.flavor = flavor;
    startRenderer(flavor, flavor.flavorData.renderer);
  }
}

/* endregion */

// Эффективная ориентация: auto следует за окном, явный режим принудительно задаёт сторону, на которой находится код.
function getOrientation() {
  if (layoutMode === 'horizontal') return 'landscape';
  if (layoutMode === 'vertical') return 'portrait';
  return window.matchMedia(
    '(orientation: landscape)').matches ? 'landscape' : 'portrait';
}

if (sidebar && app && resizer) {
  const sidebarResizer = createResizer({
    element: sidebar,
    container: app,
    direction: 'horizontal',
    minPercent: MIN_SIZE_PERCENT,
    maxPercent: MAX_SIDEBAR_PERCENT,
    storageKey: STORAGE_SIDEBAR,
  });
  resizer.addEventListener('mousedown', sidebarResizer.startResize);

  sidebarResizer.loadSavedSize();
}

/* region work-area panels */

// Панели рабочей области скрываются двумя кнопками в полосе результата: панель
// проекта (список файлов) и окно кода. Широкая схема BPMN и форма ТСД
// рендерятся крупнее, а список файлов или редактор в этот момент не нужны.
// Кнопки стоят в нескрываемой полосе (иначе кнопка возврата уезжала бы вместе
// с тем, что прячет) и рядом друг с другом. Состояния переживают перезагрузку
// (`sidebarCollapsed`, `codeCollapsed`).
const STORAGE_SIDEBAR_COLLAPSED = 'sidebarCollapsed';
const STORAGE_CODE_COLLAPSED = 'codeCollapsed';
const sidebarToggle = document.getElementById('sidebar-toggle');
const codeToggle = document.getElementById('code-toggle');

function syncSidebarToggle(collapsed) {
  if (!app) return;

  app.classList.toggle('sidebar-collapsed', collapsed);

  if (!sidebarToggle) return;

  const label = collapsed ? 'Показать панель проекта' : 'Скрыть панель проекта';
  sidebarToggle.title = label;
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}

function setSidebarCollapsed(collapsed) {
  syncSidebarToggle(collapsed);
  writeStored(STORAGE_SIDEBAR_COLLAPSED, collapsed ? 'true' : 'false');
}

function syncCodeToggle(collapsed) {
  if (!workArea) return;

  workArea.classList.toggle('code-collapsed', collapsed);

  if (!codeToggle) return;

  const label = collapsed ? 'Показать окно кода' : 'Скрыть окно кода';
  codeToggle.title = label;
  codeToggle.setAttribute('aria-label', label);
  codeToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}

function setCodeCollapsed(collapsed) {
  syncCodeToggle(collapsed);
  writeStored(STORAGE_CODE_COLLAPSED, collapsed ? 'true' : 'false');
}

// Разметку красим до первого кадра: иначе сохранённая скрытая панель успевает
// мелькнуть, а полоса кнопок прыгает вправо.
syncSidebarToggle(readStored(STORAGE_SIDEBAR_COLLAPSED) === 'true');
syncCodeToggle(readStored(STORAGE_CODE_COLLAPSED) === 'true');

if (sidebarToggle) {
  sidebarToggle.addEventListener('click', () => {
    setSidebarCollapsed(!app.classList.contains('sidebar-collapsed'));

    // Ширина рабочей области изменилась — предпросмотр пересобирается с новым
    // масштабом схемы (путь тот же, что у смены темы).
    if (YarbpAppGlobals.lexer) YarbpAppGlobals.lexer.callRendererObserver();
  });
}

if (codeToggle && workArea) {
  codeToggle.addEventListener('click', () => {
    setCodeCollapsed(!workArea.classList.contains('code-collapsed'));

    // Окно кода ушло или вернулось — у результата другая ширина (в вертикальной
    // раскладке высота), и схема пересобирается тем же путём, что у кнопки темы.
    if (YarbpAppGlobals.lexer) YarbpAppGlobals.lexer.callRendererObserver();
  });
}

/* endregion */

/* region color theme */

// Кнопка цветов токенов в панели над кодом; объявлена до setTheme, потому что
// смена темы обновляет и её свотч.
let colorSchemeUi = null;

// Кнопка день/ночь стоит в полосе действий результата (`#render-globals`):
// иконки обеих половин суток окрашены в цвет текущей темы, `aria-pressed`
// сообщает, включена ли ночь, — так состояние читается и с клавиатуры, и
// скринридером.
function applyThemeChrome(dark) {
  const dayIcon = document.getElementById('day-icon');
  const nightIcon = document.getElementById('night-icon');
  if (nightIcon) nightIcon.src = dark ? 'static/night-white.svg' : 'static/night-black.svg';
  if (dayIcon) dayIcon.src = dark ? 'static/day-white.svg' : 'static/day-black.svg';
  if (themeBtn) {
    themeBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    themeBtn.title = dark ? 'Тема: ночь. Включить день' : 'Тема: день. Включить ночь';
  }
}

function setTheme(dark) {
  document.body.classList.toggle('dark', !!dark);
  applyThemeChrome(!!dark);
  writeStored('theme', dark ? 'dark' : 'light');
  if (YarbpAppGlobals.lexer) YarbpAppGlobals.lexer.callRendererObserver();
  if (YarbpAppGlobals.suggestionUI) YarbpAppGlobals.suggestionUI.refresh();
  if (colorSchemeUi) colorSchemeUi.refresh();
}

function toggleTheme() {
  setTheme(!document.body.classList.contains('dark'));
}

themeBtn.addEventListener('click', toggleTheme);

if (readStored('theme') === 'dark') {
  document.body.classList.add('dark');
  applyThemeChrome(true);
}

// Цвета токенов — в той же панели, что и «Формат»: попап с карточками языков
// правит палитру текущей темы. Сама тема остаётся за верхней кнопкой день/ночь:
// попап только читает её через `isDark`, своей копии состояния у него нет.
colorSchemeUi = mountColorScheme(document.getElementById('code-toolbar'), {
  isDark: () => document.body.classList.contains('dark'),
});

/* endregion */

/* region layout mode */

function updateLayoutSwitch() {
  document.querySelectorAll('.layout-switch-btn').forEach(btn => {
    btn.setAttribute('aria-pressed', btn.dataset.layout === layoutMode ? 'true' : 'false');
  });
}

function setLayoutMode(mode) {
  layoutMode = LAYOUT_MODES.includes(mode) ? mode : 'auto';

  if (workArea) workArea.dataset.layout = layoutMode;
  writeStored(STORAGE_LAYOUT_MODE, layoutMode);

  updateLayoutSwitch();
  setupPaneResizer();
  updateCodePaneBorder();
}

if (layoutSwitch) {
  layoutSwitch.addEventListener('click', (event) => {
    const button = event.target.closest('.layout-switch-btn');
    if (!button || !layoutSwitch.contains(button)) return;
    setLayoutMode(button.dataset.layout);
  });
}

/* endregion */

/* region tabulation */

if (textarea) {
  const getLinePositions = (text) => {
    const lines = text.split('\n');
    let positions = [];
    let currentPos = 0;

    for (let i = 0; i < lines.length; i++) {
      const lineStart = currentPos;
      const lineEnd = currentPos + lines[i].length;
      positions.push({
        start: lineStart,
        end: lineEnd,
        text: lines[i],
        index: i,
        length: lines[i].length
      });
      currentPos = lineEnd + 1;
    }

    return positions;
  };

  // Отступ — два пробела, но Tab не «докидывает» их слепо: он выравнивает строку по следующей границе отступа.
  const tabSpaces = (text, offset, width = 2) => {
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    let col = 0;

    for (let i = lineStart; i < offset; i++) {
      col += text[i] === '\t' ? width - (col % width) : 1;
    }

    return width - (col % width);
  };

  const indentLines = (textarea, startPos, endPos) => {
    const value = textarea.value;
    let positions = getLinePositions(value);

    const startLineIndex = positions.findIndex(p => startPos <= p.end);
    const endLineIndex = positions.findIndex(p => endPos <= p.end);

    const originalStart = startPos;
    const originalEnd = endPos;

    for (let i = endLineIndex; i >= startLineIndex; i--) {
      const line = positions[i];

      textarea.setSelectionRange(line.start, line.start);
      document.execCommand('insertText', false, '  ');
    }

    const newStart = originalStart + 2;
    const newEnd = originalEnd + 2 * (endLineIndex - startLineIndex + 1);
    textarea.setSelectionRange(newStart, newEnd);
  };

  const outdentLines = (textarea, startPos, endPos) => {
    const value = textarea.value;
    let positions = getLinePositions(value);

    const startLineIndex = positions.findIndex(p => startPos <= p.end);
    const endLineIndex = positions.findIndex(p => endPos <= p.end);

    const originalStart = startPos;
    const originalEnd = endPos;
    let totalRemoved = 0;
    let removedPerLine = [];

    for (let i = startLineIndex; i <= endLineIndex; i++) {
      const line = positions[i];
      const lineText = value.substring(line.start, line.end);
      let spacesToRemove = 0;

      if (lineText.startsWith('  ')) {
        spacesToRemove = 2;
      } else if (lineText.startsWith(' ')) {
        spacesToRemove = 1;
      }

      removedPerLine[i] = spacesToRemove;
      totalRemoved += spacesToRemove;
    }

    for (let i = endLineIndex; i >= startLineIndex; i--) {
      const spacesToRemove = removedPerLine[i];
      if (spacesToRemove > 0) {
        const line = positions[i];
        textarea.setSelectionRange(line.start, line.start + spacesToRemove);
        document.execCommand('insertText', false, '');
      }
    }

    if (totalRemoved > 0) {
      const firstLine = positions[startLineIndex];
      const newStart = Math.max(firstLine.start, originalStart - 2);

      let newEnd = originalEnd;
      for (let i = startLineIndex; i <= endLineIndex; i++) {
        if (removedPerLine[i] > 0) {
          newEnd -= removedPerLine[i];
        }
      }

      textarea.setSelectionRange(newStart, Math.max(newStart, newEnd));
    }
  };

  // Отступ — не ввод, поэтому меню после Tab не открывается: закрываем его сразу (чип в начале строки иначе висел бы до…
  const tabKeepsMenuClosed = () => {
    YarbpAppGlobals.suggestionUI.hide();
    skipSuggestionsOnce = true;
  };

  const formatCurrentDocument = () => {
    const before = textarea.value;
    const selection = textarea.selectionStart;
    const lineCount = before.slice(0, selection).split('\n').length;
    const lastNewline = before.lastIndexOf('\n', selection - 1);
    const column = selection - lastNewline - 1;

    const result = formatDocument(before, { reindent: true, verify: true });
    if (!result.verified) {
      if (editorStatus) {
        editorStatus.hidden = false;
        editorStatus.textContent = 'Не удалось безопасно отформатировать документ';
      }
      return;
    }
    if (!result.changed) return;

    textarea.focus();
    textarea.setSelectionRange(0, before.length);
    const inserted = document.execCommand('insertText', false, result.text);
    if (!inserted || textarea.value === before) {
      textarea.setRangeText(result.text, 0, before.length, 'end');
    }

    const lines = result.text.split('\n');
    const lineIndex = Math.min(lineCount - 1, Math.max(0, lines.length - 1));
    const columnIndex = Math.max(0, Math.min(column, (lines[lineIndex] || '').length));
    let caret = columnIndex;
    for (let index = 0; index < lineIndex; index++) caret += lines[index].length + 1;
    textarea.setSelectionRange(caret, caret);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const formatButton = document.getElementById('format-btn');
  if (formatButton) {
    formatButton.addEventListener('click', () => {
      formatCurrentDocument();
    });
  }

  textarea.addEventListener('keydown', (e) => {
    // Запрет после Tab одноразовый и живёт до следующей клавиши: любая другая клавиша — это уже осознанный ввод, и…
    if (e.key !== 'Tab') skipSuggestionsOnce = false;

    // Ctrl/Cmd+Shift+↑/↓ — перенос текущей строки или выделенного блока.
    // Обрабатываем до меню подсказок: иначе ArrowUp/ArrowDown достанутся ему.
    const isMoveLines = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey &&
      (e.key === 'ArrowUp' || e.key === 'ArrowDown');

    if (isMoveLines) {
      e.preventDefault();
      YarbpAppGlobals.suggestionUI.hide();

      if (moveLines(textarea, e.key === 'ArrowUp' ? 'up' : 'down')) {
        skipSuggestionsOnce = true;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    // Shift+Alt+F — безопасное автоформатирование всего документа.
    const isFormat = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey &&
      (e.key === 'F' || e.key === 'f');
    if (isFormat) {
      e.preventDefault();
      YarbpAppGlobals.suggestionUI.hide();
      formatCurrentDocument();
      return;
    }

    if (YarbpAppGlobals.suggestionUI.handleKey(e)) return;

    // Alt и Ctrl+Space — единственный способ раскрыть меню: до явного вызова
    // на месте списка висит чип «▼ Alt». После него `expanded` держится, и
    // подсказки ведут себя как раньше — список обновляется на каждый ввод.
    const isAlt = e.key === 'Alt' && !e.shiftKey && !e.ctrlKey && !e.metaKey;
    const isCtrlSpace = e.code === 'Space' && e.ctrlKey &&
      !e.altKey && !e.shiftKey && !e.metaKey;

    if (isAlt || isCtrlSpace) {
      e.preventDefault();

      let ast = null;
      try {
        ast = YarbpAppGlobals.parser.getAST();
      } catch (err) {
        console.error('[app] AST build failed:', err);
      }

      YarbpAppGlobals.suggestionTicker.schedule(() => {
        runSuggestionPass({
          flavor: YarbpAppGlobals.flavor,
          ast,
          force: true,
        });
      });
      return;
    }

    // Обычное движение каретки закрывает список: он привязан к позиции,
    // в которой был открыт. Alt+стрелки не трогаем — это чужие шорткаты.
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']
        .includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      YarbpAppGlobals.suggestionUI.hide();
    }

    const isSlash = e.code === 'Slash' || e.key === '/';
    if (isSlash && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();

      if (toggleLineComments(textarea)) {
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    // Enter повторяет отступ строки, где стоит каретка: разрыв не сваливает
    // вложенность к нулю. Модификаторы, включая Shift+Enter, отдаём браузеру —
    // это осознанный «чистый» перевод строки без отступа. Enter, которым
    // подтверждают ввод в IME (isComposing), тоже не наш.
    const isEnter = e.key === 'Enter' && !e.isComposing && !e.shiftKey &&
      !e.ctrlKey && !e.altKey && !e.metaKey;

    if (isEnter) {
      e.preventDefault();

      if (insertIndentedNewline(textarea)) {
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();

      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;

      textarea.focus();

      if (start !== end) {
        indentLines(textarea, start, end);
      }
      else {
        const spaces = ' '.repeat(tabSpaces(textarea.value, start));
        const before = textarea.value;
        document.execCommand('insertText', false, spaces);
        // execCommand устарел и в некоторых окружениях (в т.ч. headless)
        // молча ничего не делает. Отступ обязан появиться в любом случае.
        if (textarea.value === before) {
          textarea.setRangeText(spaces, start, start, 'end');
        }
        const caret = start + spaces.length;
        textarea.setSelectionRange(caret, caret);
      }

      tabKeepsMenuClosed();
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }

    else if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();

      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;

      textarea.focus();

      if (start !== end) {
        outdentLines(textarea, start, end);
      }
      else {
        const value = textarea.value;

        let spacesToRemove = 0;
        if (start >= 2 && value.substring(start - 2, start) === '  ') {
          spacesToRemove = 2;
        } else if (start >= 1 && value.substring(start - 1, start) === ' ') {
          spacesToRemove = 1;
        }

        if (spacesToRemove > 0) {
          const before = textarea.value;
          const target = start - spacesToRemove;
          textarea.setSelectionRange(target, start);
          document.execCommand('insertText', false, '');
          if (textarea.value === before) {
            textarea.setRangeText('', target, start, 'end');
          }
          // Каретка — на первый непробельный символ.
          textarea.setSelectionRange(target, target);
        }
      }

      tabKeepsMenuClosed();
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

/* endregion */

/* region globals */

function setAppGlobals() {
  let lexer = new YarbpLexer();
  return {
    lexer: lexer,
    parser: new YarbpParser(lexer),
    highlighter: new YarbpHighlighter(),
    codeBlockHighlightPass: new CodeBlockHighlightPass(highlightDiv),
    flavor: undefined,
    renderer: undefined
  };
}

let currentOrientation = getOrientation();
let paneResizerHandler = null;
let YarbpAppGlobals = setAppGlobals();

YarbpAppGlobals.suggestionProvider = new SuggestionProvider();
YarbpAppGlobals.suggestionTicker   = new Ticker();
YarbpAppGlobals.suggestionUI       = new SuggestionUI(textarea, codePane);
YarbpAppGlobals.lintTicker         = new Ticker(120);

YarbpAppGlobals.indentGuides = new IndentGuides(
  textarea, document.getElementById('code-editor-container')
);
YarbpAppGlobals.indentGuides.init();

// Веб-шрифт приезжает после первой отрисовки и меняет метрики текста, а с ними и геометрию рамок директив.
document.fonts?.ready.then(() => drawFlavorFrames(highlightDiv));

const fileManagerContainer = document.getElementById('file-manager-container');
const fileManager = new FileManager();

// Импорт объектов из других файлов песочницы (`! импорт`) и подсказки имён.
YarbpAppGlobals.parser.setImportResolver(
  key => fileManager.resolveImport(key),
  () => fileManager.revision
);
YarbpAppGlobals.suggestionProvider.setFileCatalog(
  () => fileManager.listImportableFiles()
);

fileManager.init(textarea, fileManagerContainer, updateViews);

/* endregion */

setupPaneResizer();
updateLayoutSwitch();

// Меню «Настройки» — шестерёнка в полосе действий результата. Внутри блок
// «Обновление приложения»: штамп версии сверяется при открытии меню, а по клику
// статика перекачивается мимо кэша (см. modules/SettingsMenu.js и
// modules/AppUpdate.js). Модули молча ничего не делают, если разметки нет.
const appUpdate = new AppUpdate({
  button: document.getElementById('update-btn'),
  status: document.getElementById('update-status'),
});
appUpdate.start();

const settingsMenu = new SettingsMenu({
  button: document.getElementById('settings-btn'),
  popup: document.getElementById('settings-popup'),
  onOpen: () => appUpdate.check(),
});
settingsMenu.start();

window.addEventListener('resize', () => {
  requestAnimationFrame(() => {
    setAppHeight();
    syncScroll();
    syncRenderScroll();
    YarbpAppGlobals.suggestionUI.refresh();

    const newOrientation = getOrientation();
    if (newOrientation !== currentOrientation) {
      setupPaneResizer();
      updateCodePaneBorder();
    }
  });
});

if (textarea && highlightDiv) {
  textarea.addEventListener('input', scheduleUpdateViews);
  textarea.addEventListener('scroll', () => {
    syncScroll();
    YarbpAppGlobals.suggestionUI.refresh();
  });
  // Каретка, поставленная мышью, — это новый контекст: `input` не срабатывает, и без этих слушателей меню осталось бы на…
  textarea.addEventListener('mouseup', resuggestForCaret);
  document.addEventListener('selectionchange', resuggestForCaret);
  renderTextarea.addEventListener('scroll', syncRenderScroll);
  // Уход фокуса закрывает меню и снимает режим: вернувшись в редактор, пользователь
  // снова видит чип «▼ Alt», а не раскрытый список.
  textarea.addEventListener('blur', () => YarbpAppGlobals.suggestionUI.dismiss());
}

setAppHeight();