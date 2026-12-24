# Конвертер `bpmn-di` — BPMN-раскладка портом `bpmn-di-generator`

Каталог — **готовый к встраиванию конвертер ЯРБП** (`! как бпмн-ди`): та же
структура, что у конвертеров проекта yarbp (`src/js/converters/<id>/`), тот же
контракт (`index.js` + `converter.js` + `renderer.js` + `suggestions.js`).
Копируется в yarbp целиком:

```text
src/js/converters/bpmn-di/          ← весь этот каталог
```

и добавляется одной строкой в `CONVERTER_DEFINITIONS` (`registry.js`):

```js
import { bpmnDiConverter } from './bpmn-di/index.js';
```

## Что внутри

| Файл | Роль | Откуда |
| --- | --- | --- |
| `index.js` | паспорт конвертера (`id: 'bpmn-di'`, `names: ['bpmn-di','бпмн-ди']`) | по контракту yarbp |
| `converter.js` | AST → модель (`buildModel`) → DI → XML | из `bpmn/converter.js` |
| `BpmnDiGenerator.js` | `recalculateDi(model, options)` — вызов раскладки | из `bpmn/BpmnDiGenerator.js` (без кэша) |
| `serializeBpmn.js` | модель → BPMN 2.0 XML с DI-слоем | **копия** из `bpmn/` |
| `renderer.js`, `BpmnDiagram.js` | панель результата (XML и предпросмотр bpmn-js) | **копии** из `bpmn/` |
| `suggestions.js`, `suggestionSources.js` | словарь подсказок разметки | **копии** из `bpmn/` |
| `layout/index.js` | реестр модулей раскладки (модуль один) | из `bpmn/layout/index.js` |
| `layout/algorithms.js` | словарь директивы `! алгоритм-автораскладки` | из `bpmn/layout/algorithms.js` |
| `layout/dibpmn/**` | **порт** `bpmn-di-generator.py` | этот репозиторий |

Генерация DI-слоя взята из существующего конвертера `bpmn` (та же
`serializeBpmn` + запись геометрии в модель), автораскладка — порт
`bpmn-di-generator.py` (шаги 1–9, см. `readme.md` этого репозитория).

Импорты, которые работают только внутри yarbp (ожидаемо): `../../core/…`,
`../../utils/…`, `../shared/bpmnModel/…`, `../contract.js`. Свой код порта
(`layout/dibpmn/**`) зависимостей не имеет — это ES-модули без импортов вне
каталога, как и требует контракт модуля раскладки.

## Порт: что где лежит

| Файл порта | Разделы `bpmn-di-generator.py` |
| --- | --- |
| `constants.js` | «Константы шагов», наборы тегов |
| `textMetrics.js` | `wrap_words`, `plate_size`, `text_lines` |
| `diagram.js` | `class Diagram` (разбор) → адаптер `BpmnDefinitions` → `Diagram` |
| `geometry.js` | `_rects_overlap`, `_seg_hits_rect`, `_seg_crosses_rect`, `_seg_orient`, `rect_seg_dist`, `rect_dist`, `_box_hit_point` |
| `step01Branches.js` | «Шаг 1»: `outgoing`, `incoming`, `structure_elements`, `link_pairs`, `boundary_children`, `rootElements`, `assign_branches`, `assign_steps` |
| `ring.js` | `class Ring`, `required_cell`, `artifact_rects`, `span_need` |
| `sizes.js` | `element_size`, `is_collapsed`, `role_of`, `assign_roles`, `artifact_size`, `element_artifacts`, `element_groups`, `group_frames` |
| `grid.js` | `class Grid`, `build_network`, `placement_order`, `offsets`, `place`, `element_center`, `element_box`, `attach_box`, `item_boxes`, `grid_coords` |
| `step04Flows.js` | «Шаг 4»: `handle`, `first_outgoing`, `arrow_type`, `route_sequence_flows`, `resolve_artifacts` (A14) |
| `step05Compress.js` | «Шаг 5»: `grid_flow_type`, `grid_waypoints`, `derive_grid`, `valid_grid`, `build_state`, `_recalc`, `try_step`, `_elem_at`, `_analyze`, `h_pass`, `v_pass`, `compress` |
| `frame.js` | `content_bbox`, `subprocess_size` |
| `structure.js` | `layout_structure` (оркестровка шагов) |
| `convertDi.js` | `_add_structure_di` (DI-записи структуры и подпроцессов) |
| `BpmnDiLayoutGenerator.js` | контракт модуля раскладки: `new(model, options).generate()` |

### Состояние порта

Портирован **весь алгоритм**: шаги 1–9 (ветки и шаги, модель сетки, размеры и
размещение, линии тока, сжатие сетки, потоки сообщений и ассоциации, подписи,
полосные сжатия, изолированные фрагменты), сборка DI-словаря (`pool_shapes`,
`scheme_blocks`, `route_cross_message_flows`, `place_cross_message_labels`,
`build_di_layer`) и запись геометрии в модель.

Сверка с прототипом — `tests/bpmn-di/run.py`:

```powershell
python tests\bpmn-di\run.py --di examples\1\1.bpmn examples\2\2.bpmn
```

сравнивает **итоговый DI-словарь** порта (`shapes` + `edges`) со словарём
`BpmnLayoutGenerator.generate_di_layer` прототипа тем же допуском 1e-6.
«Пиксель в пиксель» — это и есть равенство этих чисел: фигуры, подписи,
ломаные, пулы, дорожки, «чёрные ящики» и межпроцессные потоки сообщений.

`examples/2/2.bpmn` (большая наивная схема) считается долго — прототип на ней
тоже тратит ~70 с, порт близок к этому (полосные сжатия и перебор подписей
идут с полным пересчётом геометрии).

## Отличия порта от исходника

1. **Вход — модель, а не файл.** Прототип разбирает `.bpmn` и берёт размеры
   форм из исходного DI-слоя (`di_shapes`); в yarbp геометрия приходит из
   разметки (`node.bounds`) или не приходит вовсе — тогда берутся размеры форм
   по умолчанию (`DEFAULT_SIZES`, те же числа, что у конвертера `bpmn`).
2. **Шлюзы по тегу.** В исходнике шлюз опознаётся подстрокой `Gateway` в id
   (`A4`); здесь — подстрокой в id **или** в теге элемента (разметка yarbp id
   по тегу не строит).
3. **Порядок дорожек.** Прототип сортирует дорожки по `y` фигуры дорожки из
   DI; в модели геометрии дорожек нет — порядок берётся как объявлен.
4. **Узел вне дорожек** получает роль 1 (в `.bpmn` из bpmn.io такого не
   бывает; в разметке — обычное дело).
5. **Членство в группах** — по `group.owners` модели (в исходнике — по
   `categoryValueRef` узла).
6. **Сноски** берутся из `collaboration.textAnnotations` (yarbp переносит туда
   сноски процессов).
7. **Кэша раскладки нет** (`BpmnDiGenerator.js`): порт детерминирован и
   считает раскладку целиком.
8. **Директива `! не-сдвигать-события-конца`** разбирается (словарь подсказок
   её знает), но порт её не читает — у него своя раскладка конечных событий.

## Директивы

```yarbp
! как БПМН-ДИ
! алгоритм-автораскладки bpmn-di
```

Алиасы значения: `bpmn-di`, `bpmn.di`, `bpmndi`, `di`, `бпмн-ди`, `бпмн.ди`,
`ди`. Неизвестное значение — предупреждение конвертера и раскладка по
умолчанию (она же единственная).

## Проверка

```powershell
python tests\bpmn-di\run.py                                   # шаги 1–5 на simple.bpmn
python tests\bpmn-di\run.py --di                              # DI-слой simple.bpmn
python tests\bpmn-di\run.py --di examples\1\1.bpmn examples\2\2.bpmn
```

`run.py` поднимает локальный HTTP-сервер (Chrome не грузит ES-модули из
`file://`), гоняет `tests/bpmn-di/port.js` в headless Chrome и сравнивает
результат с `tests/bpmn-di/reference.py` — эталон считает сам прототип
(`bpmn-di-generator.py`). `--di` сверяет итоговый DI-словарь (`shapes` +
`edges`) с `BpmnLayoutGenerator.generate_di_layer`; без флага сверяются
промежуточные шаги 1–5 и проверяется, что генератор заполняет геометрию.

`examples/2/2.bpmn` считается долго (прототип ~70 с), поэтому запускать её
лучше отдельной командой, а не в общем прогоне.
