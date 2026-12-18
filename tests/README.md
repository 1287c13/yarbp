# `tests`

Наборы запускаются из корня репозитория (`yarbp/`). Нужны Python 3 и
Chrome/Edge; Node не нужен. Браузер ищется в `YARBP_BROWSER`, затем в `PATH`
(`google-chrome`, `chromium`, `chrome`, `msedge`), затем в стандартных путях
Windows.

```powershell
python tests/run_all.py
python tests/bpmn_golden.py
python tests/run_all.py --list
python tests/run_all.py --json report.json --junit report.xml
```

`run_all.py` — 14 наборов. Раннеры самостоятельные; `--` передаёт аргументы
выбранному набору. Общая обвязка браузерных проверок — `tests/_harness.py`.
BPMN проверяется двумя путями: `tests/bpmn_golden.py` — побуквенная сверка XML
на одиннадцати кейсах из `notes/cases/bpmn-golden` (браузер, в `run_all.py` не
входит); `tests/bpmn-invariants/` — инварианты INV-1…22 по тем же сохранённым
эталонам (`tools/bpmn_invariants.py`, без браузера, входит в `run_all.py`).

| Папка | Что проверяет |
| --- | --- |
| `lexer/` | golden-снимки токенов, AST и рендера на кейсах из `notes/cases` |
| `lint/` | правила линтера, корпус, CLI, панель «Проблемы» и форматтер |
| `security/` | экранирование, CSP, изоляция предпросмотра |
| `files/` | `localStorage`, экспорт/импорт, сохранность файлов |
| `features/` | подстановки, код-блоки, значение с новой строки, UI-рантайм |
| `html/` | HTML-конвертер: XML-наследование, двуязычный словарь, подсказки, пример «HTML» (форма входа), ресайзер |
| `autocomplete/` | сценарии контекстных подсказок; побуквенный ввод BPMN и тяжёлый рендер по тикеру |
| `flexforms/` | ИР формы ТСД, браузерный дым, авторизация, старый синтаксис |
| `openapi2yarbp/` | импорт OpenAPI → разметка |
| `schema2yarbp/` | импорт JSON Schema → разметка |
| `structure/` | контракт каталогов конвертеров, запрет старых путей |
| `ui-parity/` | UI-форма (фикстура `example.yarbp`) против эталона `notes/design/target.html` |
| `perf/` | startup и пайплайн `updateViews`, baseline и порог регрессии |
| `bpmn-invariants/` | инварианты автораскладки BPMN по сохранённым эталонам: новых нарушений нет, реестр известных актуален |

Побуквенная сверка BPMN — `bpmn_golden.py`: рендер XML и сравнение с эталоном
из `notes/cases/bpmn-golden` символ в символ.
Методика производительности — [`perf/README.md`](perf/README.md).

`structure` проверяет, что каждый конвертер есть в `CONVERTER_DEFINITIONS` и
не импортирует соседний каталог. `lint` проверяет правила и CLI.
