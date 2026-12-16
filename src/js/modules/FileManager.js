// FileManager.js
import { escAttr, escText } from '../utils/escape.js';
import { clearStored, removeStored, readStored, storedKeys, writeStored } from '../utils/storage.js';

const EXAMPLE_PARAM = 'example';

// Пиктограммы панели файлов. Раньше кнопки были эмодзи (➕, 📂, 💾, 🗑, ✏, 📌):
// каждая система рисует их по-своему, они цветные и не наследуют цвет текста, а
// в полосе инструментов рядом с ними стоят штриховые SVG. Здесь — те же SVG, что
// у остальных кнопок редактора: сетка 24, `currentColor`, штрих 2px, скругления.
const ICON_ATTRS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
  ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' +
  ' aria-hidden="true" focusable="false"';

const FILE_ICONS = Object.freeze({
  create: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  // Импорт — стрелка внутрь лотка, экспорт — наружу: пара читается как
  // «взять файл с диска» и «отдать файл на диск».
  importFile: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 20h16"/>',
  exportFile: '<path d="M12 15V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4 20h16"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6v14h12V6"/>',
  rename: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  // Примеры встроены в приложение: их нельзя удалить или переименовать —
  // булавка, как прежний 📌, но в стиле остальных пиктограмм.
  builtin: '<path d="M9 3h6"/><path d="M10 3v6l-3 4h10l-3-4V3"/><path d="M12 13v8"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
});

function fileIcon(name, size = 14) {
  return `<svg class="file-icon" width="${size}" height="${size}" ${ICON_ATTRS}>${
    FILE_ICONS[name] || ''}</svg>`;
}

// Текст из файла или хранилища → нормальные переводы строк.
function normalizeText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

export class FileManager {
  static EXPORT_VERSION = 2;

  static BACKUP_PREFIX = 'yarbp_backup_';
  static BACKUP_LIMIT = 3;

  constructor(storageKey = 'yarbp_files') {
    this.storageKey = storageKey;
    this.data = this._loadData();
    // Пример из адреса (?example=xpo / #example=xpo) главнее localStorage: ссылку присылают именно для того, чтобы у…
    this._applyExampleFromUrl();
    this.editor = null;
    this.onContentChange = null;
    this.uiContainer = null;
    this.autoSaveTimer = null;
    this.autoSaveInterval = 5000; // 5 секунд
    this.suppressSave = false;
    this._boundSyncFromUrl = null;
    this.revision = 0;
  }

  init(editorTextarea, uiContainer, onContentChange) {
    this.editor = editorTextarea;
    this.uiContainer = uiContainer;
    this.onContentChange = onContentChange;

    this._renderUI();
    this._loadActiveFile();
    // Адрес всегда показывает активный пример: ссылку можно копировать сразу, не переключая файлы (и она не зависит от…
    this._syncUrlWithActiveFile();
    this._setupAutoSave();
    this._setupUrlSync();
  }

  // Слушать изменения адреса: ссылку можно вставить в ту же вкладку, а hashchange/popstate приходят и от ручной правки…
  _setupUrlSync() {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    this._boundSyncFromUrl = () => this._syncFromUrl();
    window.addEventListener('hashchange', this._boundSyncFromUrl);
    window.addEventListener('popstate', this._boundSyncFromUrl);
  }

  // Включить пример, указанный в адресе.
  _applyExampleFromUrl() {
    const key = readExampleKeyFromUrl();
    if (!key) return;

    const file = this._findBuiltinByKey(key);
    if (!file) {
      console.warn(`[FileManager] В адресе неизвестный пример: "${key}"`);
      return;
    }
    this.data.activeFileId = file.id;
  }

  _syncFromUrl() {
    const key = readExampleKeyFromUrl();
    const file = key ? this._findBuiltinByKey(key) : null;
    if (!file || file.id === this.data.activeFileId) return;
    this.switchTo(file.id);
  }

  // Встроенный пример по ключу из адреса.
  _findBuiltinByKey(key) {
    const needle = String(key || '').trim().toLowerCase();
    if (!needle) return null;

    return this.data.files.find(file => file.isBuiltin && (
      String(file.slug || '').toLowerCase() === needle ||
      String(file.id || '').toLowerCase() === needle
    )) || null;
  }

  _exampleKeyOf(file) {
    if (!file || !file.isBuiltin) return '';
    return file.slug || file.id;
  }

  // Показать активный пример в адресе страницы.
  _syncUrlWithActiveFile() {
    const activeFile = this.data.files.find(f => f.id === this.data.activeFileId);
    writeExampleKeyToUrl(this._exampleKeyOf(activeFile));
  }

  _loadData() {
    const defaults = this._getDefaultData();
    const builtinFiles = defaults.files.filter(f => f.isBuiltin);

    const raw = readStored(this.storageKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed.version === 1) {
          const userFiles = (parsed.files || []).filter(f => !f.isBuiltin);
          const activeId = parsed.activeFileId;

          const isActiveUserFile = userFiles.some(f => f.id === activeId);
          const activeFileId = isActiveUserFile
            ? activeId
            : (builtinFiles[0]?.id || userFiles[0]?.id);

          return {
            version: 1,
            activeFileId,
            files: [...builtinFiles, ...userFiles]
          };
        }
      } catch (e) {
        console.warn('Failed to parse files data, resetting to default.');
      }
    }

    return {
      version: 1,
      activeFileId: defaults.activeFileId,
      files: builtinFiles
    };
  }

  _getDefaultData() {
    return {
      version: 1,
      // Стартовый пример — HTML-страница входа: при открытии сразу видно и разметку, и работу ссылок в value.
      activeFileId: 'builtin-11',
      files: [
        {
          id: 'builtin-1',
          // slug — стабильный ключ примера для адреса страницы (?example=xpo).
          name: 'Lexer output',
          slug: 'lexer-output',
          content: `! as lexer
:
  .order_id 12345
  .status "new"
  .is_active yes
  :client .first_name Jack .last_name White .id '54312'
  ..items
    : .sku ART-001 .price 1299.99`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-2',
          name: 'Abstract Syntax Tree',
          slug: 'ast',
          content: `! as AST
:
  .order_id 12345
  .status "new"
  .is_active yes
  :client .first_name Jack .last_name White .id '54312'
  ..items
    : .sku ART-001 .price 1299.99`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-3',
          name: 'JSON',
          slug: 'json',
          content: `! as json
:
  .order_id 12345
  .status "new"
  .is_active yes
  :client .first_name Jack .last_name White .id '54312'
  ..items
    : .sku ART-001 .price 1299.99`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-4',
          name: 'XML',
          slug: 'xml-anonymous',
          content: `! as xml
:
  .order_id 12345
  .status "new"
  .is_active yes
  :client .first_name Jack .last_name White .id '54312'
  ..items
    : .sku ART-001 .price 1299.99`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-6',
          name: 'Protobuf',
          slug: 'protobuf',
          content: `! as proto
Order
  .order_number:string -- comment
  .date:string -- comment
  ..items
    Product
      .name:string
      .size:enum UNSPECIFIED SMALL MEDIUM LARGE
    .position:int32`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-7',
          name: 'XPO',
          slug: 'xpo',
          content: `! как КПО

дорожка

  разделитель = ЭТАП 1
  событие = Событие А
  пусто
  пусто
  разделитель = ЭТАП 2
  событие = Событие Б
    ..связи нет ".."


участник = Актор 1 .картинка женщина-яркая-одежда

  точка = Ключевая точка 1
    ..связи ->
    ..аннотации
      Каналы, артефакты,
      барьеры, средства,
      действия, вход и выход

  точка
    .ид триггер-1-2
    .тип -<>
    таблица-решений
      ..шапка "Параметр А" "Параметр Б"
      ..правила
        :
          ..параметры "Значение А1" "Значение Б1"
          .результат точка-1-4
        :
          ..параметры "Значение А2" "Значение Б2"
          .результат точка-2-4
        :
          ..параметры "Значение А3" "Значение Б1"
          .результат точка-2-3
        :
          ..параметры "Значение А4" "Значение Б2"
          .результат точка-2-3

  пусто

  точка = Триггер сработал?
    .ид точка-1-4
    .тип -<>
    ..связи [да]-> нет нет [нет]->триггер-1-2

  точка = 5
    появление .аннотация + Актор 3, Актор 4
      ..участники
        участник .картинка производство
        участник .картинка оператор
    ..связи -> <..


участник = Актор 2 .картинка мужчина-менеджер

    пусто

    пусто

    точка = 2, вне контроля
      .ид точка-2-3
      .тип -о
      ..связи ->

    точка = 3, опциональная
      .тип -(
      .ид точка-2-4
      ..связи -->

    точка = 4
`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-8',
          name: 'BPMN',
          slug: 'bpmn',
          content: `! как БПМН
! алгоритм-автораскладки yarbp

процесс = Процесс 1
  событие = e1 .роль Роль 1
    шлюз = g1

      ветка = +

        подпроцесс = s1 .повторение параллель
          событие = e2
            шлюз = g2
              ветка = +
                задача = t1 .ид Activity_18p4dw7 .тип отправка-сообщения
                  связь = --> Activity_02342pj
              ветка = -
          событие = e3 .расположение конец

        задача = t2 .тип сервис
          комментарий = c1

      ветка = -

        задача = t3 .роль Роль 2
          событие = е6
          шлюз = g4
            ветка = +
              задача = t6 .тип скрипт
                данные = d1
              задача = t8 .тип пользователь
                база-данных = b1
              событие = e7 .расположение конец
            ветка = -
              событие = e8 .расположение конец

        событие = e5

        шлюз .тип параллельный

          ветка = w1
            задача = t4 .тип получение-сообщения .повторение последовательно
          ветка = w2
            задача = t5 .тип бизнес-правило .повторение цикл

    событие .расположение конец

процесс = Процесс 2
  событие = e9
  задача = t7 .ид Activity_02342pj
  событие = e10 .расположение конец`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-9',
          name: 'flex-forms',
          slug: 'tsd-form',
          // Компактный пример формы ТСД: значения по умолчанию в разметке
          // не дублируются — их подставляет конвертер (см. FlexFormsConvertor).
          // Таблица описана поколочно, обработчики — массивом записей с
          // `тип-обработчика`, ключи — кебаб-кейс. Тип клиента — «ид» формы.
          content: `! как форма-тсд
! разбор-сахара имя

форма#подбор-товара
  .заголовок-формы Отправка данных в 1С
  .сервис http://127.0.0.1:8765/flexforms-tsd-cash/

  ..обработчики
    : .тип-обработчика формирование-кэша
      .объект-источник Справочник.Номенклатура
      .код (( обработчик-кэш-номенклатура ))

    : .тип-обработчика обработка-сообщения
      .тип-сообщения подбор-товара
      .код (( обработчик-сообщение-подбор-товара ))

  операция#a1 = Подобрать товар .приемник t1

    группа
      поле#f1:штрихкод  = Штрихкод
        ..приемник f2 f3 f4
        .хук /link
        .объект-для-поиска РегистрСведений.ШтрихкодыНоменклатуры
        .поиск-по Штрихкод
        .вызывать a1

      поле#f2:надпись   = Товар
      поле#f3:надпись   = Характеристика
      поле#f4:число     = Кол‑во

  операция#a2 = Отправить результат
    ..проверять-заполнение f5 t1
    .урл /processing

    группа
      поле#f5:выбор = Магазин
        .тип Справочник.Магазины
        ..опции
          : .значение 8f3a2c9e-4b7d-4e1a-9f6c-2d5b8e7a1c3f .имя Магазин 1
          : .значение d4e6b1a8-7c2f-4a9d-b3e5-6f1c8d2a4b7e .имя Магазин 2

    группа
      таблица#t1 = Товары в заказе
        .редактируемая да
        :
          .имя Товар
          .приемник:Справочник.Номенклатура Номенклатура
        :
          .имя Характеристика
          .приемник:Справочник.ХарактеристикиНоменклатуры Характеристика
        :
          .имя Кол‑во
          .приемник:Число(15,3) = Количество

.обработчик-кэш-номенклатура
\`\`\`bsl
// Заполняет кэш карточки номенклатуры для подбора по штрихкоду.
Поля = Новый Соответствие;
Поля.Вставить("f2", Строка(Объект));
Данные = Новый Структура("fields, text, meta", Поля, Неопределено, Неопределено);
Ключи = Новый Массив;
Ключи.Добавить(фф_ОбщегоНазначения.КлючКэша("Штрихкод", Объект.Артикул));
Результат = Новый Структура("Ключи, Данные", Ключи, Данные);
\`\`\`

.обработчик-сообщение-подбор-товара
\`\`\`bsl
// Создает заказ клиента по строкам подбора из сообщения ТСД.
Заказ = Документы.ЗаказКлиента.СоздатьДокумент();
Заказ.Дата = ТекущаяДатаСеанса();
Для Каждого СтрокаТаблицы Из Данные.table Цикл
  СтрокаЗаказа = Заказ.Товары.Добавить();
  СтрокаЗаказа.Номенклатура = СтрокаТаблицы.cells[0].value;
  СтрокаЗаказа.Количество = СтрокаТаблицы.cells[2].value;
КонецЦикла;
Заказ.Записать();
Результат = Заказ.Ссылка;
\`\`\``,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-11',
          name: 'HTML',
          slug: 'html-login',
          content: `! as html
! import css-default-styles
! sugar-parsing(div, label) name, id, type
! sugar-parsing(button) name, type, onclick

@field
  label = (( name )): .for (( id ))
  input#((id)) .type (( type ))

@checkbox
  input .type checkbox
  span = (( name ))

@button = (( name ))
  .type (( type ))
  .onclick (( onclick ))

html
  style = (( css-default-form ))
  body
    form
      h1 = Вход в систему
      p = Введите логин и пароль

      div(field)      = Логин, login, text
      div(field)      = Пароль, pass, password
      label(checkbox) = Запомнить меня
      button(button)  = Войти, submit, (( button-handler ))

      a = Забыли пароль?

.button-handler
\`js
alert('im pressed!');
\`
`,
          isBuiltin: true,
          lastModified: Date.now()
        },
        {
          id: 'builtin-12',
          name: 'css-default-styles',
          slug: 'css-default-styles',
          content: `.css-default-form
\`css
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem 1rem;
  background: #f3f4f6;
  color: #111827;
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif;
}
form {
  width: 90%;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 2rem;
  background: #fff;
  border-radius: 24px;
  box-shadow: 0 20px 35px -12px rgba(0, 0, 0, .1);
}
form div { display: flex; flex-direction: column; gap: .4rem; }
h1 { margin: 0; font-size: 1.5rem; color: #1f2937; }
p { margin: 0; font-size: .9rem; color: #6b7280; }
label { font-size: .875rem; font-weight: 500; color: #374151; }
input {
  width: 100%;
  padding: .75rem 1rem;
  border: 1px solid #d1d5db;
  border-radius: 12px;
  background: #fff;
  font: inherit;
  font-size: .95rem;
  color: inherit;
  transition: .2s;
}
input:focus {
  outline: none;
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, .2);
}
label:has(input[type="checkbox"]) { display: flex; align-items: center; gap: .6rem; cursor: pointer; }
input[type="checkbox"] {
  width: 1.1rem;
  height: 1.1rem;
  margin: 0;
  padding: 0;
  accent-color: #3b82f6;
  flex: 0 0 auto;
}
button {
  padding: .9rem 1rem;
  border: none;
  border-radius: 40px;
  background: #3b82f6;
  color: #fff;
  font: inherit;
  font-size: 1rem;
  font-weight: 600;
  cursor: pointer;
  transition: .2s;
}
button:hover {
  background: #2563eb;
  transform: translateY(-1px);
  box-shadow: 0 6px 14px rgba(59, 130, 246, .25);
}
a { color: #3b82f6; font-size: .9rem; text-align: center; text-decoration: none; }
a:hover { text-decoration: underline; }
\`
`,
          isBuiltin: true,
          lastModified: Date.now()
        }
      ]
    };
  }

  _saveData() {
    if (this.suppressSave) return false;
    this.revision += 1;
    const userFiles = this.data.files.filter(f => !f.isBuiltin);
    const isActiveUserFile = userFiles.some(f => f.id === this.data.activeFileId);

    const payload = {
      version: 1,
      activeFileId: isActiveUserFile ? this.data.activeFileId : null,
      files: userFiles
    };

    const saved = writeStored(this.storageKey, JSON.stringify(payload));
    this._setSaveState(saved);
    return saved;
  }

  // Показать, что изменения не сохраняются: квота или запрет хранилища.
  _setSaveState(saved) {
    this.saveIssue = !saved;
    const marker = this.uiContainer?.querySelector('#fm-save-state');
    if (!marker) return;

    marker.hidden = saved;
    marker.textContent = saved ? '' : 'не сохранено';
    marker.title = saved ? '' : 'Хранилище браузера недоступно или переполнено: ' +
      'изменения не сохраняются. Скачайте экспорт, чтобы не потерять файлы.';
  }

  _loadActiveFile() {
    const activeFile = this.data.files.find(f => f.id === this.data.activeFileId);
    if (activeFile && this.editor) {
      this.editor.value = normalizeText(activeFile.content);
      this.revision += 1;
      if (this.onContentChange) this.onContentChange();
    }
    this._highlightActiveInUI();
  }

  listImportableFiles() {
    return this.data.files
      .filter(file => file && typeof file.content === 'string')
      .map(file => ({
        id: file.id,
        name: file.name,
        slug: file.slug || '',
        isActive: file.id === this.data.activeFileId,
      }));
  }

  // Найти файл по имени/slug/id без учёта регистра.
  resolveImport(key) {
    const needle = String(key ?? '').trim().toLowerCase();
    const files = this.data.files.filter(file =>
      file && typeof file.content === 'string');
    const candidates = files.map(file => file.name).filter(Boolean);

    if (!needle) return { ok: false, reason: 'missing', candidates };

    const lower = value => String(value ?? '').trim().toLowerCase();
    const matches = files.filter(file =>
      lower(file.name) === needle ||
      lower(file.slug) === needle ||
      lower(file.id) === needle);

    if (!matches.length) return { ok: false, reason: 'missing', candidates };
    if (matches.length > 1) {
      return {
        ok: false,
        reason: 'ambiguous',
        candidates: matches.map(file => file.name).filter(Boolean),
      };
    }

    const file = matches[0];
    if (file.id === this.data.activeFileId) {
      return { ok: false, reason: 'self', candidates: [file.name].filter(Boolean) };
    }

    return {
      ok: true,
      id: file.id,
      name: file.name,
      content: normalizeText(file.content),
    };
  }

  // Сохранить текущий файл.
  _saveCurrentContent() {
    if (this.suppressSave) return;
    const activeFile = this.data.files.find(f => f.id === this.data.activeFileId);
    if (!activeFile || !this.editor) return;

    if (activeFile.isBuiltin) {
      if (this.editor.value === activeFile.content) return;
      this._forkBuiltinFile(activeFile);
      return;
    }

    activeFile.content = this.editor.value;
    activeFile.lastModified = Date.now();
    this._saveData();
  }

  _forkBuiltinFile(builtin) {
    const baseName = builtin.name + ' (копия)';
    let name = baseName;
    let counter = 1;
    while (this.data.files.some(file => file.name === name)) {
      name = `${baseName} ${counter++}`;
    }

    const copy = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      content: this.editor.value,
      isBuiltin: false,
      lastModified: Date.now()
    };

    this.data.files.push(copy);
    this.data.activeFileId = copy.id;
    this._saveData();
    if (this.uiContainer) this._renderFileList();
    // Встроенный пример больше не активен: ?example= должен исчезнуть, иначе ссылка продолжит открывать исходный пример.
    this._syncUrlWithActiveFile();
    return copy;
  }

  switchTo(fileId) {
    if (fileId === this.data.activeFileId) return;

    const file = this.data.files.find(f => f.id === fileId);
    if (!file) return;                // неизвестный id: раньше активным становился «мусор»

    this._saveCurrentContent();

    this.data.activeFileId = fileId;
    this._saveData();
    this._loadActiveFile();
    this._syncUrlWithActiveFile();    // пример виден в адресе — ссылку можно копировать
  }

  createNewFile(baseName = 'Новый файл') {
    let counter = 1;
    let newName = baseName;
    while (this.data.files.some(f => f.name === newName)) {
      newName = `${baseName} (${counter++})`;
    }

    const newFile = {
      id: `user-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      name: newName,
      content: '',
      isBuiltin: false,
      lastModified: Date.now()
    };

    this.data.files.push(newFile);
    this._saveData();

    this._saveCurrentContent(); // сохраняем старый
    this.data.activeFileId = newFile.id;
    this._saveData();
    this._loadActiveFile();
    this._syncUrlWithActiveFile();   // свой файл ключа не имеет — параметр снимается

    this._renderFileList(); // обновить список
    return newFile;
  }

  deleteFile(fileId) {
    const file = this.data.files.find(f => f.id === fileId);
    if (!file || file.isBuiltin) return false;

    const index = this.data.files.findIndex(f => f.id === fileId);
    this.data.files.splice(index, 1);

    if (this.data.activeFileId === fileId) {
      const firstBuiltin = this.data.files.find(f => f.isBuiltin);
      this.data.activeFileId = firstBuiltin ? firstBuiltin.id : this.data.files[0]?.id;
    }

    this._saveData();
    this._loadActiveFile();
    this._syncUrlWithActiveFile();
    this._renderFileList();
    return true;
  }

  renameFile(fileId, newName) {
    const file = this.data.files.find(f => f.id === fileId);
    if (!file || file.isBuiltin) return false;
    if (!newName.trim()) return false;

    file.name = newName.trim();
    file.lastModified = Date.now();
    this._saveData();
    this._renderFileList();
    return true;
  }

  // Экспорт «всего проекта» в JSON.
  exportAll() {
    // Экспорт должен включать последний ввод, даже если автосохранение ещё не сработало (и особенно если правится…
    this._saveCurrentContent();

    const exportData = {
      exportedAt: new Date().toISOString(),
      version: FileManager.EXPORT_VERSION,
      activeFileId: this.data.activeFileId,
      files: this.data.files.map(f => ({
        id: f.id,
        name: f.name,
        slug: f.slug,
        content: f.content,
        isBuiltin: !!f.isBuiltin,
        lastModified: f.lastModified
      }))
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yarbp_export_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  _renderUI() {
    if (!this.uiContainer) return;

    this.uiContainer.innerHTML = `
      <div class="file-manager">
        <div class="file-manager-toolbar">
          <span class="file-manager-save-state" id="fm-save-state" hidden></span>
          <div class="file-manager-actions" role="group" aria-label="Действия с файлами">
            <button type="button" class="file-manager-btn" id="fm-new-file"
                    title="Новый файл" aria-label="Новый файл">${fileIcon('create')}</button>
            <button type="button" class="file-manager-btn" id="fm-import-file"
                    title="Загрузить из файла" aria-label="Загрузить проект из файла">${fileIcon('importFile')}</button>
            <button type="button" class="file-manager-btn" id="fm-export-all"
                    title="Скачать всё как файл" aria-label="Скачать всё как файл">${fileIcon('exportFile')}</button>
            <button type="button" class="file-manager-btn" id="fm-reset-all"
                    title="Сбросить все данные" aria-label="Сбросить все данные">${fileIcon('trash')}</button>
          </div>
        </div>
        <ul class="file-list" id="fm-file-list"></ul>
      </div>
    `;

    this._renderFileList();
    this._setSaveState(!this.saveIssue);
    this._attachEventListeners();
  }

  _renderFileList() {
    const listEl = this.uiContainer.querySelector('#fm-file-list');
    if (!listEl) return;

    const builtinFiles = this.data.files.filter(f => f.isBuiltin);
    const userFiles = this.data.files.filter(f => !f.isBuiltin);

    const sortFn = (a, b) => (b.lastModified || 0) - (a.lastModified || 0);
    builtinFiles.sort(sortFn);
    userFiles.sort(sortFn);

    let html = '';

    userFiles.forEach(file => {
      html += this._renderFileItem(file);
    });

    if (builtinFiles.length > 0) {
      const folderId = 'builtin-folder';
      const isExpanded = readStored('yarbp_builtin_folder_expanded') !== 'false';

      html += `
        <li class="file-folder ${isExpanded ? 'expanded' : ''}" data-folder-id="${folderId}">
          <div class="folder-header">
            <span class="folder-toggle" aria-hidden="true">${fileIcon('chevron', 12)}</span>
            <span class="folder-name">Примеры</span>
            <span class="folder-count">(${builtinFiles.length})</span>
          </div>
          <ul class="folder-content" style="display: ${isExpanded ? 'block' : 'none'};">
            ${builtinFiles.map(file => this._renderFileItem(file)).join('')}
          </ul>
        </li>
      `;
    }

    listEl.innerHTML = html;

    const folderHeader = listEl.querySelector('.folder-header');
    if (folderHeader) {
      folderHeader.addEventListener('click', (e) => {
        e.stopPropagation();
        const folder = folderHeader.closest('.file-folder');
        const content = folder.querySelector('.folder-content');
        const isNowExpanded = !folder.classList.contains('expanded');

        folder.classList.toggle('expanded', isNowExpanded);
        content.style.display = isNowExpanded ? 'block' : 'none';
        writeStored('yarbp_builtin_folder_expanded', isNowExpanded);
      });
    }

    listEl.querySelectorAll('.file-item').forEach(item => {
      const fileId = item.dataset.id;
      item.addEventListener('click', (e) => {
        if (e.target.closest('.file-action')) return;
        this.switchTo(fileId);
      });
    });

    listEl.querySelectorAll('.rename').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._promptRename(btn.dataset.id);
      });
    });

    listEl.querySelectorAll('.delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm('Удалить файл? Это действие нельзя отменить.')) {
          this.deleteFile(btn.dataset.id);
        }
      });
    });

    this._highlightActiveInUI();
  }

  _renderFileItem(file) {
    const isActive = file.id === this.data.activeFileId;
    const classes = `file-item ${isActive ? 'active' : ''} ${file.isBuiltin ? 'builtin' : 'user'}`;
    // `id` приходит из импортируемого «экспорта проекта», поэтому в атрибут — только через escAttr: кавычка в id иначе…
    const fileId = escAttr(file.id);
    const actions = !file.isBuiltin ? `
      <div class="file-item-actions">
        <button type="button" class="file-action rename" data-id="${fileId}"
                title="Переименовать" aria-label="Переименовать файл">${fileIcon('rename', 13)}</button>
        <button type="button" class="file-action delete" data-id="${fileId}"
                title="Удалить" aria-label="Удалить файл">${fileIcon('trash', 13)}</button>
      </div>
    ` : `<span class="builtin-badge" title="Встроенный пример">${fileIcon('builtin', 12)}</span>`;

    return `
      <li class="${classes}" data-id="${fileId}">
        <span class="file-name">${escText(file.name)}</span>
        ${actions}
      </li>
    `;
  }

  _highlightActiveInUI() {
    const listEl = this.uiContainer?.querySelector('#fm-file-list');
    if (!listEl) return;

    listEl.querySelectorAll('.file-item').forEach(item => {
      item.classList.toggle('active', item.dataset.id === this.data.activeFileId);
    });
  }

  _attachEventListeners() {
    const newBtn = this.uiContainer.querySelector('#fm-new-file');
    const importBtn = this.uiContainer.querySelector('#fm-import-file');
    const exportBtn = this.uiContainer.querySelector('#fm-export-all');
    const resetBtn = this.uiContainer.querySelector('#fm-reset-all');

    newBtn?.addEventListener('click', () => this.createNewFile());

    importBtn?.addEventListener('click', () => {
      // Подтверждение спрашивается после разбора файла, когда известны числа:
      // «сейчас N файлов, в файле M» (см. importFromJSON). Слепой вопрос до
      // выбора файла не сообщал ничего полезного.

      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (ev) => {
          const success = this.importFromJSON(ev.target.result);
        };
        reader.readAsText(file);
      };
      input.click();
    });

    exportBtn?.addEventListener('click', () => this.exportAll());

    resetBtn?.addEventListener('click', () => {
      if (confirm('Сбросить все данные? Это удалит все ваши файлы и настройки, страница перезагрузится.')) {
        this.resetAllData();
        location.reload();
      }
    });

  }

  // Полный сброс: очищаем хранилище и запрещаем flush при pagehide/reload
  // снова записать текущие данные.
  resetAllData() {
    this.suppressSave = true;
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    return clearStored();
  }

  _promptRename(fileId) {
    const file = this.data.files.find(f => f.id === fileId);
    if (!file) return;

    const newName = prompt('Введите новое имя файла:', file.name);
    if (newName !== null && newName.trim() !== '') {
      this.renameFile(fileId, newName);
    }
  }

  _setupAutoSave() {
    if (!this.editor) return;

    const flush = () => {
      if (this.autoSaveTimer) {
        clearTimeout(this.autoSaveTimer);
        this.autoSaveTimer = null;
      }
      this._saveCurrentContent();
    };

    this.editor.addEventListener('input', () => {
      if (this.autoSaveTimer) clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = setTimeout(flush, this.autoSaveInterval);
    });

    this.editor.addEventListener('blur', flush);

    // Закрытие вкладки/уход со страницы и уход в фон на мобильном: 5-секундный таймер может не успеть, а ввод уже есть.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', flush);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush();
      });
    }
  }

  _escapeHtml(text) {
    return escText(text);
  }

  // Разобрать «экспорт проекта», ничего не меняя.
  parseImport(jsonData) {
    try {
      const imported = JSON.parse(jsonData);

      if (!imported || !Array.isArray(imported.files)) {
        throw new Error('Неверный формат файла: нет массива files');
      }

      if (imported.version !== undefined
          && imported.version !== 1 && imported.version !== FileManager.EXPORT_VERSION) {
        console.warn('Версия файла отличается, возможны проблемы.');
      }

      const now = Date.now();
      const usedIds = new Set();
      const userFiles = [];

      for (const raw of imported.files) {
        if (!raw || typeof raw !== 'object' || raw.isBuiltin) continue;

        // Запись похожа на файл, только если у неё есть строковое имя или содержимое.
        const hasName = typeof raw.name === 'string';
        const hasContent = typeof raw.content === 'string';
        if (!hasName && !hasContent) continue;

        let id = typeof raw.id === 'string' && raw.id
          ? raw.id
          : `imported-${now}-${userFiles.length + 1}`;
        if (usedIds.has(id)) id = `${id}~${userFiles.length + 1}`;
        usedIds.add(id);

        const name = hasName && raw.name.trim() ? raw.name : 'Без имени';

        userFiles.push({
          id,
          name,
          content: hasContent ? normalizeText(raw.content) : '',
          isBuiltin: false,
          lastModified: Number.isFinite(raw.lastModified) ? raw.lastModified : now
        });
      }

      const wantedActive = typeof imported.activeFileId === 'string'
        ? imported.activeFileId
        : null;

      return { userFiles, wantedActive };
    } catch (e) {
      console.error('Ошибка импорта:', e);
      alert('Не удалось загрузить файл: ' + e.message);
      return null;
    }
  }

  // Резервная копия текущих файлов перед перезаписью (D-08).
  _backupBeforeImport() {
    const payload = {
      version: 1,
      createdAt: new Date().toISOString(),
      activeFileId: this.data.activeFileId,
      files: this.data.files.filter(file => !file.isBuiltin)
    };

    const key = FileManager.BACKUP_PREFIX + Date.now();
    const saved = writeStored(key, JSON.stringify(payload));

    if (!saved) {
      // Квота или запрет хранилища: импорт не блокируем (пользователь уже подтвердил замену), но метка «не сохранено»…
      console.warn('[FileManager] резервная копия не сохранена:', key);
    }

    this._pruneBackups();
    return saved;
  }

  _pruneBackups(limit = FileManager.BACKUP_LIMIT) {
    const backups = storedKeys()
      .filter(key => key.startsWith(FileManager.BACKUP_PREFIX))
      .sort();

    backups.slice(0, Math.max(0, backups.length - limit))
      .forEach(key => removeStored(key));
  }

  applyImport(parsed) {
    const builtins = this._getDefaultData().files.filter(file => file.isBuiltin);
    const activeFileId = parsed.userFiles.some(file => file.id === parsed.wantedActive)
      ? parsed.wantedActive
      : (builtins[0]?.id || parsed.userFiles[0]?.id);

    this.data = {
      version: 1,
      activeFileId,
      files: [...builtins, ...parsed.userFiles]
    };

    this._saveData();
    this._loadActiveFile();
    this._syncUrlWithActiveFile();
    this._renderFileList();
  }

  // Импорт «экспорта проекта»: разбор → подтверждение с числами → резервная копия → применение.
  importFromJSON(jsonData) {
    const parsed = this.parseImport(jsonData);
    if (!parsed) return false;

    const localCount = this.data.files.filter(file => !file.isBuiltin).length;
    const question = 'Импорт заменит ваши файлы: сейчас ' + localCount +
      ', в файле ' + parsed.userFiles.length + '.\n' +
      'Текущие данные сохранятся в резервной копии в браузере. Продолжить?';

    if (typeof window !== 'undefined' && typeof window.confirm === 'function'
        && !window.confirm(question)) {
      return false;
    }

    this._backupBeforeImport();
    this.applyImport(parsed);
    return true;
  }
}

// Ключ примера из адреса.
function readExampleKeyFromUrl() {
  if (typeof location === 'undefined') return '';

  try {
    const fromQuery = new URLSearchParams(location.search).get(EXAMPLE_PARAM);
    if (fromQuery && fromQuery.trim()) return fromQuery.trim();
  } catch (e) {
  }

  const hash = String(location.hash || '').replace(/^#/, '');
  if (!hash) return '';

  try {
    const fromHash = new URLSearchParams(hash).get(EXAMPLE_PARAM);
    return fromHash ? fromHash.trim() : '';
  } catch (e) {
    return '';
  }
}

// Записать ключ примера в адрес; пустой ключ — убрать параметр.
function writeExampleKeyToUrl(key) {
  const value = String(key || '').trim();
  if (typeof location === 'undefined') return;

  try {
    const url = new URL(location.href);
    if (value) url.searchParams.set(EXAMPLE_PARAM, value);
    else url.searchParams.delete(EXAMPLE_PARAM);

    // Два ключа в одном адресе (?example=json#example=xpo) — путаница, поэтому hash-форму того же параметра убираем.
    const hash = String(location.hash || '').replace(/^#/, '');
    if (hash) {
      const hashParams = new URLSearchParams(hash);
      if (hashParams.has(EXAMPLE_PARAM)) {
        hashParams.delete(EXAMPLE_PARAM);
        const rest = hashParams.toString();
        url.hash = rest ? `#${rest}` : '';
      }
    }

    if (url.href === location.href) return;   // адрес уже правильный

    if (typeof history !== 'undefined' && history.replaceState) {
      history.replaceState(null, '', url.href);
      return;
    }
  } catch (e) {
  }

  try {
    if (value) {
      location.hash = `${EXAMPLE_PARAM}=${value}`;
    } else {
      const hash = String(location.hash || '').replace(/^#/, '');
      if (hash && new URLSearchParams(hash).has(EXAMPLE_PARAM)) location.hash = '';
    }
  } catch (e) {
  }
}
