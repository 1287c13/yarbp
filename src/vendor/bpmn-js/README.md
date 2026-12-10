# `vendor/bpmn-js`

Вендорная сборка просмотрщика BPMN — та же библиотека, на которой работает
bpmn.io. Нужна для режима «Схема» в панели результата: конвертер отдаёт DI, эта
библиотека его рисует.

| | |
|---|---|
| Файл | `bpmn-viewer.js` (189 КБ, UMD, минифицирован) |
| Версия | `bpmn-js@17.11.1`, `dist/bpmn-navigated-viewer.production.min.js` |
| Лицензия | MIT, © bpmn.io contributors — https://github.com/bpmn-io/bpmn-js |
| Зачем в репозитории | проект живёт без Node и сборки: один файл подключается `<script>` и грузится **лениво**, только когда пользователь открыл схему |

## Обновление

```powershell
Invoke-WebRequest -UseBasicParsing `
  'https://unpkg.com/bpmn-js@<версия>/dist/bpmn-navigated-viewer.production.min.js' `
  -OutFile src/vendor/bpmn-js/bpmn-viewer.js
```

После обновления — прогнать `python tests/bpmn_golden.py` (шесть кейсов BPMN) и
глазами посмотреть любой кейс в режиме «Схема». Node для этого не нужен: сборка
уже готовая, вендорится как есть.

## Границы

Библиотека **рисует** то, что лежит в DI, и **не раскладывает**. Раскладка —
наша (`BpmnLayoutGenerator`); почему не `bpmn-auto-layout` — см.
`notes/design/bpmn-backlog.md`, запись B-13.
