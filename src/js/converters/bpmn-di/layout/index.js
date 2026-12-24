// Реестр модулей автораскладки BPMN (конвертер `bpmn-di`).
//
// Контракт модуля раскладки — тот же, что в `bpmn/layout/index.js` проекта
// yarbp:
//   - экспорт класса с конструктором `(model, options?)`;
//   - метод `generate()` заполняет ГЕОМЕТРИЮ BpmnModel, не меняя семантику:
//     `node.bounds`, `node.labelPos`, `flow.waypoints`, `flow.labelPos`,
//     `lane.bounds`, `process.bounds`;
//   - `options.processes` — подмножество процессов документа (по умолчанию все).
//
// Здесь модуль один: порт `bpmn-di-generator.py` (`dibpmn/`). Он раскладывает
// схему сам — узлы, потоки, артефакты (шаги 6–9 порта ещё в работе, см.
// README конвертера), поэтому `pipeline: false`: общий конвейер
// `bpmn/layout/pipeline/` после него не запускается.

import { BpmnDiLayoutGenerator } from './dibpmn/BpmnDiLayoutGenerator.js';
import {
  DEFAULT_LAYOUT_ALGORITHM,
  LAYOUT_ALGORITHM_TITLES,
  normalizeLayoutAlgorithm,
} from './algorithms.js';

// Словарь директивы — отдельным лёгким модулем (`algorithms.js`): им пользуются
// подсказки, а этот файл тянет тяжёлый генератор и грузится с рендерером.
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

const LAYOUT_MODULES = Object.freeze([
  {
    id: 'bpmn-di',
    title: LAYOUT_ALGORITHM_TITLES['bpmn-di'],
    pipeline: false,
    create: (model, options) => new BpmnDiLayoutGenerator(model, options),
  },
]);

const MODULE_BY_ID = new Map(LAYOUT_MODULES.map(module => [ module.id, module ]));

function moduleFor(algorithm) {
  const id = normalizeLayoutAlgorithm(algorithm) || DEFAULT_LAYOUT_ALGORITHM;
  return MODULE_BY_ID.get(id) || MODULE_BY_ID.get(DEFAULT_LAYOUT_ALGORITHM);
}

/** Разложить модель выбранным модулем раскладки. */
export function generateLayout(model, algorithm = DEFAULT_LAYOUT_ALGORITHM, options = {}) {
  const module = moduleFor(algorithm);
  const settings = { ...options };
  if (!settings.processes) settings.processes = model.processes;
  const generator = module.create(model, settings);
  generator.generate();
  return module.id;
}

/** Нужны ли после модуля этапы общего конвейера (`bpmn/layout/pipeline/`). */
export function layoutUsesPipeline(algorithm = DEFAULT_LAYOUT_ALGORITHM) {
  return moduleFor(algorithm).pipeline !== false;
}
