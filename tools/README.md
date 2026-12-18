# `tools`

Утилиты командной строки. В рантайм редактора не входят; общая зависимость —
Python 3 и стандартная библиотека.

| Файл | Роль |
| --- | --- |
| `yarbp_lint.py` | линтер и автоформаттер: `--json`, `--fix`, `--fix-dry-run`, `--stdin`, `--list-rules`; нужен Chrome/Edge |
| `openapi2yarbp.py` | OpenAPI JSON → разметка `! как openapi` |
| `schema2yarbp.py` | JSON Schema → разметка `! как схема` |
| `yarbp_text.py` | общие правила кавычек и экранирования для импортёров |
| `stamp_version.py` | штамп выкладки: пишет `src/version.json` и `src/manifest.json` для кнопки «Обновить приложение» в меню «Настройки» (`--check` — сверить) |

## Импортёры

Обратные конвертеры поддерживают ровно то, что умеет прямой конвертер.
Неподдерживаемое не теряется молча: предупреждение уходит в stderr.

```powershell
python tools/openapi2yarbp.py spec.json
python tools/openapi2yarbp.py spec.json -o case.yarbp
python tools/openapi2yarbp.py spec.json --check case.yarbp

python tools/schema2yarbp.py schema.json
python tools/schema2yarbp.py schema.json -o case.yarbp
python tools/schema2yarbp.py schema.json --check case.yarbp
```

Код возврата: `0` — ок, `1` — файл не читается/не JSON, `2` — нечего
импортировать.

## Линтер

```powershell
python tools/yarbp_lint.py file.yarbp
python tools/yarbp_lint.py notes/cases/*.txt --json
python tools/yarbp_lint.py file.yarbp --fix-dry-run
python tools/yarbp_lint.py file.yarbp --fix
python tools/yarbp_lint.py --stdin
python tools/yarbp_lint.py --list-rules
```

CLI запускает те же ES-модули `src/js/lint/` в headless-браузере. Устройство и
правила — [`src/js/lint/README.md`](../src/js/lint/README.md).

## Тесты

```powershell
python tests/openapi2yarbp/run_tests.py
python tests/schema2yarbp/run_tests.py
```
