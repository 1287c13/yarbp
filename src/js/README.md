# Структура `src/js`

```text
app.js                 точка входа редактора: события, отрисовка, оркестрация

core/
  YarbpLexer.js        текст → токены
  YarbpParser.js       токены → AST (ключ, `#id` и тип — отдельные поля узла)
  macroPostprocess.js  раскрытие макросов после парсинга
  languageDirectives.js `! разбор-сахара` (общее правило, имя или путь узла),
                       `! импорт` и `! отключить идентификаторы` / `! disable ids`
                       (AST до конвертеров)

lint/
  index.js             lintText / lintParsed: отчёт по документу
  core.js              правила языка, AST и существующие диагностики
  style.js             стилевые правила (отступы, пробелы, EOF)
  formatter.js         безопасное автоформатирование (кнопка «Формат» / Shift+Alt+F)
  meta.js              ID/severity/fixable правил
  text.js              позиции и защищённые диапазоны code-блоков

utils/
  escape.js            escText / escAttr / escJsonForHtml
  utils.js             общие хелперы: отступы, разбор строк, измерение шрифта
  storage.js           безопасная обёртка localStorage
  Ticker.js            отложенный запуск (кулдаун)

suggestions/
  SuggestionProvider.js  подсказки по контексту, выбор языка `как`/`as`,
                         автофильтр по алфавиту и ранжирование по префиксу;
                         без словаря — только директивы в начале пустого
                         файла и внутри уже распознанной директивы; пока меню
                         не вызвано явно (`force`/`expanded`) отдаёт чип «▼ Alt»;
                         у дописанного ключа (`таблица.редактируемая`) вместо
                         соседних свойств предлагает его значения (`да`/`нет`)
  SuggestionUI.js        DOM-меню: Idle/Hint/List, шапка-контекст и описание
                         варианта, Tab/Alt/Escape, вставка с $0; режим
                         раскрытого меню (`expanded`) держится до Escape/блюра;
                         `replaceTo` — замена текста справа от каретки
  contextResolver.js     контекст AST: parentKey, анонимные объекты, valueStart;
                         слоты `key`/`value`/`type`, `nodeKey`/`atKeyEnd`,
                         значение с новой строки (`keyPosition`)
  commonDirectives.js    общие директивы и стартовый список документа

converters/
  README.md              контракт типового конвертера и чек-лист
  contract.js            defineConverter(): паспорт конвертера
  registry.js            реестр «директива → конвертер», YarbpFlavor,
                         prefetchFlavors
  shared/                код, общий для 2+ конвертеров:
                         renderer.js, DiagnosticsStatusRenderer.js,
                         JsonDocumentRenderer.js, XMLHighlighter.js,
                         schemaFields.js, bpmnModel/
  lexer/ ast/            отладочные виды (токены, AST)
  json/ xml/ protobuf/   лёгкие конвертеры: converter.js + renderer.js
  ui/                    UI-макет формы: converter.js (AST → IR),
                         markup.js (IR → HTML), styles.js, runtime.js,
                         generator.js, exporter.js, renderer.js, suggestions.js
  xpm/ bpmn/ openapi/    конвертеры со словарями/раскладкой
  json-schema/ mermaid/
  flexforms/             форма ТСД: converter.js, renderer.js, page.js,
                         markup.js, runtime.js, styles.js, suggestions.js

classes/
  highlighters/          подсветка ЯРБП, XML-помощник вынесен в
                         converters/shared/XMLHighlighter.js

modules/
  FileManager.js         файлы, примеры, localStorage, импорт/экспорт
  ColorScheme.js         цвета токенов и фон редактора: карточки, готовые схемы карточки, правка текущей темы
  CommentToggler.js      Ctrl+/ — комментарии, маркеры по левому отступу
  LineMover.js           Ctrl+Shift+↑/↓ — перенос строки или блока строк
  AutoIndent.js          Enter — новая строка с отступом текущей строки
  AppUpdate.js           блок «Обновление приложения» в меню «Настройки»:
                         штамп версии и перекачка статики мимо кэша
                         (`cache: 'reload'`)
  SettingsMenu.js        меню «Настройки» из шестерёнки в полосе действий
                         результата: попап у кнопки, Escape, клик мимо
```

Направление зависимостей: `app.js` → `converters/registry.js` /
`suggestions` / `modules`; конвертер → `converters/shared` и `core`;
все могут использовать `utils`. `core` не зависит от конвертеров и DOM.
Конвертер не импортирует чужой каталог `converters/<id>/`; общий код
поднимается в `converters/shared/`. Контракт и порядок добавления нового
конвертера — в [`converters/README.md`](converters/README.md).
Архитектура UI-генератора и действий формы описана в
[гайде](../../readme.md#ui-generator-guide).
