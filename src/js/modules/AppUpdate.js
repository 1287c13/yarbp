// Принудительное обновление приложения — кнопка в верхней панели.
//
// Сайт статический и без сборки: имена файлов не хэшируются, поэтому URL
// модулей от версии к версии не меняются. Отсюда и дефект, который видно
// только на «тёплом» кэше: статику отдают с длинным `max-age` (на yarbp.tech —
// 45 дней), и браузер считает скачанный `js/app.js` свежим, хотя
// `index.html` ревалидируется всегда. После выкладки получается смесь: новый
// HTML со старыми модулями — автораскладка BPMN падает на несовместимых
// импортах. В инкогнито кэша нет, поэтому там всё работает; F5 не помогает,
// потому что обычная перезагрузка уважает `max-age` подресурсов.
//
// Механизмов два, и они дополняют друг друга:
//
//   1. `version.json` — штамп выкладки (пишет `tools/stamp_version.py`).
//      Читается мимо кэша (`cache: 'no-store'`), поэтому по нему видно, что
//      на сервере уже другая версия, чем загружена в эту страницу. Кнопка
//      получает точку-индикатор и подсказку с обеими версиями.
//
//   2. Принудительное обновление по клику: каждый файл приложения
//      перекачивается через `fetch(..., {cache: 'reload'})`. Такой запрос
//      обходит кэш И перезаписывает его запись свежим ответом — именно этого
//      не умеет `location.reload()`, который `max-age` уважает. После
//      перекачки страница перезагружается и собирается уже из новых файлов.
//      Это единственный способ починить браузер, у которого старые модули
//      лежат «свежими»: сменить URL без сборки нечем.
//
// Список файлов берётся из `manifest.json` (его пишет тот же инструмент): там
// и те модули, которые страница ещё не грузила, — конвертеры подгружаются по
// требованию, но в кэше от прошлой версии лежат. Если манифеста нет (локальная
// раздача, старый деплой), берётся то, что страница реально загрузила, —
// `performance.getEntriesByType('resource')`.

const VERSION_URL = 'version.json';
const MANIFEST_URL = 'manifest.json';

// Проверка штампа — лёгкий запрос (несколько сотен байт), но частым он быть не
// должен: вкладку с редактором держат открытой часами. Минуты хватает, плюс
// проверка на возврате во вкладку и на фокусе окна.
const CHECK_INTERVAL_MS = 3 * 60 * 1000;

// Сколько файлов тянуть одновременно. Браузер и так ограничивает соединения,
// но с десятком параллельных запросов к одному хосту он начинает очередь
// двигать рывками, и прогресс выглядит зависшим.
const DOWNLOAD_CONCURRENCY = 6;

const STATE_UNKNOWN = 'unknown';
const STATE_CURRENT = 'current';
const STATE_AVAILABLE = 'available';
const STATE_APPLYING = 'applying';

const BASE_TITLE = 'Обновить приложение до последней версии';

async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

export class AppUpdate {
  constructor({ button = null, url = VERSION_URL, intervalMs = CHECK_INTERVAL_MS } = {}) {
    this.button = button;
    this.url = url;
    this.intervalMs = intervalMs;
    // Штамп, с которым загружена эта страница. `null` — ещё не знаем: первый
    // удачный ответ и есть «своя» версия, сравнивать её не с чем.
    this.stamp = null;
    this.state = STATE_UNKNOWN;
    this.busy = false;
    this.timer = null;
  }

  start() {
    if (!this.button) return;

    this.button.addEventListener('click', () => this.apply());

    // Возврат во вкладку и фокус окна — самые частые моменты, когда человек
    // ждёт свежую версию: проверить их дешевле, чем ждать таймера.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.check();
    });
    window.addEventListener('focus', () => this.check());

    this.timer = setInterval(() => this.check(), this.intervalMs);
    this.check(true);
  }

  // `initial` — первая проверка: она запоминает штамп, а не сравнивает.
  async check(initial = false) {
    if (this.busy) return this.state;

    try {
      // `t=` — на случай прокси, который кэширует без оглядки на заголовки
      // запроса: у каждого опроса получается свой URL.
      const data = await fetchJson(this.url + '?t=' + Date.now());
      const stamp = typeof data.stamp === 'string' ? data.stamp : '';
      if (!stamp) return this.state;

      if (initial || this.stamp === null) {
        this.stamp = stamp;
        this.button.title = BASE_TITLE + ' (загружена ' + stamp + ')';
        return this.setState(STATE_CURRENT);
      }

      return this.setState(stamp === this.stamp ? STATE_CURRENT : STATE_AVAILABLE);
    } catch (error) {
      // 404 — штамп не выкладывается (локальная раздача через serve.py).
      // Молчим: кнопка остаётся рабочей как «перезагрузить начисто».
      return this.state;
    }
  }

  setState(state) {
    if (this.state === state) return state;
    this.state = state;
    if (this.button) this.button.dataset.state = state;
    if (state === STATE_AVAILABLE) {
      this.button.title = 'Доступна новая версия — нажмите, чтобы обновить';
    }
    return state;
  }

  async apply() {
    if (this.busy) return;
    this.busy = true;
    this.setState(STATE_APPLYING);

    try {
      const files = await this.collectFiles();
      await this.download(files);
    } catch (error) {
      // Не собрали список или не перекачали — всё равно перезагружаемся:
      // `version.json` прочитан мимо кэша, часть модулей сервер отдаст
      // свежими, а повторный клик добьёт остальное.
    }

    window.location.reload();
  }

  async collectFiles() {
    const targets = new Set();
    const add = (path) => {
      if (!path) return;
      let url;
      try {
        url = new URL(path, document.baseURI);
      } catch (error) {
        return;
      }
      // Только свои http(s)-ресурсы: `blob:`-выгрузки и data-URL кэшу не
      // принадлежат, и `cache: 'reload'` для них бессмысленен.
      if (url.origin !== window.location.origin) return;
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      url.hash = '';
      url.search = '';
      targets.add(url.href);
    };

    // Манифест полнее того, что страница успела загрузить (конвертеры
    // подгружаются по требованию), и в нём нет посторонних записей вроде
    // `/favicon.ico`. Поэтому он главный; обход загруженных ресурсов —
    // резервный путь для локальной раздачи без манифеста.
    try {
      const manifest = await fetchJson(MANIFEST_URL + '?t=' + Date.now());
      const files = Array.isArray(manifest.files) ? manifest.files : [];
      if (files.length > 0) {
        for (const file of files) add(file);
        return Array.from(targets);
      }
    } catch (error) {
      // Манифеста нет — работаем тем, что загружено.
    }

    for (const entry of performance.getEntriesByType('resource')) add(entry.name);

    // Вход и стили — на случай, если в `performance` их ещё нет (первая
    // отрисовка) или они пришли не как resource-запись.
    add('js/app.js');
    add('css/editor.css');

    return Array.from(targets);
  }

  async download(files) {
    const queue = files.slice();
    const progress = { done: 0, total: queue.length };
    const baseTitle = this.button ? this.button.title : '';

    const worker = async () => {
      while (queue.length > 0) {
        const url = queue.shift();
        try {
          // `cache: 'reload'` — обойти кэш и записать свежий ответ поверх
          // старого. Ошибку одного файла глотаем: перезагрузка важнее.
          await fetch(url, { cache: 'reload', credentials: 'same-origin' });
        } catch (error) {
          // файл недоступен — не повод отменять остальные
        }
        progress.done += 1;
        if (this.button) {
          this.button.title = 'Обновляю… ' + progress.done + ' из ' + progress.total;
        }
      }
    };

    const workers = [];
    const parallel = Math.min(DOWNLOAD_CONCURRENCY, queue.length);
    for (let index = 0; index < parallel; index++) workers.push(worker());
    await Promise.all(workers);

    if (this.button) this.button.title = baseTitle;
  }
}
