# 06. Реестр костылей и прогресс

Полный разбор — `01-analysis.md` (те же ID). Здесь — короткая карточка на
каждый пункт: где живёт, какая фаза его снимает, статус.

Статусы: `открыт` · `в работе` (фаза идёт) · `закрыт (D<n>)` · `принят`
(осознанное решение, не костыль).

Прогресс: фаза 0 — D61 (приёмка и baseline); фаза 1 — D62 (`contentRect`);
D63 — `buildAxes` (Axis/Band, content/channel, геометрия 1:1). H-B9 в работе:
пять функций измерения переведены на `contentRect`, но `labelPos` ещё служит
входом роутеру, пулу и рамке — полный отказ в фазе 3/5. Аудит D63:
`compactDeadColumns` пока несущий (без него 4.txt/5.txt разъезжаются), его
снимет footprint-компрессор. `spreadForFlowLabels` тоже пока несущий: при
канале под плашку без пасса 6 новых INV-6, правило шире ширины канала.
`cellW` заменён на `xFootprint` (фигура + выносы), геометрия 1:1; проба A12
(без `free/2`) отклонена — 3–7.txt и 4 новых INV-17/21. Удалены
`keepMessageCorridors`, `clearFrameOverhang`, `separateBoundaryLabelTexts`
(D63): golden 7/7, метрики без отличий. `applyLabelReserves` переехал в
`buildAxes`, конец процесса — в `calcGridStructure` (D63); геометрия 1:1.
Первый `resolveColumnOverlaps`: попытка снять его дала левый Flow_10 в 7.txt;
вызов и метод восстановлены, второй вызов остаётся снятым, 7.txt переснят.
`clearFrameColumns` восстановлен (его удаление давало левый Flow_12 в 4).
Финальный вызов и метод `alignVisualColumns` удалены (D63): 4/6/7
+0.4/+0.2/−0.3 %, эталоны обновлены. Второй `resolveColumnOverlaps` снят,
метод оставлен. `compactDeadRows`/`laneBoundaries` удалены (D63): 3.txt +2.4 %
по высоте, инварианты без новых, эталон обновлён. Первый `compactDeadColumns`
снят (дубль, D63): 4.txt +0.8 %, эталоны 3/4 обновлены. `spreadForEventLabels`
удалён (D63): 1/2/6/7 −1.7/−0.3/−0.6/−1.2 %, 4 +0.9 %, эталоны 1/2/4/6/7
обновлены. Закрыты H-C4, H-B5, H-D5 и H-B3; остальные — после удаления методов.
D101 (аудит структуры, раздел I): `bpmn_golden.py` 11/11 до и после каждого шага.
Сняты H-I1…H-I7 (мёртвый код без потребителей; `lineAt`/`saveFile` — в общие
модули; alias `escapeHtml` удалён; осиротевший JSDoc D21 возвращён к
`compactDeadColumns`; 4 оборванных комментария дописаны), H-I8
(`subtractBlockedRanges`, `segmentClear`, `messagePoolGap`, `messageLaneValues`),
H-I11 (`snapshotCovers` проверяет снимок до записи). H-I9 и H-I10 — частично:
`eachFlowObstacle`, `segmentRect`, `figureRect`, `mergeIntervals`,
`CORRIDOR_FIELDS`/`corridorSnapshot`/`restoreCorridors`, `copyPoint`/`copyWaypoints`;
`structuralKey` и 4-строчные окна остались. Дифф: 14 файлов, +458/−611.
D102 (честный аудит, `13-honest-audit.md`): из истории (`5b7eb6f^`) поднят
чекер инвариантов и прогнан по эталонам 1–11 — 15 нарушений (3 known, 12
новых); настоящих новых 2 (оба 11.txt: INV-8 полоса 70.5, INV-9 `Flow_27` ×
подпись `BoundaryEvent_2`), остальные 10 — дрейф чекера/доков (INV-4 — канон
D98, INV-19 — поля 10/20, INV-18 — D93). Проба мутаций: мелкие правки
разметки геометрию не ломают (подпись +9/+24 симв., новая задача), — «всё
разваливается» только на сверке с эталоном. Сняты комментарии-призраки
(`BpmnLayoutGenerator.js`: 394–407, 469, 598, 525, 1857, 3008, 3046, 4059,
4254, 4260, 4542, 6087, 6570, 6580; `layoutConfig.js:107`), поправлен битый
JSDoc `pullRowsUp`; SKILL §4.5 п.4 и п.19 приведены к коду. Дифф: 2 файла
кода, +34/−53; golden 11/11.
D103 (гейт инвариантов возвращён): из `5b7eb6f^` восстановлены
`tools/bpmn_invariants.py` и `tools/bpmn_metrics.py`, возвращены разделы
`tools/README.md`. Чекер приведён к текущим конвенциям: INV-4 — до двух
горизонталей у message flow (канон D98 `corridorCanonicalRoute`) и симметричные
анкеры при источниках в одной колонке, INV-9 — одна запись на пару «трасса ×
подпись» (излом резал подпись двумя звеньями), INV-18 — артефакт вне пула не
считается боковым (D93), INV-19 — сверху 28, снизу поле `subProcessBottomPad`
(10/20) от низа контента с подписями (D63/D91). Реестр
`notes/bpmn-autolayout/baseline/known_violations.json`: снята устаревшая запись
6.txt INV-8 (исправлено), добавлены 2 настоящих дефекта 11.txt — INV-8 полоса
70.5 и INV-9 `Flow_27` × `BoundaryEvent_2` (дата 2026-12-18). Прогон по
эталонам: было 15 (3 known / 12 новых) → стало 5 (все известны), 0 новых; код
возврата 0. В `tests/run_all.py` добавлен набор `bpmn-invariants`
(`tests/bpmn-invariants/run_tests.py`, 8 проверок, 0.5 c): новые нарушения и
«мёртвые» записи реестра — провал. Снимки `baseline/invariants.json` и
`baseline/metrics.json` пересняты. SKILL: репозиторная копия синхронизирована с
`.cline` (правки D102 были только в `.cline`), §4.5 и §7.4 ссылаются на
инструмент. Golden 11/11.
D104 (хвосты D101): H-I14 закрыт — `recalculateDi` больше не возвращает
`model` (вызов результат игнорировал), у функции JSDoc с мутацией модели на
месте; `catch (error)` с неиспользуемой привязкой заменён на `catch {`
(`BpmnDiagram.js:139`, `renderer.js:292`) — прочих `catch (error)` в конвертере
нет. H-I9: вертикальный габарит контейнера вынесен в `containerSpan`
(две копии цикла в `scanMessageCorridors`/`scanMessageTargetCorridors`);
«тройка lookup source/target» оставлена осознанно — двухстрочный идиом,
обёртка не короче. Правка к D103: папка набора переименована в
`tests/bpmn-invariants/` (правило `structure`: имя набора = имя папки; с
`bpmn_invariants` набор `structure` падал). Golden 11/11, `structure` и
`bpmn-invariants` зелёные.

## A. Сетка и резервирование

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-A1 | `c = elem.col` — инвариант «своя клетка» отменён | 2 | открыт |
| H-A2 | `r` по номеру ветки, а не по X-окнам | 2 | открыт |
| H-A3 | `branchSlotShift` / `applyBranchSlots` — полоса по детекту | 5 | открыт |
| H-A4 | `reserveCrossedBands` + 3–4 полных пересчёта раскладки | 5 | открыт |
| H-A5 | `scanMessageCorridors` — ручной выбор «жертвы» | 7 | открыт |
| H-A6 | `enforceColumnOrder` — восстановление монотонности | 5 | открыт |
| H-A7 | `placeDetachedNodes` — спец-ряд для узлов вне потока | 2 | открыт |
| H-A8 | два пасса «концы вправо» (`col` и `x`); `col` переехал в `calcGridStructure` (D63), `alignEndEventRight` — открыт | 2 | открыт |
| H-A9 | `packLaneRows` — компенсация H-A2 | 2 | открыт |
| H-A10 | 4 пасса выравнивания колонок; `resolveColumnOverlaps` восстановлен (7), `alignVisualColumns` удалён (D63) | 2 | открыт |
| H-A11 | два X-компрессора (`compactDeadColumns` + `optimizeLayout`) | 2 | открыт |
| H-A12 | `cellW`/`contentLeft`/`contentRight`/`free/2` | 2 | открыт |

## B. Подписи

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-B1 | `eventLabelBounds/SizeFor` + `eventLabelMaxShift` | 3 | открыт |
| H-B2 | `placeEventLabel` с fallback-наложением | 3 | открыт |
| H-B3 | `spreadForEventLabels` — сдвиг столбца после сетки | 3 | закрыт (D63) |
| H-B4 | `spreadEventLabelsFromStrokes` + цикл `labelsSignature` | 3 | открыт |
| H-B5 | `applyLabelReserves` — резерв только для части потоков | 3 | закрыт (D63) |
| H-B6 | `attachNodeLabels`-ветки + `nodeLabel*` + `gatewaySideLabel` | 3 | открыт |
| H-B7 | `placeFlowLabel` — ordered candidates, fallback = первый | 3 | открыт |
| H-B8 | 5 мест для подписи граничного события | 3/4 | открыт |
| H-B9 | три конвенции измерения | 1 | в работе (D62) |
| H-B10 | `updatePool` включает подписи и трассы в габарит | 6 | открыт |
| H-B11 | `eventLabelMaxWidth = 90` — факт о bpmn.io | 1 | принят |

## C. Подпроцессы

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-C1 | абсолютные координаты детей + `origin*`/`shift*` | 6 | открыт |
| H-C2 | `fitSubprocessFrame` — рамка только растёт | 6 | открыт |
| H-C3 | `clearFrameColumns` — двойной порог `x`/`col` | 6 | открыт |
| H-C4 | `clearFrameOverhang` + защёлка `frameOverhangDone` | 6 | закрыт (D63) |

## D. Дорожки и Y

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-D1 | `padLaneRows` + `rowIndex = i·B` | 2 | открыт |
| H-D2 | `compactLaneGaps` — обратный H-D1; два самостоятельных вызова удалены (D63), метод остался в `pullRowsUp` | 2 | открыт |
| H-D3 | 5 копий расчёта полосы дорожки | 1 | открыт |
| H-D4 | `pullRowsUp` + `regionRowGaps` + `containerWall` + откат по `routeShape` | 2 | открыт |
| H-D5 | `compactDeadRows` с двумя порогами | 2 | закрыт (D63) |
| H-D6 | `updatePool` пересчитывает контент после раскладки | 6 | открыт |
| H-D7 | `laneLabelWidth`/`poolElemShift` — числа рендерера | 1 | принят |

## E. Артефакты

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-E1 | `collectArtifactReserves`: `+` сверху, `max` снизу | 4 | открыт |
| H-E2 | `hasVerticalPort`: точная и грубая ветки | 4 | открыт |
| H-E3 | `placeArtifactGroup` — 130 строк side-specific | 4 | открыт |
| H-E4 | `placeArtifactLabel` — обход дефолта рендерера | 4 | открыт |
| H-E5 | `clearArtifactEntryBands` — правка waypoints в DI | 4 | открыт |
| H-E6 | `raiseFrame` + `artifactLabelSpace` | 4 | открыт |
| H-E7 | `annotationColumnX` + `axesAbove` | 4 | открыт |

## F. Message flow

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-F1 | `collectMessageCorridors` — догадка о направлении | 7 | открыт |
| H-F2 | коридор внедрён в 4 пасса | 7 | открыт |
| H-F3 | `alignMessageFlowTargets` + `syncBlackBoxPools` + `processBottom` | 7 | открыт |
| H-F4 | `messageFlowRoutes` и 5 помощников, скан Y шагом 3 px | 7 | открыт |
| H-F5 | `participantFlowWaypoints` — отдельный маршрут | 7 | открыт |

## G. Роутинг

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-G1 | каскад `arrowType` из 10 типов | 5 | открыт |
| H-G2 | 10 функций маршрута + `orthogonalize` | 5 | открыт |
| H-G3 | две «первые ветки» (`isUpperBranch…`/`isFirstIncoming…`) | 5 | открыт |
| H-G4 | `boundaryUpRoute`/`gatewayUpRoute` не обходят подписи | 5 | открыт |
| H-G5 | `upColumnRoute` — магические кандидаты | 5 | открыт |
| H-G6 | `bb` и `laneBypassBottom` — дубль формулы | 1 | открыт |

## H. Инфраструктура

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-H1 | `structuralKey` зависит от имён потоков | 6 | открыт |
| H-H2 | пределы итераций 1000/200/4/3/2 | 5 | открыт |
| H-H3 | `labelsSignature` — строковое сравнение | 3 | открыт |
| H-H4 | `routeShape`/`routesLostShape` — proxy-метрика | 5 | открыт |
| H-H5 | флаг `compactRows` | 5 | открыт |
| H-H6 | допуски 0.5/1e-6/1.5/2/5/0.51 | 1 | открыт |
| H-H7 | пары формул, обязанные совпадать вручную | 1–7 | открыт |
| H-H8 | 33 D-решения как заплатки | — | открыт |

## I. Аудит структуры (чистка кода)

Срез не «что мешает раскладке», а «что мешает читать и менять код»: дубли,
мёртвый код, длина методов, комментарии. Критерий приёмки — `python
tests/bpmn_golden.py` = 11/11 (XML символ в символ), раскладка не меняется.
Замеры аудита (до D101): 16 файлов без `upstream.js` — 14 669 строк,
комментарии 3 268 (22 %); `BpmnLayoutGenerator.js` — 7 622 строки, 173 метода,
28 методов > 60 строк (3 218 строк = 42 % файла), 2 122 строки комментариев;
`layout/layoutConfig.js` — 53 % комментариев. `TODO|FIXME|HACK|console.` в
коде конвертера — 0 вхождений.

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-I1 | мёртвый API статистики кэша: `getLayoutStats`/`resetLayoutStats`/`clearLayoutCache` (`BpmnDiGenerator.js:19–31`) и реэкспорт из `converter.js:4,10` — 0 потребителей | 0 | закрыт (D101) |
| H-I2 | мёртвые `messageFlowWaypoints` (`layoutUtils.js:448–467`) и `simpleWaypoints` (`layoutUtils.js:971–991`, звался только из первого) | 0 | закрыт (D101) |
| H-I3 | мёртвые `labelBandsOf` + getter `bands` в `contentRect` + `nodeLabelBands` (`BpmnLayoutGenerator.js:2527–2530, 2904–2943`); вызовы прятались за `const layout = this` | 0 | закрыт (D101) |
| H-I4 | ключи-сироты: `boundaryBottomOffset` (`layoutConfig.js:32`), `POOL_LABEL_LINE` (`layoutUtils.js:187`), `export` у `POOL_LABEL_PAD` и `LAYOUT_MODULES` (`layout/index.js:43`) | 0 | закрыт (D101) |
| H-I5 | осиротевший JSDoc D21 (блок висел над чужим JSDoc, описанного метода рядом нет) + 4 комментария, оборванные на «…»: `BpmnLayoutGenerator.js:4835`, `layoutUtils.js:971`, `stages.js:516`, `renderer.js:43` | 0 | закрыт (D101): JSDoc перенесён к `compactDeadColumns`, фразы дописаны |
| H-I6 | мёртвая ветка `destroy()` BPMN-рендерера: повторный поиск `.bpmn-status` после `statusBox.remove()` и в `#render-pane` вместо хоста статуса (`renderer.js:344–349`) | 0 | закрыт (D101) |
| H-I7 | дубли между модулями: `lineAt` (`converter.js:13–20` ≡ `shared/bpmnModel/buildModel.js:28`), `saveFile` (`bpmn/renderer.js:299–309` ≡ `flexforms/renderer.js:200`), три имени экранирования + локальный `escapeAttr` (`serializeBpmn.js:9–12`, `utils/escape.js:11`, `utils/utils.js:114`) | 1 | закрыт (D101): `lineAt` → `shared/bpmnModel/utils.js`, `saveFile` → `shared/renderer.js:66`, alias `escapeHtml` удалён, `serializeBpmn.js` на `escAttr`, локальный хелпер — `escAttrMultiline` |
| H-I8 | дубли в `stages.js` (message flow): вычитание занятых полос (`1448–1459` ≡ `1613–1624`), зеркальные `segmentClearAlong`/`segmentClearAcross` (`1683–1695` ≈ `1699–1711`), скан полос шагом `MESSAGE_LANE_STEP` (`1753–1761` ≡ `1826–1833`), границы зазора пулов (`1722–1750` ≡ `1797–1812`) | 1 | закрыт (D101): `subtractBlockedRanges`, `segmentClear`, `messagePoolGap`, `messageLaneValues` |
| H-I9 | дубли в генераторе: три сканера «отрезок трассы × чужая фигура» (`reserveCrossedBands`/`pullCrossings`/`pullFlowClearances`), 5 копий тонкой рамки отрезка, 4 копии рамки фигуры +1/−2, слияние интервалов (`compactDeadColumns` ≡ `regionRowGaps`), 4-строчные окна (82 совпадения: `prefixBoxes`, обход дорожки, разбор трассы) | 1 | в работе (D101): `eachFlowObstacle`, `segmentRect`, `figureRect`, `mergeIntervals`; «тройка lookup source/target» и 4-строчные окна остались; D104 — `containerSpan` |
| H-I10 | кэш геометрии: `structuralKey` (92 строки ручного перечисления входов), снимок и возврат перечисляют одни и те же поля, 9 полей коридора восстанавливались тремя способами (`BpmnDiGenerator.js:50–403`) | 1 | в работе (D101): `CORRIDOR_FIELDS` + `corridorSnapshot`/`restoreCorridors`, копии — `copyPoint`/`copyWaypoints`; `structuralKey` остался ручным (см. H-H1) |
| H-I11 | `applyGeometry` мутировал модель до полной проверки id: при `return false` узлы/дорожки/коридоры оставались частично переписанными | 1 | закрыт (D101): `snapshotCovers` проверяет снимок до записи |
| H-I12 | висячие D-ссылки D17/D21/D23 (в `notes`/`SKILL.md`/`backlog.md` нет, в коде 7 мест); кейсы с координатами в комментариях — 69 упоминаний в генераторе, 19 в `stages.js` | 1 | в работе (D102): ссылки на удалённые пассы в комментариях сняты; висячие D17/D21/D23 и координаты в комментариях остались |
| H-I13 | god-object: `BpmnLayoutGenerator.js` — 7 622 строки, 173 метода, 28 методов > 60 строк (`layoutProcess` 323, `resolveMessageCorridorAxes` 298, `updatePool` 271, `calcEdges` 225); `stages.js` — 69 функций (`placeArtifactGroup` 141, см. H-E3) | 5 | открыт |
| H-I14 | контракты: `recalculateDi` возвращает `model`, вызов (`converter.js:59`) результат игнорирует, мутация модели в JSDoc не описана; `catch (error)` с неиспользуемой привязкой (`BpmnDiagram.js:139`, `renderer.js:292`) | 0 | закрыт (D104): JSDoc с мутацией модели, без возврата `model`; `catch {` |
| H-I15 | комментарии: 3 268 строк = 22 % кода конвертера; генератор 2 122 строки (28 %), 21 блок ≥ 15 строк = 439 строк; `layoutConfig.js` — 53 % комментариев | 1 | в работе (D102): комментарии-призраки сняты; общий срез ещё не делался |
| H-I16 | два движка раскладки в проде: `yarbp` (~11,7 тыс. строк своего кода) и `bpmnio2` (660 + vendored `upstream.js` 8 884) — эталон и границы ответственности не зафиксированы | 1 | открыт |
| H-I17 | разрез H-H6: `1e-6` в слиянии интервалов и зазоров, инсет +1/−2, шаг 1 px в переборе (`stages.js:1782`) | 1 | открыт |

## J. Честный аудит (`13-honest-audit.md`)

Восстановленный чекер инвариантов + проба мутаций + статический срез.
Триаж 12 «новых» нарушений: 2 настоящих (оба 11.txt), 10 — дрейф чекера и
документации от кода. Детали и числа — в `13-honest-audit.md`.

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-J1 | инварианты удалены (`5b7eb6f`), приёмка — только побайтовый эталон; `tests/bpmn_golden.py` нет в `tests/run_all.py` | 1 | закрыт (D103): `tools/bpmn_invariants.py` + `tools/bpmn_metrics.py` возвращены, реестр известных, набор `bpmn-invariants` в `run_all.py` |
| H-J2 | 11.txt: мёртвая полоса между контентом Lane_3 и Lane_4 — 70.5 при норме 36 (INV-8) | 2 | открыт, в known (2026-12-18) |
| H-J3 | 11.txt: `Flow_27` перечёркивает подпись `BoundaryEvent_2` — угол 5 px (INV-9) | 3 | открыт, в known (2026-12-18) |
| H-J4 | дрейф чекера/SKILL от кода: INV-4 ×5 (канон D91/D98), INV-19 ×3 (поля 10/20 против 28/38), INV-18 ×1 (D93); SKILL §4.5 п.4 и п.19 поправлены | 1 | закрыт (D102/D103): чекер приведён к коду, 0 новых |
| H-J5 | комментарии-призраки: блоки 394–407/469/598 и ~10 ссылок на удалённые `spreadForEventLabels`/`compactDeadRows`/`alignVisualColumns` как на живые, ложное «resolveColumnOverlaps снят» при вызове на 379 | 1 | закрыт (D102) |
| H-J6 | битый JSDoc `pullRowsUp` (пустые строки внутри блока, 6077–6086) | 0 | закрыт (D102) |

## Правило ведения

Пункт закрывается **только** когда метод удалён из кода и инварианты фазы
зелёные. Пометка «закрыт» без удаления не ставится: «оставил на всякий
случай» — это тот же костыль, только с другой стороны.

