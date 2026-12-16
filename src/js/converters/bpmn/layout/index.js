// Реестр модулей автораскладки BPMN.
//
// Контракт модуля раскладки:
//   - экспорт класса с конструктором `(model, options?)`;
//   - метод `generate()` заполняет ГЕОМЕТРИЮ BpmnModel, не меняя семантику:
//     `node.bounds`, `node.labelPos`, `flow.waypoints`, `flow.labelPos`,
//     `lane.bounds`, `process.bounds`;
//   - `options.processes` — подмножество процессов документа, если в нём
//     смешаны алгоритмы (`.алгоритм-автораскладки` у процесса).
//
// Модули:
//   - `yarbp`   — собственная раскладка ЯРБП (`yarbp/BpmnLayoutGenerator.js`),
//                 алгоритм по умолчанию;
//   - `bpmn.io` — порт `bpmn-io/bpmn-auto-layout` 1.3.0
//                 (`bpmnio/BpmnIoLayoutGenerator.js`).
//
// Выбор модуля — по `process.layoutAlgorithm` (канонический id из
// `shared/bpmnModel/definitions.js`); без атрибута — `yarbp`.

import {
  DEFAULT_LAYOUT_ALGORITHM,
  normalizeLayoutAlgorithm,
} from '../../shared/bpmnModel/definitions.js';
import { BpmnLayoutGenerator } from './yarbp/BpmnLayoutGenerator.js';
import { BpmnIoLayoutGenerator } from './bpmnio/BpmnIoLayoutGenerator.js';

export { DEFAULT_LAYOUT_ALGORITHM };

export const LAYOUT_MODULES = Object.freeze([
  {
    id: 'yarbp',
    title: 'Раскладка ЯРБП',
    create: (model, options) => new BpmnLayoutGenerator(model, options),
  },
  {
    id: 'bpmn.io',
    title: 'Алгоритм bpmn-auto-layout (bpmn.io)',
    create: (model, options) => new BpmnIoLayoutGenerator(model, options),
  },
]);

const MODULE_BY_ID = new Map(LAYOUT_MODULES.map(module => [module.id, module]));

/** Канонический id алгоритма процесса (по умолчанию — алгоритм ЯРБП). */
export function layoutAlgorithmOf(process) {
  const value = process && process.layoutAlgorithm;
  if (!value) return DEFAULT_LAYOUT_ALGORITHM;
  return normalizeLayoutAlgorithm(value) || DEFAULT_LAYOUT_ALGORITHM;
}

/** Модуль раскладки процесса (описание из `LAYOUT_MODULES`). */
export function layoutModuleFor(process) {
  return MODULE_BY_ID.get(layoutAlgorithmOf(process))
    || MODULE_BY_ID.get(DEFAULT_LAYOUT_ALGORITHM);
}

/**
 * Разложить модель: процессы группируются по модулю раскладки, и каждый модуль
 * получает только свои процессы.
 *
 * Один алгоритм на документ — прежний путь: группа одна, `processes` совпадает
 * с `model.processes`. Смешанный документ (у одного процесса
 * `.алгоритм-автораскладки bpmn.io`, у другого нет) раскладывается двумя
 * модулями, каждый — в своих процессах; общие пост-пассы DI (`BpmnDiGenerator`)
 * работают уже по итоговой геометрии модели.
 */
export function generateLayout(model) {
  const groups = new Map();

  for (const process of model.processes) {
    const module = layoutModuleFor(process);
    if (!groups.has(module)) groups.set(module, []);
    groups.get(module).push(process);
  }

  for (const [module, processes] of groups) {
    const generator = module.create(model, { processes });
    generator.generate();
  }
}
