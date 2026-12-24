// Раскладка структуры (процесс или подпроцесс): `layout_structure` исходника —
// оркестровка шагов 1–9: сеть и размещение (3), линии тока (4), сжатие сетки
// (5), подписи (7), полосные сжатия (8), изолированные фрагменты (9) и
// финальная геометрия по чистым координатам.

import { LANE_GAP, SPACE } from './constants.js';
import { buildNetwork, place, placementOrder } from './grid.js';
import { routeSequenceFlows } from './step04Flows.js';
import { buildState, compress, deriveGrid } from './step05Compress.js';
import { geometry, placeLabels } from './step07Labels.js';
import {
  alignGaps, artifactOffsets, capture, compact, geometryGeo, labelsPlaceable,
} from './step08Bands.js';
import {
  applyEventPlaces, findEventPlaces, shiftIsolatedFragments,
} from './step09Fragments.js';
import { subprocessSize } from './frame.js';

/**
 * Полная раскладка структуры (процесс или подпроцесс): шаги 1–9.
 *
 * Процесс раскладывается «как есть»; когда оценка размера (`elementSize`)
 * встречает подпроцесс, она рекурсивно вызывает эту же функцию для его
 * структуры — первыми раскладываются самые вложенные подпроцессы.
 *
 * Возвращает `{ geom, items, parts }`:
 *   * `geom` — финальная геометрия структуры в локальных координатах
 *     содержимого: `{ boxes, flows, msg_flows, assoc, places, labels }`;
 *   * `items` — элементы структуры (шаг 3);
 *   * `parts` — `{ id подпроцесса: раскладка его структуры }` (рекурсивно).
 */
export function layoutStructure(diagram, spId) {
  const { grid, items } = buildNetwork(diagram, spId, layoutStructure, subprocessSize);

  // шаг 3: элементы встают в сеть
  let widths = grid.widths.slice();
  let heights = grid.heights.slice();
  for (const item of placementOrder(items)) {
    [ widths, heights ] = place(grid, item, widths, heights);
  }

  // шаг 4: линии тока (sequence flow)
  const flows = routeSequenceFlows(diagram, grid, items, widths, heights);

  // шаг 5: сжатие сетки
  const state0 = buildState(grid, items, diagram, flows, widths, heights);
  const { state: stateCompressed } = compress(state0);

  // шаг 7: подписи (с ростом ячеек сетки)
  const placed7 = placeLabels(stateCompressed, diagram, grid, items, { geometry });
  const stateF = placed7.state;

  // шаг 8: чистые координаты
  const [ boxes0, ] = deriveGrid(stateF);
  const fds = stateF.flow_defs;
  const [ cols, rows ] = capture(stateF, items);
  const places0 = geometry(stateF, diagram, grid, items).places;
  const arts = artifactOffsets(places0, boxes0);
  const rolesOf = new Map(items.map(it => [ it.id, it.role ]));
  const attachedOf = new Map();
  for (const it of items) {
    if (it.attached) attachedOf.set(it.id, it.attached);
  }

  const labelsOk = (nb) => labelsPlaceable(diagram, items, fds, nb, places0, boxes0);
  const labelsOkFrag = (nb) => labelsPlaceable(diagram, items, fds, nb, places0, boxes0,
    { kinds: [ 'element', 'flow' ], lines: false });

  let [ boxesF, ] = compact(fds, boxes0, cols, rows, arts, {
    roles: rolesOf, laneGap: LANE_GAP, labelsOk, attached: attachedOf,
  });
  boxesF = alignGaps(boxesF, cols, rows);                // тесные зазоры — до SPACE

  // шаг 9: финальный сдвиг изолированных фрагментов
  [ boxesF, ] = shiftIsolatedFragments(diagram, items, fds, boxesF, arts, {
    space: SPACE, labelsOk: labelsOkFrag, attached: attachedOf,
  });

  // шаг 9: перенос событийных подпроцессов в свободное место дорожки
  let plans = findEventPlaces(diagram, items, fds, boxesF, arts, rolesOf, {
    space: SPACE, labelsOk: labelsOkFrag, attached: attachedOf,
  });
  let colsF = cols, rowsF = rows;
  if (plans.length) {
    const moved = new Set();
    for (const plan of plans) for (const id of plan.ids) moved.add(id);
    colsF = new Map();
    for (const [ k, ids ] of cols) {
      const rest = ids.filter(i => !moved.has(i));
      if (rest.length) colsF.set(k, rest);
    }
    rowsF = new Map();
    for (const [ k, ids ] of rows) {
      const rest = ids.filter(i => !moved.has(i));
      if (rest.length) rowsF.set(k, rest);
    }
    const [ boxesTmp, logPre ] = applyEventPlaces(plans, boxesF, fds, arts, rolesOf, {
      space: SPACE, labelsOk: labelsOkFrag, attached: attachedOf,
    });
    if (logPre.length === plans.length) {          // фрагменты выведены — компакция
      let [ got, ] = compact(fds, boxesTmp, colsF, rowsF, arts, {
        roles: rolesOf, laneGap: LANE_GAP, labelsOk, attached: attachedOf,
      });
      got = alignGaps(got, colsF, rowsF);
      const [ got2, log9e ] = applyEventPlaces(plans, got, fds, arts, rolesOf, {
        space: SPACE, labelsOk: labelsOkFrag, attached: attachedOf,
      });
      boxesF = log9e.length === plans.length ? got2 : got;
    } else {                                       // не вышло — ни компакции, ни переноса
      colsF = cols;
      rowsF = rows;
    }
  }

  const geom = geometryGeo(diagram, items, fds, boxesF, places0, boxes0, colsF, rowsF);
  const parts = {};
  for (const it of items) {
    if (it.layout) parts[it.id] = it.layout;
  }
  return { geom, items, parts };
}
