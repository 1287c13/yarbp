/**
 * Сборка страницы формы «ТСД» (флейвор `как форма-тсд`) и конфиг для 1С.
 *
 * Страница — встроенная копия эталонной страницы ТСД: каркас, CSS и движок
 * лежат в репозитории (см. FlexFormsMarkup.js). Внешнего генератора и каталогов
 * вне репозитория нет. Отличий три, и все — про подстановку:
 *   1. в `<data id="form-params">` лежит IR, полученный конвертером из
 *      разметки ЯРБП (в эталонной странице там была форма-образец);
 *   2. в режиме предпросмотра перед движком вставляется короткий скрипт,
 *      который не даёт снимку localStorage подменить IR из редактора;
 *   3. в режиме предпросмотра после движка вставляется скрипт, который гасит
 *      автофокус: на ТСД он нужен сканеру, а в редакторе выдёргивает фокус из
 *      окна кода на каждой перерисовке.
 *
 * Страница используется и предпросмотром, и выгрузкой. Редактор отдаёт
 * **конфиг JSON** (кнопка «JSON»), **готовую HTML-страницу** (кнопка «HTML») и
 * **Python-мок сервера** (кнопка «мок-сервер»). Для HTML вызывается
 * `buildFormPage(ir)` без preview: CSS, движок и IR уже внутри, страница
 * открывается без сборки и сети.
 */
import { FLEX_FORMS_STYLES } from './styles.js';
import { FLEX_FORMS_RUNTIME } from './runtime.js';
import { escJsonForHtml } from '../../utils/escape.js';
import {
  FLEX_FORMS_PAGE_SKELETON,
  FLEX_FORMS_IR_MARKER,
  FLEX_FORMS_STYLES_MARKER,
  FLEX_FORMS_RUNTIME_MARKER,
  FLEX_FORMS_PHONE,
  FLEX_FORMS_PHONE_SVG,
} from './markup.js';

/* Геометрия рамки ТСД — часть контракта предпросмотра: рендерер берёт её
   отсюда же, чтобы не зависеть от сгенерированного модуля напрямую. */
export { FLEX_FORMS_PHONE };

/* Виды записей массива `обработчики` (контракт конфига). Держим здесь, а не в
   конвертере: замечания к конфигу проверяют уже собранный IR. */
const HANDLER_TYPE_CACHE = 'формирование-кэша';
const HANDLER_TYPE_MESSAGE = 'обработка-сообщения';

/** Nonce на одну сборку: CSP разрешает только скрипты, помеченные им. */
function createFlexFormsNonce() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index++) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function flexFormsCsp(nonce) {
  // Политика завершается `;`: иначе внешний инструмент (антивирусный плагин
  // браузера), дописывающий свою директиву В КОНЕЦ строки, приклеивает её к
  // последней директиве — Chrome тогда ругается «form-action contains
  // 'child-src' … forget a semicolon». Тот же дефект виден в консоли редактора.
  return [
    '<meta http-equiv="Content-Security-Policy" content="',
    "default-src 'none'; ",
    `script-src 'nonce-${nonce}'; `,
    "script-src-attr 'none'; ",
    "style-src 'unsafe-inline'; ",
    "img-src data:; ",
    "connect-src http: https:; ",
    "base-uri 'none'; ",
    "form-action 'none'; ",
    "frame-src 'none'; ",
    "object-src 'none';",
    '">',
  ].join('');
}

/**
 * Предпросмотр: движок при загрузке восстанавливает из localStorage не только
 * значения полей, но и сам IR (`boot()` → `saved.ir`). В редакторе IR каждый
 * раз новый, поэтому снимок IR выбрасываем, а значения/uid оставляем — они
 * привязаны к `ид` полей и переживают правку разметки.
 */
export const PREVIEW_STATE_SCRIPT = `<script>
/* ЯРБП: предпросмотр формы. Снимок localStorage не должен перекрывать IR,
   который только что собрал конвертер из разметки. */
try {
  var ffRaw = localStorage.getItem('tsd-form-state');
  if (ffRaw) {
    var ffSaved = JSON.parse(ffRaw);
    delete ffSaved.ir;
    delete ffSaved.index;
    localStorage.setItem('tsd-form-state', JSON.stringify(ffSaved));
  }
} catch (ffErr) {
  try { localStorage.removeItem('tsd-form-state'); } catch (ffIgnored) {}
}
</script>`;

/**
 * Правка рендера, которой в эталонной странице нет: автофокус.
 *
 * Движок после каждой отрисовки зовёт `setFocus()` — ставит курсор в поле с
 * классом `.autofocus-mark`, а если такого нет, в выбор операции
 * (`#action-input`). На ТСД это жизненно важно: сканер-«клин» печатает в
 * сфокусированное поле. В редакторе тот же фокус уводит каретку из окна кода —
 * достаточно набрать символ, предпросмотр перерисовывается, и печатать в
 * разметке становится невозможно.
 *
 * Поэтому в предпросмотре `setFocus()` подменяется пустышкой. Маркер
 * `.autofocus-mark` в разметке остаётся (его ставит сам движок) — меняется
 * только вызов. Скрипт стоит ПОСЛЕ движка: `boot()` подписан на
 * `DOMContentLoaded`, поэтому к первой отрисовке подмена уже сделана.
 * На странице для ТСД (её собирает расширение 1С) этот блок не появляется.
 */
export const PREVIEW_AUTOFOCUS_SCRIPT = `<script>
/* ЯРБП: предпросмотр формы. Автофокус выключен: он выдёргивает фокус из
   редактора на каждой перерисовке. На странице для ТСД фокус остаётся —
   он нужен сканеру. */
window.setFocus = function () {};
</script>`;

/**
 * Скачанная страница: убираем только устаревший IR из localStorage.
 *
 * Рантайм намеренно восстанавливает IR и значения полей, чтобы строки таблиц
 * переживали перезагрузку. Но если открыть новый HTML из редактора в браузере,
 * где уже лежит снимок другой формы, старый IR подменит актуальный. Сверяем
 * снимок с IR, вшитым в страницу, и при расхождении выбрасываем только IR и
 * индекс; значения полей с совпадающими id остаются.
 */
export const STANDALONE_STATE_SCRIPT = `<script>
/* ЯРБП: скачанная форма. Не даём старому снимку localStorage подменить IR. */
try {
  var ffCurrent = JSON.parse(document.getElementById('form-params').textContent);
  var ffRaw = localStorage.getItem('tsd-form-state');
  if (ffRaw) {
    var ffSaved = JSON.parse(ffRaw);
    if (ffSaved && ffSaved.ir &&
        JSON.stringify(ffSaved.ir) !== JSON.stringify(ffCurrent)) {
      delete ffSaved.ir;
      delete ffSaved.index;
      localStorage.setItem('tsd-form-state', JSON.stringify(ffSaved));
    }
  }
} catch (ffErr) {}
</script>`;

/** IR → текст (и для `<data>` страницы, и для конфига): 2 пробела, как в эталонной странице. */
export function serializeFormIR(ir) {
  if (typeof ir === 'string') return ir;
  if (ir === undefined || ir === null) return '{}';
  return JSON.stringify(ir, null, 2);
}

/**
 * IR → текст конфига для 1С.
 *
 * Это ровно тот JSON, который предпросмотр получает в `<data id="form-params">`,
 * и ровно то, что расширение 1С подставляет в оболочку вместо этого
 * тега (сборку страницы для ТСД ведёт оно). Отдельной сериализации нет
 * намеренно: конфиг и предпросмотр обязаны совпадать текстом — их сверяет тест.
 */
export function buildFormConfig(ir) {
  return serializeFormIR(ir);
}

/**
 * Проверка контракта перед выгрузкой конфига. Пустая строка — всё в порядке.
 * Дешёвый страж: корень — объект формы с `type` и массивом `children`.
 */
export function formConfigError(ir) {
  if (!ir || typeof ir !== 'object' || Array.isArray(ir)) {
    return 'Форма не собрана — проверьте разметку.';
  }
  if (typeof ir.type !== 'string' || !ir.type) {
    return 'В конфиге нет поля "type" — проверьте разметку.';
  }
  if (!Array.isArray(ir.children)) {
    return 'В конфиге нет массива "children" — проверьте разметку.';
  }
  return '';
}

/**
 * Мягкие замечания к конфигу. Пустой массив — замечаний нет.
 *
 * В отличие от `formConfigError` выгрузку не блокируют: форму без `ид` или с
 * пустым `код` обработчика расширение 1С всё равно применит. Список — то, что
 * на приёмке читают глазами: `kpp/docs/11-tsd-config.md`, §4.
 */
export function formConfigWarnings(ir) {
  const warnings = [];
  if (!ir || typeof ir !== 'object' || Array.isArray(ir)) return warnings;

  const clientType = typeof ir['ид'] === 'string' ? ir['ид'].trim() : '';
  if (!clientType) {
    warnings.push('Нет «ид» у формы (`форма#подбор-товара`): 1С опубликует её под ' +
      'типом по умолчанию, а страница входа не будет знать, какую форму открывать после ключа.');
  }

  const handlers = ir['обработчики'];
  if (Array.isArray(handlers)) {
    handlers.forEach((row, index) => {
      if (!row || typeof row !== 'object') {
        warnings.push('Обработчик [' + index + ']: запись не объект — ожидается ' +
          'словарь с «тип-обработчика».');
        return;
      }
      const kind = row['тип-обработчика'];
      if (kind !== HANDLER_TYPE_CACHE && kind !== HANDLER_TYPE_MESSAGE) {
        warnings.push('Обработчик [' + index + ']: «тип-обработчика» = «' + String(kind) + '», ' +
          'ожидается «' + HANDLER_TYPE_CACHE + '» или «' + HANDLER_TYPE_MESSAGE + '».');
      }
      const code = row['код'];
      if (typeof code !== 'string' || !code.trim()) {
        warnings.push('Обработчик [' + index + ']: пустой «код» — конфиг применится, ' +
          'но обработчик ничего не сделает.');
      }
      if (kind === HANDLER_TYPE_CACHE) {
        const source = row['объект-источник'];
        if (typeof source !== 'string' || source.indexOf('.') === -1) {
          warnings.push('Обработчик [' + index + ']: «объект-источник» без вида объекта ' +
            '(ожидается «Справочник.Имя», «Документ.Имя») — подписку обновления кэша не поставить.');
        }
      }
      if (kind === HANDLER_TYPE_MESSAGE) {
        const message = row['тип-сообщения'];
        if (typeof message !== 'string' || !message.trim()) {
          warnings.push('Обработчик [' + index + ']: нет «тип-сообщения» — 1С не поймёт, ' +
            'какие сообщения отдавать этому коду.');
        }
      }
    });
  }

  return warnings;
}

/**
 * IR → полная HTML-страница формы.
 * @param {object|string} ir      конфиг формы (или уже готовый JSON-текст)
 * @param {{preview?: boolean, standalone?: boolean}} [options]
 * @returns {string}
 */
export function buildFormPage(ir, options = {}) {
  let skeleton = FLEX_FORMS_PAGE_SKELETON;
  if (options.preview) {
    // Вставляем сброс снимка отдельным <script> ПЕРЕД движком: движок
    // регистрирует boot на DOMContentLoaded и прочитает уже очищенный снимок.
    // Заглушку автофокуса — отдельным <script> ПОСЛЕ движка: там объявлен
    // setFocus(), который иначе уводит фокус из окна кода на каждой перерисовке.
    skeleton = skeleton
      .replace('\n<script>\n', () => '\n' + PREVIEW_STATE_SCRIPT + '\n\n<script>\n')
      .replace('\n</script>\n</body>', () => '\n</script>\n\n' + PREVIEW_AUTOFOCUS_SCRIPT + '\n</body>');
  } else if (options.standalone) {
    skeleton = skeleton
      .replace('\n<script>\n', () => '\n' + STANDALONE_STATE_SCRIPT + '\n\n<script>\n');
  }

  let page = skeleton
    // Замена через функцию: в CSS/движке есть `$`, и строковая замена
    // истолковала бы `$&`, `$'`, `` $` `` как подстановки.
    .replace(FLEX_FORMS_STYLES_MARKER, () => FLEX_FORMS_STYLES)
    .replace(FLEX_FORMS_RUNTIME_MARKER, () => FLEX_FORMS_RUNTIME)
    // IR — данные пользователя: `<`/`&` уходят в \u-escape, иначе значение
    // с тегом становится живым элементом страницы.
    .replace(FLEX_FORMS_IR_MARKER, () => escJsonForHtml(serializeFormIR(ir)));

  // CSP ставится после сборки, чтобы пометить nonce-ом и служебные скрипты
  // предпросмотра/standalone, которые вставляются в skeleton выше.
  const nonce = createFlexFormsNonce();
  page = page
    .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' + flexFormsCsp(nonce))
    .replaceAll('<script>', `<script nonce="${nonce}">`);

  return page;
}


/* ------------------------------------------------------------------------ */
/* Предпросмотр в редакторе: рамка ТСД + экран под iframe                    */
/* ------------------------------------------------------------------------ */

/**
 * Экран внутри рамки — в точках рамки.
 *
 * Именно в px, а не в процентах: размеры рамки уже подобраны так, что
 * нарисованный экран равен логическому размеру страницы (356x471), поэтому
 * проценты вносили бы ошибку округления, а экран должен быть ровно 356x471 —
 * иначе форма либо обрежется, либо оставит тёмную полосу по краю.
 */
export const FLEX_FORMS_SCREEN_STYLE = (() => {
  const { screen } = FLEX_FORMS_PHONE;
  return [
    'left:' + screen.left + 'px',
    'top:' + screen.top + 'px',
    'width:' + screen.width + 'px',
    'height:' + screen.height + 'px',
  ].join(';');
})();

/**
 * Разметка предпросмотра: корпус ТСД и пустой экран (iframe вставляет рендерер).
 *
 * Рамка имеет постоянный логический размер (364x799: рисунок 346x758, увеличенный
 * на 5.3%, чтобы нарисованный экран стал 356x471 — ровно как страница формы), а
 * под панель редактора её подгоняет рендерер трансформацией: `.ff-phone-scale`
 * получает размер после масштаба, `.ff-phone` — `transform: scale()`.
 * Поэтому экран (iframe) всегда один и тот же 356x471 в CSS-пикселях, и форма
 * верстается один раз, а не перекомпоновывается под ширину панели.
 */
export function buildPreviewMarkup() {
  return (
    '<div class="ff-preview">' +
      '<div class="ff-phone-scale">' +
        '<div class="ff-phone" style="width:' + FLEX_FORMS_PHONE.width + 'px;height:' + FLEX_FORMS_PHONE.height + 'px">' +
          '<div class="ff-phone-body">' + FLEX_FORMS_PHONE_SVG + '</div>' +
          '<div class="ff-phone-screen" style="' + FLEX_FORMS_SCREEN_STYLE + '"></div>' +
        '</div>' +
      '</div>' +
    '</div>'
  );
}

/**
 * Стили предпросмотра. Имена классов начинаются с `ff-`, поэтому на оформление
 * редактора они не влияют; сам блок живёт в контейнере рендерера и исчезает
 * вместе с ним.
 */
export const FLEX_FORMS_PREVIEW_CSS = [
  '.ff-preview{position:absolute;inset:0;display:flex;padding:16px;box-sizing:border-box;overflow:auto}',
  '.ff-phone-scale{position:relative;flex:0 0 auto;margin:auto}',
  '.ff-phone{position:absolute;top:0;left:0;transform-origin:0 0}',
  '.ff-phone-body{position:absolute;inset:0}',
  '.ff-phone-body svg{display:block;width:100%;height:100%}',
  // Углы экрана не скругляем: он должен выглядеть прямоугольным.
  '.ff-phone-screen{position:absolute;overflow:hidden;border-radius:0;background:#0a0c10}',
  // iframe — ровно размер экрана и БЕЗ transform: экран уже равен логическому
  // размеру страницы, поэтому форма в предпросмотре пиксель в пиксель такая же,
  // как в эталонной странице. Любой scale здесь мылил бы текст и 1px-рамки полей.
  '.ff-phone-screen iframe{position:absolute;left:0;top:0;display:block;border:0;background:#0a0c10;' +
    'width:100%;height:100%}',
  // Три выгрузки (JSON-конфиг, готовая HTML-страница и Python-мок сервера) —
  // это кнопки полосы действий панели результата: стиль и место задаёт
  // редактор (`.pane-btn`, `#render-toolbar`), а не страница предпросмотра.
  // Сообщение об ошибке выгрузки: не тост (его в предпросмотре нет), а плашка
  // вверху предпросмотра — иначе отказ «ничего не скачалось» выглядит как поломка.
  '.ff-export-error{position:absolute;top:12px;left:16px;right:16px;z-index:6;padding:6px 10px;border-radius:8px;background:rgba(190,48,48,.94);color:#fff;font:12px/1.35 system-ui,sans-serif}',
  // Мягкое замечание (файл уже скачан, конфиг применится): тот же блок, другой тон.
  '.ff-export-error--warning{background:rgba(176,118,32,.95)}',
].join('\n');

/**
 * Имя файла для скачивания: по заголовку формы, без запрещённых символов.
 * @param {object|string} ir
 * @param {string} [extension] `json` — конфиг формы
 */
export function formFileName(ir, extension = 'json') {
  const title = ir && typeof ir === 'object' && ir['заголовок-формы']
    ? String(ir['заголовок-формы'])
    : 'flex-forms';
  const safe = title
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return (safe || 'flex-forms') + '.' + extension;
}
