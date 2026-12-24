// Константы алгоритма `bpmn-di-generator.py` (порт, шаги 1–9).
//
// Числа — из `bpmn-di-generator.py`, раздел «Константы шагов»; имена функций
// и шагов в комментариях — ссылки на исходник (структура файлов каталога
// `dibpmn/` повторяет разделы «Шаг 1» … «Шаг 9» исходника).

// --- шаг 2–3: резервы ячейки сетки ------------------------------------------
export const ARTIFACT_RING = 10.0;    // R — кольцо резерва артефактов
export const LINE_BAND = 8.0;         // L — полоса резерва линий (над/под элементом)
export const ARTIFACT_GAP = 20.0;     // G — мин. зазор «артефакт ↔ элемент» и длина
                                      // стрелки ассоциации (LINE_BAND + G = 28)
export const CORRIDOR_MIN = 8.0;      // g — пустой коридор (базовый размер ячейки)
export const GROUP_PAD = 10.0;        // отступ рамки группы от её элементов
export const BOUNDARY_INSET = 13.0;   // пограничное событие: центр на нижней стороне
                                      // хозяина, в 13 от его правого угла

// --- шаг 3: размеры по тексту -----------------------------------------------
export const TEXT_PAD = 10.0;           // поле вокруг имени задачи внутри фигуры
export const ARTIFACT_TEXT_PAD = 8.0;   // поле вокруг текста сноски
export const ARTIFACT_LABEL_GAP = 4.0;  // зазор «фигура объекта данных ↔ подпись»
// Метрика текста сноски — по рендеру bpmn.io: Arial 12px (шаг строки 14.4,
// ширина символа ≈ 6.5 консервативно), перенос по ширине LABEL_MAX_W = 90.
export const ANNOT_CHAR_W = 6.5;
export const ANNOT_LINE_H = 14.4;

// Активности с именем ВНУТРИ фигуры (подтипы Task + callActivity).
export const TEXT_INSIDE_TAGS = new Set([
  'task', 'userTask', 'serviceTask', 'scriptTask', 'businessRuleTask',
  'manualTask', 'sendTask', 'receiveTask', 'callActivity',
]);

// Подпроцессы-контейнеры BPMN: внутри — своя структура процесса.
export const CONTAINER_TAGS = new Set(['subProcess', 'transaction', 'adHocSubProcess']);

// Артефакты схемы — объекты кольца резерва ячейки.
export const ARTIFACT_TAGS = new Set([
  'textAnnotation', 'dataObjectReference', 'dataStoreReference',
]);

// --- шаг 4: линии тока ------------------------------------------------------
export const VISUAL_INDENT = 12.5;    // подпись first + (v/2, v/2)

// --- шаг 6: потоки сообщений и ассоциации -----------------------------------
export const L = LINE_BAND;            // полоса резерва линий — базовая единица
export const PORT = 2 * L;             // 16 — отступ створа (порта) от края бокса
export const BAND = 2 * L;             // 16 — отступ оси коридора от стороны бокса
export const CONFLICT_SHIFT = 2 * L;   // 16 — шаг сдвига уровня коридора
export const VERT_SHIFT = 2 * L;       // 16 — шаг развода вертикалей
export const CONFLICT_TRIES = 16;      // максимум шагов сдвига коридора
export const DETOUR_TURN = 100.0;      // штраф обходного маршрута за излом
export const DETOUR_OVERLAP = 4.0;     // штраф за пиксель наложения на линию

// --- шаг 7: подписи ---------------------------------------------------------
export const LABEL_FONT = 12.0;
export const CHAR_W = 0.50 * LABEL_FONT;    // 6.0 — ширина символа
export const LINE_H = 1.10 * LABEL_FONT;    // 13.2 — высота строки
export const LABEL_MAX_W = 90.0;            // макс. ширина плашки (15 символов)
export const OFFSET = 10.0;                 // отступ подписи от точки выхода/маркера
export const FLOW_LABEL_GAP = 2.0;          // подпись ветки — вплотную к waypoint
export const MAX_PASSES = 100;              // предохранитель цикла стабилизации шага 7

// --- шаг 8: полосные сжатия -------------------------------------------------
export const SPACE = 32.0;      // запас пространства между объектами
export const EPS_SEG = 1e-3;    // отрезок короче — нулевой (вырожденный)
export const MAX_ROUNDS = 25;   // предохранитель внешнего цикла

// --- подпроцесс: рекурсивная раскладка (шаг 3) ------------------------------
export const SUBPROCESS_PAD = 20.0;                      // поле рамки: слева/справа/снизу
export const SUBPROCESS_HEADER = 2 * OFFSET + LINE_H;    // полоса имени (33.2)

// --- прочее -----------------------------------------------------------------
export const EPS = 1e-6;                 // порог сравнения координат
export const MIN_SIZE = CORRIDOR_MIN;    // g — пустой коридор (шаг 5)
export const POOL_HEADER = 30.0;         // ширина шапки пула
export const POOL_PAD = 20.0;            // отступ содержимого от линий пула/дорожек
export const LANE_GAP = 2 * POOL_PAD;    // мин. зазор между содержимым дорожек
export const POOL_GAP = 40.0;            // зазор между пулами процессов по вертикали
export const BLACKBOX_H = 60.0;          // высота «чёрного ящика» — пула без процесса

// Размеры форм по умолчанию — для схемы, пришедшей без исходного DI-слоя
// (в yarbp геометрия задаётся разметкой, а не файлом `.bpmn`). Числа — те же,
// что у конвертера `bpmn` (`shared/bpmnModel/definitions.js`, `SIZES`).
export const DEFAULT_SIZES = Object.freeze({
  task:           { width: 100, height: 80 },
  gateway:        { width: 50,  height: 50 },
  event:          { width: 36,  height: 36 },
  dataObjectRef:  { width: 36,  height: 50 },
  dataStoreRef:   { width: 50,  height: 50 },
  textAnnotation: { width: 100, height: 30 },
  subProcess:     { width: 350, height: 200 },
});
