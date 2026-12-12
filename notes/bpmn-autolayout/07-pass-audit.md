# 07. Аудит пост-пассов раскладки

Метод: по одному отключаем вызов пасса в `BpmnLayoutGenerator.js`, запускаем
`python tests/bpmn_golden.py` и смотрим, какие принятые кейсы расходятся.
`code=0` — на 1..7 пасс не влияет (кандидат на удаление/перенос правила);
`code=1` — пасс несущий, его правило должно быть заменено общим, а не удалено.
Файл после каждого прогона восстанавливается; эталоны не менялись.

## Результат

| Пасс | Результат | Расходятся |
|---|---|---|
| `compactDeadColumns` | несущий | 4, 5 |
| `compactDeadRows` | **удалён (D63)**: Y-сжатие держит pullRowsUp | 3 |
| `compactLaneGaps` | несущий (вызов в `pullRowsUp`); два самостоятельных вызова избыточны и удалены | 4 (при полном удалении метода) |
| `padLaneRows` | несущий | 2–7 |
| `pullRowsUp` | несущий | 4 |
| `packLaneRows` | несущий | 5 |
| `optimizeLayout` | несущий | 1–7 |
| `realignByLogicalColumns` | несущий | 3–7 |
| `alignVisualColumns` | **удалён (D63)**: оба вызова и метод | — (7/7) |
| `pullNodesLeft` | несущий | 3, 5, 7 |
| `resolveColumnOverlaps` | **удалён (D63)**: оба вызова и метод | — (7/7) |
| `alignEndEventsToRight` | правило переехало в `calcGridStructure` (D63) | — (7/7) |
| `alignEndEventRight` | несущий | 3, 4, 6, 7 |
| `clearBoundaryLabelColumns` | несущий | 3, 4, 6, 7 |
| `clearBoundaryPinIndent` | несущий | 6 |
| `applyLabelReserves` | **удалён (D63)**: резерв считается в `buildAxes` | — (7/7) |
| `spreadForFlowLabels` | несущий | 1, 3, 6, 7 |
| `spreadForEventLabels` | несущий | 1, 2, 4, 6, 7 |
| `spreadEventLabelsFromStrokes` | несущий | 7 |
| `keepMessageCorridors` | **удалён (D63)** | — (7/7) |
| `clearFrameColumns` | несущий | 4, 7 |
| `clearFrameOverhang` | **удалён (D63)** | — (7/7) |
| `separateBoundaryLabelTexts` | **удалён (D63)** | — (7/7) |

## Что это значит

1. **Удалять пасс «по названию» нельзя.** Почти каждый несёт правило, которого
   нет в другом месте: концы вправо, подписи boundary, подписи потоков,
   возврат из нижней дорожки, рамка контейнера. Это подтверждает исходный
   разбор: проблема не в существовании правил, а в том, что они живут
   пассами-компенсациями, а не в модели клетки.
2. **X-ось — самый большой клубок:** `optimizeLayout`, `realignByLogicalColumns`,
   `alignVisualColumns`, `pullNodesLeft`, `resolveColumnOverlaps`,
   `compactDeadColumns` — шесть пассов на одну ось. Их общая замена —
   `content`-полоса из фактического footprint и один `compress(axis)`.
3. **Y-ось и дорожки:** `padLaneRows`, `compactDeadRows`, `pullRowsUp`,
   `packLaneRows` (+ кандидат `compactLaneGaps`). Замена — ряд как
   `content`-полоса, `channel` 18/36 и interval packing по X-окнам.
4. **Подписи:** `spreadForFlowLabels`, `spreadForEventLabels`,
   `spreadEventLabelsFromStrokes`, `clearBoundaryLabelColumns`,
   `clearBoundaryPinIndent`, `separateBoundaryLabelTexts`, `clearFrameColumns`,
   `clearFrameOverhang`. Замена — подпись как элемент стека footprint'а,
   `channel` под плашку, `pin` и правый вынос подписи boundary.
5. **Кандидаты** (`compactLaneGaps`, `keepMessageCorridors`,
   `clearFrameOverhang`, `separateBoundaryLabelTexts`) на 1..7 не влияют. Три
   из них удалены в D63: golden 7/7, инварианты 4 известных / 0 новых, метрики
   без отличий. `compactLaneGaps` оставлен — его зовёт `pullRowsUp`.

## Следующий шаг

`buildAxes` должен считать X-полосу из фактического интервала контента
(фигура + подписи + стек артефактов). `xFootprint` уже свёл размер клетки в
одну точку; следующий шаг — заменить резерв фактическим интервалом и оставить
один компрессор. После этого `compactDeadColumns`/`optimizeLayout` станут
лишними — аудит показывает, что сейчас они несут именно разницу «резерв клетки
≠ фактический интервал».
## D63: проба канала под плашку потока

Метод: `buildAxes` расширил `channel` до
`max(columnGap, edgeLabelSize + 2*edgeLabelGapX)` и `spreadForFlowLabels`
отключён полностью (оба вызова). Подпроцессные каналы не включались: передача
`sp.repr` в `buildAxes` расширяет 3.txt/4.txt/7.txt на 8/14/18 px — это
отдельный шаг с приёмкой.

Результат по метрикам: площадь пула 1.txt −14.8 %, 3.txt +4.0 %, 4.txt −3.4 %,
6.txt −4.7 %, 7.txt −1.1 %, 2/5.txt без изменений. Но инварианты дают 6 новых
INV-6 («подпись потока пересекает фигуру»):

| Кейс | Подпись/фигура |
|---|---|
| 1.txt | `Flow_2`/`Activity_2` |
| 4.txt | `Flow_1`/`Activity_3`, `Flow_2`/`Activity_4` |
| 6.txt | `Flow_2`/`Activity_2`, `Gateway_2`/`Activity_5` |
| 7.txt | `Flow_8`/`Activity_5` |

Вывод: канал под плашку — необходимое, но не достаточное правило.
`placeFlowLabel` ставит подпись у начала ветки или у вертикального выхода
шлюза, а `spreadForFlowLabels` двигает столбцы уже после `optimizeLayout`,
в том числе для веток, уходящих вниз. Пока пасс несущий; его удаление — после
переноса `labelBox` в footprint подписи (фаза 3), а не после расширения канала.

С восстановленным пассом и центрированием по полной клетке геометрия снова
1:1 (golden 7/7, метрики пустые); `contentCols`/`channel` остаются каркасом
следующего шага.

## D63: проба A12 (клетка = content box)

Метод: `calcElemsCoords` ставит фигуру в `accumulatedWidth + contentLeft`, без
`free/2`; остаток широкой колонки остаётся справа. Это правило A12 из
`01-analysis.md`: клетка — content box, позиция фигуры — одна функция.

Результат: golden 1/2.txt проходят, 3–7.txt расходятся. Площадь пула:
4.txt −0.9 %, 6.txt +1.4 %, 7.txt +1.9 %, остальные без изменений. Инварианты:
4 новых нарушения в 7.txt — INV-17 `Flow_6`/`BoundaryEvent_1`,
`Flow_6`/`Activity_2`, `Flow_29`/`Activity_7` (сегмент 1 сквозь фигуру) и
INV-21 `Flow_2` (штырёк 10 < 24).

Вывод: A12 нельзя включать до того, как ветка граничного события получит
собственный ряд/канал, а роутер — общий коридор. `free/2` пока держит 7.txt;
удаление — вместе с `clearBoundaryLabelColumns`/`clearBoundaryPinIndent` и
маршрутизацией, а не отдельным изменением `calcElemsCoords`.

## D63: `resolveColumnOverlaps`

Первый вызов (сразу после `realignByLogicalColumns`) снят: колонки держат
`optimizeLayout` и `compactDeadColumns`. Изменения только в `7.txt`:

| Что | Было | Стало | Причина |
|---|---|---|---|
| ширина пула | 2277.75 | 2313.5 | правый край больше не подтягивается первым проходом |
| правые фигуры/линии | x | +35.75 | тот же сдвиг правой части |

Метрики: 1–6 без изменений, 7.txt +1.5 % (в пределах +5 %). Инварианты:
4 известных / 0 новых. Эталон `7.txt` обновлён с приёмкой.

Затем снят второй вызов и удалён сам метод: геометрия не изменилась (golden
7/7, метрики те же).

## D63: `alignVisualColumns`

Первый вызов (после `compactDeadRows`) снят отдельно: 4.txt ширина 1388 → 1393
(+0.4 %), 6.txt 910 → 911.5 (+0.2 %), 7.txt 2277.75 → 2323.5 (+1.9 %).
Инварианты: 4 известных / 0 новых.

Затем снят финальный вызов и удалён сам метод: 4.txt +0.4 %, 6.txt +0.2 %,
7.txt −0.3 % (2271.0). Инварианты: 4 известных / 0 новых. Эталоны 4/6/7
обновлены с приёмкой.

## D63: `compactDeadRows`

Метод и его помощник `laneBoundaries` удалены. Меняется только 3.txt: высота
954 → 972 (+2.4 %); 1/2/4/5/6/7 без изменений. Инварианты: 4 известных /
0 новых. Эталон 3.txt обновлён с приёмкой. Y-сжатие остаётся в `pullRowsUp`
и `compactLaneGaps`.


