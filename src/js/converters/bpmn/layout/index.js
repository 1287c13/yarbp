// Реестр модулей автораскладки BPMN.
//
// Контракт модуля раскладки:
//   - экспорт класса с конструктором `(model, options?)`;
//   - метод `generate()` заполняет ГЕОМЕТРИЮ BpmnModel, не меняя семантику:
//     `node.bounds`, `node.labelPos`, `flow.waypoints`, `flow.labelPos`,
//     `lane.bounds`, `process.bounds`;
//   - `options.processes` — подмножество процессов документа (по умолчанию все).
//
// Выбор модуля — директивой конвертера `! алгоритм-автораскладки <значение>`
// (доступна при `! как БПМН`):
//   без директивы — `yarbp` (собственная раскладка ЯРБП);
//   `bpmn-io-2`   — порт `bpmn-io/bpmn-auto-layout` 2.0.0-alpha.2 (`bpmnio2/`).
// Неизвестное значение — предупреждение конвертера и раскладка ЯРБП.

import { BpmnLayoutGenerator } from './yarbp/BpmnLayoutGenerator.js';
import { BpmnIo2LayoutGenerator } from './bpmnio2/BpmnIo2LayoutGenerator.js';
import {
  DEFAULT_LAYOUT_ALGORITHM,
  LAYOUT_ALGORITHM_TITLES,
  normalizeLayoutAlgorithm,
} from './algorithms.js';

// Словарь директивы — отдельным лёгким модулем (`algorithms.js`): им пользуются
// подсказки, а этот файл тянет тяжёлые генераторы и грузится с рендерером BPMN.
export {
  DEFAULT_LAYOUT_ALGORITHM,
  LAYOUT_DIRECTIVE_NAME,
  LAYOUT_ALGORITHM_ALIASES,
  LAYOUT_ALGORITHM_TITLES,
  LAYOUT_ALGORITHM_VALUES,
  normalizeLayoutAlgorithm,
  readLayoutDirective,
  END_EVENTS_DIRECTIVE_NAME,
  readEndEventsDirective,
} from './algorithms.js';

// `pipeline: true` — модуль раскладывает только граф процесса (узлы, потоки,
// дорожки, пул), а артефакты, message flow, стек пулов, группы и ассоциации
// достраивает общий конвейер `layout/pipeline/` (раскладка ЯРБП).
// `pipeline: false` — модуль отдаёт геометрию схемы целиком (порт 2.0:
// подписи, артефакты, message flow, пулы), конвейер его вывод не трогает.
export const LAYOUT_MODULES = Object.freeze([
  {
    id: 'yarbp',
    title: LAYOUT_ALGORITHM_TITLES['yarbp'],
    pipeline: true,
    create: (model, options) => new BpmnLayoutGenerator(model, options),
  },
  {
    id: 'bpmn-io-2',
    title: LAYOUT_ALGORITHM_TITLES['bpmn-io-2'],
    pipeline: false,
    create: (model, options) => new BpmnIo2LayoutGenerator(model, options),
  },
]);

const MODULE_BY_ID = new Map(LAYOUT_MODULES.map(module => [ module.id, module ]));

function moduleFor(algorithm) {
  const id = normalizeLayoutAlgorithm(algorithm) || DEFAULT_LAYOUT_ALGORITHM;
  return MODULE_BY_ID.get(id) || MODULE_BY_ID.get(DEFAULT_LAYOUT_ALGORITHM);
}

/** Разложить модель выбранным модулем раскладки (по умолчанию — ЯРБП). */
export function generateLayout(model, algorithm = DEFAULT_LAYOUT_ALGORITHM, options = {}) {
  const module = moduleFor(algorithm);
  // Опции модуля (например `alignEndEvents: false` из директивы
  // `! не-сдвигать-события-конца`) едут в конструктор генератора как есть.
  const settings = { ...options };
  if (!settings.processes) settings.processes = model.processes;
  const generator = module.create(model, settings);
  generator.generate();
  return module.id;
}

/** Нужны ли после модуля этапы общего конвейера (`layout/pipeline/`). */
export function layoutUsesPipeline(algorithm = DEFAULT_LAYOUT_ALGORITHM) {
  return moduleFor(algorithm).pipeline !== false;
}
