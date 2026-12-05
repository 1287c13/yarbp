// Просмотр BPMN схемой: bpmn-js рисует наш DI так же, как bpmn.io.
//
// Библиотека лежит в репозитории одним UMD-файлом (`src/vendor/bpmn-js/`):
// ни сборки, ни Node в рантайме не нужно, а CSP `script-src 'self'` её
// пропускает. Грузится ЛЕНИВО — только когда пользователь открыл режим «Схема»,
// поэтому первый экран редактора не толстеет на 189 КБ.

const SCRIPT_URL = new URL('../../../vendor/bpmn-js/bpmn-viewer.js', import.meta.url).href;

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
    this.seq = 0;
  }

  /**
   * Показать схему. Повторный вызов перерисовывает ту же панель: bpmn-js
   * импортирует документ заново, отдельный экземпляр на каждую правку не нужен.
   */
  show(xml) {
    const seq = ++this.seq;

    return (async () => {
      const BpmnJS = await loadViewer();
      if (seq !== this.seq) return;                 // пришла более свежая схема

      if (!this.viewer) {
        this.viewer = new BpmnJS({ container: this.host });
      }

      await this.viewer.importXML(xml);
      if (seq !== this.seq) return;

      this.viewer.get('canvas').zoom('fit-viewport');
    })();
  }

  destroy() {
    this.seq += 1;
    if (this.viewer) {
      this.viewer.destroy();
      this.viewer = null;
    }
  }
}
