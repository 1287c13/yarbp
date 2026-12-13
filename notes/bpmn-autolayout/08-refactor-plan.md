# 08. Рефактор ядра автораскладки: клетка-footprint и один компрессор

**Статус:** план следующей сессии. Ветка `feature/bpmn-layout-cleanup` смерджена в
`main` (fast-forward), Код раскладки на момент плана — `351ed8c` (D63). Номера строк ниже —
по нему; план и промт — D64, после правок искать по именам методов.

**Приёмка на момент плана:**

```powershell
python tests/bpmn_golden.py        # итог: совпало 7 из 7
python tools/bpmn_invariants.py    # 4 известных, 0 новых
```

**Один диагноз.** Порт сохранил компрессор Python (`optimizeLayout`/`shiftElements`),
но потерял резерв клетки: `c = elem.col` (`calcElementGridParams`, 1398). Все
20+ пост-пассов — компенсации этой одной строки. Пока она на месте, удалённый
костыль вырастает заново: причина, которая его вызвала, остаётся.

---

## 1. Рамка

**Цель.** Вернуть универсальный резерв (клетка = footprint, полосы
`content`/`channel`/`framePad`) и оставить после присвоения координат ровно две
операции: `compress(axis)` и `route(edge)`. Специальное исчезает не потому, что
его запретили, а потому что для него не остаётся повода.

**Не цель.** Не переписывать язык (`src/js/core/`), `buildModel`,
`serializeBpmn`. Не менять семантику BPMN. Не «красить» golden пересъёмкой.

**Что сохраняем как находки:** D35 (`eventLabelMaxWidth = 90` — факт о bpmn.io),
D38 (полный разбор стека DFS), D54 (битая связь не выпускается), D56
(параллельные оси message flow), инварианты §4.5 SKILL, `tools/bpmn_invariants.py`
и `tools/bpmn_metrics.py`.

**Критерий успеха.** Семь принятых эталонов совпадают или пересняты по одному
кейсу с таблицей «строка → причина» и приняты человеком; инварианты §4.5
зелёные (известные — с датой и причиной); метрики объясняют каждое изменение;
реестр `06-hack-registry.md` закрыт **удалением методов**, а не пометкой.

---

## 2. Что именно чистим на HEAD

### 2.1. Корни (S — подмена модели)

| # | Где | Что | Почему это корень |
|---|---|---|---|
| S1 | `calcElementGridParams` 1398 | `c = elem.col` | Отменяет уникальную клетку ветки; коллизии по X становятся возможны |
| S2 | 1399 | `r = (lane−1)·B + branch` | Ряд на каждую ветку; дорожка выше нужного → `packLaneRows` |
| S3 | 1057–1074, 4757–4775 | конец → `maxCol+1` **и** `alignEndEventRight` | Два правила на стоки; порождает B-19 |
| S4 | 184–202, 511–573 | `reserveCrossedBands` + 3 прохода + финальный | Feedback-loop по трассам предыдущего прохода |
| S5 | 1097–1127 | `enforceColumnOrder`, 200 итераций | Восстанавливает монотонность, сломанную S1; на обратной связи (цикле) будет двигать цель вправо — в текущем DSL циклов нет, риск латентный |
| S6 | 110–135 | `collectMessageCorridors` — направление по индексу процесса, Map по `sourceRef` | Коридор — «догадка», а не требование ребра; две связи из одного узла перезаписывают друг друга |
| S7 | 263–265, 4729–4744, 5333–5361 | дети подпроцесса в абсолютных координатах | Каждый пасс обязан помнить про перенос |
| S8 | DI 231–291, 305–1012, 1057–1520 | `recalculateDi` — вторая раскладка | Артефакты, связи, пулы и группы ставятся после раскладки |

### 2.2. Новые находки, которых нет в `06-hack-registry` (проверено на HEAD)

1. **`realignByLogicalColumns` — призрак `alignVisualColumns`.** После `c = col`
   он группирует по `p.c`, то есть по логической колонке, и выравнивает левые
   края контента — ровно то, что делал удалённый `alignVisualColumns`. Его doc
   (3932) утверждает обратное: «Сетка нумерует подколонки ветвей отдельно
   (`c = (col−1)*B + branch`)». Это пасс, потерявший смысл названия.
2. **Подпроцесс — second-class.** `buildAxes(sp.grid, paramsList)` для подпроцесса
   получает **корневой** `repr` по умолчанию (1206–1208); `labelsH` считается
   только для `grid === this.grid` (1500); `outgoingFlowLabelWidth` и
   `boundaryLabelWidth` сканируют только `this.repr` (1266, 1289). Внутри
   подпроцесса не резервируются подписи потоков, ветвей шлюза и граничных
   событий.
3. **`compactDeadColumns` — второй измеритель.** Он вручную собирает интервалы
   из фигур, боковых артефактов, ширины подписи по тексту, `labelPos`
   граничного события, `labelBox` потоков, коридоров сообщений и «нужды под
   подпись потока» (3596–3648). Пока он жив, `contentRect` не является
   единственным ответом «сколько занимает узел».
4. **Пять моделей занятости:** `contentRect` (1597), `labelBlocked` (2783),
   `freeCorridorsByGeometry` (2881), `verticalBlocked` (2923),
   `compactDeadColumns` (3596). Роутер, подписи и компрессор видят разные
   препятствия — отсюда INV-6/INV-9 в known_violations.
5. **`padLaneRows` ↔ `packLaneRows`.** Первый использует `rowIndex = i·B`
   (5031), второй переписывает `p.r` (4471). После `packLaneRows` `grid.rows` и
   `p.r` больше не соответствуют друг другу.
6. **`updatePool` мутирует `participant.name`** (5183–5185), дописывая `\n`.
   Раскладка меняет текст модели, а не только DI.
7. **B-19 — пользовательский обход дефекта раскладки.** SKILL §5.7 п.17 и
   чек-лист §5.8 говорят «ветка, возвращающаяся в дорожку выше, идёт последней»;
   §9.4 при этом запрещает подгонять разметку под дефект. Это прямое
   противоречие: дефект `endEvent → maxCol+1` лечится порядком веток, а не
   полосой/колонкой.
8. **Тестовая база избегает сложных фигур.** B-17 прямо говорит: «автораскладка
   фигур B-16 черновая; поэтому кейса с полным набором фигур в наборе сверки
   нет». 7/7 — это 7 кейсов, подобранных так, чтобы не задеть самые слабые места.

### 2.3. Что уже удалено в D63 — и что осталось «призраком»

Удалены: `compactDeadRows`, `alignVisualColumns` (оба вызова),
`spreadForEventLabels`, `keepMessageCorridors`, `clearFrameOverhang`,
`separateBoundaryLabelTexts`, `applyLabelReserves` (переехал в `buildAxes`),
`alignEndEventsToRight` (правило в `calcGridStructure`), первый
`compactDeadColumns`, второй `resolveColumnOverlaps`.

Осталось:

- `realignByLogicalColumns` — см. п. 1 выше;
- `resolveColumnOverlaps` вызывается в 283–284, хотя комментарий 310–311
  говорит «снят»;
- `optimizeLayout` (3687) ссылается на удалённый `compactDeadRows`;
- `layoutConfig` (92–97) описывает удалённый `spreadForEventLabels`;
- `clearBoundaryLabelColumns` внутри вызывает `attachBoundaryParams` — пасс с
  побочным эффектом (D60);
- `compactDeadColumns` — вторая модель измерения (п. 3).

---

## 3. Целевая модель (кратко; полная — `02-target-model.md`)

### 3.1. Шесть инвариантов

1. **Клетка = `(logicalCol, branch)`.** У каждого узла своя клетка; ветки одной
   колонки занимают разные полосы. Лесенка снимается сжатием X, а не отменой
   резерва.
2. **`footprint(node)` — единственный ответ «сколько занимает узел»:** фигура +
   свои подписи + `pin` граничного события + стек артефактов со всех сторон.
   `contentRect` — заготовка; он должен стать **входом**, а не параллельной
   функцией.
3. **Оси — полосы:** `content` (max footprint по колонке/ряду), `channel`
   (min gap / ширина плашки / ширина коридора связи), `framePad` (поля
   контейнера). Три вида, не шесть.
4. **Один компрессор на ось.** После присвоения координат разрешено только
   `compress(axis)`: пустая полоса → 0, непустая → не меньше `minSize(kind)`,
   сдвиг суффикса. Никаких `pull/align/spread/clear/resolve` после.
5. **Один роутер.** Порты — приоритеты граней (инварианты 14–16 SKILL), путь —
   Manhattan по графу каналов; подпись потока живёт в `channel`; граничное
   событие выходит по нормали. `arrowType`-каскад и `orthogonalize` не нужны.
6. **Контейнеры derived.** Рамка подпроцесса = bbox(children) + padding **до**
   координат; дорожки/пул = span(content) + padding; имя пула добавляет высоту
   до координат. DI — только запись, без собственной раскладки.

### 3.2. Кто держит инварианты §4.5

| # | Инвариант | Кто держит в целевой модели |
|---|---|---|
| 1 | фигуры не накладываются | клетка + footprint |
| 2 | два boundary не в одной точке | `pin` + порядок в стеке |
| 3 | подпись влезает и переносится | `Label.size` в footprint |
| 4 | поток ортогонален, концы — центры граней | порты + каналы |
| 5 | артефакт в пуле и не поверх фигур | стек в footprint |
| 6 | подпись потока не на фигуре | `channel` + solver |
| 7 | пул у каждого процесса | derived span |
| 8 | `contentPadding` / `2·contentPadding` | `minSize(channel)` |
| 9 | подписи не перечёркнуты | сегменты только в канале |
| 10 | точки потоков — центры граней | порты |
| 11 | мёртвые полосы ≤ `2·contentPadding` | компрессор |
| 12 | общий центр слипшихся фигур | общая ось колонки |
| 13 | подпись события по центру (±5) | кандидат «под кружком» |
| 14 | ветви шлюза из стыков ромба | приоритет граней |
| 15 | boundary на грани в сторону ветки | `pin` |
| 16 | поток из boundary по нормали | порт + сегмент через вынос |
| 17 | сегмент не режет фигуру | каналы |
| 18 | владелец бокового артефакта на линии столбца | ось колонки + стек |
| 19 | поля рамки 28/38 | `framePad` |
| 20 | подпись события в контуре; boundary справа | footprint владельца |
| 21 | штырёк ≥ `columnGap` | `minSize(channel)` |
| 22 | правый поток не заканчивается левым сегментом | порты + каналы |

---

## 4. Фазы

Правило: **одна фаза — один коммит** (плюс, если нужно, коммит «удалить старые
пассы»). После каждого коммита — push. Фазы, меняющие геометрию, заканчиваются
остановкой и таблицей «строка → причина»; без «продолжай» дальше не идти.

### Ф0. Репро-кейсы и база (D65)

**Цель.** Зафиксировать дефекты, которые рефактор обязан закрыть, не «закрасив»
их текущей геометрией.

**Делаем.**

1. Добавить **кандидаты без XML** (тест печатает `кандидатов без эталона: N` и
   не краснеет — D53):
   - `8.txt` — B-19: старт (роль А) → задача (роль Б) → шлюз → ветка `да` вниз
     (роль В: задача + конец) → ветка `нет` вверх (роль Б: задача + конец).
     Воспроизводит «задача накрывает свой конец».
   - `9.txt` — подпроцесс с подписями ветвей шлюза и подписью граничного
     события: воспроизводит second-class резерв подпроцесса (п. 2.2.2).
   - `10.txt` — две `связь` из одной задачи в разные пулы (или две в один узел):
     воспроизводит `Map` по `sourceRef` (п. 2.2.6 / S6).
2. Для каждого кандидата снять `python tests/bpmn_golden.py <n> --dump` и
   записать в план (в этот файл) наблюдаемый дефект: id, координаты, какое
   правило нарушено. **XML в кейс не вставлять** до фазы, которая дефект
   закрывает; иначе golden зафиксирует баг.
3. Снять baseline метрик: `python tools/bpmn_metrics.py --out _probe/before.json`
   (вне репозитория) и инвариантов: `python tools/bpmn_invariants.py --json --out
   _probe/inv-before.json`.

**Приёмка.** `bpmn_golden.py` — 7/7 + 3 кандидата; инварианты — 4 известных /
0 новых. Кандидаты не влияют на код.

**Риск.** Кандидат с B-19 может оказаться невоспроизводимым в текущем DSL —
тогда зафиксировать это в плане и закрыть B-19 после фазы 2 на ближайшем
реальном кейсе.

### Ф0: наблюдаемые дефекты кандидатов (D65)

Снято на `afa310b` (D64) до правок ядра. XML в кейсы не вставлен: кандидаты
рендерятся, но не сверяются (D53).

**8.txt — B-19.** `Activity_3` («Вторая») = `(284,116,100×80)`,
`EndEvent_2` («Конец два») = `(408,138,36×36)`. Пересечения нет: задача
левее своего конца на 24 px (`columnGap`). Ветки: `да` → `Activity_2`
(210,232) + `EndEvent_1` (408,254); `нет` → `Activity_3` (284,116) +
`EndEvent_2` (408,138); оба конца на `x=408`. **B-19 на HEAD не
воспроизводится**: правило `endEvent → maxCol+1`, `enforceColumnOrder` и
`alignEndEventRight` удерживают конец правее задачи. Кандидат остаётся
регрессионным стражем: после Ф2 задача и её конец обязаны остаться в разных
клетках без `alignEndEventRight`; B-19 закрывается правилом «конец не задаёт
колонку задаче» на новом ядре (риск §6.2 подтверждён).

**9.txt — second-class резерв подпроцесса.** Подпроцесс `Activity_1`:
рамка `(121,18,803×332)`, низ 350. Подписи внутри: `Gateway_1`
`(455,41,100×17)` — верхнее поле по подписи 23 px; `EndEvent_1`
`(835,306,68×30)` — нижнее поле по подписи 14 px (норма 28). По фигурам
INV-19 проходит (верх 46−18 = 28, низ 350−322 = 28): `labelsH` считается
только для корневой сетки (`grid === this.grid`), `buildAxes(sp.grid, …)`
получает корневой `repr`, а подписи ветвей/граничного события резервируются
пост-пассами `spreadForFlowLabels`/`clearBoundaryLabelColumns`
(`Flow_4` 532..622, `Flow_5` 507..617 при канале 110 px; подпись boundary
348..437). INV-1..22 на HEAD молчат — дефект замаскирован пост-пассами.
После Ф2/Ф3 (пассы удалены) рамка и каналы обязаны держать подписи по
`footprint`, поле ≥ 28, без наложений.

**10.txt — message flow.** `Flow_1` (`Activity_1 → Pool_Receiver`):
`(128,98) → (128,166)`, вертикаль. `Flow_2` (`Activity_1 → Pool_Archive`):
`(128,98) → (128,296)` — вертикаль, но проходит **сквозь
`Pool_Receiver`** (`x −30..256`, `y 166..246`): при `x=128` отрезок
`y=166..246` лежит внутри пула. Оба потока на одной оси `x=128`;
`collectMessageCorridors` хранит `Map` по `sourceRef=Activity_1`, поэтому
последняя связь (`Pool_Archive`) перезаписывает первую: у `Flow_1` нет
своего коридора. Нарушение: message flow между пулами не имеет права идти
сквозь третий пул; связи из одного узла — два канала, а не один (S6).
INV-4 на HEAD не ловит (проверяет вертикальность концов, не пересечение
пула). Закрывает Ф7: ключ канала — id ребра, встречные связи — `detour`.

### Ф1. `footprint(node)` — единственная модель измерения (D66)

**Цель.** Любой вопрос «сколько занимает узел» — один ответ. Геометрия не
меняется.

**Делаем.**

1. Расширить `contentRect` до `footprint`: фигура + `labels[]` + `pin` +
   `artifactsTop/Bottom/Left/Right` + `bands` + `window`/`occupied`; `labelPos`
   остаётся **выходом**, но не входом.
2. Перевести на `footprint`:
   - `compactDeadColumns` — вместо ручных интервалов (3596–3648);
   - `verticalBlocked` (2923), `freeCorridorsByGeometry` (2881),
     `labelBlocked` (2783), `occupiedRects` (3134) — один `occupied`/`window`;
   - `packLaneRows` `windowOf` (4352), `pullRowsUp` `contentTop/Bottom` (4087+),
     `updatePool` (5067+), `padLaneRows` (5000+).
3. Удалить дубли: `labelBandsOf`/`nodeLabelBands` (оставить один), `contentTop`/
   `contentBottom` как публичные функции (оставить тонкие обёртки или убрать).

**Удаляем.** Ручные копии измерения в `compactDeadColumns`, `verticalBlocked`,
`freeCorridorsByGeometry`, `occupiedRects`; `nodeLabelRects` (заменяется
`footprint.labels`).

**Приёмка.** Golden 7/7, `--diff` метрик пуст, инварианты 4 известных / 0 новых.
Это доказывает, что новая модель измерения — та же геометрия.

**Стоп-точка.** Не нужна (геометрия не меняется), но отчёт обязателен.

**Статус (D66).** `contentRect` переименован в `footprint` и расширен видами
`top`/`bottom`, `occupied`, `window`, `intervalsX`, `poolRect`, `bounds`,
`labelBands` (ленивые — чтобы O(n²)-циклы не верстали текст). На него
переведены `compactDeadColumns` (node-интервалы целиком), `verticalBlocked`,
`freeCorridorsByGeometry`, `labelBlocked`, `occupiedRects`, `packLaneRows`
(`windowOf`), `pullRowsUp`, `updatePool`, `padLaneRows`, `compactLaneGaps`,
`regionRowGaps`. Удалены `contentTop`, `contentBottom`, `nodeLabelRects`,
`nodeLabelBands`. Геометрия 1:1: golden 7/7, метрики 0 различий, инварианты
4 известных / 0 новых. `labelPos` пока остаётся входом `labels` — его снимут
Ф3/Ф5.

### Ф2. Клетка `(col, branch)` + `compress(axis)` (D67)

**Цель.** Вернуть гарантию Python: у каждого узла своя клетка; после посадки —
только сжатие.

**Делаем.**

1. `calcElementGridParams`: `c = (col−1)·B + branch` (или `Cell{col,branch}` с
   band-индексом); `r = (lane−1)·B + branch` — на первом шаге без изменений.
2. `buildAxes`: X-полосы — по `c` (content = max footprint), `channel` =
   max(columnGap, плашка, коридор связи); Y — по `r` + `rowPad`.
3. `calcElemsCoords`: `placeInCell` — фигура **на оси** content-полосы
   (`footprint.left`), без `free/2`. Если 7.txt ломается — причина не в A12, а в
   отсутствующей полосе boundary/канале; чинить полосу, не возвращать `free/2`.
4. `compress(axis)`: пустая полоса → 0; непустая → `max(size, minSize(kind))`;
   сдвиг суффикса. Один и тот же для корня и подпроцесса, X и Y.
5. Y: interval packing рядов по X-окнам footprint'ов вместо `r`-на-ветку
   (`packLaneRows` как частный случай).
6. B-19: сначала репро `8.txt`; инструментировать `col`/`c` на
   `calcGridStructure`/`calcElementGridParams` (временная печать, удалить до
   коммита); правило конца процесса переписать так, чтобы конец **не задавал
   колонку задаче**; `alignEndEventRight` — только если человек подтверждает
   конвенцию «все концы на правом краю», и тогда это `sink`-полоса, а не
   пост-сдвиг.

**Удаляем.** `realignByLogicalColumns`, `resolveColumnOverlaps`, `pullNodesLeft`
(+`pullNodesLeftRound`), `optimizeLayout`, `shiftElements`,
`getConvertedWaypoints`, `getVirtualWaypoints`, `filterElements`, `getLaneForCoord`,
`shiftSingleWaypoint`, `compactDeadColumns`, `alignEndEventRight`,
`applyBranchSlots`, `branchSlotShiftOf`, `reserveCrossedBands`,
`enforceColumnOrder`; `padLaneRows`, `compactLaneGaps`, `packLaneRows` — в
Y-компрессор/interval packing.

**Приёмка.** Инварианты 1, 8, 11, 12, 17, 22 зелёные; площадь пула не больше
baseline + 5 % (или объяснено, почему больше); golden: ожидаемо меняются все
7 — пересъёмка по одному кейсу, таблица «строка → причина», приёмка человека.

**Стоп-точка.** Обязательна: это смена ядра.

**Риск.** Высокий. Откат — `git revert` коммита фазы; ветка остаётся, работа
продолжается с предыдущей фазы.

**Статус (D67).** Сделано: `c = (col−1)·B + branch`; X-полоса на клетку
`(col, branch)` (`buildAxes`), фигура на оси content-полосы
(`footprint.left`, без `free/2`); один X-компрессор `compressAxis('x')`
(бывший `compactDeadColumns`, интервалы — `footprint.intervalsX`); один
Y-компрессор дорожек `compressLaneGaps` (зазор 36 по `footprint`). Удалены:
`realignByLogicalColumns`, `resolveColumnOverlaps`, `pullNodesLeft`(+`Round`),
`optimizeLayout`, `shiftElements`, `filterElements`, `getConvertedWaypoints`,
`getVirtualWaypoints`, `getLaneForCoord`, `shiftSingleWaypoint`,
`compactDeadColumns` (переименован), `alignEndEventRight`, `applyBranchSlots`,
`branchSlotShiftOf`, `reserveCrossedBands`, `scanMessageCorridors`,
`enforceColumnOrder`, `padLaneRows`, `rowContentHeight`, `compactLaneGaps`,
`pullRowsUp`, `regionRowGaps`, `containerWall`, `regionLinkedToOutside`,
`routeShape`, `routesLostShape`, `packLaneRows`, правило
`endEvent → maxCol+1`. `generateForProcess` — один проход.

Норма геометрии (stored → D67; площадь пула — сумма `participant`):

| Кейс | Ширина | Высота | Площадь |
|---|---|---|---|
| 1 | 692 → 737.5 (+6.6 %) | 256.8 → 256.8 | +6.6 % |
| 2 | 589 → 811 (+37.7 %) | 572 → 572 | +37.7 % |
| 3 | 947 → 2013 (+112.6 %) | 726 → 726 | +107.4 % |
| 4 | 1400 → 2402 (+71.6 %) | 637 → 857 (+34.5 %) | +130.9 % |
| 5 | 1607 → 3044 (+89.4 %) | 859 → 957 (+11.4 %) | +111.0 % |
| 6 | 904.5 → 1612 (+78.2 %) | 660 → 660 | +78.2 % |
| 7 | 2237.75 → 3907.5 (+74.6 %) | 1794 → 1794 | +73.1 % |

Причина: каждая непустая подколонка ветки — свой `content` + `channel` 24;
это и есть гарантия «своя клетка» (INV-17). Порог baseline +5 % здесь
недостижим без отмены резерва; компактность — следующий шаг (interval
packing по X), а не возврат `c = col`. Эталоны 1–7 пересняты, 7/7.
Инварианты: 3 известных / 0 новых. Новое известное — INV-4 `Flow_34`
(оси message flow: 124 → 24), закрывает Ф7. INV-6 в 6/7 больше не
воспроизводятся. 8.txt остаётся кандидатом (B-19: задача и конец в разных
клетках, правило «конец не задаёт колонку» проверено).

**Статус (D68).** X-компакция: `channel` 24/плашка остаётся только после
последней подколонки логической колонки; между подколонками ветвей — 0.
Ширина пула к D67: 1 без изменений, 2 −24, 3 −190, 4 −120, 5 −216, 6 −120,
7 −226; площадь 2 −3.0 %, 3 −9.4 %, 4 −5.0 %, 5 −7.1 %, 6 −7.4 %, 7 −5.8 %.
Y interval packing проверен в пробе (`packRows`, ограничения старого
`packLaneRows`: первая полоса + соседний ряд + boundary-вниз), но с текущим
`calcEdges` даёт 9 INV-17: маршруты после слияния рядов идут сквозь фигуры.
В код не включён до Ф5 (роутер); до этого Y-компакция — только зазор дорожек
36 (`compressLaneGaps`). Эталоны 1–7 пересняты на X-компакцию, 7/7; инварианты
3 известных / 0 новых (INV-4 `Flow_34` 100 → 24 — известное, Ф7).

**Статус (D69).** Y-компакция: вернули проверенный `pullRowsUp` +
`regionRowGaps`/`containerWall`/`regionLinkedToOutside` с откатом
`routeShape`/`routesLostShape`; `contentTop/Bottom` заменены на `footprint`.
Высоты: 4.txt 857 → 637 (baseline), 5.txt 957 → 855 (baseline 859), 6/7 без
изменений. Страховка роутера `avoidFigureCrossings` после `updatePool`
(порты/свободные коридоры, B-21) убрала 7.txt INV-9. Инварианты: 2 известных /
0 новых — 6.txt INV-8 (Ф4), 7.txt INV-4 (Ф7). Эталоны 1–7 пересняты, 7/7.
Ширина/площадь пула остаются больше baseline из-за уникальной клетки:
1 +6.6 %, 2 +34 %, 3 +88 %, 4 +63 %, 5 +75 %, 6 +65 %, 7 +63 %.
H-D4/H-H4 снова открыты: `pullRowsUp`/`routeShape` — Y-компрессор до нового
роутера и interval packing.

### Ф3. Подписи через footprint и channel (D68)

**Цель.** Подпись — элемент стека своей стороны; место под неё есть до
координат; выбор стороны — приоритет кандидатов, без «молчаливого наложения».

**Делаем.**

1. `Label` — объект: `owner`, `side`, `rect`, `candidates[]`; ширина события —
   `rendererMetrics.eventLabelMaxWidth` (90), перенос — `eventLabelSize`.
2. Кандидаты (по приоритету):
   - событие — под кружком по центру;
   - шлюз — над ромбом → под ромбом → справа → слева;
   - поток — над сегментом по центру → под сегментом → у начала;
   - граничное событие — справа от кружка;
   - артефакт — сторона, противоположная входу ассоциации.
3. Первый кандидат, чей прямоугольник не пересекает `occupied` (допуск
   `LABEL_STROKE_TOUCH`); если ни один — выбрать с минимальной площадью
   пересечения и **поднять диагностику** (не молчать), затем расширить клетку
   при следующем проходе.
4. Ширина `channel` = `max(minGap, flowLabelW + 2·edgeLabelGapX)`; подпись
   потока живёт в канале, а не в клетке источника.

**Удаляем.** `eventLabelBounds`, `eventLabelSizeFor`, `longestWordWidth`,
`placeEventLabel` (fallback), `attachNodeLabels` gateway-ветки,
`gatewaySideLabel`, `nodeLabelRects`, `nodeLabelBands`, `labelsOverlap`,
`labelsSignature`, `spreadForFlowLabels`, `spreadEventLabelsFromStrokes`,
`clearBoundaryLabelColumns`, `clearBoundaryPinIndent`, `eventLabelMaxShift`,
`placeBoundaryLabel` (становится частью `Label`).

**Приёмка.** INV-6, 9, 13, 20 зелёные; ни одного молчаливого наложения; ширина
пула может вырасти на 5–8 % — это законный размен, зафиксировать в метриках.

**Стоп-точка.** Обязательна: меняется геометрия подписей.

### Ф4. Артефакты и граничные события (D69)

**Цель.** Артефакт — узел со стеком в footprint'е; вход в грань — дело роутера.

**Делаем.**

1. Один стек на сторону: `pin → своя подпись → комментарий → объект данных →
   база данных`; толщина = bbox; вдоль оси — только в пределах среза клетки,
   перенос в следующую строку стека.
2. `insideLane = false` — стек не входит в клетку; `bounds` от рамки пула.
3. `pin` — вынос грани владельца; подпись boundary — правый вынос.
4. Запретная полоса артефакта на грани передаётся роутеру (вместо
   `clearArtifactEntryBands`).
5. `assocPort` — грань, обращённая к владельцу; подпись — на противоположной.

**Удаляем.** `collectArtifactReserves`, `applyArtifactBounds`,
`annotationSpace`, `raiseFrame`, `clearArtifactEntryBands`, `hasVerticalPort`
(грубая ветка), `placeArtifactGroup` (переезжает в «раскладку стека»),
`boundaryBandsOf`, `reserveBoundaryBands`, `attachBoundaryParams` (12 вызовов →
один, после координат), `placeArtifactLabel`, `keepArtifactLabelsOffStrokes`.

**Приёмка.** INV-2, 5, 15, 16, 18, 21 зелёные; B-22 закрыт по построению (резерв
= фактическая подпись); ассоциация — прямая, если X артефакта на грани.

**Стоп-точка.** Обязательна.

### Ф5. Один роутер (D70)

**Цель.** Порты — правила, путь — по каналам; никакого каскада `arrowType`.

**Делаем.**

1. `preferences(edge)` → список пар граней (инварианты 14–16):
   - первая ветка открывающего шлюза: правый → левый джойнт;
   - ветка ниже цели: нижний → верхний;
   - ветка выше цели: верхний → левый;
   - обычный поток вправо: правый → левый/верхний/нижний по положению;
   - возврат в верхний ряд: правый → левый джойнт;
   - слияние, первая ветка: — → левый джойнт;
   - граничное событие: нормаль к грани → ближняя грань цели.
2. `manhattan(portPair, channels)` — только по каналам; отрезок внутри выноса
   (от грани до канала) — единственный вне канала, с обходом по `occupied`.
3. `detour(edge)` — L-обход для встречных/занятых; один на все случаи.
4. `placeFlowLabel` — один вызов `Label`-solver'а из Ф3.

**Удаляем.** `arrowType`-каскад, `twoSegmentRoute`, `boundaryUpRoute`,
`gatewayUpRoute`, `upShiftRoute`, `upColumnRoute`, `faceEntryRoute`,
`jointRoute`, `corridorRoute`, `freeCorridor`, `freeCorridorsByGeometry`,
`verticalBlocked`, `orthogonalize`, `labelBlocked`, `setEdgeParams` (заменяется
одним `route`), `getNodeHandleCoords` (порты — из `footprint`).

**Приёмка.** INV-4, 10, 14, 16, 17, 22 зелёные; число waypoints ≤ baseline + 1
на поток; B-21 закрыт (коридор снаружи рамки, якорь от фигуры).

**Стоп-точка.** Обязательна: меняются формы стрелок.

### Ф6. Контейнеры: относительные дети и derived-рамка (D71)

**Цель.** Дети подпроцесса — в относительных координатах; рамка, дорожки и пул —
derived, без пост-пересчётов.

**Делаем.**

1. `child.rect` — от `frame.rect`; один transform при записи DI (`applyToModel`).
2. Рамка = bbox(children) + padding (10 сверху/сбоку, 20 снизу с маркером, 10 без)
   — **до** координат.
3. Дорожки = `span(content) + contentPadding`; между дорожками канал
   `2·contentPadding`; пул = span + padding + `laneLabelWidth`; имя пула
   добавляет высоту **до** координат (`poolNameHeight`), а не после.
4. Пулы-чёрные-ящики — сразу по итоговым границам процесс-пулов.

**Удаляем.** `originX/originY`, `syncSubprocessContents`, `shiftSubprocessContent`,
`shiftSuffixX`/`carried`, `fitSubprocessFrame`, `clearFrameColumns`,
`updatePool`-пересчёты (`dy = (i+0.5)·extra/lanes`, повторный `calcEdges`),
`processBottom`, `stackProcesses`/`alignMessageFlowTargets` (последние — в Ф7),
`raiseFrame`, `computeParentLaneBounds` (становится derived).

**Приёмка.** INV-7, 19 зелёные; содержимое подпроцесса внутри рамки по
`footprint`; ни одного `participant.name += '\n'`.

**Стоп-точка.** Обязательна.

### Ф7. Message flow (D72)

**Цель.** Связь — ребро с каналом; пул-приёмник ставится по каналу, а не сдвигом
после.

**Делаем.**

1. Канал связи резервируется при присвоении колонки источнику; ключ — **id
   ребра**, не `sourceRef` (две связи из одного узла — два канала).
2. Несколько связей в один узел: канал расширяется до `n·minDistance`, оси
   внутри параллельны (D56 как правило).
3. Стек пулов ставит приёмник по каналу; чёрный ящик — по факту.
4. Встречные связи пары — `detour` (B-14), без «сортировки по id» и без
   `messageGapLaneY` со шагом 3 px.

**Удаляем.** `collectMessageCorridors`, `keepMessageCorridors` (если вернётся),
`alignMessageFlowTargets`, `messageFlowRoutes`, `pickMessageAxis`,
`messageGapLaneY`, `messageGroupDelta`, `allowedAxisRange`,
`participantFlowWaypoints`, `syncBlackBoxPools`, `artifactCorridorConflict`,
`messageCorridorOf`/`messageCorridorsFor`, коридорные точки в
`getVirtualWaypoints`, коридор в `compactDeadColumns`.

**Приёмка.** INV-4 для message flow (вертикали на концах, параллельность);
B-14 закрыт; нет скана Y шагом 3 px.

**Стоп-точка.** Обязательна.

### Ф8. DI — только запись (D73)

**Цель.** `recalculateDi` применяет модель к DI и ничего не раскладывает.

**Делаем.**

1. `recalculateDi` — `applyGeometry`/`applyArtifactBounds` без собственной
   раскладки: артефакты, связи, пулы и группы уже стоят в модели.
2. Кэш `structuralKey` — по входам раскладки (имена, меняющие геометрию —
   только подписи событий/шлюзов/потоков), без второй раскладки на попадании.
3. `serializeBpmn` не меняется.

**Удаляем.** `clearArtifactEntryBands`, `placeArtifactGroup`, `raiseFrame`,
`annotationColumnX`, `axesAbove`, `boundaryBandsOf`, `processBottom`,
`messageFlowRoutes`-вызовы из DI, `syncBlackBoxPools`, `keepArtifactLabelsOffStrokes`.

**Приёмка.** Golden 7/7 после Ф7; метрики без изменений; DI не двигает ни одной
координаты, которую не задала раскладка.

**Стоп-точка.** Финальная приёмка человеком.

---

## 5. Сводный список удаления

| Что | Фаза | Чем заменяется |
|---|---|---|
| `realignByLogicalColumns`, `resolveColumnOverlaps`, `pullNodesLeft`, `compactDeadColumns`, `optimizeLayout`, `shiftElements`, `getConvertedWaypoints`, `getVirtualWaypoints`, `filterElements` | Ф2 | клетка + `compress(axis)` |
| `alignEndEventRight`, правило `endEvent → maxCol+1` | Ф2 | `sink`-полоса или конец в своей ветке |
| `reserveCrossedBands`, `applyBranchSlots`, `branchSlotShiftOf`, `enforceColumnOrder`, `generateForProcess`-цикл, `compactRows` | Ф2/Ф5 | каналы при присвоении |
| `padLaneRows`, `compactLaneGaps`, `packLaneRows`, `pullRowsUp`, `regionRowGaps`, `containerWall`, `regionLinkedToOutside`, `routesLostShape` | Ф2 | Y-компрессор + interval packing |
| `eventLabelBounds`, `eventLabelSizeFor`, `longestWordWidth`, `placeEventLabel` fallback, `attachNodeLabels` gateway-ветки, `gatewaySideLabel`, `nodeLabelRects`, `nodeLabelBands`, `labelsOverlap`, `labelsSignature` | Ф3 | `Label`-solver + footprint |
| `spreadForFlowLabels`, `spreadEventLabelsFromStrokes`, `clearBoundaryLabelColumns`, `clearBoundaryPinIndent`, `eventLabelMaxShift`, `placeBoundaryLabel` | Ф3 | `channel` + правый вынос footprint'а |
| `collectArtifactReserves`, `applyArtifactBounds`, `annotationSpace`, `raiseFrame`, `clearArtifactEntryBands`, `hasVerticalPort` (грубая ветка), `placeArtifactGroup`, `placeArtifactLabel`, `keepArtifactLabelsOffStrokes`, `boundaryBandsOf`, `reserveBoundaryBands`, `attachBoundaryParams` (12 вызовов) | Ф4 | стек артефактов + `pin` |
| `arrowType`-каскад, 10 функций маршрута, `orthogonalize`, `labelBlocked`, `verticalBlocked`, `freeCorridor(s)`, `setEdgeParams`, `getNodeHandleCoords` | Ф5 | порты + `manhattan` + `detour` |
| `originX/originY`, `syncSubprocessContents`, `shiftSubprocessContent`, `shiftSuffixX`, `fitSubprocessFrame`, `clearFrameColumns`, `updatePool`-пересчёты, `processBottom`, `raiseFrame`, `computeParentLaneBounds` | Ф6 | относительные дети + derived |
| `collectMessageCorridors`, `alignMessageFlowTargets`, `messageFlowRoutes` + 5 помощников, `syncBlackBoxPools`, `artifactCorridorConflict`, `messageCorridorOf`/`messageCorridorsFor` | Ф7 | канал связи |
| `clearArtifactEntryBands`, DI-раскладка артефактов/связей/пулов/групп | Ф8 | DI — только запись |

Оценка: удаляется ~5.5 тыс. строк машинерии, добавляется ~2–2.5 тыс. строк
модели. Главное — число мест, где принимается решение: сейчас ~27, станет 4
(`footprint`, `compress`, `Label`-solver, `route`).

---

## 6. Риски и ловушки

1. **Обратные связи (циклы).** Текущий DSL не выражает back edge (sequence flow
   строятся из вложенности/хвостов), поэтому `enforceColumnOrder` не ловит циклы
   на кейсах. Если модель когда-нибудь получит обратную связь (импорт,
   расширение языка, ручная геометрия) — `target.col = source.col + 1` будет
   двигать цель вправо до 200 раз. В Ф2: монотонность — инвариант **прямых**
   рёбер; обратное ребро — маршрут влево, а не колонка.
2. **B-19.** Не лечить порядком веток в разметке. Сначала репро `8.txt`,
   инструментация `col`/`c`, затем правило: конец не задаёт колонку задаче.
   Если конвенция «все концы на правом краю» нужна — это `sink`-полоса, а не
   `alignEndEventRight`.
3. **Подпроцесс.** `buildAxes` должен получать `sp.repr`; `labelsH`, каналы и
   подписи boundary/ветвей шлюза считаются внутри своего контейнера. Иначе
   second-class резерв останется, и 9.txt не закроется.
4. **Message flow.** Ключ коридора — id ребра, не `sourceRef`; две связи из
   одного узла — два канала. Встречные связи — `detour`, а не сортировка по id.
5. **Кэш.** `structuralKey` не должен зависеть от имён задач; подписи
   событий/шлюзов/потоков — входят. После Ф8 кэш не запускает вторую раскладку.
6. **CRLF.** Все файлы репозитория — CRLF. После правок:
   `git --no-pager diff --stat` не должен показывать «N insertions / N deletions»
   на весь файл.
7. **Один пункт — один коммит.** Не смешивать фазы; удаление старых пассов —
   отдельный коммит внутри фазы, если иначе не получается зелёный.
8. **Push после коммита.** `git status -sb` не должен показывать `ahead N`.
9. **Не трогать:** `src/js/core/` (лексер/парсер), `buildModel`, `serializeBpmn`,
   `vendor/bpmn-js`, `tests/run_all.py`-наборы (кроме BPMN).
10. **Не подгонять разметку** под дефект раскладки (кроме формулировки подписи,
    §5.7 п.18 SKILL) и не ставить `.х/.у`.

---

## 7. Приёмка и пересъёмка golden

### 7.1. Прогоны на каждой фазе

```powershell
cd C:\w\d\yarbp\yarbp
python tests/bpmn_golden.py                 # 7 кейсов + кандидаты
python tools/bpmn_invariants.py             # 4 известных / 0 новых
python tools/bpmn_metrics.py --out _probe\after.json
python tools/bpmn_metrics.py --diff _probe\before.json _probe\after.json
python tests/run_all.py                     # 12 остальных наборов
```

`_probe/` — вне репозитория (правило проекта). В коммит попадают только код,
тесты, кейсы и документы.

### 7.2. Пересъёмка одного кейса (процедура)

1. `python tests/bpmn_golden.py <n> --dump > _probe\<n>.after.xml`.
2. Сравнить с XML в `notes/cases/bpmn-golden/<n>.txt` (`git diff --no-index`).
3. Для каждой изменившейся строки — причина **правилом** («фигура встала в свой
   core», «канал под плашку»), а не «так получилось».
4. Показать человеку таблицу «строка → причина». Без «принято» эталон не
   меняется.
5. Вставить XML в кейс, прогнать `bpmn_golden.py` (7/7), закоммитить вместе с
   фазой.

### 7.3. Кандидаты

Кейс без `<?xml` — кандидат (D53): рендерится, `--dump` работает, в сверке не
участвует, набор не краснеет. XML добавляется только после того, как фаза
закрыла дефект, и после приёмки человека. Так `8.txt` (B-19), `9.txt`
(подпроцесс) и `10.txt` (message flow) не фиксируют баг.

### 7.4. Порог метрики

- После Ф1 — `--diff` пуст (геометрия не менялась).
- После Ф2–Ф7 — площадь пула не больше baseline + 5 %, либо объяснено, почему
  больше (например, честный `channel` под подпись). Финальная Ф8 — не хуже
  baseline + 5 %.
- Если метрика хуже, но инварианты зелёные — не подкручивать константы, а
  показать, какая полоса «съела» лишнее (`--bands`, если появится).

---

## 8. Definition of Done

Для каждой фазы:

- [ ] `python tests/bpmn_golden.py` — 7/7 (кандидаты не в счёт);
- [ ] `python tools/bpmn_invariants.py` — нет новых нарушений; известные — с
      датой и причиной;
- [ ] `python tools/bpmn_metrics.py --diff` — каждое изменение объяснено;
- [ ] удалённые методы удалены целиком (нет «мёртвого» кода и флагов);
- [ ] `06-hack-registry.md` обновлён: пункт закрыт **удалением**, а не пометкой;
- [ ] `git --no-pager diff --stat` без «N insertions / N deletions» на весь файл
      (CRLF);
- [ ] `git status -sb` без `ahead`; push сделан;
- [ ] коммит `BPMN: <что> (D<n>)`, тело — «что было не так», «что сделано»,
      какие кейсы/эталоны изменились и почему, какие прогоны зелёные;
- [ ] если фаза меняла геометрию — таблица «строка → причина» и приёмка
      человека.

Финальный DoD (B-25):

- [ ] `realignByLogicalColumns`, `resolveColumnOverlaps`, `pullNodesLeft`,
      `compactDeadColumns`, `optimizeLayout`, `alignEndEventRight`,
      `reserveCrossedBands`, `applyBranchSlots`, `enforceColumnOrder`,
      `padLaneRows`, `compactLaneGaps`, `packLaneRows`, `pullRowsUp` —
      **отсутствуют в коде**;
- [ ] `BpmnDiGenerator` не содержит раскладки артефактов/связей/пулов;
- [ ] `06-hack-registry.md` не содержит открытых `H-*` (кроме `принят`);
- [ ] `bpmn_invariants.py` — 0 нарушений (известные закрыты или пересняты с
      объяснением);
- [ ] `bpmn_metrics.py --diff` — площадь пула не хуже baseline + 5 %.

---

## 9. Первые три коммита следующей сессии

1. `BPMN: репро-кейсы B-19, подпроцесса и message flow (D65)` — только
   кандидаты (`8.txt`, `9.txt`, `10.txt`), без XML; `bpmn_golden.py` — 7/7 +
   3 кандидата.
2. `BPMN: footprint — единственная модель измерения (D66)` — без изменения
   геометрии; golden 7/7, метрики пустые.
3. `BPMN: клетка (col, branch) и compress(axis) (D67)` — смена ядра; golden
   переснят по одному кейсу и принят человеком.

Дальше — Ф3…Ф8 по одной фазе на коммит. Если Ф2 не сходится (инварианты
зелёные, но площадь пула растёт больше порога) — не подкручивать константы,
а найти полосу, которая «съела» лишнее; если модель верна, а схема объективно
шире — это изменение нормы, его принимает человек.

---

## 10. Ссылки на контекст

**Обязательное чтение (в этом порядке):**

1. `skills/yarbp-bpmn/SKILL.md` — язык, конвейер, инварианты §4.5, ловушки,
   состояние базы §8.
2. `notes/bpmn-autolayout/08-refactor-plan.md` — этот файл.
3. `notes/bpmn-autolayout/01-analysis.md` — разбор Python vs порт, каталог
   костылей (номера строк — по `main` до D63; сверять с HEAD).
4. `notes/bpmn-autolayout/02-target-model.md` — целевая модель (клетка,
   полосы, стек, solver, роутер).
5. `notes/bpmn-autolayout/03-master-plan.md` — фазы 0–7, критерии, откат.
6. `notes/bpmn-autolayout/04-subgrid-review.md` — почему одной полосы на
   сторону достаточно.
7. `notes/bpmn-autolayout/06-hack-registry.md` — реестр `H-*` (статус на HEAD:
   часть пунктов уже закрыта D63; новые находки — §2.2 этого файла).
8. `notes/bpmn-autolayout/07-pass-audit.md` — аудит пост-пассов.

**Код:**

- `src/js/converters/bpmn/BpmnLayoutGenerator.js` — ядро.
- `src/js/converters/bpmn/BpmnDiGenerator.js` — вторая раскладка (артефакты,
  message flow, пулы).
- `src/js/converters/bpmn/layoutConfig.js` — числа.
- `src/js/converters/bpmn/layoutUtils.js` — метрики текста.
- `src/js/converters/bpmn/serializeBpmn.js` — XML (не трогать).
- `src/js/converters/shared/bpmnModel/buildModel.js` — семантика (не трогать).

**Тесты и инструменты:**

- `tests/bpmn_golden.py` — сверка XML (7 кейсов + кандидаты).
- `notes/cases/bpmn-golden/1..7.txt` — принятые эталоны.
- `tools/bpmn_invariants.py` — INV-1…22 (`--fresh`, `--cases`, `--only`,
  `--json`, `--update-known`).
- `tools/bpmn_metrics.py` — метрики (`--out`, `--diff`, `--cases`, `--fresh`).
- `tests/run_all.py` — остальные 12 наборов.
- `notes/bpmn-autolayout/baseline/` — baseline метрик и known_violations.

**Python-прототип:**

- `https://github.com/1287c13/bpmn-di-generator` — `bpmn-di-generator.py`,
  ключевые строки: 208–218 (`generate_di_layer`), 325–387
  (`calc_grid_structure`), 447–464 (`c`/`r`), 688–759 (`optimize_layout`),
  539–568 (`update_pool`). Клонировать во временную папку **вне** репозитория.

**Backlog:**

- `notes/backlog.md` — B-17, B-19, B-21, B-22, B-25 (B-25 — этот план).
