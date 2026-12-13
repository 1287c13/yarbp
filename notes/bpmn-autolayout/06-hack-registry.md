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
D66: `contentRect` стал `footprint` (виды `top`/`bottom`, `occupied`, `window`,
`intervalsX`, `poolRect`, `bounds`, `labelBands`); удалены `contentTop`,
`contentBottom`, `nodeLabelRects`, `nodeLabelBands`. На `footprint` переведены
`compactDeadColumns`, `verticalBlocked`, `freeCorridorsByGeometry`,
`labelBlocked`, `occupiedRects`, `packLaneRows`, `pullRowsUp`, `updatePool`,
`padLaneRows`. Геометрия 1:1: golden 7/7, метрики 0 различий, инварианты
4 известных / 0 новых. Закрыт H-B9.
D67: клетка `(col−1)·B + branch` (H-A1), X-полоса на клетку, один
X-компрессор `compressAxis('x')` (бывший `compactDeadColumns`), один
Y-компрессор дорожек `compressLaneGaps`. Удалены 27 методов X/Y-компенсации
(см. 08-refactor-plan §4, статус D67). Площадь пула выросла: 1 +6.6 %,
2 +37.7 %, 3 +107 %, 4 +131 %, 5 +111 %, 6 +78 %, 7 +73 % — цена уникальной
клетки; эталоны 1–7 пересняты. Инварианты: 3 известных / 0 новых; INV-4
`Flow_34` — известное, закрывает Ф7. Закрыты H-A1, H-A3, H-A4, H-A5, H-A6,
H-A8…H-A12, H-D1, H-D2, H-D4, H-H4, H-H5.
D68: X-компакция — канал 24/плашка только после последней подколонки
логической колонки, между подколонками ветвей 0 (ширина 2 −24, 3 −190,
4 −120, 5 −216, 6 −120, 7 −226). Y interval packing `packRows` проверен,
но в код не включён до Ф5: текущий `calcEdges` после слияния рядов даёт 9
INV-17. H-A2 остаётся открытым до роутера.
D69: Y-компакция — `pullRowsUp` + `regionRowGaps`/`containerWall`/
`regionLinkedToOutside` с откатом `routeShape`/`routesLostShape`
(`contentTop/Bottom` → `footprint`). Высоты вернулись к baseline:
4 857 → 637, 5 957 → 855; 6/7 без изменений. Страховка роутера
`avoidFigureCrossings` после `updatePool` убрала 7.txt INV-9. Инварианты:
2 известных / 0 новых (6 INV-8 — Ф4, 7 INV-4 — Ф7). H-D4 и H-H4 снова
открыты: Y-компрессор и откат по форме трасс остаются до нового роутера.

## A. Сетка и резервирование

| ID | Кратко | Фаза | Статус |
|---|---|---|---|
| H-A1 | `c = elem.col` — инвариант «своя клетка» отменён; возвращён `c=(col−1)·B+branch` (D67) | 2 | закрыт (D67) |
| H-A2 | `r` по номеру ветки, а не по X-окнам | 2 | открыт |
| H-A3 | `branchSlotShift` / `applyBranchSlots` — полоса по детекту; удалены (D67) | 5 | закрыт (D67) |
| H-A4 | `reserveCrossedBands` + 3–4 полных пересчёта раскладки; удалены (D67) | 5 | закрыт (D67) |
| H-A5 | `scanMessageCorridors` — ручной выбор «жертвы»; удалён (D67) | 7 | закрыт (D67) |
| H-A6 | `enforceColumnOrder` — восстановление монотонности; удалён (D67) | 5 | закрыт (D67) |
| H-A7 | `placeDetachedNodes` — спец-ряд для узлов вне потока | 2 | открыт |
| H-A8 | два пасса «концы вправо» (`col` и `x`); правило `maxCol+1` и `alignEndEventRight` удалены (D67) | 2 | закрыт (D67) |
| H-A9 | `packLaneRows` — компенсация H-A2; удалён (D67), ряд задаёт клетка | 2 | закрыт (D67) |
| H-A10 | 4 пасса выравнивания колонок; `alignVisualColumns` удалён (D63), `realign/resolve/pull` — D67 | 2 | закрыт (D67) |
| H-A11 | два X-компрессора: `optimizeLayout` удалён, `compactDeadColumns` → `compressAxis('x')` (D67) | 2 | закрыт (D67) |
| H-A12 | `cellW`/`contentLeft`/`contentRight`/`free/2`; клетка = footprint, `free/2` удалён (D67) | 2 | закрыт (D67) |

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
| H-B9 | три конвенции измерения; один `footprint` (D66) | 1 | закрыт (D66) |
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
| H-D1 | `padLaneRows` + `rowIndex = i·B`; удалён (D67), зазор дорожки — в сетке | 2 | закрыт (D67) |
| H-D2 | `compactLaneGaps` — обратный H-D1; удалён (D67), заменён `compressLaneGaps` | 2 | закрыт (D67) |
| H-D3 | 5 копий расчёта полосы дорожки; полоса — `footprint`, `laneBypassBottom` — только обводная трасса (D66) | 1 | закрыт (D66) |
| H-D4 | `pullRowsUp` + `regionRowGaps` + `containerWall` + откат по `routeShape`; возвращены как Y-компрессор (D69) до роутера/interval packing | 2 | открыт |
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
| H-H4 | `routeShape`/`routesLostShape` — proxy-метрика отката Y-компрессора; возвращены (D69) | 5 | открыт |
| H-H5 | флаг `compactRows`; удалён (D67) | 5 | закрыт (D67) |
| H-H6 | допуски 0.5/1e-6/1.5/2/5/0.51 | 1 | открыт |
| H-H7 | пары формул, обязанные совпадать вручную | 1–7 | открыт |
| H-H8 | 33 D-решения как заплатки | — | открыт |

## Правило ведения

Пункт закрывается **только** когда метод удалён из кода и инварианты фазы
зелёные. Пометка «закрыт» без удаления не ставится: «оставил на всякий
случай» — это тот же костыль, только с другой стороны.

