import {
  TASK_TAG_MAP, GATEWAY_TAG_MAP, EVENT_DEFINITION_MAP,
  EVENT_DIRECTION,
  LOCATION, LOOP, SUBPROCESS_TYPE_MAP,
  MULTIPLE_TRIGGER,
} from '../shared/bpmnModel/definitions.js';
import {
  roles,
  namesToVariants,
} from './suggestionSources.js';
import {
  LAYOUT_DIRECTIVE_NAME,
  LAYOUT_ALGORITHM_ALIASES,
  LAYOUT_ALGORITHM_TITLES,
  END_EVENTS_DIRECTIVE_NAME,
} from './layout/algorithms.js';

// Словарь подсказок BPMN. Списки типов не пишутся руками: они строятся из тех
// же словарей, которыми пользуется конвертер (`definitions.js`). Раньше копия
// разъехалась — меню предлагало `эксклюзивный`/`включающий`, которых конвертер
// не знал, и каждый выбор заканчивался предупреждением и понижением типа.
//
// Второе правило — про то, что вообще попадает в меню: подсказки описывают
// КАРТИНКУ. Пользователь выбирает фигуру, маркер, дорожку, линию — то, что
// видно на схеме. Исполняемая часть BPMN (тело таймера, имена объявлений
// message/error/signal/escalation, кратность мультиэкземпляра, calledElement,
// method/ordering транзакции и ad-hoc) на рисунке не видна, и в меню её нет:
// человек в ней только путается. Эти ключи описаны в
// `skills/yarbp-bpmn/SKILL.md` («исполняемая часть») — агент пишет их руками.
//
// Дубли не подсказываются тоже: `.тип` — перечисление определений события, и
// отдельных «флагов» `.сообщение`/`.ошибка`/`.сигнал`/`.эскалация` для выбора
// того же определения в меню нет.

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

// Дочерний узел живёт отдельной строкой следующего уровня вложенности. На
// строке имени (`afterName`) такие варианты не предлагаются: `задача = Собрать
// связь --> X` — это склейка двух строк, а не разметка. Подбор детей — только
// на новой строке глубже узла (см. `SuggestionProvider.afterNameContext`).
function childNode(label, doc) {
  return { label, insert: label, doc, child: true };
}

// Порядок и подписи значений — из словарей конвертера.
function variantsFromMap(map, docs) {
  return Object.keys(map).map(value => ({
    label: value,
    insert: value,
    doc: docs[map[value]] || map[value],
  }));
}

const TASK_TYPES    = variantsFromMap(TASK_TAG_MAP, TASK_DOCS);
const GATEWAY_TYPES = variantsFromMap(GATEWAY_TAG_MAP, GATEWAY_DOCS);
const EVENT_TYPES   = variantsFromMap(EVENT_DEFINITION_MAP, EVENT_DOCS);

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

const MULTIPLE_TRIGGERS = [
  { label: MULTIPLE_TRIGGER.ANY, insert: MULTIPLE_TRIGGER.ANY,
    doc: 'Достаточно любого триггера (multiple, по умолчанию)' },
  { label: MULTIPLE_TRIGGER.ALL, insert: MULTIPLE_TRIGGER.ALL,
    doc: 'Нужны все триггеры (parallelMultiple)' },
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

const DIRECTIONS = [
  { label: EVENT_DIRECTION.CATCH, insert: EVENT_DIRECTION.CATCH, doc: 'Событие ждёт (ловящее)' },
  { label: EVENT_DIRECTION.THROW, insert: EVENT_DIRECTION.THROW, doc: 'Событие сообщает (бросающее)' },
];

// `связь` — двухчастное значение (`--> <ид>`), а резолвер контекста после
// значения-списка возвращает null: подсказать `<ид>` в этой позиции нельзя.
// Поэтому стрелка вписывается сразу вместе с ключом, а `.ид` узла — руками.
// Это ДОЧЕРНЯЯ строка задачи (`child: true`), а не свойство её строки имени.
const MESSAGE_FLOW_LINKS = [
  { label: 'связь -->', insert: 'связь = --> ', doc: 'Поток к узлу другого пула (впишите «.ид» узла)', child: true },
  { label: 'связь <--', insert: 'связь = <-- ', doc: 'Поток от узла другого пула (впишите «.ид» узла)', child: true },
];

// Ассоциация живёт внутри процесса и соединяет его элементы; значение —
// стрелка вместе с `.ид` узла, как у `связь`.
const ASSOCIATION_LINKS = [
  { label: 'ассоциация -->', insert: 'ассоциация = --> ', doc: 'Ассоциация к узлу (впишите «.ид»)', child: true },
  { label: 'ассоциация <--', insert: 'ассоциация = <-- ', doc: 'Ассоциация от узла (впишите «.ид»)', child: true },
  { label: 'ассоциация --',  insert: 'ассоциация = -- ',  doc: 'Ассоциация без направления (впишите «.ид»)', child: true },
];

// Директива `! алгоритм-автораскладки`: значения — канонические id модулей
// раскладки (`layout/algorithms.js`), один источник с конвертером. Алиасы
// участвуют в поиске по набранному префиксу, но в меню не показываются.
const LAYOUT_ALGORITHM_VARIANTS = Object.entries(LAYOUT_ALGORITHM_TITLES)
  .map(([ value, title ]) => ({
    label: value,
    insert: value + '\n',
    aliases: Object.keys(LAYOUT_ALGORITHM_ALIASES)
      .filter(alias => alias !== value && LAYOUT_ALGORITHM_ALIASES[alias] === value),
    language: 'both',
    doc: title,
  }));

export const bpmnSuggestions = {
  // Директивы конвертера BPMN (в дополнение к общим `! как`, `! импорт`, … из
  // `suggestions/commonDirectives.js`): движок подсказок добавляет их, только
  // когда выбран этот конвертер. Директива документная — доступна при
  // `! как БПМН` и действует на все процессы схемы.
  directives: {
    names: [
      {
        label: LAYOUT_DIRECTIVE_NAME,
        insert: LAYOUT_DIRECTIVE_NAME + ' ',
        language: 'both',
        doc: 'Алгоритм автораскладки: ' + Object.keys(LAYOUT_ALGORITHM_TITLES).join(', '),
      },
      {
        label: END_EVENTS_DIRECTIVE_NAME,
        insert: END_EVENTS_DIRECTIVE_NAME,
        language: 'both',
        doc: 'Не сдвигать конечные события к правому краю процесса',
      },
    ],
    values: {
      [LAYOUT_DIRECTIVE_NAME]: {
        blockDoc: 'Алгоритм автораскладки',
        variants: LAYOUT_ALGORITHM_VARIANTS,
      },
    },
  },
  // Значение потокового узла — это его имя (`шлюз = Согласовано?`): каретка
  // «после имени» всё ещё внутри значения, но пользователь уже назвал узел и
  // ждёт свойства. Словарь разрешает отдать их по явному вызову меню, дописав
  // после имени; у остальных диалектов значение произвольное, и там тишина
  // внутри значения — осознанное поведение.
  afterNameKeys: true,
  root: {
    blockDoc: '',
    variants: [
      { label: 'процесс', insert: 'процесс', doc: 'Добавить процесс (пул); дорожки — из «.роль»' },
      { label: 'пул',     insert: 'пул',     doc: 'Пул-чёрный-ящик без процесса (рамка + имя)' },
    ],
  },
  nodes: {
    'процесс': {
      blockDoc: 'Элементы процесса',
      variants: [
        childNode('задача',     'Задача'),
        childNode('событие',    'Событие'),
        childNode('шлюз',       'Шлюз'),
        childNode('подпроцесс', 'Подпроцесс'),
      ],
      // Имя пула — это имя процесса: отдельного `.пул` у процесса нет.
      // Дорожки тоже не объявляются списком — они собираются из `.роль` детей.
      values: {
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
    'событие': {
      blockDoc: 'Поля события',
      variants: [
        { label: '.расположение', insert: '.расположение ', doc: 'Где расположено событие' },
        { label: '.тип',          insert: '.тип ',          doc: 'Определение события (маркер на кружке)' },
        { label: '.направление', insert: '.направление ', doc: 'Ловящее или бросающее' },
        { label: '.срабатывание', insert: '.срабатывание ', doc: 'Множественное событие: любое или все триггеры' },
        { label: '.граничное',   insert: '.граничное ',   doc: 'Явная метка второго граничного события задачи: да/нет (по умолчанию нет)' },
        { label: '.прерывающее', insert: '.прерывающее ', doc: 'Прерывающее (у события внутри задачи)' },
        { label: '.прервать-поток', insert: '.прервать-поток ', doc: 'Оборвать поток: после события нет исходящей линии' },
        { label: '.роль',        insert: '.роль ',        doc: 'Роль-дорожка: в какой дорожке стоит узел' },
        { label: '.ид',          insert: '.ид ',          doc: 'Идентификатор (для ссылок)' },
        { label: '.имя',         insert: '.имя ',         doc: 'Подпись под фигурой' },
        childNode('задача', 'Задача после события'),
        childNode('шлюз',   'Развилка после события'),
      ],
      values: {
        '.расположение': { blockDoc: 'Расположение события', variants: LOCATIONS },
        '.тип':          { blockDoc: 'Определение события',  variants: EVENT_TYPES },
        '.направление':  { blockDoc: 'Направление события',  variants: DIRECTIONS },
        '.срабатывание': { blockDoc: 'Множественное событие', variants: MULTIPLE_TRIGGERS },
        '.граничное':    { blockDoc: 'Граничное событие задачи', variants: YES_NO },
        '.прерывающее':  { blockDoc: 'Прерывающее событие',  variants: YES_NO },
        '.прервать-поток': { blockDoc: 'Оборвать поток', variants: YES_NO },
        '.роль':         { blockDoc: 'Роль-дорожка',         variants: roleValues },
        '.ид':           FREE_TEXT,
        '.имя':          FREE_TEXT,
      },
    },
    'задача': {
      blockDoc: 'Поля задачи',
      variants: [
        { label: '.тип',         insert: '.тип ',         doc: 'Тип задачи (фигура и маркер)' },
        { label: '.роль',        insert: '.роль ',        doc: 'Роль исполнителя' },
        { label: '.повторение',  insert: '.повторение ',  doc: 'Характер повторения (маркер цикла)' },
        { label: '.компенсация', insert: '.компенсация ', doc: 'Задача-компенсатор' },
        { label: '.прервать-поток', insert: '.прервать-поток ', doc: 'Оборвать поток: после задачи нет исходящей линии' },
        { label: '.ид',          insert: '.ид ',          doc: 'Идентификатор (для ссылок)' },
        { label: '.имя',         insert: '.имя ',         doc: 'Подпись' },
        ...MESSAGE_FLOW_LINKS,
        ...ASSOCIATION_LINKS,
        childNode('событие',     'Дочернее событие (в т.ч. граничное)'),
        childNode('шлюз',        'Дочерний шлюз'),
        childNode('подпроцесс',  'Дочерний подпроцесс'),
        childNode('данные',      'Данные (выход)'),
        childNode('данные-вход', 'Данные на вход'),
        childNode('база-данных', 'База данных'),
        childNode('комментарий', 'Комментарий'),
        childNode('группа',      'Группа (рамка)'),
      ],
      values: {
        '.тип':         { blockDoc: 'Тип задачи',           variants: TASK_TYPES },
        '.повторение':  { blockDoc: 'Характер повторения',  variants: LOOPS },
        '.роль':        { blockDoc: 'Роль исполнителя',     variants: roleValues },
        '.компенсация': { blockDoc: 'Задача-компенсатор',   variants: YES_NO },
        '.прервать-поток': { blockDoc: 'Оборвать поток', variants: YES_NO },
        '.ид':          FREE_TEXT,
        '.имя':         FREE_TEXT,
      },
    },
    'шлюз': {
      blockDoc: 'Поля шлюза',
      variants: [
        { label: '.тип',  insert: '.тип ',  doc: 'Тип шлюза' },
        { label: '.роль', insert: '.роль ', doc: 'Роль-дорожка: в какой дорожке стоит узел' },
        { label: '.прервать-поток', insert: '.прервать-поток ', doc: 'Оборвать поток: из шлюза нет исходящих линий' },
        { label: '.ид',   insert: '.ид ',   doc: 'Идентификатор (для ссылок)' },
        { label: '.имя',  insert: '.имя ',  doc: 'Подпись' },
        childNode('ветка', 'Ветка шлюза (отдельная строка уровнем ниже)'),
      ],
      values: {
        '.тип':  { blockDoc: 'Тип шлюза', variants: GATEWAY_TYPES },
        '.роль': { blockDoc: 'Роль-дорожка', variants: roleValues },
        '.прервать-поток': { blockDoc: 'Оборвать поток', variants: YES_NO },
        '.ид':   FREE_TEXT,
        '.имя':  FREE_TEXT,
      },
    },
    'ветка': {
      blockDoc: 'Ветка шлюза',
      variants: [
        childNode('задача',     'Задача в ветке'),
        childNode('событие',    'Событие в ветке'),
        childNode('подпроцесс', 'Подпроцесс'),
        childNode('шлюз',       'Вложенный шлюз'),
        { label: '.условие',      insert: '.условие ',      doc: 'Условие потока (подпись на стрелке)' },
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
        { label: '.роль',        insert: '.роль ',        doc: 'Роль-дорожка: в какой дорожке стоит узел' },
        { label: '.повторение',  insert: '.повторение ',  doc: 'Характер повторения (маркер цикла)' },
        { label: '.компенсация', insert: '.компенсация ', doc: 'Подпроцесс-компенсатор' },
        { label: '.свернутый',   insert: '.свернутый ',   doc: 'Свёрнутый подпроцесс: одна фигура без содержимого' },
        { label: '.прервать-поток', insert: '.прервать-поток ', doc: 'Оборвать поток: после подпроцесса нет исходящей линии' },
        { label: '.ид',          insert: '.ид ',          doc: 'Идентификатор' },
        { label: '.имя',         insert: '.имя ',         doc: 'Подпись' },
        ...ASSOCIATION_LINKS,
        childNode('событие', 'Дочернее событие потока подпроцесса'),
        childNode('задача',  'Дочерняя задача'),
        childNode('шлюз',    'Дочерний шлюз'),
      ],
      values: {
        '.тип':         { blockDoc: 'Вид подпроцесса',      variants: SUBPROCESS_TYPES },
        '.роль':        { blockDoc: 'Роль-дорожка',          variants: roleValues },
        '.повторение':  { blockDoc: 'Характер повторения',    variants: LOOPS },
        '.компенсация': { blockDoc: 'Подпроцесс-компенсатор', variants: YES_NO },
        '.свернутый':   { blockDoc: 'Свёрнутый подпроцесс',   variants: YES_NO },
        '.прервать-поток': { blockDoc: 'Оборвать поток', variants: YES_NO },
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
