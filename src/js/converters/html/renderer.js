import { YarbpBasicRenderer, paneButton, DOWNLOAD_ICON } from '../shared/renderer.js';
import { XMLHighlighter } from '../shared/XMLHighlighter.js';
import { YarbpHTMLConverter } from './converter.js';

const PREVIEW_DEBOUNCE_MS = 350;
const PREVIEW_HOST_PAGE = new URL('../../../preview/host.html', import.meta.url).href;

// Рендерер «веб-страницы»: страницу собирает `YarbpHTMLConverter`
// (наследник XML-конвертера). Панель, как у BPMN, умеет два режима:
// «Страница» — живой предпросмотр в iframe через общий хост
// (`src/preview/host.html`), и «HTML» — исходник с подсветкой в том же
// поле результата, что у остальных текстовых флейворов. Кнопка скачивания
// отдаёт страницу файлом.
export class HTMLPageRenderer extends YarbpBasicRenderer {
  constructor(...args) {
    super(...args);
    this.container = null;
    this.iframe = null;
    this.editorContainer = null;
    this.timer = null;
    this.lastPage = '';
    this.lastPreviewPage = '';
    this.warnings = [];
    this.previewSerial = 0;
    this.pendingPreviewHtml = null;
    this.previewMounted = false;

    // false — панель показывает исходник HTML; true — страницу.
    this.viewMode = true;
    this.viewButton = null;
    this.downloadButton = null;

    this.onPreviewMessage = (event) => this.handlePreviewMessage(event);
    window.addEventListener('message', this.onPreviewMessage);
  }

  render() {
    const container = this.ensureContainer();
    if (!container) return;

    const page = this.buildPage();
    if (page === null) return;

    const changed = page !== this.lastPage;
    if (changed) {
      this.lastPage = page;
      this.showSource(page);
    }

    this.mountButtons();
    this.applyVisibility();

    if (!this.viewMode) {
      clearTimeout(this.timer);
      return;
    }

    if (this.lastPreviewPage === page && this.previewMounted) return;

    clearTimeout(this.timer);
    const delay = this.previewMounted ? PREVIEW_DEBOUNCE_MS : 0;
    this.timer = setTimeout(() => this.mountPreview(page), delay);
  }

  buildPage() {
    let AST = null;
    try { AST = this.parser.getAST(); } catch (e) { return null; }
    if (!AST) return null;

    try {
      const converter = new YarbpHTMLConverter(AST);
      const page = converter.convert();
      this.warnings = converter.warnings || [];
      return page;
    } catch (e) {
      console.warn('[html] страница не собрана:', e.message);
      return null;
    }
  }

  ensureContainer() {
    const renderPane = this.renderTextarea.closest('#render-pane');
    if (!renderPane) return null;

    this.editorContainer = this.renderTextarea.closest('.editor-container');
    if (this.editorContainer && this.viewMode) this.editorContainer.style.display = 'none';

    if (this.container && this.container.isConnected && renderPane.contains(this.container)) {
      return this.container;
    }

    const stale = renderPane.querySelector('.ui-render-container');
    if (stale) stale.remove();

    const container = document.createElement('div');
    container.className = 'ui-render-container html-render-container';
    container.style.cssText =
      'padding:0;overflow:hidden;box-sizing:border-box;position:relative;background:#ffffff;';
    renderPane.appendChild(container);

    const iframe = document.createElement('iframe');
    iframe.title = 'Предпросмотр веб-страницы';
    iframe.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;border:0;background:#ffffff;';
    container.appendChild(iframe);

    this.container = container;
    this.iframe = iframe;
    this.lastPage = '';
    this.lastPreviewPage = '';
    this.previewSerial = 0;
    this.pendingPreviewHtml = null;
    this.previewMounted = false;
    this.mountButtons();
    this.applyVisibility();

    return container;
  }

  // ---- режимы панели: страница ↔ исходник HTML ---------------------------

  /** Исходник страницы — в то же поле результата, что у текстовых флейворов. */
  showSource(page) {
    this.renderTextarea.value = page;
    this.renderHighlightDiv.innerHTML = new XMLHighlighter(page, { embeddedCss: true }).highlight();
    if (!this.viewMode) this.syncRenderScroll();
  }

  applyVisibility() {
    if (!this.container) return;
    const source = !this.viewMode;
    this.container.style.display = source ? 'none' : '';
    if (this.editorContainer) this.editorContainer.style.display = source ? '' : 'none';
  }

  setViewMode(on) {
    this.viewMode = !!on;

    const pane = this.renderTextarea.closest('#render-pane');
    if (pane) pane.classList.toggle('html-view-source', !this.viewMode);

    this.applyVisibility();
    this.syncViewButton();
    this.syncDownloadTitle();

    if (!this.viewMode) {
      clearTimeout(this.timer);
      return;
    }

    // Возврат к странице: показываем актуальный HTML сразу, не дожидаясь
    // паузы в наборе (исходник мог обновиться, пока он был открыт).
    if (this.lastPage && this.lastPreviewPage !== this.lastPage) {
      clearTimeout(this.timer);
      this.mountPreview(this.lastPage);
    }
  }

  toggleViewMode() {
    this.setViewMode(!this.viewMode);
  }

  syncViewButton() {
    if (!this.viewButton) return;
    const toSource = this.viewMode;
    this.viewButton.textContent = toSource ? 'HTML' : 'Страница';
    this.viewButton.title = toSource ? 'Показать HTML' : 'Показать страницу';
    this.viewButton.setAttribute('aria-label', this.viewButton.title);
    this.viewButton.setAttribute('aria-pressed', this.viewMode ? 'true' : 'false');
  }

  syncDownloadTitle() {
    if (!this.downloadButton) return;
    this.downloadButton.title = 'Скачать HTML';
    this.downloadButton.setAttribute('aria-label', 'Скачать HTML');
  }

  mountButtons() {
    const toolbar = this.toolbar();
    if (!toolbar) return;

    // Чужие/осиротевшие кнопки (после смены флейвора) убираем, свои — бережём:
    // пересоздание на каждый ввод сбрасывало бы фокус и клик.
    toolbar.querySelectorAll('.html-view-btn').forEach(button => {
      if (button !== this.viewButton) button.remove();
    });
    toolbar.querySelectorAll('.html-download-btn').forEach(button => {
      if (button !== this.downloadButton) button.remove();
    });

    if (!this.viewButton || !this.viewButton.isConnected) {
      const view = paneButton({
        className: 'html-view-btn',
        label: this.viewMode ? 'HTML' : 'Страница',
        title: this.viewMode ? 'Показать HTML' : 'Показать страницу',
        ariaLabel: this.viewMode ? 'Показать HTML' : 'Показать страницу',
      });
      view.setAttribute('aria-pressed', this.viewMode ? 'true' : 'false');
      view.addEventListener('click', () => this.toggleViewMode());
      toolbar.insertBefore(view, toolbar.firstChild);
      this.viewButton = view;
    }

    if (!this.downloadButton || !this.downloadButton.isConnected) {
      const download = paneButton({
        className: 'html-download-btn pane-btn--icon',
        icon: DOWNLOAD_ICON,
        title: 'Скачать HTML',
        ariaLabel: 'Скачать HTML',
      });
      download.addEventListener('click', () => this.downloadPage());
      toolbar.appendChild(download);
      this.downloadButton = download;
    }

    this.syncViewButton();
    this.syncDownloadTitle();
  }


  // ---- предпросмотр, скачивание, уборка -----------------------------------

  downloadPage() {
    const page = this.lastPage || this.buildPage();
    if (page === null) return;

    const blob = new Blob([page], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'page.html';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  mountPreview(page) {
    if (!this.iframe || !this.iframe.isConnected || !this.viewMode) return;
    this.showPreviewHtml(page);
    this.showWarnings(this.warnings);
    this.lastPreviewPage = page;
  }

  // Отдать готовую страницу в iframe через страницу-хост.
  showPreviewHtml(html) {
    if (!this.iframe || !this.iframe.isConnected) return;

    this.pendingPreviewHtml = html;
    this.previewSerial += 1;
    this.iframe.src = PREVIEW_HOST_PAGE + '?v=' + this.previewSerial;
    this.previewMounted = true;
  }

  handlePreviewMessage(event) {
    if (event.origin !== window.location.origin) return;

    const data = event.data;
    if (!data) return;

    if (data.type === 'yarbp-preview-error') {
      console.error('[html] предпросмотр не подставился:', data.message);
      return;
    }

    if (data.type !== 'yarbp-preview-ready') return;
    if (!this.iframe || !this.iframe.contentWindow) return;
    if (event.source !== this.iframe.contentWindow) return;
    if (typeof this.pendingPreviewHtml !== 'string') return;

    this.iframe.contentWindow.postMessage(
      { type: 'yarbp-preview', html: this.pendingPreviewHtml },
      window.location.origin
    );
  }

  // Строка диагностики конвертера (невалидные имена тегов/атрибутов).
  showWarnings(warnings) {
    if (!this.container) return;

    let box = this.container.querySelector('.html-status');
    const items = (warnings || []).filter(Boolean);

    if (!items.length) {
      if (box) box.remove();
      if (this.iframe) this.iframe.style.bottom = '0';
      return;
    }

    if (!box) {
      box = document.createElement('div');
      box.className = 'html-status';
      box.setAttribute('role', 'status');
      box.style.cssText =
        'position:absolute;left:0;right:0;bottom:0;z-index:1;padding:4px 12px;' +
        'font:11px/1.4 system-ui,sans-serif;color:#7a4a00;background:#fff6e0;' +
        'border-top:1px solid #f0d49b;white-space:nowrap;overflow:hidden;' +
        'text-overflow:ellipsis;';
      this.container.appendChild(box);
    }

    const shown = items.slice(0, 2).map(item => item.message);
    const rest = items.length - shown.length;
    box.textContent = shown.join('; ') + (rest > 0 ? '; и ещё ' + rest : '');
    box.title = items.map(item => item.message).join('\n');
    if (this.iframe) this.iframe.style.bottom = '24px';
  }

  destroy() {
    window.removeEventListener('message', this.onPreviewMessage);
    clearTimeout(this.timer);

    for (const button of [this.viewButton, this.downloadButton]) {
      if (button) button.remove();
    }
    this.viewButton = null;
    this.downloadButton = null;

    if (this.editorContainer) this.editorContainer.style.display = '';

    const pane = this.renderTextarea ? this.renderTextarea.closest('#render-pane') : null;
    if (pane) pane.classList.remove('html-view-source');

    this.pendingPreviewHtml = null;
    this.iframe = null;
    this.container = null;
    this.editorContainer = null;
    this.lastPreviewPage = '';
    this.previewMounted = false;
  }

  syncRenderScroll() {}
}

