# BPMN: покрытие спецификации, контекстные подсказки, авто-раскладка

Ветка: `feature/bpmn-coverage`. Три направления, одно общее правило: **язык
не трогаем**. Всё, что ниже, живёт в `src/js/converters/**` (и в общих слоях
подсказок/линтера как подключаемые расширения). Ни один новый ключ не должен
требовать правок лексера/парсера: конвертер — подключаемый модуль и обязан
описывать свои ключи сам.

---

## 0. Что уже есть (проверено по коду)

| Слой | Файл | Роль |
|---|---|---|
| Словари | `shared/bpmnModel/definitions.js` | `TASK_TAG_MAP`, `GATEWAY_TAG_MAP`, `EVENT_DEFINITION_MAP`, `LOCATION`, `LOOP`, `ATTRIBUTE_KEYS`, `ENTITY_KEYS`, `KNOWN_NODE_KEYS` |
| Модель | `shared/bpmnModel/BpmnModel.js` | классы узлов/потоков/артефактов |
| Сборка | `shared/bpmnModel/buildModel.js` | AST → модель + `warnings[]` |
| Раскладка | `bpmn/BpmnLayoutGenerator.js` | сетка, координаты, стрелки, `optimizeLayout` |
| DI | `bpmn/BpmnDiGenerator.js` | фазы DI поверх раскладки + кэш |
| XML | `bpmn/serializeBpmn.js` | модель → `bpmn:definitions` |
| Подсказки | `bpmn/suggestions.js` | статический словарь для `SuggestionProvider` |
| Тесты | `tests/converters/*` | smoke + golden-снимки + проверки раскладки |

Диагностика конвертера доходит до панели: `warn()` → `definitions.warnings` →
`converter.warnings` → `.bpmn-status` (3 в строке, остальное в `title`).

---

## 1. Спецификация богаче конвертера (главная работа)

Сейчас молча понижается или не поддержано вовсе:

| Чего нет | Что теряется |
|---|---|
| `задача .тип задача` / `ручная` | абстрактный `task` и `manualTask` неотличимы от «по умолчанию» |
| `шлюз .тип эксклюзивный/исключающий/включающий/сложный` | меню подсказок предлагает значения, которых конвертер не знает; `complexGateway` нет |
| `событие .тип отмена` | `cancelEventDefinition` |
| тело таймера | `<bpmn:timerEventDefinition/>` пустой → таймер нерабочий в движках |
| `condition` у условного события | `<bpmn:conditionalEventDefinition/>` без обязательного `<bpmn:condition>` — невалидно по схеме |
| `messageRef` / `errorRef` / `signalRef` / `escalationRef` | событие не связано с объявлением; `<bpmn:message>`, `<bpmn:error>`, `<bpmn:signal>`, `<bpmn:escalation>` в `definitions` не выводятся |
| `name` у `linkEventDefinition` | связка «ссылка-источник ↔ ссылка-цель» не работает |
| `isForCompensation` | задача-компенсатор не помечена |
| неизвестный `.тип` задачи | понижается до `manualTask` **без предупреждения** (у шлюза и события предупреждение есть) |

### 1.1 Синтаксис (только ключи конвертера)

```yarbp
событие = Ждём ответ .тип таймер .длительность PT5M
событие = Проверка .тип таймер .цикл R/PT1H
событие = Дедлайн .тип таймер .срок "2026-01-01T09:00:00Z"
событие = Сумма велика .тип условие .условие "сумма > 100000"
событие = Заказ получен .сообщение Заказ принят
событие = Сбой оплаты .ошибка Оплата не прошла
событие = Стоп .сигнал Остановить конвейер
событие = Руководителю .эскалация Просрочка
событие = Отмена .тип отмена
задача = Вернуть деньги .компенсация да
шлюз = Развилка .тип сложный
```

Правила:
- `.длительность` / `.срок` / `.цикл` / `.условие` / `.сообщение` / `.ошибка` /
  `.сигнал` / `.эскалация` **подразумевают** определение события, если `.тип` не
  задан (`.сообщение` → `messageEventDefinition` и т.д.);
- явный `.тип` главнее; противоречие («`.тип таймер` + `.сообщение`») —
  предупреждение, определение берётся из `.тип`;
- `.сообщение`/`.ошибка`/`.сигнал`/`.эскалация` объявляют одноимённый
  root-элемент в `definitions` и ссылаются на него (`messageRef` и т.д.);
  одинаковое имя = один элемент, как `dataObject` по имени;
- `.компенсация да` → `isForCompensation="true"` у активности.

### 1.2 Правки

1. `definitions.js` — `TASK_TAG_MAP` (+`задача`, `ручная`), `GATEWAY_TAG_MAP`
   (+`сложный`, алиасы `эксклюзивный`/`исключающий`/`включающий`),
   `EVENT_DEFINITION_MAP` (+`отмена`), новые `EVENT_DETAIL_KEYS` (тело
   определения), `EVENT_REF_KEYS` (ссылки на root-элементы), `ROOT_ELEMENT_TAGS`,
   новые ключи в `ATTRIBUTE_KEYS`, `sizeFor` для `complexGateway`.
2. `BpmnModel.js` — `BpmnDefinitions.rootElements`, у `BpmnFlowNode`
   `eventDefinitionDetails` и `isForCompensation`.
3. `buildModel.js` — `resolveEventDefinition()`, `resolveRootElement()`,
   предупреждения вместо тихого понижения (`.тип` задачи, битая `связь`,
   `.вызывает` не у `callActivity`, несколько определений у одного события).
4. `serializeBpmn.js` — root-элементы, тело определений событий, `isForCompensation`.
5. `BpmnDiGenerator.js` — `structuralKey` учитывает новые поля (кэш раскладки).

---

## 2. Контекстные подсказки

Проблема: словарь `bpmn/suggestions.js` расходится с конвертером
(`.тип шлюза` предлагает `эксклюзивный`/`включающий`, которых нет в
`GATEWAY_TAG_MAP`; у события нет `.тип`; нет `вызов`, `.вызывает`,
`данные-вход`/`данные-выход`/`группа`; нет значений из документа).

1. **Словарь генерируется** из `definitions.js` (как список флейворов в
   `suggestions/commonDirectives.js`): типы задач, шлюзов, определений событий,
   `LOCATION`, `LOOP`. Рассинхрон невозможен по построению.
2. **Хук динамических вариантов** в `SuggestionProvider`: `variants` может быть
   функцией `(env) => [...]`, `env = { ast, text, cursorOffset, config, node,
   language, context }`. Остальные словари (`ui`, `xpm`, `flexforms`) — массивы,
   поведение не меняется.
3. **Значения из документа** (`bpmn/suggestionSources.js`):
   - `.роль` → имена из `..роли` текущего процесса;
   - `.вызывает` → `.ид` других процессов;
   - `.сообщение`/`.ошибка`/`.сигнал`/`.эскалация` → уже объявленные имена;
   - `связь` → стрелка вписывается вместе с ключом (`связь --> ` → `связь = --> `):
     после значения, разобранного как список, `resolveContext` отдаёт `null`,
     поэтому `.ид` узла в этой позиции подсказать нельзя (см. §6).
4. Принцип «одного атомарного токена» (`tests/autocomplete/README.md`,
   `backlog.md` Q2-27): никаких `ключ:тип = $0`; тип живёт в отдельном слоте.

---

## 3. Авто-раскладка: сложные схемы

1. `isGatewayId()` сейчас `id.includes('Gateway')` — при явном `.ид`
   (`шлюз .ид Проверка`) шлюз перестаёт быть шлюзом для раскладки. Заменить на
   определение по `tag` (elemParams/node/repr), с прежним фолбэком.
2. Ветка `bb` (шлюз→шлюз) делает `reduce` с инициализатором `elemsOfStructure[0]`
   — на пустом ряду падает. Добавить безопасный фолбэк на прямую стрелку.
3. `complexGateway` — размер, маркер (`isMarkerVisible` не нужен, маркер из тега),
   участие в шлюзовой логике раскладки.
4. Регресс-кейсы: явные `.ид` у шлюзов, слияние шлюз→шлюз, вложенные
   подпроцессы, fan-out в 4+ ветки. Проверки наложений и подписей уже есть в
   `tests/converters/run_tests.py` — новые кейсы проверяются сами.

---

## 4. Тесты и документация

- `tests/converters/cases/bpmn_types.yarbp` — новый кейс: все новые типы и тела
  определений; регистрируется в `cases.json`, снимок пересъёмкой.
- `tests/converters/converters.html` — smoke-проверки: `task`/`manualTask`,
  `complexGateway`, тело таймера, `conditionExpression` у условного события,
  `messageRef` + `<bpmn:message>` в `definitions`, `isForCompensation`,
  `cancelEventDefinition`, предупреждение на неизвестный `.тип` задачи.
- `tests/autocomplete` — динамические варианты (роли, `.ид`).
- `converters.md` — раздел «Конвертер BPMN»: таблица типов и свойств.
- `notes/backlog.md` — запись о сделанном + что осталось (multiple-события,
  event subprocess, ad-hoc, transaction).
- Прогоны: `tests/converters`, `tests/autocomplete`, `tests/lint`, `tests/run_all.py`.

---

## 5. Порядок работ

1. План (этот файл).
2. `definitions.js` → `BpmnModel.js` → `buildModel.js` → `serializeBpmn.js`.
3. Подсказки: хук в `SuggestionProvider` + переписанный `bpmn/suggestions.js`.
4. Раскладка: `isGatewayId`, `bb`, `complexGateway`.
5. Тесты и golden, документация.

---

## 6. Состояние (04.12.2026)

Сделано и проверено:

- словари и модель: типы задач/шлюзов, `отмена`, тело определения события,
  ссылки на root-элементы, `isForCompensation`;
- сборка: `resolveEventDefinition` / `resolveRootElement`, предупреждения вместо
  тихих понижений;
- сериализация: `message`/`error`/`signal`/`escalation` в `definitions`, тело
  `timerEventDefinition`/`conditionalEventDefinition`, `isForCompensation`;
- подсказки: генерация из `definitions.js`, `variants`-функция в
  `SuggestionProvider`, значения из документа (роли, `.ид` процессов,
  объявленные имена);
- раскладка: `isGatewayId` по тегу (регресс-тест «явный `.ид` не меняет ни одной
  координаты DI»), безопасный `bb`, размер `complexGateway`;
- тесты: `tests/converters` — +18 проверок и кейс `cases/bpmn_types.yarbp`
  (golden), `tests/autocomplete` — +5 проверок на панель подсказок.

Осознанно не делали (в бэклоге, запись B-8): multiple-события, `transaction`,
`adHocSubProcess`, event subprocess, `resourceRole`/`potentialOwner`,
`loopCardinality`/`collection`, `documentation`/`extensionElements`.

Известное ограничение подсказок: после `связь = --> ` каретка попадает в
позицию, где `resolveContext` возвращает `null` (значение разобрано как
список). Чтобы это починить, нужен отдельный слот контекста для «значение,
состоящее из оператора и операнда» — это правка общего слоя подсказок, а не
конвертера; в этой ветке язык и общий слой не трогали. Обходной путь сейчас:
`связь -->` вписывает `связь = --> `, id набирается руками.

