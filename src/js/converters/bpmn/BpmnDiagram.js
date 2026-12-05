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

      await this.viewer.importXML(xml);
      if (seq !== this.seq) return;

      this.viewer.get('canvas').zoom('fit-viewport');
      this.dropDrilldownOverlays();
    })();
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
    if (this.viewer) {
      this.viewer.destroy();
      this.viewer = null;
    }
    this.theme = null;
  }

  destroy() {
    this.seq += 1;
    this.reset();
  }
}
