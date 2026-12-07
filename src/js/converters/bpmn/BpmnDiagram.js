// Просмотр BPMN схемой: bpmn-js рисует наш DI так же, как bpmn.io.
//
// Библиотека лежит в репозитории одним UMD-файлом (`src/vendor/bpmn-js/`):
// ни сборки, ни Node в рантайме не нужно, а CSP `script-src 'self'` её
// пропускает. Грузится ЛЕНИВО — только когда пользователь открыл режим «Схема»,
// поэтому первый экран редактора не толстеет на 189 КБ.

const SCRIPT_URL = new URL('../../../vendor/bpmn-js/bpmn-viewer.js', import.meta.url).href;

// Тёмная тема: bpmn-js рисует фигуры своими цветами по умолчанию (белая
// заливка, чёрный контур, тёмный текст). В тёмной теме редактора они читаются
// как белые пятна, поэтому цвета передаются в рендерер при создании вьюера —
// это его штатный конфиг `bpmnRenderer`, а не подмена CSS с `!important`.
const THEMES = {
  light: {},
  dark: {
    defaultFillColor: '#2d2d2d',      // фон редактора (--s-bg-dark)
    defaultStrokeColor: '#c8ccd4',
    defaultLabelColor: '#e6e6e6',
  },
};

let loading = null;

/** Загрузить UMD-сборку один раз на страницу. */
function loadViewer() {
  if (window.BpmnJS) return Promise.resolve(window.BpmnJS);
  if (loading) return loading;

  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.BpmnJS
      ? resolve(window.BpmnJS)
      : reject(new Error('bpmn-js загрузился, но BpmnJS не объявлен')));
    script.onerror = () => reject(new Error('не удалось загрузить bpmn-js'));
    document.head.appendChild(script);
  });

  // Неудачная загрузка не должна «залипать»: следующая попытка начнёт заново.
  loading.catch(() => { loading = null; });
  return loading;
}

export class BpmnDiagram {
  constructor(host) {
    this.host = host;
    this.viewer = null;
    this.theme = null;
    this.seq = 0;
    // Ожидание раскладки панели: fit-viewport на нулевом размере даёт
    // non-finite масштаб, поэтому масштабируем, когда панель получит размер.
    this.fitObserver = null;
  }

  /** Тема редактора: `body.dark` ставит переключатель темы в `app.js`. */
  currentTheme() {
    return document.body && document.body.classList.contains('dark') ? 'dark' : 'light';
  }

  /**
   * Показать схему. Повторный вызов перерисовывает ту же панель: bpmn-js
   * импортирует документ заново, отдельный экземпляр на каждую правку не нужен.
   *
   * При смене темы вьюер пересоздаётся: цвета фигур задаются в его конфиге при
   * создании, на лету их не поменять.
   */
  show(xml) {
    const theme = this.currentTheme();
    if (this.viewer && this.theme !== theme) this.reset();

    const seq = ++this.seq;

    return (async () => {
      const BpmnJS = await loadViewer();
      if (seq !== this.seq) return;                 // пришла более свежая схема

      if (!this.viewer) {
        this.viewer = new BpmnJS({
          container: this.host,
          bpmnRenderer: THEMES[theme] || {},
        });
        // Drilldown добавляет свои оверлеи на `import.render.complete`, поэтому
        // убираем их тем же событием — см. `dropDrilldownOverlays`.
        this.viewer.get('eventBus').on('import.render.complete', () => {
          this.dropDrilldownOverlays();
        });
        this.theme = theme;
      }

      try {
        await this.viewer.importXML(xml);
      } catch (error) {
        // Недописанная разметка (`! как бпмн` без процесса) — штатное
        // состояние набора, а не сбой: помечаем, чтобы панель не пугала
        // пользователя красной ошибкой.
        if (/no process or collaboration/i.test(String(error && error.message))) {
          error.emptyDiagram = true;
        }
        throw error;
      }
      if (seq !== this.seq) return;

      this.fitViewport();
      this.dropDrilldownOverlays();
    })();
  }

  /**
   * Показать всю схему. Только на непустой панели: у скрытой или ещё не
   * разложенной панели размер 0×0, и `zoom('fit-viewport')` падает с
   * non-finite масштабом (`SVGMatrix.scale`). Тогда масштаб откладывается до
   * появления размера — см. `scheduleFitWhenSized`.
   */
  fitViewport() {
    if (!this.viewer) return false;

    const rect = this.host.getBoundingClientRect
      ? this.host.getBoundingClientRect()
      : { width: this.host.clientWidth, height: this.host.clientHeight };
    if (!(rect.width > 0) || !(rect.height > 0)) {
      this.scheduleFitWhenSized();
      return false;
    }

    const canvas = this.viewer.get('canvas');
    const box = canvas.viewbox();
    const width = Number(box && box.width);
    const height = Number(box && box.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) ||
        width <= 0 || height <= 0) {
      this.scheduleFitWhenSized();
      return false;
    }

    try {
      canvas.zoom('fit-viewport');
    } catch (error) {
      // Страховка от нечисловой геометрии во вьюере: пусть схема останется
      // в текущем масштабе, но панель не «залипнет» в ошибке навсегда.
      this.scheduleFitWhenSized();
      return false;
    }

    this.clearFitObserver();
    return true;
  }

  /** Повторить fit, когда панель получит реальный размер. */
  scheduleFitWhenSized() {
    if (this.fitObserver || typeof ResizeObserver === 'undefined') return;

    this.fitObserver = new ResizeObserver(() => {
      if (!this.viewer) {
        this.clearFitObserver();
        return;
      }
      this.fitViewport();
    });
    this.fitObserver.observe(this.host);
  }

  clearFitObserver() {
    if (!this.fitObserver) return;
    this.fitObserver.disconnect();
    this.fitObserver = null;
  }

  /**
   * Убрать кнопку Drilldown («Open <имя>») со свёрнутых подпроцессов.
   *
   * bpmn-js вешает на свёрнутый подпроцесс HTML-кнопку со стрелкой: по клику она
   * делает `canvas.setRootElement(...)` и уводит холст внутрь подпроцесса. Наш
   * просмотр статичный, а содержимого свёрнутого подпроцесса в схеме нет
   * (`.свернутый` не экспортирует детей) — клик оставлял пустой холст. Сворачивает
   * и разворачивает автор разметки, а не клик по картинке. На экспорт SVG/XML
   * кнопка не влияет: это HTML-оверлей, в SVG он не попадает.
   */
  dropDrilldownOverlays() {
    const overlays = this.viewer && this.viewer.get('overlays');
    if (overlays) overlays.remove({ type: 'drilldown' });
  }

  /** SVG текущей схемы — то же, что видно в панели. */
  async saveSVG() {
    if (!this.viewer) throw new Error('схема ещё не построена');
    const { svg } = await this.viewer.saveSVG();
    return svg;
  }

  /** Погасить вьюер, не сдвигая номер запроса (пересоздание из-за темы). */
  reset() {
    this.clearFitObserver();
    if (this.viewer) {
      this.viewer.destroy();
      this.viewer = null;
    }
    this.theme = null;
  }

  /**
   * Очистить панель целиком: недописанная разметка не должна оставлять ни
   * старый рисунок, ни сообщение об ошибке. Следующий `show()` создаст
   * вьюер заново — панель восстанавливается без перезагрузки страницы.
   */
  clear() {
    this.destroy();
    if (this.host) this.host.textContent = '';
  }

  destroy() {
    this.seq += 1;
    this.reset();
  }
}
