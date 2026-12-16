export const NAMESPACES = Object.freeze({
  xsi:    'http://www.w3.org/2001/XMLSchema-instance',
  bpmn:   'http://www.omg.org/spec/BPMN/20100524/MODEL',
  bpmndi: 'http://www.omg.org/spec/BPMN/20100524/DI',
  dc:     'http://www.omg.org/spec/DD/20100524/DC',
  di:     'http://www.omg.org/spec/DD/20100524/DI',
});

export const TARGET_NAMESPACE = 'http://bpmn.io/schema/bpmn';
export const EXPORTER         = 'yarbp';
export const EXPORTER_VERSION = '2.0';

export const INDENT = '  ';

export const SIZES = Object.freeze({
  task:           { width: 100, height: 80  },
  gateway:        { width: 50,  height: 50  },
  event:          { width: 36,  height: 36  },
  dataObjectRef:  { width: 36,  height: 50  },
  dataStoreRef:   { width: 50,  height: 50  },
  textAnnotation: { width: 100, height: 30  },
  subProcess:     { width: 350, height: 200 },
  participant:    { width: 600, height: 250 },
  lane:           { width: 600, height: 250 },
});

// Оценка ширины символа подписи: по ней считается перенос текста и размер
// плашек (комментарий, подпись потока на стрелке, подпись шлюза).
export const LABEL_CHAR_WIDTH = 6.8;

const TASK_TAGS = new Set([
  'task', 'manualTask', 'userTask', 'serviceTask', 'scriptTask',
  'sendTask', 'receiveTask', 'businessRuleTask', 'callActivity',
]);

export function sizeFor(tag, options) {
  if (tag === 'startEvent' || tag === 'endEvent' ||
      tag === 'intermediateThrowEvent' || tag === 'intermediateCatchEvent' ||
      tag === 'boundaryEvent') return SIZES.event;
  if (tag === 'exclusiveGateway' || tag === 'parallelGateway' ||
      tag === 'inclusiveGateway' || tag === 'eventBasedGateway' ||
      tag === 'complexGateway') return SIZES.gateway;
  // Свёрнутый подпроцесс — обычная фигура-активность (100×80, как в bpmn.io);
  // 350×200 — это рамка развёрнутого, под содержимое. Транзакция и ad-hoc —
  // те же рамки подпроцесса, только с маркером в нижней границе.
  if (isSubProcessTag(tag)) {
    return options && options.collapsed ? SIZES.task : SIZES.subProcess;
  }
  if (tag === 'dataObjectReference') return SIZES.dataObjectRef;
  if (tag === 'dataStoreReference') return SIZES.dataStoreRef;
  if (tag === 'textAnnotation') return SIZES.textAnnotation;

  // Ширина задачи — всегда стандартная (100, как в bpmn.io): длинная подпись
  // переносится внутри фигуры, а не растягивает её и всю схему вширь.
  return SIZES.task;
}

export function isTaskTag(tag) {
  return TASK_TAGS.has(tag);
}

// Все три вида — контейнеры с общей геометрией подпроцесса: содержимое,
// рамка, сворачивание. Различаются только тегом и маркером в bpmn.io.
const SUBPROCESS_TAGS = Object.freeze(new Set([
  'subProcess', 'transaction', 'adHocSubProcess',
]));

export function isSubProcessTag(tag) {
  return SUBPROCESS_TAGS.has(tag);
}

export const TASK_TAG_MAP = Object.freeze({
  'задача':              'task',
  'ручная':              'manualTask',
  'сервис':              'serviceTask',
  'скрипт':              'scriptTask',
  'пользователь':        'userTask',
  'отправка-сообщения':  'sendTask',
  'получение-сообщения': 'receiveTask',
  'бизнес-правило':      'businessRuleTask',
  'вызов':               'callActivity',
});
// Тип по умолчанию — задача пользователя: в описании процесса шаг без `.тип`
// выполняет человек в системе (форма, согласование), а не «ручная» работа на
// бумаге. `ручная`/`задача` остаются явными значениями `.тип`.
export const DEFAULT_TASK_TAG = 'userTask';

export const GATEWAY_TAG_MAP = Object.freeze({
  'эксклюзивный': 'exclusiveGateway',
  'исключающий':  'exclusiveGateway',   // алиас: так шлюз зовут в обиходе
  'параллельный': 'parallelGateway',
  'инклюзивный':  'inclusiveGateway',
  'включающий':   'inclusiveGateway',   // алиас
  'событийный':   'eventBasedGateway',
  // Параллельный событийный шлюз: та же фигура, но `eventGatewayType="Parallel"`
  // (bpmn.io рисует плюс вместо ромба). Отдельное значение `.тип` — без флага.
  'событийный-параллельный': 'eventBasedGateway',
  'сложный':      'complexGateway',
});
export const DEFAULT_GATEWAY_TAG = 'exclusiveGateway';

export const EVENT_GATEWAY_TYPE = Object.freeze({
  PARALLEL: 'Parallel',
});

/**
 * Вид подпроцесса: значение `.тип`.
 *
 * Тег определяет маркер, а `triggeredByEvent` — событийный подпроцесс: он
 * запускается событием, стоит ВНЕ потока (нет входящих/исходящих sequence
 * flow) и в раскладке занимает отдельный ряд.
 */
export const SUBPROCESS_TYPE_MAP = Object.freeze({
  'обычный':    { tag: 'subProcess',      triggeredByEvent: false },
  'транзакция': { tag: 'transaction',     triggeredByEvent: false },
  'ад-хок':     { tag: 'adHocSubProcess', triggeredByEvent: false },
  'событийный': { tag: 'subProcess',      triggeredByEvent: true  },
});
export const DEFAULT_SUBPROCESS_TYPE = 'обычный';

// Латинское написание — только алиас конвертера: подсказки русского диалекта
// отфильтровывают латиницу, поэтому каноническое значение русское.
export const SUBPROCESS_TYPE_ALIASES = Object.freeze({
  'ad-hoc': 'ад-хок',
  'adhoc':  'ад-хок',
});

// `.метод` транзакции — стандартные значения BPMN `transactionMethod`.
export const TRANSACTION_METHOD_MAP = Object.freeze({
  'компенсация': '##Compensate',
  'образ':       '##Image',
  'склад':       '##Store',
});

// `.порядок` ad-hoc подпроцесса: `Parallel` — значение по умолчанию BPMN,
// поэтому в XML пишем только `Sequential`.
export const ADHOC_ORDER_MAP = Object.freeze({
  'параллельно':    'Parallel',
  'последовательно': 'Sequential',
});

// `.срабатывание` множественного события: `любое` — multiple (ИЛИ),
// `все` — parallelMultiple (И).
export const MULTIPLE_TRIGGER = Object.freeze({
  ANY: 'любое',
  ALL: 'все',
});

// `.проверка` цикла: условие проверяется до итерации или после.
export const LOOP_CHECK = Object.freeze({
  BEFORE: 'до',
  AFTER:  'после',
});


// Определения событий BPMN 2.0: `событие = X .тип <вид>`.
export const EVENT_DEFINITION_MAP = Object.freeze({
  'сообщение':   'messageEventDefinition',
  'таймер':      'timerEventDefinition',
  'ошибка':      'errorEventDefinition',
  'сигнал':      'signalEventDefinition',
  'эскалация':   'escalationEventDefinition',
  'условие':     'conditionalEventDefinition',
  'компенсация': 'compensateEventDefinition',
  'завершение':  'terminateEventDefinition',
  'отмена':      'cancelEventDefinition',
  'ссылка':      'linkEventDefinition',
});

// Тело определения события: `событие = Ждём .тип таймер .длительность PT5M`.
// Ключ сам подразумевает определение, если `.тип` не задан: короче писать, и
// промахнуться мимо типа нельзя.
export const EVENT_DETAIL_KEYS = Object.freeze({
  'длительность': { kind: 'duration',  definition: 'timerEventDefinition' },
  'срок':         { kind: 'date',      definition: 'timerEventDefinition' },
  'цикл':         { kind: 'cycle',     definition: 'timerEventDefinition' },
  'условие':      { kind: 'condition', definition: 'conditionalEventDefinition' },
});

// Ссылка события на объявленный root-элемент: `событие = … .сообщение Заказ`.
// Одинаковое имя — один и тот же элемент в `definitions` (как `данные` по имени).
export const EVENT_REF_KEYS = Object.freeze({
  'сообщение': { kind: 'message',    definition: 'messageEventDefinition',
                 attribute: 'messageRef',    rootTag: 'message',    prefix: 'Message' },
  'ошибка':    { kind: 'error',      definition: 'errorEventDefinition',
                 attribute: 'errorRef',      rootTag: 'error',      prefix: 'Error' },
  'сигнал':    { kind: 'signal',     definition: 'signalEventDefinition',
                 attribute: 'signalRef',     rootTag: 'signal',     prefix: 'Signal' },
  'эскалация': { kind: 'escalation', definition: 'escalationEventDefinition',
                 attribute: 'escalationRef', rootTag: 'escalation', prefix: 'Escalation' },
});

export const CATCH_EVENT_DEFINITIONS = Object.freeze(new Set([
  'messageEventDefinition',
  'timerEventDefinition',
  'signalEventDefinition',
  'conditionalEventDefinition',
]));

export const EVENT_DIRECTION = Object.freeze({
  CATCH: 'ловящее',
  THROW: 'бросающее',
});

export const LOCATION = Object.freeze({
  START:        'начало',
  INTERMEDIATE: 'промежуточное',
  END:          'конец',
});

export const LOOP = Object.freeze({
  PARALLEL:   'параллель',
  SEQUENTIAL: 'последовательно',
  STANDARD:   'цикл',
});

export const ARTIFACT_OFFSETS = Object.freeze({
  commentAbove:    32,
  dataObjectAbove: 30,
  dataStoreBelow:  30, // от нижней границы пула
});

/**
 * Сторона артефакта относительно своего владельца (`.положение`).
 *
 * `t` — над владельцем, `r` — справа, `b` — под, `l` — слева. Значение по
 * умолчанию зависит от вида артефакта: данные и комментарии стоят над задачей
 * (так рисуют в bpmn.io), база данных — под ней.
 */
export const ARTIFACT_SIDE_MAP = Object.freeze({
  'верх': 't',
  'право': 'r',
  'низ': 'b',
  'лево': 'l',
});

export const ARTIFACT_DEFAULT_SIDE = Object.freeze({
  'комментарий': 't',
  'данные': 't',
  'данные-вход': 't',
  'база-данных': 'b',
});

/**
 * `.внутри-дорожки` по умолчанию: данные и комментарии живут внутри полосы
 * (рамка пула поднимается под них), база данных — снаружи, под пулом.
 */
export const ARTIFACT_DEFAULT_INSIDE = Object.freeze({
  'комментарий': true,
  'данные': true,
  'данные-вход': true,
  'база-данных': false,
});

/**
 * Ключи, которые являются атрибутами (`.ключ значение`), а не узлами.
 *
 * `isFlowNode` считает потоковым узлом всё, чего здесь нет, поэтому новый
 * служебный атрибут обязан попасть в этот список — иначе опечатка вида
 * `.положении низ` превратится в «задачу» с именем-атрибутом.
 */
export const ATTRIBUTE_KEYS = Object.freeze(new Set([
  'ид',
  'тип',
  'роль',
  'х',
  'у',
  'ш',
  'в',
  'х-закр',
  'у-закр',
  'ш-закр',
  'в-закр',
  'расположение',
  'повторение',
  'направление',
  'прерывающее',
  // `.прервать-поток да` — после элемента нет исходящей линии (обрыв потока).
  'прервать-поток',
  'условие',
  'по-умолчанию',
  'пул',
  'вызывает',
  'компенсация',
  // Вид подпроцесса и его настройки: транзакция (`метод`), ad-hoc (`порядок`).
  'свернутый',
  'метод',
  'порядок',
  // Граничное событие подпроцесса: `.граничное да` — ветка подпроцесса
  // прикреплена к его границе; по умолчанию `нет` (событие внутри потока).
  'граничное',
  // Множественное событие: `.срабатывание все` (parallelMultiple) или `любое`.
  'срабатывание',
  // Определения событий-ссылок и компенсации.
  'связка',
  'компенсирует',
  // Детали повторения: кратность/условие завершения (multi-instance),
  // максимум/проверка (standard loop).
  'кратность',
  'условие-завершения',
  'максимум',
  'проверка',
  // Артефакты: сторона относительно владельца и «внутри дорожки или снаружи пула».
  'положение',
  'внутри-дорожки',
  // Тело определения события (таймер, условие) — см. EVENT_DETAIL_KEYS.
  'длительность',
  'срок',
  'цикл',
  // Ссылки события на объявленные message/error/signal/escalation.
  'сообщение',
  'ошибка',
  'сигнал',
  'эскалация',
  // `.алгоритм-автораскладки bpmn.io` у процесса — выбор модуля раскладки
  // (см. `converters/bpmn/layout/index.js`). Без ключа — раскладка ЯРБП.
  'алгоритм-автораскладки',
]));

// Алгоритмы автораскладки: канонический id <- значения атрибута процесса
// `.алгоритм-автораскладки` (латиница/кириллица, точка/дефис — как удобно).
export const DEFAULT_LAYOUT_ALGORITHM = 'yarbp';

export const LAYOUT_ALGORITHM_ALIASES = Object.freeze({
  'yarbp':      'yarbp',
  'ярбп':       'yarbp',
  'bpmn.io':    'bpmn.io',
  'bpmn-io':    'bpmn.io',
  'bpmnio':     'bpmn.io',
  'бпмн.ио':    'bpmn.io',
  'бпмн-ио':    'bpmn.io',
});

// Канонические значения для подсказок (редактор).
export const LAYOUT_ALGORITHM_VALUES = Object.freeze(['yarbp', 'bpmn.io']);

/**
 * Нормализовать значение `.алгоритм-автораскладки`.
 * Пустое значение — алгоритм по умолчанию; неизвестное — `null` (будет
 * предупреждение, как у неизвестного `.тип`).
 */
export function normalizeLayoutAlgorithm(value) {
  const text = String(value === null || value === undefined ? '' : value)
    .trim().toLowerCase();
  if (!text) return DEFAULT_LAYOUT_ALGORITHM;
  return LAYOUT_ALGORITHM_ALIASES[text] || null;
}

export const ENTITY_KEYS = Object.freeze(new Set([
  'комментарий',
  'данные',
  'данные-вход',
  'база-данных',
  'группа',
  'связь',
  'ассоциация',
]));

// Всё, что конвертер знает как узел или служебный ключ. Дорожки пула отдельным
// ключом не объявляются: они собираются из `.роль` узлов (см. buildModel).
export const KNOWN_NODE_KEYS = Object.freeze(new Set([
  'событие', 'задача', 'шлюз', 'подпроцесс', 'ветка',
  'процесс',
  ...ATTRIBUTE_KEYS,
  'имя',
  ...ENTITY_KEYS,
]));

export function isFlowNode(node) {
  if (!node || node.nodeType !== 'MEANING') return false;
  if (!node.key) return false;
  if (ATTRIBUTE_KEYS.has(node.key)) return false;
  if (ENTITY_KEYS.has(node.key)) return false;
  return true;
}

export function isArtifact(node) {
  if (!node || node.nodeType !== 'MEANING') return false;
  if (!node.key) return false;
  return ENTITY_KEYS.has(node.key);
}