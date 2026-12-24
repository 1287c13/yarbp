# Конвертеры ЯРБП: структура и контракт

Этот каталог — единственное место, где живёт код конкретных конвертеров.
Правило простое:

> Всё, что относится к одному конвертеру и не переиспользуется другими,
> лежит в `converters/<id>/`. Всё, что переиспользуется двумя и более
> конвертерами, лежит в `converters/shared/`.

Ядро (`core/`), общие утилиты (`utils/`) и редакторские подсветки
(`classes/highlighters/`) остаются вне каталога конвертеров: они не являются
реализацией конкретного формата.

## Дерево

```text
src/js/converters/
  README.md                 этот контракт
  contract.js               defineConverter(): валидация описания
  registry.js               карта «имя директивы → конвертер»
  shared/                   только код, общий для 2+ конвертеров
    renderer.js             базовый класс рендерера панели
    xmlConverter.js         AST → XML; сериализацию наследует конвертер html
    DiagnosticsStatusRenderer.js
    JsonDocumentRenderer.js JSON-документ + строка диагностики
    XMLHighlighter.js       XML + BPMN
    schemaFields.js         общая схема полей
    bpmnModel/              модель BPMN
  lexer/                    лёгкий отладочный конвертер
    index.js
    renderer.js
  ast/                      лёгкий отладочный конвертер
    index.js
    renderer.js
  json/                     типовой лёгкий конвертер
    index.js
    converter.js
    renderer.js
  xml/
  html/                     HTML-страница (наследует XML-сериализацию)
    index.js
    converter.js            AST → HTML-страница
    dictionary.js           двуязычный словарь тегов и атрибутов
    suggestions.js          подсказки из словаря
    renderer.js             предпросмотр в iframe хоста
    README.md
  protobuf/
  ui/                       UI-макет формы (не ТСД)
    index.js
    converter.js            AST → IR
    markup.js               IR → HTML
    styles.js
    runtime.js
    generator.js
    exporter.js
    renderer.js
    suggestions.js
    README.md
  xpm/
  openapi/
  json-schema/
  mermaid/
  bpmn-di/
    index.js
    converter.js
    renderer.js
    suggestions.js
    serializeBpmn.js
    BpmnDiGenerator.js
    BpmnDiagram.js
    layout/
      index.js
      algorithms.js
      dibpmn/              порт bpmn-di-generator.py
    README.md
  flexforms/                форма ТСД
    index.js
    converter.js
    renderer.js
    page.js
    markup.js
    runtime.js
    styles.js
    mock-server.js
    suggestions.js
    tools/                  конвертер-специфичные утилиты (Python-мок)
    CONTRACT-1C.md          контракт конфига для расширения 1С
    README.md
```

## Обязательный контракт

### 1. `index.js` — паспорт конвертера

```js
import { defineConverter } from '../contract.js';
import { JSONRenderer } from './renderer.js';

export const jsonConverter = defineConverter({
  id: 'json',                       // стабильный id, kebab-case
  names: ['json', 'джейсон'],       // алиасы после `! как`
  title: 'JSON',
  description: 'AST → JSON-документ.',
  renderer: JSONRenderer,           // лёгкий: класс сразу
});
```

Для тяжёлого рендерера вместо `renderer` задаётся ленивый загрузчик:

```js
loadRenderer: () => import('./renderer.js').then(module => module.BPMNRenderer),
```

Правила:

- `id` уникален и совпадает с именем каталога;
- `names` — ровно один English-алиас и максимум один Russian: `['json',
  'джейсон']`. Реестр сам нормализует регистр, пробелы, дефисы,
  подчёркивания и скобки; второй синоним одного языка запрещён
  (`defineConverter` бросит ошибку). Из этого списка строятся подсказки
  `! как/as`, поэтому дубликаты раздваивают меню;
- ровно одно из `renderer` / `loadRenderer`;
- `suggestions` — необязательный словарь подсказок;
- тяжёлый конвертер (BPMN, FlexForms, UI, XPM)
  обязан быть ленивым, иначе он попадёт в первый экран редактора.

«Ленивый» ≠ «по клику»: редактор после первой отрисовки сам догружает рендереры
всех конвертеров фоном (`prefetchFlavors` в `registry.js`). Предзагрузка
параллельная, а не по одному — рендерер тянет свои подмодули цепочкой
(`renderer.js` → `page.js` → `runtime.js`), и последовательный обход складывал
задержки звеньев: при 250 мс до сервера «Форма ТСД» приезжала через десять
секунд, то есть клик по ней почти всегда обгонял предзагрузку. Поэтому у нового
тяжёлого конвертера ничего дополнительно регистрировать не нужно — важно только
не импортировать его рендерер статически из `index.js` (иначе он попадёт в
первый экран и в общий граф модулей редактора).

### 2. `converter.js` — AST → целевой формат

Минимальный контракт:

```js
export class MyConverter {
  constructor(ast, options = {}) { ... }
  convert() { ... }               // строка или объект
  // необязательно:
  warnings = [];                  // [{ line?, message }]
}
```

Требования:

- вход — AST ЯРБП; `converter.js` **не мутирует** AST;
- никакого DOM, `document`, `window`, `innerHTML`;
- диагностика — в `warnings`/`diagnostics`, а не `console.log`;
- конвертер не знает о других конвертерах;
- если двум конвертерам нужна одна логика (например, `XMLHighlighter`),
  она выносится в `shared/`, а не импортируется из соседнего каталога.

### 3. `renderer.js` — вывод в панель результата

```js
import { YarbpBasicRenderer } from '../shared/renderer.js';

export class JSONRenderer extends YarbpBasicRenderer {
  render() {
    const ast = this.parser.getAST();
    ...
  }
}
```

Требования:

- наследует `shared/renderer.js` или общий `shared/*Renderer`;
- конструктор не переопределяется без причины (база принимает
  `lexer, parser, renderTextarea, renderHighlightDiv, syncRenderScroll`);
- `render()` идемпотентен: тот же вход не должен переписывать DOM;
- пользовательские данные экранируются (`escText`/`escAttr`), сырой
  `innerHTML` с ними запрещён;
- `destroy()` нужен, если рендерер создаёт свои панели/таймеры;
- тяжёлый рендерер не должен импортироваться статически из `index.js`.

### 4. `suggestions.js` — словарь подсказок (необязательно)

Формат — как у `SuggestionProvider`:

```js
export const mySuggestions = {
  root:    { blockDoc: 'С чего начать', variants: [...] },
  nodes:   { 'ключ': { blockDoc, variants, values } },
  containers: { 'ключ': { ... } },
  // Директивы конвертера (необязательно): движок добавляет их к общим
  // (`! как`, `! импорт`, …), только когда выбран этот конвертер.
  directives: {
    names:  [{ label: 'моя-директива', insert: 'моя-директива ', doc: '…' }],
    values: { 'моя-директива': { blockDoc: '…', variants: [...] } },
  },
};
```

Словарь относится только к этому конвертеру. Общий движок подсказок живёт в
`src/js/suggestions/` и не меняется при добавлении конвертера. `directives`
описывается в том же формате, что `COMMON_DIRECTIVES` (`names` + `values`), и
виден только при выбранном конвертере; тяжёлые словари (генераторы, рендереры)
в `suggestions.js` импортировать нельзя — словарь грузится при старте редактора.

### 5. `README.md` конвертера (желательно)

Коротко: что за формат, какие узлы поддержаны, ограничения, как проверить.
Пользовательская документация — в `converters.md`.

## Реестр

`registry.js` импортирует **только** `index.js` конвертеров.
`CONVERTER_DEFINITIONS` — единственный манифест регистрации: новый конвертер
добавляется двумя шагами:

1. создать `converters/<id>/` по контракту;
2. добавить его `index.js` в `CONVERTER_DEFINITIONS` в `registry.js`
   (импорт + одна строка в массиве).

Других списков «известных конвертеров» нет: редактор и линтер спрашивают
`findConverter()` (в линтере — через `knownFlavors`/предикат). Поэтому новый
конвертер не требует правок линтера.

`YarbpFlavor` и `prefetchFlavors` — публичный API для `app.js` и тестов;
ломать его сигнатуры нельзя. `flavorData` — это замороженное описание из
`index.js` (`renderer`, `loadRenderer`, `suggestions`, `names`, `id`).

## `shared/`: когда код переезжает туда

`shared/` — не свалка «общего». Туда попадает модуль только при выполнении
одного из условий:

1. его импортируют **два и более** конвертера;
2. это инфраструктура контракта (базовый рендерер, `defineConverter`).

Примеры текущего среза:

| Модуль | Кто использует | Почему shared |
| --- | --- | --- |
| `shared/renderer.js` | все рендереры | база контракта |
| `shared/DiagnosticsStatusRenderer.js` | конвертеры с диагностикой | строка диагностики |
| `shared/JsonDocumentRenderer.js` | конвертеры с JSON-выходом | JSON + warnings |
| `shared/XMLHighlighter.js` | XML, BPMN | подсветка XML |
| `shared/xmlConverter.js` | XML, HTML | общая XML-сериализация (HTML наследует) |
| `shared/schemaFields.js` | конвертеры со схемой полей | общая схема полей |
| `shared/bpmnModel/` | BPMN | общая модель процесса |

Если модуль используется одним конвертером — он обязан лежать в его каталоге,
даже если кажется «общим по смыслу». При появлении второго потребителя модуль
переносится в `shared/` и импорты обновляются.

Запрещено:

- импортировать файлы из `converters/<другой-id>/`;
- складывать новые конвертеры в `classes/`, `renderers/`, `suggestions/`;
- дублировать `bpmnModel` в своём каталоге.

## Тесты и примеры

Контракт тестов:

- собственный набор — `tests/<id>/run_tests.py` (как `tests/flexforms`);
- BPMN — отдельный `tests/bpmn_golden.py` (сверка XML побуквенно, вне `SUITES`);
- UI-паритет — `tests/ui-parity`;
- сценарные/сквозные проверки — `tests/features`, `tests/security`, `tests/files`;
- набор добавляется в `SUITES` в `tests/run_all.py` (если это отдельный runner).

Минимум для нового конвертера:

1. `converter()` на пустом AST/на примере не падает;
2. `renderer` создаётся и `render()` даёт ожидаемый текст/DOM;
3. `! как <алиас>` находит конвертер через `YarbpFlavor`;
4. подсказки (если есть) проходят `parse-after-apply`;
5. экспорт/скачивание (если есть) не содержит пользовательский payload как HTML.

## Чек-лист нового конвертера

- [ ] `converters/<id>/index.js` с `defineConverter`; в `names` один
  English-алиас и максимум один Russian (без дублей после нормализации).
- [ ] `converter.js`: AST → результат, без DOM и мутации AST.
- [ ] `renderer.js`: наследует shared-базу, идемпотентен, экранирует данные.
- [ ] `suggestions.js` (если нужен словарь) и `suggestions` в `index.js`.
- [ ] Тяжёлый рендерер — через `loadRenderer: () => import(...)`.
- [ ] `index.js` добавлен в `CONVERTER_DEFINITIONS` (`registry.js`).
- [ ] `converters/<id>/README.md` с ограничениями.
- [ ] Набор тестов; общий smoke обновлён.
- [ ] `readme.md` (раздел конвертеров) и `src/js/README.md` обновлены.
- [ ] `git diff --check` чист; все наборы тестов зелёные.

Общие подсказки (`SuggestionProvider`, `SuggestionUI`, `contextResolver`,
`commonDirectives`) живут в `src/js/suggestions/`: это движок, а не конвертер.

Документация форматов — [`converters.md`](../../../converters.md); устройство
конкретных конвертеров —
[`bpmn-di/README.md`](bpmn-di/README.md), [`flexforms/README.md`](flexforms/README.md),
[`ui/README.md`](ui/README.md).
