// Пересчёт DI-слоя модели конвертера `bpmn-di`.
//
// Роль файла та же, что у `bpmn/BpmnDiGenerator.js` проекта yarbp: конвертер
// зовёт `recalculateDi(model, options)`, а конкретный алгоритм выбирает
// `layout/index.js`. Отличия от конвертера `bpmn` — два:
//   - модуль раскладки здесь один (порт `bpmn-di-generator`), он раскладывает
//     схему целиком, поэтому общий конвейер `bpmn/layout/pipeline/` не
//     запускается (`pipeline: false` в реестре модулей);
//   - кэша раскладки нет: порт детерминирован и считает раскладку целиком,
//     а снимок геометрии из кэша требовал бы знать все поля, которые пишет
//     порт (см. `structuralKey` в конвертере `bpmn`). Редактор пересобирает
//     схему по паузе в наборе — при необходимости кэш добавляется здесь, не
//     трогая генератор.

import {
  generateLayout,
  DEFAULT_LAYOUT_ALGORITHM,
} from './layout/index.js';

/**
 * Пересчитать DI модели: геометрия пишется в `model` НА МЕСТЕ.
 *
 * @param {Object} model — модель BPMN; меняется на месте (bounds, waypoints,
 *   labelPos).
 * @param {{algorithm?: string, alignEndEvents?: boolean}} [options]
 */
export function recalculateDi(model, options = {}) {
  const algorithm = (options && options.algorithm) || DEFAULT_LAYOUT_ALGORITHM;
  generateLayout(model, algorithm, {
    alignEndEvents: (options && options.alignEndEvents) !== false,
  });
}
