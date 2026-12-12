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
| `compactDeadRows` | несущий | 3 |
| `compactLaneGaps` | несущий (вызов в `pullRowsUp`); два самостоятельных вызова избыточны и удалены | 4 (при полном удалении метода) |
| `padLaneRows` | несущий | 2–7 |
| `pullRowsUp` | несущий | 4 |
| `packLaneRows` | несущий | 5 |
| `optimizeLayout` | несущий | 1–7 |
| `realignByLogicalColumns` | несущий | 3–7 |
| `alignVisualColumns` | несущий | 4, 6, 7 |
| `pullNodesLeft` | несущий | 3, 5, 7 |
| `resolveColumnOverlaps` | несущий | 7 |
| `alignEndEventsToRight` | несущий | 2, 4, 6, 7 |
| `alignEndEventRight` | несущий | 3, 4, 6, 7 |
| `clearBoundaryLabelColumns` | несущий | 3, 4, 6, 7 |
| `clearBoundaryPinIndent` | несущий | 6 |
| `spreadForFlowLabels` | несущий | 1, 3, 6, 7 |
| `spreadForEventLabels` | несущий | 1, 2, 4, 6, 7 |
| `spreadEventLabelsFromStrokes` | несущий | 7 |
| `keepMessageCorridors` | **кандидат** | — (7/7) |
| `clearFrameColumns` | несущий | 4, 7 |
| `clearFrameOverhang` | **кандидат** | — (7/7) |
| `separateBoundaryLabelTexts` | **кандидат** | — (7/7) |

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
   `clearFrameOverhang`, `separateBoundaryLabelTexts`) на 1..7 не влияют, но
   это не доказательство ненужности: перед удалением нужен отдельный
   кейс-репро или приёмка, что правило переехало в модель.

## Следующий шаг

`buildAxes` должен считать X-полосу из фактического интервала контента
(фигура + подписи + стек артефактов), а не из `cellW`. После этого
`compactDeadColumns` становится лишним — аудит показывает, что сейчас он
несущий именно из-за разницы «резерв клетки ≠ фактический интервал».
