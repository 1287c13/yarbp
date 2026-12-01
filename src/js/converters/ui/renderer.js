import { YarbpBasicRenderer, paneButton } from "../shared/renderer.js";
import { UIGenerator } from "./generator.js";
import { HTMLExporter } from "./exporter.js";
import { UIRuntime } from "./runtime.js";
import { Ticker } from "../../utils/Ticker.js";

const UI_RENDER_DELAY_MS = 300;

export class HTMLUIRenderer extends YarbpBasicRenderer {
  constructor(...args) {
    super(...args);
    this.uiContainer = null;
    this.runtime = null;
    this.ticker = new Ticker(UI_RENDER_DELAY_MS);
    this.rendered = false;
    this.lastTokens = null;
    this.lastDark = null;
  }

  render() {
    const isDark = document.body.classList.contains('dark');
    if (!this.rendered) {
      this.renderNow();
      return;
    }

    if (this.lexer && this.lastTokens === this.lexer.tokens && this.lastDark === isDark) {
      return;
    }

    this.ticker.schedule(() => this.renderNow());
  }

  renderNow() {
    this.AST = this.parser.getAST();

    const isDark = document.body.classList.contains('dark');
    this.generator = new UIGenerator(isDark);

    const HTML = this.generator.generateHTML(this.AST);
    const state = this.captureState();
    if (this.runtime) {
      this.runtime.destroy();
      this.runtime = null;
    }

    const renderPane = this.renderTextarea.closest('#render-pane');

    const editorContainer = this.renderHighlightDiv.closest('.editor-container');
    if (editorContainer) editorContainer.style.display = 'none';

    this.uiContainer = renderPane.querySelector('.ui-render-container');
    if (!this.uiContainer) {
      this.uiContainer = document.createElement('div');
      this.uiContainer.className = 'ui-render-container';
      renderPane.appendChild(this.uiContainer);
    }

    this.uiContainer.style.cssText = `
      padding: 20px;
      overflow-y: auto;
      box-sizing: border-box;
      background: ${isDark ? '#2d2d2d' : '#ffffff'};
      color: ${isDark ? '#e0e0e0' : '#111827'};
      font-family: system-ui, sans-serif;
      position: relative;
    `;

    this.uiContainer.innerHTML = HTML;

    this.addExportButton();
    this.runtime = new UIRuntime(this.uiContainer);
    this.runtime.mount();
    this.restoreState(state);
    this.runtime.syncFromDOM();
    this.syncRenderScroll();

    this.rendered = true;
    this.lastTokens = this.lexer ? this.lexer.tokens : null;
    this.lastDark = isDark;
  }

  captureState() {
    return this.runtime ? this.runtime.getState() : null;
  }

  restoreState(state) {
    if (!state || !this.runtime) return;
    this.runtime.restore(state);
  }

  destroy() {
    this.ticker.cancel();
    if (this.runtime) this.runtime.destroy();
    this.runtime = null;
    this.uiContainer = null;

    const toolbar = this.toolbar();
    if (toolbar) toolbar.querySelectorAll('.yarbp-export-btn').forEach(button => button.remove());
  }

  /**
   * Кнопка выгрузки страницы формы. Живёт в полосе действий панели результата,
   * а не поверх предпросмотра: прежний вариант с абсолютным позиционированием,
   * инлайновыми стилями и белым цветом текста на белом фоне спорил с остальными
   * кнопками и перекрывал форму.
   */
  addExportButton() {
    const toolbar = this.toolbar();
    if (!toolbar) return;

    toolbar.querySelectorAll('.yarbp-export-btn').forEach(button => button.remove());

    const btn = paneButton({
      className: 'yarbp-export-btn',
      label: 'HTML',
      title: 'Скачать HTML-страницу формы',
      ariaLabel: 'Скачать HTML-страницу формы',
    });

    btn.addEventListener('click', () => {
      const exporter = new HTMLExporter(this.AST, document.body.classList.contains('dark'));
      exporter.download().catch(error => {
        console.error('[HTMLUIRenderer] export failed:', error);
      });
    });

    toolbar.appendChild(btn);
  }

  syncRenderScroll() {}
}