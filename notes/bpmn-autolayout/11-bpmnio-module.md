# 11. Модуль раскладки bpmn.io (порт bpmn-auto-layout, D75)

Решение D75: алгоритм `bpmn-io/bpmn-auto-layout` портирован в отдельный
модуль раскладки и включается **атрибутом процесса** `.алгоритм-автораскладки
bpmn.io`. Это отмена прежнего запрета («чужой алгоритм раскладки в рантайм не
переносится», B-13) — по прямому решению владельца проекта; алгоритм ЯРБП
остаётся по умолчанию и не меняется.

## Источник

* `bpmn-io/bpmn-auto-layout@1.3.0` — MIT, ESM `dist/index.js` (36 951 байт),
  опубликован в npm как `latest`; в README — «BPMN-specific layered
  algorithm». Версия зафиксирована: 2.0.0-alpha — другой, модульный движок с
  lane-поддержкой, его порт — отдельная задача.
* Зависимости оригинала (`bpmn-moddle`, `min-dash`) не переносились: вход и
  выход у нашего порта — `BpmnModel` (`shared/bpmnModel/BpmnModel.js`), а не
  XML. Никаких `import` из npm/Node в рантайме нет, чистые ES-модули.

## Что перенесено один в один

| Оригинал | У нас |
| --- | --- |
| `class Grid` | `layout/bpmnio/Grid.js` |
| `connectElements`, `getDockingPoint`, `isDirectPathBlocked`, `directManhattanConnect`, `getMaxExpandedBetween`, `ensureExitBottom` | `layout/bpmnio/connectElements.js` |
| `Layouter.createGridLayout`, `handleGrid`, хендлеры `incomingHandler`/`outgoingHandler`/`attacherHandler`, `insertIntoGrid` | `layout/bpmnio/BpmnIoLayoutGenerator.js` |
| `createGridsForProcesses` (`expandGridHorizontally/Vertically`) | там же, `layoutProcess` |
| `generateDi` (фигуры, граничные, связи), `getBounds`, `getDefaultSize` | там же, `generateDi`/`getBounds`/`getAttacherBounds` |
| `drawProcesses` (сдвиг содержимого подпроцесса +50/+40) | там же, `layoutProcess` |

Замены при переносе — только обращения к moddle: `source.di.get('bounds')` →
`source.bounds`; `element.gridPosition` → `this.positions` (Map); `source.grid`
/ `attachedToRef.grid` → `this.grids` (Map контейнер → `Grid`); `element.outgoing`
/ `incoming` (объекты потоков) → `node.outgoing` / `node.incoming` (id) через
`flowById` контейнера. Фигуры — как в оригинале: 100×80 / 50×50 / 36×36;
рамка развёрнутого подпроцесса — `cols × шаг + 100` × `rows × шаг + 80`,
содержимое со сдвигом `width / 2`, `height / 2` (при клетке 150×140 это ровно
50/40 оригинала).

**Шаг сетки уменьшен** против оригинала (150×140) — константы в
`layoutConfig.js`: `bpmnioColumnGap: 20`, `bpmnioRowGap: 36`, клетка = задача
100×80 + зазор (120×116). Вертикальный зазор оставлен больше горизонтального
под подпись граничного события (две строки + сдвиг вниз, см. ниже).

Обратная совместимость деталей: `(attacher.outgoing || []).reverse()` в
оригинале мутирует массив узла — у нас `slice().reverse()` (порядок
`<bpmn:outgoing>` в XML менять нельзя); в `Grid.addAfter/addBelow` добавлен
`return` после ветки `if (!element)`; в `createGridLayout` — страховка от
зацикливания (`limit = nodes.length * 4 + 16`), на корректном графе не
срабатывает.

## Добавлено нашим слоем

bpmn-auto-layout отдаёт XML с DI, наш конвейер работает с `BpmnModel`, поэтому
часть геометрии он не заполняет:

* **Подписи фигур и потоков** (`attachNodeLabels`, `attachFlowLabels`): шлюз —
  над ромбом (`gatewayLabelSize` + `gatewayLabelAbove`), событие — под кружком
  (`eventLabelSize` + `eventLabelGap`), граничное — справа от кружка, поток —
  у середины трассы (`edgeLabelSize`, сбоку от линии). У задачи/подпроцесса
  подпись внутри фигуры — `labelPos` не нужен.
* **Дорожки** (`normalizeLaneRows`, `layoutLanes`): в bpmn-auto-layout 1.3.0
  дорожек нет, и цепочка одной строкой проходит через всех исполнителей —
  полосы дорожек, выведенные из вертикального габарита, резали ряд пополам и
  давали нулевые высоты. Теперь после DFS каждая строка режется на серии
  подряд идущих узлов одной `.роль`, серии собираются в порядке `process.lanes`
  (сверху вниз) — каждая дорожка занимает свои строки, полосы непересекающиеся
  и с положительной высотой. Вертикальные габариты дорожек — по узлам и
  подписям, разделитель — середина зазора.
* **Пул** (`finalizeProcess`): контент сдвигается на `contentPadding` (слева +
  `laneLabelWidth` при дорожках), пул — `x = -poolElemShift`, ширина
  `gridW + poolElemShift`, высота — по контенту и имени пула
  (`splitPoolName`/`poolNameHeight`), как в `updatePool` ЯРБП.
* **Подпись граничного события** (`boundaryLabelPos`, `adjustBoundaryLabelSide`)
  — справа от кружка и ниже его центра (`bpmnioBoundaryLabelOffsetY: 4`,
  `bpmnioBoundaryLabelGap: 18`): по центру кружка текст ложился на нижнюю грань
  владельца и линию message flow (`ensureExitBottom` огибает подпись снизу,
  `bpmnioBoundaryLabelClearance`). Если коридор ветки идёт справа (вертикаль на
  `sourceMid.x + CELL_WIDTH / 2`), подпись уточняется на левую сторону.
* **Все процессы документа:** оригинал раскладывает только процесс первого
  участника collaboration, наш модуль — каждый процесс своего набора
  (`options.processes`).
* **Артефакты, message flow, группы, стек пулов** — общий конвейер
  `BpmnDiGenerator.recalculateDi`: он работает по итоговой геометрии модели и
  для обоих алгоритмов одинаков. `fixBoundaryBounds` (постановка кружка по
  правилам ЯРБП) для алгоритма `bpmn.io` пропущен: кружок ставит порт
  (`getAttacherBounds` — по центру нижней грани владельца).

## Модули и контракт

`layout/` (см. `layout/README.md`):

* `layout/index.js` — `LAYOUT_MODULES` (`yarbp`, `bpmn.io`), `layoutAlgorithmOf`,
  `generateLayout(model)`: группирует процессы по модулю и вызывает
  `new Module(model, { processes }).generate()`;
* `layout/yarbp/BpmnLayoutGenerator.js` — прежняя раскладка, перенесена как
  есть (импорты поправлены); в конструкторе появилась опция `processes`;
* `layout/bpmnio/BpmnIoLayoutGenerator.js` + `Grid.js` + `connectElements.js` —
  порт; в `layoutConfig.js` / `layoutUtils.js` (уровнем выше) — общие числа и
  утилиты.

`BpmnDiGenerator` получает геометрию через `generateLayout(model)`; ключ кэша
раскладки включает `process.layoutAlgorithm` (иначе снимок одного алгоритма
применился бы к другому).

## Модель и язык

* `.алгоритм-автораскладки` — новый ключ `ATTRIBUTE_KEYS`
  (`shared/bpmnModel/definitions.js`), читается в `buildProcess`:
  канонические значения `yarbp` (по умолчанию) и `bpmn.io`; алиасы —
  `ярбп`, `bpmn-io`, `bpmnio`, `бпмн.ио`, `бпмн-ио`. Неизвестное значение —
  предупреждение конвертера и алгоритм по умолчанию. **Наследуется между
  процессами** (как `.роль` между узлами): объявленный у первого процесса,
  действует на все следующие процессы без своего атрибута; явный атрибут
  переключает алгоритм со своего процесса.
* `process.layoutAlgorithm` (`BpmnModel.js`) — канонический id (или `null`,
  если атрибут не объявлен нигде).
* Подсказка `.алгоритм-автораскладки` добавлена в `suggestions.js` (узел
  `процесс`, значения — из `LAYOUT_ALGORITHM_VALUES`).

## Проверка

* `python tests/bpmn_golden.py` — **11 из 11**: кейсы 1–9 не изменились
  (алгоритм по умолчанию тот же), `10.txt` — процесс с
  `.алгоритм-автораскладки bpmn.io` (цепочка, шлюз с веткой, два события),
  `11.txt` — наследование атрибута вторым процессом, две дорожки, граничное
  событие с подписью.
* `python tests/run_all.py` — зелёный (структура: относительные импорты,
  контракт каталогов конвертеров).

## Известные ограничения порта

* Подписи не разводятся алгоритмом (bpmn.io верстает их сам): длинная подпись
  шлюза/события может налечь на соседа — это ожидаемое поведение «как в
  bpmn.io», а не дефект раскладки ЯРБП (инварианты §4.5 SKILL к этой раскладке
  не применяются).
* Коридоры message flow не резервируются сеткой — трассы связи считает
  `messageFlowRoutes` (D71) уже по итоговым фигурам.
* `bpmn-auto-layout` 2.x (alpha) — другой движок; обновление порта = отдельный
  пункт бэклога.
