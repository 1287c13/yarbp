# `tools`

Утилиты командной строки и вспомогательные серверы. В рантайм редактора не
входят.

| Файл | Роль |
| --- | --- |
| `openapi2yarbp.py` | OpenAPI JSON → разметка `! как openapi` |
| `schema2yarbp.py` | JSON Schema → разметка `! как схема` |
| `yarbp_text.py` | общие правила записи значений для двух импортёров выше |
| `yarbp_lint.py` | линтер/автоформаттер: `--json`, `--fix`, `--fix-dry-run`, `--stdin`, `--list-rules` |
| `stamp_version.py` | штамп выкладки: пишет `src/version.json` и `src/manifest.json` для кнопки «Обновить приложение» в меню «Настройки» (`--check` — сверить) |

Мок формы ТСД переехал вместе с конвертером:
`src/js/converters/flexforms/tools/flexforms_mock_server.py`.

Оба импортёра поддерживают `--check <файл>`: сравнить результат с уже
закоммиченным кейсом, не перезаписывая его.
