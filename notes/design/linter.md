# Линтер ЯРБП: план разработки

> Статус: **MVP реализован** 2026-11-29 в ветке `feature/linter`.
> Связанные пункты: `F-4` (форматтер/линтер), `U-1` (панель диагностики),
> `T-11` (манифест диалекта), `F-1` (CLI/LSP). Исходный контекст —
> `refactoring.md` §6–§9 и `notes/backlog.md` (Q3-06).

## 1. Цель и не-цели

**Цель.** Один детерминированный проход по документу, который собирает все
проблемы — от синтаксиса до ссылок и ключей флейвора — и отдаёт их:

- в редактор: панель «Проблемы», подчёркивания, счётчик, переход к строке;
- в CLI: `yarbp lint` с кодами возврата, JSON и безопасными автоисправлениями;
- в CI/pre-commit: проверка примеров и документации без запуска браузера
  (или через существующий browser-harness, пока Node не разрешён).

**Не-цели.**

- Не заменять конвертеры и не выполнять их работу: линтер **агрегирует** их
  предупреждения, а не переписывает конвертацию.
- Не быть форматтером: автофиксы только безопасные (пробелы/отступы), полный
  `fmt` — отдельный пункт F-4.
- Не делать type-checking языка за пределами манифеста флейвора.
- Не добавлять runtime-зависимостей и сетевых вызовов.
- Не «исправлять» семантику молча: удаление узлов, перестановки и изменение
  литералов — только вручную.

## 2. Что уже есть (использовать, не дублировать)

| Источник | Формат | Что даёт |
| --- | --- | --- |
| `YarbpLexer.diagnostics` | `{message, start}` | пустое значение, незакрытая кавычка/код, недопустимый символ, неизвестный префикс |
| `tokens[].error` / `UNPARSED` | токен | точная позиция и фрагмент синтаксической ошибки |
| `YarbpParser.lastDiagnostics` | `{message, start}` | макросы, подстановки, импорт, сахар, дубли директив |
| `UIGenerator.diagnostics()` | `{level, code, text, path}` | неизвестные ключи UI, `code-language`; **линии пока нет — нужно добавить** |
| converter `warnings[]` | `{line, message}` / строки | OpenAPI, JSON Schema, Mermaid, BPMN, FlexForms |
| `YarbpFlavor` / registry | `flavorData.id`, names | определение флейвора и его правил |
| suggestions-словари | `nodes[].variants` | временный источник известных ключей до манифеста T-11 |

Уже есть `tests/_harness.py` (поиск Chrome, http.server, `--dump-dom`) —
его можно переиспользовать для CLI без Node, пока не решён вопрос с Node.

## 3. Принципы

1. **Один лексер и один парсер.** Линтер получает уже собранные токены/AST,
   не делает второй проход по тексту.
2. **Стабильные ID правил.** `core/duplicate-id`, `ui/dangling-ref` и т.п.
   Меняются только с версией/алиасом; сообщения — по-русски, ID — латиницей.
3. **Severity:** `error` — документ не собирается/данные теряются;
   `warning` — соберётся, но вероятно не то; `info` — стиль/подсказка.
4. **Правила не падают.** Исключение в правиле — диагностика `lint/internal`,
   остальные правила продолжают работу.
5. **Конвертерные warning’и не дублируются.** Если источник — конвертер,
   у диагностики `source: 'converter'`, а не второй rule.
6. **Всё офлайн, без зависимостей.** Правила — чистые функции над AST/токенами.

### 3.1. Линтер и конвертеры: где граница

Ядро линтера **не импортирует** `converters/registry` и ничего не знает про
ТСД, UI, BPMN или OpenAPI. Это проверяется архитектурно:

- `src/js/lint/*` зависит только от `core/*` (лексер/парсер) и собственных
  правил;
- `core/unknown-flavor` включается, только если хост передал
  `knownFlavors` — массив имён **или предикат** `name => boolean`. В редакторе
  это `findConverter` из registry (проверка в момент линта), в CLI — флаг
  `--known-flavors`. Без списка/предиката правило молчит;
- новый конвертер, добавленный в `CONVERTER_DEFINITIONS`, автоматически
  становится известным линтеру: отдельного списка флейворов в линтере нет;
- flavor-паки (`ui/*`, `tsd/*`, `bpmn/*`) — **опциональные** модули,
  подключаемые хостом; в текущем MVP их нет.

Поэтому автор нового конвертера **не правит линтер**: он получает core-правила
и форматтер бесплатно. Если ему нужны свои проверки, он добавляет
`lint`-провайдер к своему конвертеру (или отдельный flavor-пак) — по тому же
принципу, как сейчас отдаёт `warnings[]`/`diagnostics()`. Контракт провайдера:

```js
// converters/<id>/index.js (эскиз, следующий этап)
lint: ({ text, tokens, ast }) => [
  { ruleId: '<id>/unknown-key', severity: 'warning', message: '…',
    line: 12, column: 5, path: '…', fix: null }
]
```

Линтер нормализует эти диагностики и не знает их семантику. Если конвертер не
предоставил провайдер, это не ошибка: работают core/style/formatter.

## 4. Архитектура

```text
src/js/lint/
  index.js          lint(text, options) -> report; единственная точка входа
  linter.js         lexer → parser → rules → normalize → dedupe → sort
  report.js         модель отчёта, line/column, summary
  diagnostics.js    нормализация lexer/parser/UI/converter warning’ов
  config.js         defaults, .yarbp-lint.json, severity, disable-комментарии
  registry.js       метаданные правил: id, title, severity, fixable, docs
  fix.js            безопасные edits, применение с конца, идемпотентность
  rules/
    core/           синтаксис, директивы, id, ключи, макросы, числа, табы
    style/          отступы, пробелы, final newline, длина строки
    flavor/         ui.js, flexforms.js, bpmn.js, openapi.js, schema.js, ...
  README.md         как добавить правило и не сломать отчёт
```

**Поток:**

```text
text
  → YarbpLexer (токены + diagnostics)
  → YarbpParser (AST + lastDiagnostics)
  → core-правила по токенам/AST
  → flavor-правила по AST + suggestions/manifest
  → нормализация уже существующих diagnostics конвертеров (если флейвор известен)
  → дедупликация (ruleId + offset + message)
  → сортировка по offset, severity
  → report
```

**Никакого DOM в `src/js/lint/`.** Панель и подчёркивания — отдельный слой
`src/js/ui/lintPanel.js` (или расширение U-1), чтобы ядро работало в CLI.

## 5. Модель отчёта

```js
{
  version: 1,
  flavor: 'ui' | 'flexforms' | 'bpmn' | null,
  diagnostics: [{
    ruleId: 'core/duplicate-id',
    severity: 'error' | 'warning' | 'info',
    message: 'Идентификатор «ops» объявлен дважды',
    line: 12, column: 5,        // 1-based
    endLine: 12, endColumn: 12, // опционально
    offset: 123, length: 7,
    path: 'форма.группа[0]',    // опционально
    source: 'rule' | 'lexer' | 'parser' | 'converter',
    fix: { title: 'Удалить пробелы', edits: [{start, end, text}] } | null
  }],
  summary: { error: 1, warning: 3, info: 0, fixable: 1 }
}
```

- Для `{message, start}` позиция считается по индексу строк (один проход).
- Для converter `{line, message}` колонка = 1, `offset` — начало строки.
- Для UI `{level, code, text, path}` нужно добавить `position` в конвертере
  (это часть U-1); до этого — `line: null`, `path` сохраняется.
- `--json` отдаёт этот объект как есть; `--format sarif` — позже.

## 6. Правила

### 6.1. Ядро языка (`core/*`, MVP)

| ID | Severity | Что проверяет | Источник |
| --- | --- | --- | --- |
| `core/unparsed` | error | фрагмент, который лексер не разобрал (fallback) | `UNPARSED` |
| `core/unterminated-quote` | error | незакрытая кавычка | lexer |
| `core/unterminated-code` | error | незакрытый фрагмент кода | lexer |
| `core/empty-key` | error | `.` без имени | lexer |
| `core/unknown-prefix` | error | неизвестный префикс (`!..` и т.п.) | lexer |
| `core/invalid-char` | error | недопустимый символ | lexer |
| `core/empty-value` | warning | `expected value`; типизированное пустое — легально | lexer |
| `core/unknown-flavor` | error | `! как <имя>` не найден в registry; панель не должна оставаться со старым результатом | `YarbpFlavor` |
| `core/multiple-flavors` | warning | несколько `! как`; работает первая | токены |
| `core/directive-scope` | warning | `! разбор-сахара`/`! импорт`/`! отключить идентификаторы` не на нулевом отступе | `isRootDirective` |
| `core/duplicate-id` | warning | два узла с одинаковым `#id` — ссылки неоднозначны | AST |
| `core/duplicate-key` | warning | одинаковые ключи в одном объекте — **только для JSON-флейвора** (`json`/`джейсон`): JSON потеряет один; в AST/XML дубли — норма | AST |
| `core/macro-recursion` | error | рекурсивный/взаимно-рекурсивный макрос (после C-1) | parser |
| `core/macro-missing-arg` | warning | в макросе нет аргумента | parser |
| `core/substitution-missing` | warning | нет ключа для `(( имя ))` | parser |
| `core/substitution-cycle` | error | циклическая подстановка (после C-2) | parser |
| `core/import` | error/warning | файл/объект не найден, неоднозначен, self, цикл/глубина | parser/resolver |
| `core/sugar` | warning | malformed/дубль `разбор-сахара`, лишние сегменты, явное свойство важнее | parser |
| `core/number` | warning | неоднозначный литерал (`Infinity`, `0x10`, `007`, `1e999`); после C-3 | parser |
| `core/tab-in-value` | warning | таб внутри quoted/bare значения меняет данные; после C-4 | lexer |
| `core/bom` | info | BOM в начале файла; после C-8 | текст |

### 6.2. Стиль (`style/*`, opt-in, кроме трёх базовых)

| ID | По умолчанию | Что чинит |
| --- | --- | --- |
| `style/trailing-whitespace` | warning | пробелы в конце строки — **fixable** |
| `style/whitespace-only-line` | warning | строка только из пробельных символов — **fixable** |
| `style/final-newline` | warning | нет перевода строки в конце — **fixable** |
| `style/tab-indent` | warning | таб в отступе (не в значении) — **fixable** |
| `style/line-length` | off | длинная строка (настраиваемый лимит) |
| `style/spaces` | off | несколько пробелов между ключом и значением (может быть выравниванием) |
| `style/quotes` | off | предпочтение кавычек/бэрвордов |
| `style/blank-lines` | off | больше N пустых строк подряд |

Ширина отступа **не проверяется**: язык не требует кратности двум,
отступ задаёт только вложенность. `style/indent` удалён. Автоформаттер может
канонизировать отступ по своему `indentWidth` (по умолчанию 2) — это стиль
инструмента, а не требование языка.

Важно: `style/tab-indent` не трогает табы **внутри значений** — это данные
(C-4). Автофикс меняет только ведущие пробелы строки.

### 6.3. Флейворы (`ui/*`, `tsd/*`, `bpmn/*`, …)

Правила включаются по `! как`; без флейвора — только `core` и `style`.

**UI-форма (MVP после ядра):**
- `ui/unknown-key` — ключ, который `UIGenerator.diagnostics()` уже не знает;
- `ui/code-language` — `.код` не на JS (уже есть `code-language`);
- `ui/dangling-ref` — `.навигация`, `.проверить`, `..источник`/`..приемник`
  ссылаются на несуществующий `#id`;
- `ui/duplicate-id` — два элемента с одним `#id` (общий `core/duplicate-id`
  может быть достаточным; отдельный ID — если нужна разная severity);
- `ui/bad-enum` — `.направление`, `.ширина`, `.тип-проверки`, `.цель-проверки`
  вне известных значений;
- `ui/button-without-action` — info: кнопка без действия не рисуется
  (осознанное поведение, но полезно подсветить).

**Форма ТСД (`tsd/*`):**
- `tsd/unknown-key` — неизвестный ключ по словарю `flexFormsSuggestions`;
- `tsd/dangling-receiver` — `.приемник`/`..приемник`/`.вызывать` на несуществующий id;
- `tsd/duplicate-id` — повтор `ид` поля/операции;
- `tsd/bad-url` — `.хук`/`.урл` не URL и не относительный путь;
- `tsd/empty-handler` — пустой `код` обработчика (есть warning в `page.js`);
- `tsd/subscription-format` — `..подписки` без `Справочник.Имя`/`Документ.Имя`;
- `tsd/missing-client-type` — нет `типКлиента` (warning конвертера).

**BPMN/OpenAPI/JSON Schema/Mermaid/XPM** — сначала **агрегировать** уже
существующие `warnings[]` конвертеров (`bpmn/…`, `openapi/…` и т.д.), затем
добавлять то, чего конвертер не проверяет (недостижимые узлы, ссылки XPM,
неизвестные ключи по манифесту).

### 6.4. Ссылки между файлами

`import/missing`, `import/ambiguous`, `import/self`, `import/cycle`,
`import/duplicate-object` — на основе `FileManager.resolveImport` и
`parseImportedFile`. В редакторе резолвер уже есть; в CLI нужен каталог
файлов (пока — один файл или `--file-catalog`).

**MVP-граница:** `core` + три базовых `style` + `ui`/`tsd` unknown-key и
dangling-ref. Остальное — этапами, чтобы не выпустить шумный линтер.

## 7. UX и интерфейсы

### 7.1. В редакторе

- Панель «Проблемы» (развитие U-1): список `severity + ruleId + сообщение +
  строка:колонка`; клик ставит каретку и подсвечивает диапазон; фильтр
  error/warning/info; группировка по файлу — позже.
- Подчёркивания в слое подсветки: error — красная волна, warning — жёлтая,
  info — точки/приглушённо. Не заменять существующий `ide-code-unparsed`.
- Счётчик в статусе: `2 ошибки · 5 предупреждений`; при отсутствии проблем —
  зелёная галочка/«нет проблем».
- Линт запускается после парсинга в `updateViews` (без второго прохода), с
  debounce как у подсветки; на больших документах — после паузы.
- Quick fix: лампочка/`Alt+Enter` для fixable-правил; применение через
  `setRangeText`/`execCommand`, чтобы работал нативный undo.
- Настройки: включение/выключение правил, severity, `lintOnType` (по
  умолчанию да), `lintOnSave` (для файлового сценария).

### 7.2. CLI

Целевой интерфейс:

```text
yarbp lint <файлы/glob> [--json] [--fix] [--fix-dry-run]
          [--rule id] [--ignore id] [--config path]
          [--flavor auto|ui|tsd|bpmn|...] [--known-flavors json,xml]
          [--stdin] [--list-rules]
```

- Код возврата: `0` — чисто; `1` — есть warning (настраивается
  `warningsAreErrors`); `2` — есть error/не удалось прочитать файл.
- Человеческий формат: `file.yarbp:12:5: warning core/duplicate-key: …`.
- `--json` — объект из §5; `--format sarif` — после MVP (GitHub code scanning).
- `--fix` применяет только безопасные правки; `--fix-dry-run` печатает diff.
- `--list-rules` — ID, severity, fixable, короткое описание.

**Две реализации одного ядра (решение до MVP):**

| Вариант | Плюсы | Минусы |
| --- | --- | --- |
| **Node CLI** `tools/yarbp_lint.mjs` | быстрый, стандартный, тот же core, база для LSP | нужен dev-only Node (сейчас его нет в toolchain) |
| **Browser bridge** `tools/yarbp_lint.py` + `tests/lint/lint.html` | без Node, использует уже обязательный Chrome и `_harness` | медленно, нужен локальный http.server, сложнее с файлами вне repo |

Рекомендация: **MVP — browser bridge**, чтобы линтер заработал без изменения
политики «Node не нужен»; при принятии dev-only Node (T-5/F-1) добавить
тонкий Node CLI и LSP поверх того же `src/js/lint/index.js`.

### 7.3. Конфиг и подавление

`.yarbp-lint.json` в корне проекта:

```json
{
  "extends": ["core", "style"],
  "flavor": "auto",
  "rules": {
    "core/duplicate-key": "error",
    "style/line-length": "off",
    "ui/button-without-action": "info"
  },
  "ignore": ["notes/archive/**"],
  "warningsAreErrors": false
}
```

- Точечное подавление — комментариями (язык не меняем):
  `--- yarbp-lint-disable core/duplicate-key` — текущая строка/узел;
  `--- yarbp-lint-disable-next-line …` — следующая;
  `--- yarbp-lint-enable …` — вернуть.
- В CLI: `--rule`, `--ignore`, `--config`; конфиг ищется вверх от файла.
- Неизвестный rule ID в конфиге — ошибка конфигурации (не молчание).

### 7.4. Автофиксы

- Только `style/trailing-whitespace`, `style/whitespace-only-line`,
  `style/final-newline`, `style/tab-indent`.
- Модель: `fix.edits = [{start, end, text}]`; применяются с конца, чтобы
  не сдвигать offsets; результат идемпотентен.
- `--fix` не трогает семантику: не удаляет дубли ключей, не меняет числа,
  кавычки, порядок узлов и `#id`.
- В редакторе — quick fix по одному; массовый fix — только по кнопке.

### 7.5. Интеграция

- `src/js/lint/index.js` — единственная точка входа для редактора, CLI и LSP.
- `updateViews` передаёт уже полученные `tokens`/`ast`; линтер не вызывает
  `tokenize`/`getAST` повторно.
- `tests/lint` — новый набор: браузерный runner + Python `run_tests.py`.
- `run_all.py` — добавить `lint` в список наборов.
- Пример pre-commit/CI (после CLI):
  `python tools/yarbp_lint.py notes/cases/*.yarbp --json`.

## 8. Тесты и производительность

### 8.1. Набор `tests/lint`

- `tests/lint/cases/<rule>/input.yarbp` + `expected.json` — по одному
  позитивному и негативному кейсу на правило; отчёт сравнивается стабильно
  (сортировка/дедупликация уже в ядре).
- `tests/lint/lint.html` — браузерный runner: настоящие lexer/parser/линтер.
- `tests/lint/run_tests.py` — `_harness.py`, плюс проверки CLI (коды возврата,
  `--json`, `--stdin`, `--fix-dry-run`, `--list-rules`).
- Матрица: все `notes/cases` и встроенные примеры — **0 error**; warning’и
  либо 0, либо в явном baseline-файле с причиной. Новый warning — падение.
- Подавление: `disable`, `disable-next-line`, `enable`, неизвестный rule ID.
- Автофикс: идемпотентность, AST после fix эквивалентен (кроме пробелов).
- Импорт: missing/ambiguous/self/cycle — с файловым каталогом и без.
- Отчёт: `line/column` для lexer/parser/UI/converter; нет `NaN`/`undefined`.
- `run_all.py`: новый набор `lint` (13-й).

### 8.2. Производительность

- Линтер не делает второй `tokenize`/`getAST`; только обход токенов/AST.
- 1000 строк — ≤50 мс; 5000 строк — ≤200 мс (тот же стенд, что perf).
- В редакторе — после парсинга и с debounce; на больших документах не
  запускать на каждом кадре.
- Кэш: результат зависит от `(tokens, ast, flavor, config)`; при том же
  входе — переиспользовать; при изменении — только затронутые правила
  (позже, вместе с P-12).
- Память: отчёт не хранит копии AST/текста; только offsets и короткие строки.

## 9. Этапы и приёмка

| Этап | Срок | Состав | Результат |
| --- | --- | --- | --- |
| **0. Ядро отчёта** | 1–2 дня | `src/js/lint/index.js`, нормализация diagnostics, registry, `core/syntax`+`core/empty-value`+`unknown-flavor`, тесты | `lint(text)` работает в браузере, существующие ошибки не теряются |
| **1. MVP** | 2–3 дня | `core`-правила §6.1, три базовых `style`, панель U-1, browser CLI, `tests/lint`, `run_all` | Линтер в редакторе и CLI; 0 error на примерах; коды возврата |
| **2. Стиль и фиксы** | 2–4 дня | конфиг, disable-комментарии, `--fix`, quick fix, CI-пример | Безопасные автофиксы, настраиваемые severity, документация правил |
| **3. UI/ТСД** | 3–5 дней | `ui/*`, `tsd/*`: unknown-key, dangling-ref, duplicate-id, bad-enum, URL/handler | Ловит битые ссылки и опечатки в самой ценной разметке |
| **4. Остальные флейворы** | 1–2 недели | BPMN/OpenAPI/Schema/Mermaid/XPM warnings, SARIF, LSP, workspace | Единая диагностика по всем конвертерам; CI и VS Code |

**MVP = этапы 0–1.** Полный продуктовый линтер — этапы 2–4.

**Критерии приёмки MVP:**

- все существующие `lexer.diagnostics`, `parser.lastDiagnostics`,
  `UIGenerator.diagnostics()` и `warnings[]` видны в отчёте, без дублей;
- нет второго разбора текста; 1000 строк ≤50 мс;
- на всех `notes/cases` и встроенных примерах — 0 error;
- CLI: `0/1/2`, `--json`, `--stdin`, `--list-rules`; `--fix-dry-run` не меняет файл;
- редактор: панель, переход к строке, счётчик, quick fix для 3 правил;
- `tests/lint` в `run_all`, полный прогон зелёный;
- README правила и `notes/design/linter.md` обновлены.

## 10. Риски и открытые вопросы

**Риски.**

1. **Разные форматы диагностик.** Lexer/parser — `{message,start}`, конвертеры
   — `{line,message}`, UI — `{level,code,text,path}`. Нормализация — первый
   этап; без неё отчёт будет терять позиции.
2. **Node.** CLI/LSP на Node быстрее и стандартнее, но меняет политику
   «Node не нужен». До решения — browser bridge (медленнее, но без Node).
3. **Ложные срабатывания.** Стилевые и flavor-правила включать opt-in;
   на примерах — baseline, новые warning’и только осознанно.
4. **Дубли с конвертерами.** Один источник: если warning пришёл из конвертера,
   линтер не создаёт второй; иначе пользователь видит две одинаковые строки.
5. **C-3/C-4/C-1/C-2.** Правила чисел/табов/циклов нельзя включать до
   соответствующих исправлений — иначе линтер будет ругаться на поведение,
   которое ещё не определено.
6. **Манифест T-11.** До него unknown-key для UI/ТСД опирается на словари
   подсказок; после — на единый manifest, иначе списки разъедутся.
7. **Стабильность ID.** Переименование rule ID ломает конфиги/CI; менять
   только с alias и записью в CHANGELOG.

**Открытые вопросы (решить до этапа 1).**

- Разрешаем ли dev-only Node для CLI/LSP? Если нет — browser bridge навсегда
  или CLI только для файлов внутри репозитория?
- Warning в CI — ошибка по умолчанию или только error?
- Область `#id`: документ или все файлы проекта (workspace)?
- Линт на каждый ввод или только после паузы/сохранения по умолчанию?
- Включать ли `style/*` в `extends` по умолчанию или только `core`?
- Нужен ли SARIF/LSP в MVP или после этапа 3?

## 11. Реализовано (MVP, 2026-11-29)

- `src/js/lint/` — ядро: `lintText` / `lintParsed`, правила `core/*` и
  `style/*`, нормализация lexer/parser-диагностик, стабильные ID.
- `core/unknown-flavor` host-driven: редактор передаёт предикат `findConverter`
  (динамически), CLI — `--known-flavors`; отдельного списка флейворов в
  линтере нет. `CONVERTER_DEFINITIONS` — единственный манифест конвертеров.
- `src/js/lint/formatter.js` — безопасное автоформатирование: trailing
  whitespace, финальный newline, табы в отступе, выравнивание по scope-
  токенам; code-блоки и многострочные значения не трогаются; проверка
  AST-эквивалентности и fallback.
- Редактор: панель `#editor-lint` (все проблемы, клик → каретка),
  кнопка «Формат» в верхней панели и `Shift+Alt+F`; линт идёт после
  парсинга с debounce 120 мс.
- `tools/yarbp_lint.py` — CLI без Node: `--list-rules`, `--json`, `--stdin`,
  `--fix`, `--fix-dry-run`; коды `0/1/2`; внешние файлы копируются во
  временный каталог.
- `tests/lint` — самотесты, корпус 61 файла, CLI, реальный редактор;
  подключён к `run_all.py` (13-й набор).
- Ограничения MVP: flavor-правила UI/ТСД и ссылки ещё не включены; CLI
  запускает браузер (без Node); полный форматтер — следующий этап.



