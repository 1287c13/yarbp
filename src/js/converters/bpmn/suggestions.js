import {
  TASK_TAG_MAP, GATEWAY_TAG_MAP, EVENT_DEFINITION_MAP,
  EVENT_DETAIL_KEYS, EVENT_REF_KEYS, EVENT_DIRECTION,
  LOCATION, LOOP, SUBPROCESS_TYPE_MAP,
  TRANSACTION_METHOD_MAP, ADHOC_ORDER_MAP, MULTIPLE_TRIGGER, LOOP_CHECK,
} from '../shared/bpmnModel/definitions.js';
import {
  roles, processIds, declaredNames,
  namesToVariants, refsToVariants,
} from './suggestionSources.js';

// Словарь подсказок BPMN. Списки типов не пишутся руками: они строятся из тех
// же словарей, которыми пользуется конвертер (`definitions.js`). Раньше копия
// разъехалась — меню предлагало `эксклюзивный`/`включающий`, которых конвертер
// не знал, и каждый выбор заканчивался предупреждением и понижением типа.

const TASK_DOCS = {
  'task':             'Обычная задача (task)',
  'manualTask':       'Ручная задача (manualTask)',
  'serviceTask':      'Сервис (serviceTask)',
  'scriptTask':       'Скрипт (scriptTask)',
  'userTask':         'Пользовательская (userTask)',
  'sendTask':         'Отправка сообщения (sendTask)',
  'receiveTask':      'Получение сообщения (receiveTask)',
  'businessRuleTask': 'Бизнес-правило (businessRuleTask)',
  'callActivity':     'Вызов процесса (callActivity)',
};

const GATEWAY_DOCS = {
  'exclusiveGateway':  'Эксклюзивный (exclusiveGateway)',
  'parallelGateway':   'Параллельный (parallelGateway)',
  'inclusiveGateway':  'Инклюзивный (inclusiveGateway)',
  'eventBasedGateway': 'Событийный (eventBasedGateway)',
  'complexGateway':    'Сложный (complexGateway)',
};

const EVENT_DOCS = {
  'messageEventDefinition':     'Сообщение',
  'timerEventDefinition':       'Таймер',
  'errorEventDefinition':       'Ошибка',
  'signalEventDefinition':      'Сигнал',
  'escalationEventDefinition':  'Эскалация',
  'conditionalEventDefinition': 'Условие',
  'compensateEventDefinition':  'Компенсация',
  'terminateEventDefinition':   'Завершение',
  'cancelEventDefinition':      'Отмена',
  'linkEventDefinition':        'Ссылка',
};

const DETAIL_DOCS = {
  'длительность': 'Таймер: длительность (PT5M)',
  'срок':         'Таймер: момент времени (2026-01-01T09:00:00Z)',
  'цикл':         'Таймер: повтор (R/PT1H)',
  'условие':      'Условие срабатывания',
};

const REF_DOCS = {
  'сообщение': 'Имя сообщения — объявляется в схеме',
  'ошибка':    'Имя ошибки — объявляется в схеме',
  'сигнал':    'Имя сигнала — объявляется в схеме',
  'эскалация': 'Имя эскалации — объявляется в схеме',
};

// Порядок и подписи значений — из словарей конвертера.
function variantsFromMap(map, docs) {
  return Object.keys(map).map(value => ({
    label: value,
    insert: value,
    doc: docs[map[value]] || map[value],
  }));
}

function keyVariants(specs, docs) {
  return Object.keys(specs).map(key => ({
    label: '.' + key,
    insert: '.' + key + ' ',
    doc: docs[key] || '',
  }));
}

const TASK_TYPES    = variantsFromMap(TASK_TAG_MAP, TASK_DOCS);
const GATEWAY_TYPES = variantsFromMap(GATEWAY_TAG_MAP, GATEWAY_DOCS);
const EVENT_TYPES   = variantsFromMap(EVENT_DEFINITION_MAP, EVENT_DOCS);
const EVENT_BODY_KEYS = keyVariants(EVENT_DETAIL_KEYS, DETAIL_DOCS);
const EVENT_REF_KEYS_VARIANTS = keyVariants(EVENT_REF_KEYS, REF_DOCS);

const LOCATIONS = [
  { label: LOCATION.START,        insert: LOCATION.START,        doc: 'Начальное событие' },
  { label: LOCATION.INTERMEDIATE, insert: LOCATION.INTERMEDIATE, doc: 'Промежуточное событие' },
  { label: LOCATION.END,          insert: LOCATION.END,          doc: 'Конечное событие' },
];

const LOOPS = [
  { label: LOOP.PARALLEL,   insert: LOOP.PARALLEL,   doc: 'Параллельный мультиэкземпляр' },
  { label: LOOP.SEQUENTIAL, insert: LOOP.SEQUENTIAL, doc: 'Последовательный мультиэкземпляр' },
  { label: LOOP.STANDARD,   insert: LOOP.STANDARD,   doc: 'Цикл' },
];

const SUBPROCESS_TYPE_DOCS = {
  'обычный':    'Обычный подпроцесс (subProcess)',
  'транзакция': 'Транзакция (transaction): метод — .метод',
  'ад-хок':     'Ad-hoc подпроцесс (adHocSubProcess): порядок — .порядок',
  'событийный': 'Событийный подпроцесс (triggeredByEvent): стоит вне потока',
};

const SUBPROCESS_TYPES = Object.keys(SUBPROCESS_TYPE_MAP).map(value => ({
  label: value,
  insert: value,
  doc: SUBPROCESS_TYPE_DOCS[value] || value,
}));

const TRANSACTION_METHODS = Object.keys(TRANSACTION_METHOD_MAP).map(value => ({
  label: value,
  insert: value,
  doc: 'Метод транзакции (##' + TRANSACTION_METHOD_MAP[value].replace('##', '') + ')',
}));

const ADHOC_ORDERS = Object.keys(ADHOC_ORDER_MAP).map(value => ({
  label: value,
  insert: value,
  doc: value === 'последовательно'
    ? 'Строгий порядок выполнения (ordering="Sequential")'
    : 'Любой порядок выполнения (по умолчанию BPMN)',
}));

const MULTIPLE_TRIGGERS = [
  { label: MULTIPLE_TRIGGER.ANY, insert: MULTIPLE_TRIGGER.ANY,
    doc: 'Достаточно любого триггера (multiple, по умолчанию)' },
  { label: MULTIPLE_TRIGGER.ALL, insert: MULTIPLE_TRIGGER.ALL,
    doc: 'Нужны все триггеры (parallelMultiple)' },
];

const LOOP_CHECKS = [
  { label: LOOP_CHECK.BEFORE, insert: LOOP_CHECK.BEFORE,
    doc: 'Условие проверяется до итерации (testBefore)' },
  { label: LOOP_CHECK.AFTER, insert: LOOP_CHECK.AFTER,
    doc: 'Условие проверяется после итерации (по умолчанию)' },
];

const YES_NO = [
  { label: 'да',  insert: 'да',  doc: 'Включить' },
  { label: 'нет', insert: 'нет', doc: 'Выключить' },
];

// Свободный текст: словаря значений нет, но и список соседних ключей здесь
// показывать нельзя — он заставляет пользователя гадать, что тут писать.
const FREE_TEXT = { blockDoc: '', variants: [] };

// Сторона артефакта относительно задачи (`.положение`) и признак того, входит
// ли он в полосу дорожки (`.внутри-дорожки`). Работают у `данные`,
// `данные-вход`, `база-данных` и `комментарий`.
const ARTIFACT_SIDES = [
  { label: 'верх',  insert: 'верх',  doc: 'Над задачей (по умолчанию у данных)' },
  { label: 'право', insert: 'право', doc: 'Справа от задачи' },
  { label: 'низ',   insert: 'низ',   doc: 'Под задачей (по умолчанию у базы данных)' },
  { label: 'лево',  insert: 'лево',  doc: 'Слева от задачи' },
];

const ARTIFACT_PLACEMENT_VARIANTS = [
  { label: '.имя',            insert: '.имя ',            doc: 'Имя артефакта' },
  { label: '.положение',      insert: '.положение ',      doc: 'Сторона от задачи: верх/право/низ/лево' },
  { label: '.внутри-дорожки', insert: '.внутри-дорожки ', doc: 'Внутри дорожки (да) или снаружи пула (нет)' },
];

const ARTIFACT_PLACEMENT_VALUES = {
  '.имя':            FREE_TEXT,
  '.положение':      { blockDoc: 'Сторона от задачи', variants: ARTIFACT_SIDES },
  '.внутри-дорожки': { blockDoc: 'Внутри дорожки',    variants: YES_NO },
};

// ---------- значения из документа ----------
// `variants`-функция получает `env` от SuggestionProvider: ast, text,
// cursorOffset, config, node, language, context.

const roleValues = env => (env && env.ast
  ? namesToVariants(roles(env.ast, env.cursorOffset), 'Роль из «.роль» соседних узлов')
  : []);

const processRefValues = env => (env && env.ast
  ? refsToVariants(processIds(env.ast), 'Процесс с явным «.ид»')
  : []);

const declaredRefValues = key => env => (env && env.ast
  ? namesToVariants(declaredNames(env.ast, key), 'Уже объявлено в этом документе')
  : []);

const DIRECTIONS = [
  { label: EVENT_DIRECTION.CATCH, insert: EVENT_DIRECTION.CATCH, doc: 'Событие ждёт (ловящее)' },
  { label: EVENT_DIRECTION.THROW, insert: EVENT_DIRECTION.THROW, doc: 'Событие сообщает (бросающее)' },
];

// `связь` — двухчастное значение (`--> <ид>`), а резолвер контекста после
// значения-списка возвращает null: подсказать `<ид>` в этой позиции нельзя.
// Поэтому стрелка вписывается сразу вместе с ключом, а `.ид` узла — руками.
const MESSAGE_FLOW_LINKS = [
  { label: 'связь -->', insert: 'связь = --> ', doc: 'Поток к узлу другого пула (впишите «.ид» узла)' },
  { label: 'связь <--', insert: 'связь = <-- ', doc: 'Поток от узла другого пула (впишите «.ид» узла)' },
];

// Ассоциация живёт внутри процесса и соединяет его элементы; значение —
// стрелка вместе с `.ид` узла, как у `связь`.
const ASSOCIATION_LINKS = [
  { label: 'ассоциация -->', insert: 'ассоциация = --> ', doc: 'Ассоциация к узлу (впишите «.ид»)' },
  { label: 'ассоциация <--', insert: 'ассоциация = <-- ', doc: 'Ассоциация от узла (впишите «.ид»)' },
  { label: 'ассоциация --',  insert: 'ассоциация = -- ',  doc: 'Ассоциация без направления (впишите «.ид»)' },
];

export const bpmnSuggestions = {
  // Значение потокового узла — это его имя (`шлюз = Согласовано?`): каретка
  // «после имени» всё ещё внутри значения, но пользователь уже назвал узел и
  // ждёт свойства. Словарь разрешает отдать их по явному вызову меню, дописав
  // после имени; у остальных диалектов значение произвольное, и там тишина
  // внутри значения — осознанное поведение.
  afterNameKeys: true,
  root: {
    blockDoc: '',
    variants: [
      { label: 'процесс', insert: 'процесс', doc: 'Добавить пул и список дорожек' },
      { label: 'пул',     insert: 'пул',     doc: 'Пул-чёрный-ящик без процесса (рамка + имя)' },
    ],
  },
  nodes: {
    'процесс': {
      blockDoc: 'Элементы процесса',
      variants: [
        { label: 'задача',     insert: 'задача',     doc: 'Задача' },
        { label: 'событие',    insert: 'событие',    doc: 'Событие' },
        { label: 'шлюз',       insert: 'шлюз',       doc: 'Шлюз' },
        { label: 'подпроцесс', insert: 'подпроцесс', doc: 'Подпроцесс' },
        { label: '..дорожки',  insert: '..дорожки',  doc: 'Дерево дорожек пула (вложенные роль)' },
      ],
      values: {
        '.пул': FREE_TEXT,
        '.ид':  FREE_TEXT,
        '.имя': FREE_TEXT,
      },
    },
    'пул': {
      blockDoc: 'Пул-чёрный-ящик',
      variants: [
        { label: '.ид',  insert: '.ид ',  doc: 'Идентификатор (на него ссылается «связь = --> <ид>»)' },
        { label: '.имя', insert: '.имя ', doc: 'Имя пула' },
      ],
      values: {
        '.ид':  FREE_TEXT,
        '.имя': FREE_TEXT,
      },
    },
    'дорожки': {
      blockDoc: 'Дерево дорожек',
      variants: [
        { label: 'роль', insert: 'роль', doc: 'Дорожка пула (вложенная роль — поддорожка)' },
      ],
    },
    'роль': {
      blockDoc: 'Дорожка',
      variants: [
        { label: 'роль', insert: 'роль', doc: 'Вложенная поддорожка' },
        { label: '.ид',  insert: '.ид ',  doc: 'Идентификатор дорожки' },
        { label: '.имя', insert: '.имя ', doc: 'Имя дорожки' },
      ],
      values: {
        '.ид':  FREE_TEXT,
        '.имя': FREE_TEXT,
      },
    },
    'событие': {
      blockDoc: 'Поля события',
      variants: [
        { label: '.расположение', insert: '.расположение ', doc: 'Где расположено событие' },
        { label: '.тип',          insert: '.тип ',          doc: 'Определение события' },
        ...EVENT_BODY_KEYS,
        ...EVENT_REF_KEYS_VARIANTS,
        { label: '.направление', insert: '.направление ', doc: 'Ловящее или бросающее' },
        { label: '.связка',      insert: '.связка ',      doc: 'Имя события-ссылки (пара источник → цель)' },
        { label: '.компенсирует', insert: '.компенсирует ', doc: 'Идентификатор компенсируемой активности' },
        { label: '.срабатывание', insert: '.срабатывание ', doc: 'Множественное событие: любое или все триггеры' },
        { label: '.граничное',   insert: '.граничное ',   doc: 'Граница подпроцесса: да/нет (по умолчанию нет)' },
        { label: '.прерывающее', insert: '.прерывающее ', doc: 'Прерывающее (у события внутри задачи)' },
        { label: '.роль',        insert: '.роль ',        doc: 'Роль-дорожка: в какой дорожке стоит узел' },
        { label: '.ид',          insert: '.ид ',          doc: 'Идентификатор (для ссылок)' },
        { label: '.имя',         insert: '.имя ',         doc: 'Подпись под фигурой' },
        { label: 'задача',       insert: 'задача',        doc: 'Задача после события' },
        { label: 'шлюз',         insert: 'шлюз',          doc: 'Развилка после события' },
      ],
      values: {
        '.расположение': { blockDoc: 'Расположение события', variants: LOCATIONS },
        '.тип':          { blockDoc: 'Определение события',  variants: EVENT_TYPES },
        '.направление':  { blockDoc: 'Направление события',  variants: DIRECTIONS },
        '.связка':       FREE_TEXT,
        '.компенсирует': FREE_TEXT,
        '.срабатывание': { blockDoc: 'Множественное событие', variants: MULTIPLE_TRIGGERS },
        '.граничное':    { blockDoc: 'Граница подпроцесса',   variants: YES_NO },
        '.прерывающее':  { blockDoc: 'Прерывающее событие',  variants: YES_NO },
        '.роль':         { blockDoc: 'Роль-дорожка',         variants: roleValues },
        '.длительность': FREE_TEXT,
        '.срок':         FREE_TEXT,
        '.цикл':         FREE_TEXT,
        '.условие':      FREE_TEXT,
        '.сообщение':    { blockDoc: 'Сообщение', variants: declaredRefValues('сообщение') },
        '.ошибка':       { blockDoc: 'Ошибка',    variants: declaredRefValues('ошибка') },
        '.сигнал':       { blockDoc: 'Сигнал',    variants: declaredRefValues('сигнал') },
        '.эскалация':    { blockDoc: 'Эскалация', variants: declaredRefValues('эскалация') },
        '.ид':           FREE_TEXT,
        '.имя':          FREE_TEXT,
      },
    },
    'задача': {
      blockDoc: 'Поля задачи',
      variants: [
        { label: '.тип',         insert: '.тип ',         doc: 'Тип задачи' },
        { label: '.роль',        insert: '.роль ',        doc: 'Роль исполнителя' },
        { label: '.повторение',  insert: '.повторение ',  doc: 'Характер повторения' },
        { label: '.кратность',   insert: '.кратность ',   doc: 'Мультиэкземпляр: число экземпляров (loopCardinality)' },
        { label: '.условие-завершения', insert: '.условие-завершения ', doc: 'Мультиэкземпляр: условие завершения' },
        { label: '.максимум',    insert: '.максимум ',    doc: 'Цикл: максимум итераций (loopMaximum)' },
        { label: '.проверка',    insert: '.проверка ',    doc: 'Цикл: условие до или после итерации' },
        { label: '.вызывает',    insert: '.вызывает ',    doc: 'Вызываемый процесс (у .тип вызов)' },
        { label: '.компенсация', insert: '.компенсация ', doc: 'Задача-компенсатор' },
        { label: '.ид',          insert: '.ид ',          doc: 'Идентификатор (для ссылок)' },
        { label: '.имя',         insert: '.имя ',         doc: 'Подпись' },
        ...MESSAGE_FLOW_LINKS,
        ...ASSOCIATION_LINKS,
        { label: 'событие',      insert: 'событие',      doc: 'Дочернее событие (в т.ч. граничное)' },
        { label: 'шлюз',         insert: 'шлюз',         doc: 'Дочерний шлюз' },
        { label: 'подпроцесс',   insert: 'подпроцесс',   doc: 'Дочерний подпроцесс' },
        { label: 'данные',       insert: 'данные',       doc: 'Данные (выход)' },
        { label: 'данные-вход',  insert: 'данные-вход',  doc: 'Данные на вход' },
        { label: 'база-данных',  insert: 'база-данных',  doc: 'База данных' },
        { label: 'комментарий',  insert: 'комментарий',  doc: 'Комментарий' },
        { label: 'группа',       insert: 'группа',       doc: 'Группа (рамка)' },
      ],
      values: {
        '.тип':         { blockDoc: 'Тип задачи',           variants: TASK_TYPES },
        '.повторение':  { blockDoc: 'Характер повторения',  variants: LOOPS },
        '.кратность':   FREE_TEXT,
        '.условие-завершения': FREE_TEXT,
        '.максимум':    FREE_TEXT,
        '.проверка':    { blockDoc: 'Проверка условия цикла', variants: LOOP_CHECKS },
        '.роль':        { blockDoc: 'Роль исполнителя',     variants: roleValues },
        '.вызывает':    { blockDoc: 'Вызываемый процесс',   variants: processRefValues },
        '.компенсация': { blockDoc: 'Задача-компенсатор',   variants: YES_NO },
        '.ид':          FREE_TEXT,
        '.имя':         FREE_TEXT,
      },
    },
    'шлюз': {
      blockDoc: 'Поля шлюза',
      variants: [
        { label: '.тип',  insert: '.тип ',  doc: 'Тип шлюза' },
        { label: '.роль', insert: '.роль ', doc: 'Роль-дорожка: в какой дорожке стоит узел' },
        { label: '.ид',   insert: '.ид ',   doc: 'Идентификатор (для ссылок)' },
        { label: '.имя',  insert: '.имя ',  doc: 'Подпись' },
        { label: 'ветка', insert: 'ветка',  doc: 'Ветка шлюза' },
      ],
      values: {
        '.тип':  { blockDoc: 'Тип шлюза', variants: GATEWAY_TYPES },
        '.роль': { blockDoc: 'Роль-дорожка', variants: roleValues },
        '.ид':   FREE_TEXT,
        '.имя':  FREE_TEXT,
      },
    },
    'ветка': {
      blockDoc: 'Ветка шлюза',
      variants: [
        { label: 'задача',        insert: 'задача',        doc: 'Задача в ветке' },
        { label: 'событие',       insert: 'событие',       doc: 'Событие в ветке' },
        { label: 'подпроцесс',    insert: 'подпроцесс',    doc: 'Подпроцесс' },
        { label: 'шлюз',          insert: 'шлюз',          doc: 'Вложенный шлюз' },
        { label: '.условие',      insert: '.условие ',      doc: 'Условие потока (conditionExpression)' },
        { label: '.по-умолчанию', insert: '.по-умолчанию ', doc: 'Поток по умолчанию' },
      ],
      values: {
        '.условие':      FREE_TEXT,
        '.по-умолчанию': { blockDoc: 'Поток по умолчанию', variants: YES_NO },
      },
    },
    'подпроцесс': {
      blockDoc: 'Поля подпроцесса',
      variants: [
        { label: '.тип',         insert: '.тип ',         doc: 'Вид подпроцесса: обычный/транзакция/ad-hoc/событийный' },
        { label: '.метод',       insert: '.метод ',       doc: 'Транзакция: метод выполнения' },
        { label: '.порядок',     insert: '.порядок ',     doc: 'Ad-hoc: порядок выполнения' },
        { label: '.роль',        insert: '.роль ',        doc: 'Роль-дорожка: в какой дорожке стоит узел' },
        { label: '.повторение',  insert: '.повторение ',  doc: 'Характер повторения' },
        { label: '.кратность',   insert: '.кратность ',   doc: 'Мультиэкземпляр: число экземпляров (loopCardinality)' },
        { label: '.условие-завершения', insert: '.условие-завершения ', doc: 'Мультиэкземпляр: условие завершения' },
        { label: '.максимум',    insert: '.максимум ',    doc: 'Цикл: максимум итераций (loopMaximum)' },
        { label: '.проверка',    insert: '.проверка ',    doc: 'Цикл: условие до или после итерации' },
        { label: '.компенсация', insert: '.компенсация ', doc: 'Подпроцесс-компенсатор' },
        { label: '.свернутый',   insert: '.свернутый ',   doc: 'Свёрнутый подпроцесс: одна фигура без содержимого' },
        { label: '.ид',          insert: '.ид ',          doc: 'Идентификатор' },
        { label: '.имя',         insert: '.имя ',         doc: 'Подпись' },
        ...ASSOCIATION_LINKS,
        { label: 'событие',      insert: 'событие',      doc: 'Дочернее событие (`.граничное да` — граница подпроцесса)' },
        { label: 'задача',       insert: 'задача',       doc: 'Дочерняя задача' },
        { label: 'шлюз',         insert: 'шлюз',         doc: 'Дочерний шлюз' },
      ],
      values: {
        '.тип':         { blockDoc: 'Вид подпроцесса',      variants: SUBPROCESS_TYPES },
        '.метод':       { blockDoc: 'Метод транзакции',     variants: TRANSACTION_METHODS },
        '.порядок':     { blockDoc: 'Порядок ad-hoc',       variants: ADHOC_ORDERS },
        '.роль':        { blockDoc: 'Роль-дорожка',          variants: roleValues },
        '.повторение':  { blockDoc: 'Характер повторения',    variants: LOOPS },
        '.кратность':   FREE_TEXT,
        '.условие-завершения': FREE_TEXT,
        '.максимум':    FREE_TEXT,
        '.проверка':    { blockDoc: 'Проверка условия цикла', variants: LOOP_CHECKS },
        '.компенсация': { blockDoc: 'Подпроцесс-компенсатор', variants: YES_NO },
        '.свернутый':   { blockDoc: 'Свёрнутый подпроцесс',   variants: YES_NO },
        '.ид':          FREE_TEXT,
        '.имя':         FREE_TEXT,
      },
    },
    'данные': {
      blockDoc: 'Данные',
      variants: ARTIFACT_PLACEMENT_VARIANTS,
      values: ARTIFACT_PLACEMENT_VALUES,
    },
    'данные-вход': {
      blockDoc: 'Данные на вход',
      variants: ARTIFACT_PLACEMENT_VARIANTS,
      values: ARTIFACT_PLACEMENT_VALUES,
    },
    'база-данных': {
      blockDoc: 'База данных',
      variants: ARTIFACT_PLACEMENT_VARIANTS,
      values: ARTIFACT_PLACEMENT_VALUES,
    },
    'комментарий': {
      blockDoc: 'Комментарий',
      variants: [
        { label: '.текст',          insert: '.текст ',          doc: 'Текст комментария' },
        { label: '.положение',      insert: '.положение ',      doc: 'Сторона от задачи: верх/право/низ/лево' },
        { label: '.внутри-дорожки', insert: '.внутри-дорожки ', doc: 'Внутри дорожки (да) или снаружи пула (нет)' },
      ],
      values: {
        '.текст':          FREE_TEXT,
        '.положение':      { blockDoc: 'Сторона от задачи', variants: ARTIFACT_SIDES },
        '.внутри-дорожки': { blockDoc: 'Внутри дорожки',    variants: YES_NO },
      },
    },
    'группа': {
      blockDoc: 'Группа',
      variants: [
        { label: '.имя', insert: '.имя ', doc: 'Название группы' },
      ],
      values: {
        '.имя': FREE_TEXT,
      },
    },
  },
};
