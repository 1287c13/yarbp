# Модули автораскладки BPMN

Каталог `layout/` — точка входа раскладки BPMN. `BpmnDiGenerator.recalculateDi`
не знает про конкретный алгоритм: он зовёт `generateLayout(model)` из
`layout/index.js`, а тот выбирает модуль **по процессу** — атрибутом
`.алгоритм-автораскладки`.

```yarbp
! как БПМН

процесс = Заявка .алгоритм-автораскладки bpmn.io
  событие = Старт
  ...
```

| Значение `.алгоритм-автораскладки` | Модуль |
| --- | --- |
| не задано, `yarbp`, `ярбп` | `yarbp/BpmnLayoutGenerator.js` — собственная раскладка ЯРБП (алгоритм по умолчанию) |
| `bpmn.io`, `bpmn-io`, `bpmnio`, `бпмн.ио`, `бпмн-ио` | `bpmnio/BpmnIoLayoutGenerator.js` — порт `bpmn-io/bpmn-auto-layout@1.3.0` |

Неизвестное значение — предупреждение конвертера и раскладка ЯРБП (как у
неизвестного `.тип`). Разные процессы одного документа могут быть на разных
алгоритмах: `generateLayout` группирует процессы по модулю и каждому модулю
передаёт только его процессы (`options.processes`).

## Контракт модуля раскладки

Модуль — ES-модуль без зависимостей, экспортирует класс:

```js
new ModuleClass(model, options).generate()
```

- `model` — `BpmnDefinitions` (`shared/bpmnModel/BpmnModel.js`);
- `options.processes` — подмножество `model.processes`, которое раскладывает
  этот вызов (без опции — все процессы модели);
- `generate()` заполняет **геометрию** модели и не меняет семантику (id, теги,
  состав, потоки):
  - `node.bounds` (`{ x, y, width, height }`), `node.labelPos` (рамка подписи
    снаружи фигуры; у задачи/подпроцесса подпись внутри — `null`);
  - `flow.waypoints` (`[ [x, y], … ]`), `flow.labelPos` (у именованного потока);
  - `lane.bounds` (листья `process.lanes`), `process.bounds` (пул);
  - содержимое подпроцесса — в абсолютных координатах внутри его рамки.

Всё остальное (артефакты, выравнивание message flow, стек пулов, рамки групп,
подписи артефактов) делает общий конвейер `BpmnDiGenerator.recalculateDi` —
он одинаков для обоих модулей. Поэтому `bpmnio` не обязан повторять наши
конвенции (коридоры сообщений, подписи-контент и т. д.); исключение —
`fixBoundaryBounds`: у алгоритма ЯРБП кружок граничного события ставит
`attachBoundaryParams`, у порта bpmn.io — сам порт, и пост-пасс его не трогает.

## Что где

| Файл | Роль |
| --- | --- |
| `index.js` | реестр модулей (`LAYOUT_MODULES`), `layoutAlgorithmOf`, `generateLayout` |
| `layoutConfig.js` | числа раскладки ЯРБП (общие: отступы, поля, message flow) |
| `layoutUtils.js` | размеры текста, `simplifyWaypoints`, ассоциации — общие |
| `yarbp/BpmnLayoutGenerator.js` | собственная раскладка: сетка, трассы, подписи, пул |
| `bpmnio/Grid.js` | порт `Grid` из `bpmn-auto-layout@1.3.0` |
| `bpmnio/connectElements.js` | порт маршрутизации связей (`connectElements`, `ensureExitBottom`) |
| `bpmnio/BpmnIoLayoutGenerator.js` | порт алгоритма: DFS-сетка, посадка фигур, подписи, пул/дорожки |

Решение о порте — `D75`, разбор и ограничения — `notes/bpmn-autolayout/11-bpmnio-module.md`.
