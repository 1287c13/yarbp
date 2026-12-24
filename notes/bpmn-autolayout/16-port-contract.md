# 16. ТЗ для проекта `bpmn-di-generator`: контракт порта для yarbp

**Кому:** агенту в репозитории `1287c13/bpmn-di-generator`
(локальная копия `C:\_works\d\bpmn-layout`, `master`).
**От:** сессии yarbp (`1287c13/yarbp`, ветка `feature/bpmn-layout-v2`, D108).

## 0. Зачем это

В yarbp конвертер `bpmn` (своя раскладка ЯРБП + порт bpmn.io 2.0) удалён
целиком; на его место поставлен конвертер `bpmn-di` — **копия каталога
`converters/bpmn-di/`** из этого репозитория (`src/js/converters/bpmn-di/`).
Договор простой: yarbp забирает обновления **заменой каталога целиком**, без
ручного мержа.

Сейчас upstream-каталог к такой замене **не готов**: при копировании «как есть»
раскладка на разметке yarbp падает — в yarbp-копии уже лежат 3 локальные правки,
которых нет в upstream (§1). Их надо внести в upstream, иначе следующая замена
их сотрёт. И доработка алгоритма (дефекты, которые видит заказчик) должна
выйти из этого репозитория **уже в copy-paste-виде** (§2–§4).

**Где что лежит на этой машине:**

- этот репозиторий (твой): `C:\_works\d\bpmn-layout` — `1287c13/bpmn-di-generator`,
  ветка `master`;
- yarbp-копия конвертера: `C:\_works\d\yarbp-deepseek\yarbp\src\js\converters\bpmn-di\`
  — правки §1 в ней уже внесены, файлы можно взять оттуда как есть
  (`layout/dibpmn/diagram.js`, `suggestions.js`) и сверить `git diff`;
- кейсы разметки ЯРБП (smoke на реальных схемах, разметка — до строки `<?xml`):
  `C:\_works\d\yarbp-deepseek\yarbp\notes\cases\bpmn-golden\1..11.txt`;
- прогон yarbp-конвертера: из `C:\_works\d\yarbp-deepseek\yarbp` —
  `python tests/bpmn_golden.py` (эталоны там от прежней раскладки и с новой
  сверяются вручную; важно, чтобы не было `СБОЙ`/исключений по всем 11 кейсам).

**Порядок работы:** §1 можно делать сразу (и отдельным коммитом — это
разблокирует перенос в yarbp); доработка раскладки — по списку дефектов,
который даёт заказчик, тем же порядком: прототип → порт → `converters/bpmn-di/`
в том же коммите.

---

## 1. Внести в upstream (обязательно, до/вместе с доработкой алгоритма)

### 1.1. `converters/bpmn-di/layout/dibpmn/diagram.js` — `defaultShapeSize` отдаёт `{w,h}`

**Сейчас** (upstream, строки ~24–36):

```js
export function defaultShapeSize(tag, collapsed = false) {
  if (tag === 'startEvent' || tag === 'endEvent' ||
      tag === 'intermediateThrowEvent' || tag === 'intermediateCatchEvent' ||
      tag === 'boundaryEvent') return { ...DEFAULT_SIZES.event };
  ...
  return { ...DEFAULT_SIZES.task };
}
```

`DEFAULT_SIZES` записаны как `{ width, height }`, а вызывающий код
(`addNode`, `addArtifact`) читает `size.w` / `size.h`:

```js
const size = boundsSize(node.bounds) || defaultShapeSize(node.tag, collapsed);
const shape = { w: size.w, h: size.h };      // → { w: undefined, h: undefined }
```

В yarbp у узлов модели **нет `bounds`** (геометрия приходит из разметки, а не
из файла `.bpmn`) — это штатный путь, `boundsSize` возвращает `null`, и в сетку
уходят `undefined`/`NaN` → на шаге 7 `labels: no place for StartEvent_1 ...`
(падают все 11 кейсов yarbp).

**Надо:**

```js
export function defaultShapeSize(tag, collapsed = false) {
  // `DEFAULT_SIZES` записаны как `{ width, height }`; адаптер и дальше ждёт `{ w, h }`.
  const pick = (key) => ({ w: DEFAULT_SIZES[key].width, h: DEFAULT_SIZES[key].height });
  if (tag === 'startEvent' || tag === 'endEvent' ||
      tag === 'intermediateThrowEvent' || tag === 'intermediateCatchEvent' ||
      tag === 'boundaryEvent') return pick('event');
  if (String(tag).includes('Gateway')) return pick('gateway');
  if (CONTAINER_TAGS.has(tag)) return pick(collapsed ? 'task' : 'subProcess');
  if (tag === 'dataObjectReference') return pick('dataObjectRef');
  if (tag === 'dataStoreReference') return pick('dataStoreRef');
  if (tag === 'textAnnotation') return pick('textAnnotation');
  return pick('task');
}
```

**Почему не ловится вашими тестами:** `reference.py` всегда кладёт в модель
`bounds` из DI → `boundsSize` не null → `defaultShapeSize` не вызывается.
Просьба добавить в `tests/bpmn-di/` прогон модели **без `bounds`**
(`bounds: null` у всех узлов) и сверять с прогоном, где `bounds` равны
`DEFAULT_SIZES`: геометрия должна совпасть (1e-6).

### 1.2. `diagram.js` — имя привязки данных не подпись ассоциации

`buildModel.js` yarbp кладёт в `name` у `dataInputAssociation` /
`dataOutputAssociation` имя объекта данных (наследство прежнего DI); в BPMN
у привязки данных подписи нет. Порт читает `assoc.name` в `collectLabels` →
пытается поставить плашку → `labels: no place for DataOutputAssociation_1
"Заявление"` (кейс КАСКО, `11.txt`).

**Сейчас:**

```js
const addAssociation = (assoc, source, target) => {
  ...
  name: assoc.name || '',
  ...
};
...
addAssociation(assoc, assoc && assoc.sourceRef, node.id);      // dataInputAssocs
addAssociation(assoc, node.id, assoc && assoc.targetRef);      // dataOutputAssocs
```

**Надо:**

```js
// `withName = false` — привязка данными: в BPMN у неё нет подписи.
const addAssociation = (assoc, source, target, withName = true) => {
  ...
  name: withName ? (assoc.name || '') : '',
  ...
};
...
addAssociation(assoc, assoc && assoc.sourceRef, node.id, false);
addAssociation(assoc, node.id, assoc && assoc.targetRef, false);
```

Явные `association` (`process.associations` / `collaboration.associations`) —
имя по-прежнему берётся (`withName = true`).

### 1.3. `converters/bpmn-di/suggestions.js` — doc директивы алгоритма

**Сейчас:** `doc: 'Алгоритм автораскладки: yarbp, bpmn-io-2'` (осталось от
конвертера `bpmn`, в котором был выбор алгоритмов).

**Надо** (чтобы не расходилось со словарём):

```js
doc: 'Алгоритм автораскладки: ' + Object.keys(LAYOUT_ALGORITHM_TITLES).join(', '),
```

---

## 2. Контракт, который должен сохраняться при доработке алгоритма

### 2.1. Что копируется в yarbp

Только `converters/bpmn-di/**` — ничего больше. Следствия:

- импорты только внутри каталога плюс разрешённые (уже есть в README
  конвертера): `../../core/…`, `../../utils/…`, `../shared/bpmnModel/…`,
  `../contract.js`; внутри `layout/dibpmn/**` импортов вне каталога нет;
- никакого Node, сборки, пакетов; чистые ES-модули для браузера
  (Chrome/Edge), без `console.*`;
- `layout/dibpmn/**` не читает DOM и не тянет утилиты yarbp.

### 2.2. Неизменные точки входа и имена (их импортирует yarbp)

| Файл | Что обязано остаться |
|---|---|
| `index.js` | `export const bpmnDiConverter = defineConverter({ id: 'bpmn-di', names: ['bpmn-di', 'бпмн-ди'], title, description, loadRenderer: () => import('./renderer.js').then(m => m.BPMNRenderer), suggestions: bpmnSuggestions })`. Контракт `defineConverter`: ровно 1 латинский алиас, максимум 1 кириллический |
| `converter.js` | `export class YarbpBPMNConverter` (плюс алиас `YarbpBpmnDiConverter`), `constructor(ast, options)`, `convert()` → XML, `this.warnings` = `[{ line, message }]` |
| `BpmnDiGenerator.js` | `export function recalculateDi(model, options)` |
| `layout/index.js` | `generateLayout(model, algorithm, options)`, `DEFAULT_LAYOUT_ALGORITHM`, `readLayoutDirective`, `readEndEventsDirective`, `LAYOUT_ALGORITHM_VALUES`, реэкспорт словаря из `algorithms.js`; модуль остаётся `pipeline: false` (в yarbp нет общего конвейера `bpmn/layout/pipeline/`, он удалён) |
| `layout/algorithms.js` | `LAYOUT_DIRECTIVE_NAME`, `END_EVENTS_DIRECTIVE_NAME`, `LAYOUT_ALGORITHM_ALIASES`, `LAYOUT_ALGORITHM_TITLES`, `normalizeLayoutAlgorithm` — единственный словарь директивы `! алгоритм-автораскладки` |
| `suggestions.js` | `export const bpmnSuggestions`; значения меню строятся из `algorithms.js` (`LAYOUT_ALGORITHM_TITLES`), руками список не дублировать |
| `renderer.js` | `export class BPMNRenderer` |
| `BpmnDiagram.js` | просмотрщик bpmn-js — как есть |
| `serializeBpmn.js` | без изменений (формат XML — контракт yarbp) |
| `layout/dibpmn/BpmnDiLayoutGenerator.js` | `export class BpmnDiLayoutGenerator(model, options)` с `generate()`; `options.processes` — подмножество процессов; `generate()` пишет только геометрию (`node.bounds`, `node.labelPos`, `flow.waypoints`, `flow.labelPos`, `lane.bounds`, `process.bounds`, артефакты/группы), семантику модели не меняет |

Имена файлов и каталога `converters/bpmn-di` — не менять (yarbp копирует по
именам). Внутри `layout/dibpmn/**` структуру менять можно свободно, новые
файлы — можно.

### 2.3. Чего не трогать (общее для yarbp)

- `BpmnDefinitions`/`buildModel.js` (`shared/bpmnModel/*`), `serializeBpmn.js`,
  `contract.js` — общие для yarbp (их ещё использует конвертер `mermaid`).
  Если алгоритму нужны новые данные из модели — берите их в адаптере
  `layout/dibpmn/diagram.js`, а не меняйте `buildModel`.
- `src/manifest.json`, `src/version.json` yarbp — штамп выкладки, от вас не
  требуется.

### 2.4. Что можно менять свободно

Всё внутри `converters/bpmn-di/layout/dibpmn/**` — файлы, методы, константы,
внутренности `generate()`; геометрия/алгоритм — как решит ваша задача.

---

## 3. Что сдать

1. Изменения в `converters/bpmn-di/**` — **одним коммитом** с прототипом
   (`bpmn-di-generator.py`) и тестами.
2. Порт синхронен прототипу: `python tests/bpmn-di/run.py --di examples/1/1.bpmn`
   — 0 расхождений (обязательно); `examples/2/2.bpmn` — по возможности (~70 с).
3. Правки §1 внесены; добавлен прогон «модель без `bounds`» (§1.1).
4. В README конвертера и в сообщении коммита — список изменённых файлов и
   подтверждение, что §1 внесён и структура каталога сохранена.
5. Если для алгоритма понадобились новые поля модели — перечислите их в README
   (yarbp-агент добавит в адаптер `diagram.js` со своей стороны).

---

## 4. Как yarbp забирает изменения (после вашей доработки)

1. `converters/bpmn-di/**` → `src/js/converters/bpmn-di/**` заменой файлов
   (переводы строк LF → CRLF нормализует yarbp-сторона).
2. `python tests/run_all.py` — 13 из 13.
3. `python tests/bpmn_golden.py` — все 11 кейсов должны конвертироваться без
   `СБОЙ` (сверка с эталонами — вручную у заказчика; эталоны не переснимаются
   автоматически).
4. Smoke: XML всех 11 кейсов импортируется bpmn-js без ошибок.

---

## 5. Коротко: что уже сделано на стороне yarbp (D108, `2de75fa`)

- удалён конвертер `bpmn` (`src/js/converters/bpmn/**`);
- поставлен `src/js/converters/bpmn-di/` — ваша копия + правки §1.1–§1.3;
- `registry.js`: `bpmnDiConverter`; старые директивы `! как БПМН` / `! as bpmn`
  ведут на новый конвертер (`LEGACY_FLAVOR_ALIASES`);
- тесты yarbp: `bpmn_golden.py` импортирует `bpmn-di/converter.js`,
  `autocomplete` ждёт единственный алгоритм `bpmn-di`, `run_all.py` 13/13.
