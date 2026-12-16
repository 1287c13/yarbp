# Устройство `src/js`

```text
app.js                 точка входа: события, отрисовка, оркестрация

core/
  YarbpLexer.js        текст → токены
  YarbpParser.js       токены → AST (key, #id и type — отдельные поля)
  macroPostprocess.js  раскрытие макросов после парсинга
  languageDirectives.js `! разбор-сахара`, `! импорт`, `! отключить идентификаторы`

lint/
  index.js             lintText / lintParsed / formatDocument
  core.js              правила языка и существующие диагностики
  style.js             стилевые правила
  structure.js         структура AST для отступов и пустых строк
  formatter.js         безопасное автоформатирование
  meta.js              ID/severity/fixable правил
  text.js              позиции и code-блоки
  README.md            правила, API и CLI

suggestions/
  SuggestionProvider.js  контекстные подсказки и ранжирование
  SuggestionUI.js        DOM-меню и вставка
  contextResolver.js     контекст AST: ключ, значение, тип, вложенность
  commonDirectives.js    общие директивы (свои — `directives` в словаре конвертера)

converters/              см. converters/README.md
  registry.js            CONVERTER_DEFINITIONS → карта «директива → конвертер»
  contract.js            defineConverter()
  shared/                код, общий для двух и более конвертеров
  json/ xml/ protobuf/   лёгкие конвертеры
  html/                  HTML-страница (наследует xml); README.md
  ast/ lexer/            отладочные представления
  ui/                    HTML-макет формы; README.md
  xpm/                   карта процесса-опыта
  bpmn/                  BPMN 2.0 и автораскладка; README.md
  flexforms/             форма ТСД; README.md и CONTRACT-1C.md
  openapi/               OpenAPI 3.0
  json-schema/           JSON Schema 2020-12
  mermaid/               Mermaid flowchart

classes/highlighters/    подсветка ЯРБП, XML, code-блоков и ссылок
modules/
  FileManager.js         файлы, примеры, localStorage, импорт/экспорт
  ColorScheme.js         цвета токенов и фон редактора
  CommentToggler.js      Ctrl+/
  LineMover.js           Ctrl+Shift+↑/↓
  AutoIndent.js          Enter с отступом
  AppUpdate.js           блок «Обновление приложения»: штамп версии и перекачка
                         статики мимо кэша (`cache: 'reload'`)
  SettingsMenu.js        меню «Настройки» из шестерёнки: попап у кнопки,
                         Escape, клик мимо
```

Направление зависимостей: `app.js → converters/registry.js / suggestions /
modules`; конвертер → `converters/shared` и `core`; все могут использовать
`utils`. `core` не зависит от конвертеров и DOM. Конвертер не импортирует
чужой каталог `converters/<id>/`: общий код поднимается в `converters/shared/`.

Контракт конвертера и чек-лист — [`converters/README.md`](converters/README.md).
Правила линтера и CLI — [`lint/README.md`](lint/README.md).
