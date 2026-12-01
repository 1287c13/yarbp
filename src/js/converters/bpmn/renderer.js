import { YarbpBasicRenderer, paneButton } from '../shared/renderer.js';
import { YarbpBPMNConverter } from './converter.js';
import { XMLHighlighter } from '../shared/XMLHighlighter.js';
import { Ticker } from '../../utils/Ticker.js';

// Пауза автообновления схемы.
const BPMN_RENDER_DELAY_MS = 2000;

const REFRESH_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 11a8 8 0 1 0-2.4 5.9"/><path d="M20 4v7h-7"/></svg>';

export class BPMNRenderer extends YarbpBasicRenderer {
  constructor(...args) {
    super(...args);
    this.downloadButton = null;
    this.refreshButton = null;
    this.statusBox = null;
    this.ticker = new Ticker(BPMN_RENDER_DELAY_MS);
    this.lastXML = '';
    this.lastTokens = null;
    this.rendered = false;
  }

  // Вызывается на каждый ввод (observer лексера).
  render() {
    if (!this.rendered) {
      this.renderNow();
      return;
    }

    // Тема и раскладка тоже просят перерисовку, но документ при этом не менялся: токены — тот же массив, значит…
    if (this.lexer && this.lastTokens === this.lexer.tokens) return;

    this.markStale(true);
    this.ticker.schedule(() => this.performRender());
  }

  renderNow() {
    this.ticker.cancel();
    this.performRender();
  }

  performRender() {
    const AST = this.parser.getAST();
    const converter = new YarbpBPMNConverter(AST, {
      source: this.lexer && typeof this.lexer.text === 'string' ? this.lexer.text : '',
    });
    const XML = converter.convert();

    this.rendered = true;
    this.lastTokens = this.lexer ? this.lexer.tokens : null;
    this.markStale(false);
    this.showWarnings(converter.warnings);

    // Тот же результат — не трогаем DOM: каретка, прокрутка и выделение в панели результата остаются на месте.
    if (XML === this.lastXML && this.downloadButton) return;

    this.lastXML = XML;
    this.renderTextarea.value = XML;
    this.renderHighlightDiv.innerHTML = new XMLHighlighter(XML).highlight();
    this.syncRenderScroll();
    this.mountButtons();
  }

  // Строка диагностики панели BPMN (B-1).
  showWarnings(warnings) {
    const host = this.statusHost();
    if (!host) return;

    if (!this.statusBox || !this.statusBox.isConnected) {
      const box = document.createElement('div');
      box.className = 'bpmn-status';
      box.setAttribute('role', 'status');
      box.hidden = true;
      host.appendChild(box);
      this.statusBox = box;
    }

    const items = (warnings || []).filter(Boolean);
    this.statusBox.hidden = !items.length;

    if (!items.length) {
      this.statusBox.textContent = '';
      this.statusBox.title = '';
      return;
    }

    const label = (item) => (item.line ? 'строка ' + item.line + ': ' : '') + item.message;
    const shown = items.slice(0, 3).map(label);
    const rest = items.length - shown.length;

    this.statusBox.textContent = shown.join('; ') + (rest > 0 ? '; и ещё ' + rest : '');
    this.statusBox.title = items.map(label).join('\n');
  }

  /** Строка диагностики — внизу панели результата, под текстом схемы. */
  statusHost() {
    return this.renderTextarea.closest('.editor-container') ||
      this.renderTextarea.closest('#render-pane');
  }

  mountButtons() {
    const toolbar = this.toolbar();
    if (!toolbar) return;

    if (!this.refreshButton || !this.refreshButton.isConnected) {
      const btn = paneButton({
        className: 'bpmn-refresh-btn pane-btn--icon',
        icon: REFRESH_ICON,
        title: 'Обновить схему',
        ariaLabel: 'Обновить схему BPMN',
      });
      btn.addEventListener('click', () => this.renderNow());
      toolbar.appendChild(btn);
      this.refreshButton = btn;
    }

    if (!this.downloadButton || !this.downloadButton.isConnected) {
      const btn = paneButton({
        className: 'bpmn-download-btn',
        label: 'BPMN',
        title: 'Скачать BPMN',
        ariaLabel: 'Скачать BPMN',
      });
      btn.addEventListener('click', () => this.download());
      toolbar.appendChild(btn);
      this.downloadButton = btn;
    }
  }

  /** Показ «схема устарела»: автообновление ждёт паузы в наборе. */
  markStale(stale) {
    if (!this.refreshButton) return;

    this.refreshButton.classList.toggle('is-stale', !!stale);
    this.refreshButton.title = stale
      ? 'Схема устарела: обновится сама после паузы или по этой кнопке'
      : 'Обновить схему';
  }

  download() {
    const blob = new Blob([this.lastXML], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram.bpmn';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  destroy() {
    this.ticker.cancel();

    // Кнопки живут в полосе действий панели результата: убираем свои и
    // освобождаем строку, если других кнопок в ней нет.
    for (const button of [this.refreshButton, this.downloadButton]) {
      if (button) button.remove();
    }
    this.downloadButton = null;
    this.refreshButton = null;

    if (this.statusBox) {
      this.statusBox.remove();
      this.statusBox = null;
    }

    const host = this.renderTextarea ? this.renderTextarea.closest('#render-pane') : null;
    if (host) {
      // Пустая полоса сворачивается сама (`:empty` в editor.css), поэтому сам
      // контейнер не удаляем: он принадлежит разметке панели.
      host.querySelectorAll('.bpmn-status').forEach(element => element.remove());
    }

    if (this.renderTextarea) {
      this.renderTextarea.style.top = '';
      this.renderTextarea.style.height = '';
    }
    if (this.renderHighlightDiv) {
      this.renderHighlightDiv.style.top = '';
      this.renderHighlightDiv.style.height = '';
    }

    this.rendered = false;
  }
}
