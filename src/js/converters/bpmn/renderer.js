import { YarbpBasicRenderer, paneButton } from '../shared/renderer.js';
import { YarbpBPMNConverter } from './converter.js';
import { XMLHighlighter } from '../shared/XMLHighlighter.js';
import { Ticker } from '../../utils/Ticker.js';
import { BpmnDiagram } from './BpmnDiagram.js';

// Пауза автообновления схемы.
const BPMN_RENDER_DELAY_MS = 2000;

const REFRESH_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 11a8 8 0 1 0-2.4 5.9"/><path d="M20 4v7h-7"/></svg>';

const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/></svg>';

export class BPMNRenderer extends YarbpBasicRenderer {
  constructor(...args) {
    super(...args);
    this.downloadButton = null;
    this.refreshButton = null;
    this.viewButton = null;
    this.statusBox = null;
    this.ticker = new Ticker(BPMN_RENDER_DELAY_MS);
    this.lastXML = '';
    this.lastTokens = null;
    this.rendered = false;

    // Режим панели результата: схема через bpmn-js (по умолчанию) или XML.
    // Просмотрщик грузится лениво — 189 КБ библиотеки при первом показе.
    this.viewMode = true;
    this.diagram = null;
    this.diagramHost = null;
    this.diagramSeq = 0;
    this.themeObserver = null;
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
    if (this.viewMode) this.setViewMode(true);
  }

  /**
   * Режим «Схема»: bpmn-js рисует наш DI прямо в панели результата — то же, что
   * пользователь увидит, открыв `diagram.bpmn` в bpmn.io. Раскладку не трогает,
   * только показывает.
   */
  setViewMode(on) {
    this.viewMode = !!on;

    const pane = this.pane();
    if (!pane) return;

    pane.classList.toggle('bpmn-view-diagram', this.viewMode);

    if (this.viewButton) {
      this.viewButton.textContent = this.viewMode ? 'XML' : 'Схема';
      this.viewButton.title = this.viewMode ? 'Показать XML' : 'Показать схему (bpmn.io)';
      this.viewButton.setAttribute('aria-pressed', this.viewMode ? 'true' : 'false');
    }
    this.syncDownloadTitle();

    if (!this.viewMode) {
      this.unwatchTheme();
      return;
    }

    this.ensureDiagramHost(pane);
    this.watchTheme();
    if (this.lastXML) this.showDiagram(this.lastXML);
  }

  /** Подпись кнопки скачивания: панель отдаёт то, что показывает. */
  syncDownloadTitle() {
    if (!this.downloadButton) return;
    const text = this.viewMode ? 'Скачать схему (SVG)' : 'Скачать XML';
    this.downloadButton.title = text;
    this.downloadButton.setAttribute('aria-label', text);
  }

  /**
   * Смена темы редактора: bpmn-js не умеет менять цвета на лету, поэтому
   * пересоздаём вьюер с новым конфигом. Наблюдаем за `body.dark`.
   */
  watchTheme() {
    if (this.themeObserver || typeof MutationObserver === 'undefined') return;
    if (!document.body) return;

    this.themeObserver = new MutationObserver(() => {
      if (this.viewMode && this.lastXML) this.showDiagram(this.lastXML);
    });
    this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  unwatchTheme() {
    if (!this.themeObserver) return;
    this.themeObserver.disconnect();
    this.themeObserver = null;
  }

  toggleViewMode() {
    this.setViewMode(!this.viewMode);
  }

  pane() {
    return this.renderTextarea && this.renderTextarea.closest
      ? this.renderTextarea.closest('#render-pane')
      : null;
  }

  ensureDiagramHost(pane) {
    if (this.diagramHost && this.diagramHost.isConnected) return this.diagramHost;

    const host = document.createElement('div');
    host.className = 'bpmn-diagram';
    host.setAttribute('role', 'img');
    host.setAttribute('aria-label', 'Схема BPMN');
    pane.appendChild(host);

    this.diagramHost = host;
    this.diagram = new BpmnDiagram(host);
    return host;
  }

  showDiagram(xml) {
    if (!this.diagram) return;

    // Сообщение прошлой ошибки заняло панель и сдвинуло вьюер — снимаем его
    // перед новой попыткой, иначе удачная схема останется под текстом.
    if (this.diagramHost &&
        this.diagramHost.classList.contains('bpmn-diagram--error')) {
      this.diagramHost.classList.remove('bpmn-diagram--error');
      this.diagramHost.textContent = '';
    }

    const seq = ++this.diagramSeq;
    this.diagram.show(xml)
      .then(() => {
        if (seq !== this.diagramSeq || !this.diagramHost) return;
        this.diagramHost.classList.remove('bpmn-diagram--error');
      })
      .catch((error) => {
        if (seq !== this.diagramSeq || !this.diagramHost) return;
        // Пока в разметке нет процесса (набор идёт по буквам) — это штатное
        // состояние, а не сбой: тихо держим панель пустой.
        if (error && error.emptyDiagram) {
          this.diagram.clear();
          this.diagramHost.classList.remove('bpmn-diagram--error');
          return;
        }
        // Схема не разобралась — говорим об этом в панели, а не молчим пустотой.
        this.diagramHost.textContent = 'Не удалось построить схему: ' + error.message;
        this.diagramHost.classList.add('bpmn-diagram--error');
      });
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

    if (!this.viewButton || !this.viewButton.isConnected) {
      const btn = paneButton({
        className: 'bpmn-view-btn',
        label: this.viewMode ? 'XML' : 'Схема',
        title: this.viewMode ? 'Показать XML' : 'Показать схему (bpmn.io)',
        ariaLabel: 'Показать схему BPMN',
      });
      btn.setAttribute('aria-pressed', this.viewMode ? 'true' : 'false');
      btn.addEventListener('click', () => this.toggleViewMode());
      toolbar.insertBefore(btn, toolbar.firstChild);
      this.viewButton = btn;
    }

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
        className: 'bpmn-download-btn pane-btn--icon',
        icon: DOWNLOAD_ICON,
        title: this.viewMode ? 'Скачать схему (SVG)' : 'Скачать XML',
        ariaLabel: this.viewMode ? 'Скачать схему (SVG)' : 'Скачать XML',
      });
      btn.addEventListener('click', () => { this.download(); });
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

  /**
   * Скачать то, что видно: в режиме схемы — SVG из вьюера, в режиме XML — сам
   * XML. Пока схема ещё строится (или не построилась), молча отдаём XML: пустой
   * файл хуже, чем исходник.
   */
  async download() {
    if (this.viewMode && this.diagram) {
      try {
        const svg = await this.diagram.saveSVG();
        this.saveFile(svg, 'diagram.svg', 'image/svg+xml');
        return;
      } catch (error) {
        // схемы нет — ниже отдадим XML
      }
    }
    this.saveFile(this.lastXML, 'diagram.bpmn', 'application/xml');
  }

  saveFile(text, fileName, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  destroy() {
    this.ticker.cancel();

    // Кнопки живут в полосе действий панели результата: убираем свои и
    // освобождаем строку, если других кнопок в ней нет.
    for (const button of [this.viewButton, this.refreshButton, this.downloadButton]) {
      if (button) button.remove();
    }
    this.viewButton = null;
    this.downloadButton = null;
    this.refreshButton = null;

    // Режим схемы: гасим вьюер и снимаем с панели свой слой, иначе следующий
    // рендерер унаследует чужую схему и класс режима.
    this.viewMode = false;
    this.unwatchTheme();
    this.diagramSeq += 1;
    if (this.diagram) {
      this.diagram.destroy();
      this.diagram = null;
    }
    if (this.diagramHost) {
      this.diagramHost.remove();
      this.diagramHost = null;
    }
    const pane = this.pane();
    if (pane) pane.classList.remove('bpmn-view-diagram');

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
