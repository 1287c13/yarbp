// Порт геометрии связей из bpmn-auto-layout@1.3.0 (MIT, bpmn-io).
//
// `connectElements` — «модифицированный манхэттен»: уголок по сетке, обход по
// нижней/верхней полосе, коридор между колонками. Перенесён один в один;
// заменены только обращения к moddle:
//   `source.di.get('bounds')`  → `source.bounds` (bounds ставит раскладчик);
//   `element.gridPosition`     → `env.positionOf(element)`;
//   `source.grid`/`attachedToRef.grid` → `env.gridOf(node)` (сетка подпроцесса).

import { LAYOUT } from '../layoutConfig.js';

export const TASK_WIDTH = 100;
export const TASK_HEIGHT = 80;

// Клетка сетки: фигура задачи + зазор `bpmnioColumnGap`/`bpmnioRowGap` из
// `layoutConfig.js` (в оригинале 150×140 — константы шага, здесь вынесены).
export const CELL_WIDTH = TASK_WIDTH + LAYOUT.bpmnioColumnGap;
export const CELL_HEIGHT = TASK_HEIGHT + LAYOUT.bpmnioRowGap;

export function getMid(bounds) {
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
}

export function getDockingPoint(point, rectangle, dockingDirection = 'r', targetOrientation = 'top-left') {

  // Точка стыка: направление может прийти как <h|v> вместе с ориентацией цели.
  if (dockingDirection === 'h') {
    dockingDirection = /left/.test(targetOrientation) ? 'l' : 'r';
  }

  if (dockingDirection === 'v') {
    dockingDirection = /top/.test(targetOrientation) ? 't' : 'b';
  }

  if (dockingDirection === 't') {
    return { original: point, x: point.x, y: rectangle.y };
  }

  if (dockingDirection === 'r') {
    return { original: point, x: rectangle.x + rectangle.width, y: point.y };
  }

  if (dockingDirection === 'b') {
    return { original: point, x: point.x, y: rectangle.y + rectangle.height };
  }

  if (dockingDirection === 'l') {
    return { original: point, x: rectangle.x, y: point.y };
  }

  throw new Error('unexpected dockingDirection: <' + dockingDirection + '>');
}

export function coordinatesToPosition(row, col) {
  return {
    width: CELL_WIDTH,
    height: CELL_HEIGHT,
    x: col * CELL_WIDTH,
    y: row * CELL_HEIGHT,
  };
}

// Сетка контейнера, в координатах которого нарисован узел: у подпроцесса —
// своя сетка, у его граничного события — сетка владельца.
function baseGridOf(node, env) {
  const own = env.gridOf(node);
  if (own) return own;
  if (node.attachedToRef) {
    const host = env.nodeById(node.attachedToRef);
    return host ? env.gridOf(host) : null;
  }
  return null;
}

function isDirectPathBlocked(source, target, layoutGrid, env) {
  const sourcePos = env.positionOf(source);
  const targetPos = env.positionOf(target);
  if (!sourcePos || !targetPos) return false;

  const dX = targetPos.col - sourcePos.col;
  const dY = targetPos.row - sourcePos.row;

  let totalElements = 0;

  if (dX) {
    totalElements += layoutGrid
      .getElementsInRange(
        { row: sourcePos.row, col: sourcePos.col },
        { row: sourcePos.row, col: targetPos.col })
      .length;
  }

  if (dY) {
    totalElements += layoutGrid
      .getElementsInRange(
        { row: sourcePos.row, col: targetPos.col },
        { row: targetPos.row, col: targetPos.col })
      .length;
  }

  return totalElements > 2;
}

function directManhattanConnect(source, target, layoutGrid, env) {
  const sourcePos = env.positionOf(source);
  const targetPos = env.positionOf(target);
  if (!sourcePos || !targetPos) return false;

  const dX = targetPos.col - sourcePos.col;
  const dY = targetPos.row - sourcePos.row;

  // Напрямую ведём только поток слева-направо по диагонали сетки.
  if (!(dX > 0 && dY !== 0)) {
    return false;
  }

  let totalElements = 0;

  // Ниже: сначала вниз, потом горизонталь.
  if (dY > 0) {
    const bendPoint = { row: targetPos.row, col: sourcePos.col };
    totalElements += layoutGrid
      .getElementsInRange({ row: sourcePos.row, col: sourcePos.col }, bendPoint).length;
    totalElements += layoutGrid
      .getElementsInRange(bendPoint, { row: targetPos.row, col: targetPos.col }).length;

    return totalElements > 2 ? false : [ 'v', 'h' ];
  }

  // Выше: сначала горизонталь, потом вертикаль.
  const bendPoint = { row: sourcePos.row, col: targetPos.col };

  totalElements += layoutGrid
    .getElementsInRange({ row: sourcePos.row, col: sourcePos.col }, bendPoint).length;
  totalElements += layoutGrid
    .getElementsInRange(bendPoint, { row: targetPos.row, col: targetPos.col }).length;

  return totalElements > 2 ? false : [ 'h', 'v' ];
}

function getMaxExpandedBetween(source, target, layoutGrid, env) {
  const hostSource = source.attachedToRef ? env.nodeById(source.attachedToRef) : source;
  const hostTarget = target.attachedToRef ? env.nodeById(target.attachedToRef) : target;
  if (!hostSource || !hostTarget) return 0;

  const [ sourceRow, sourceCol ] = layoutGrid.find(hostSource);
  const [ , targetCol ] = layoutGrid.find(hostTarget);
  if (sourceRow < 0 || sourceCol < 0 || targetCol < 0) return 0;

  const firstCol = sourceCol < targetCol ? sourceCol : targetCol;
  const lastCol = sourceCol < targetCol ? targetCol : sourceCol;

  const elementsInRange = layoutGrid.getAllElements().filter(element => {
    const position = env.positionOf(element);
    return position && position.row === sourceRow
      && position.col > firstCol && position.col < lastCol;
  });

  let rows = 0;
  for (const element of elementsInRange) {
    const childGrid = env.gridOf(element);
    if (!childGrid) continue;
    const [ childRows ] = childGrid.getGridDimensions();
    if (childRows > rows) rows = childRows;
  }
  return rows;
}

/**
 * Маршрут связи по позициям узлов в сетке (порт `connectElements`).
 *
 * Возвращает массив точек `{ x, y }` — от стыка источника до стыка цели.
 * `env` — доступ к раскладке контейнера: `positionOf(node)` (позиция в сетке),
 * `gridOf(node)` (сетка подпроцесса), `nodeById(id)` (владелец граничного
 * события).
 */
export function connectElements(source, target, layoutGrid, env) {
  const sourceBounds = source.bounds;
  const targetBounds = target.bounds;
  const sourceMid = getMid(sourceBounds);
  const targetMid = getMid(targetBounds);

  const sourcePos = env.positionOf(source);
  const targetPos = env.positionOf(target);
  if (!sourcePos || !targetPos) {
    return [ sourceMid, targetMid ];
  }

  const dX = targetPos.col - sourcePos.col;
  const dY = targetPos.row - sourcePos.row;

  const dockingSource = `${(dY > 0 ? 'bottom' : 'top')}-${dX > 0 ? 'right' : 'left'}`;
  const dockingTarget = `${(dY > 0 ? 'top' : 'bottom')}-${dX > 0 ? 'left' : 'right'}`;

  const baseSourceGrid = baseGridOf(source, env);
  const baseTargetGrid = env.gridOf(target);

  // Источник и цель в одной клетке: петля вправо-вниз.
  if (dX === 0 && dY === 0) {
    const { x, y } = coordinatesToPosition(sourcePos.row, sourcePos.col);
    return [
      getDockingPoint(sourceMid, sourceBounds, 'r', dockingSource),
      { x: baseSourceGrid
        ? x + (baseSourceGrid.getGridDimensions()[1] + 1) * CELL_WIDTH
        : x + CELL_WIDTH, y: sourceMid.y },
      { x: baseSourceGrid
        ? x + (baseSourceGrid.getGridDimensions()[1] + 1) * CELL_WIDTH
        : x + CELL_WIDTH, y },
      { x: targetMid.x, y },
      getDockingPoint(targetMid, targetBounds, 't', dockingTarget),
    ];
  }

  // Отрицательный dX — связь «из будущего в прошлое» (возврат/цикл).
  if (dX < 0) {
    const { y } = coordinatesToPosition(sourcePos.row, sourcePos.col);
    const offsetY = CELL_HEIGHT / 2;

    if (sourceMid.y >= targetMid.y) {
      // Связь идёт ниже.
      const maxExpanded = getMaxExpandedBetween(source, target, layoutGrid, env);
      const downY = baseSourceGrid
        ? y + (baseSourceGrid.getGridDimensions()[0] + 1) * CELL_HEIGHT
        : (maxExpanded
          ? y + CELL_HEIGHT + maxExpanded * CELL_HEIGHT
          : y + CELL_HEIGHT);

      return [
        getDockingPoint(sourceMid, sourceBounds, 'b'),
        { x: sourceMid.x, y: downY },
        { x: targetMid.x, y: downY },
        getDockingPoint(targetMid, targetBounds, 'b'),
      ];
    }

    // Связь идёт выше.
    const bendY = sourceMid.y - offsetY;
    return [
      getDockingPoint(sourceMid, sourceBounds, 't'),
      { x: sourceMid.x, y: bendY },
      { x: targetMid.x, y: bendY },
      getDockingPoint(targetMid, targetBounds, 't'),
    ];
  }

  // Горизонтальная связь (один ряд).
  if (dY === 0) {
    if (isDirectPathBlocked(source, target, layoutGrid, env)) {
      const { y } = coordinatesToPosition(sourcePos.row, sourcePos.col);
      const belowY = baseSourceGrid
        ? y + (baseSourceGrid.getGridDimensions()[0] + 1) * CELL_HEIGHT
        : y + CELL_HEIGHT;

      return [
        getDockingPoint(sourceMid, sourceBounds, 'b'),
        { x: sourceMid.x, y: belowY },
        { x: targetMid.x, y: belowY },
        getDockingPoint(targetMid, targetBounds, 'b'),
      ];
    }

    // Место свободно — прямая.
    const firstPoint = getDockingPoint(sourceMid, sourceBounds, 'h', dockingSource);
    const lastPoint = getDockingPoint(targetMid, targetBounds, 'h', dockingTarget);
    if (baseSourceGrid) {
      firstPoint.y = sourceBounds.y + TASK_HEIGHT / 2;
    }
    if (baseTargetGrid) {
      lastPoint.y = targetBounds.y + TASK_HEIGHT / 2;
    }
    return [ firstPoint, lastPoint ];
  }

  // Вертикальная связь (одна колонка).
  if (dX === 0) {
    if (isDirectPathBlocked(source, target, layoutGrid, env)) {
      // Обход параллельно вправо.
      const yOffset = -Math.sign(dY) * CELL_HEIGHT / 2;
      return [
        getDockingPoint(sourceMid, sourceBounds, 'r'),
        { x: sourceMid.x + CELL_WIDTH / 2, y: sourceMid.y },
        { x: targetMid.x + CELL_WIDTH / 2, y: targetMid.y + yOffset },
        { x: targetMid.x, y: targetMid.y + yOffset },
        getDockingPoint(targetMid, targetBounds, Math.sign(yOffset) > 0 ? 'b' : 't'),
      ];
    }

    // Место свободно — прямая вертикаль.
    return [
      getDockingPoint(sourceMid, sourceBounds, 'v', dockingSource),
      getDockingPoint(targetMid, targetBounds, 'v', dockingTarget),
    ];
  }

  const directManhattan = directManhattanConnect(source, target, layoutGrid, env);

  if (directManhattan) {
    const startPoint = getDockingPoint(sourceMid, sourceBounds, directManhattan[0], dockingSource);
    const endPoint = getDockingPoint(targetMid, targetBounds, directManhattan[1], dockingTarget);

    const midPoint = directManhattan[0] === 'h'
      ? { x: endPoint.x, y: startPoint.y }
      : { x: startPoint.x, y: endPoint.y };

    return [ startPoint, midPoint, endPoint ];
  }

  // Диагональ сетки: правый выход → коридор → левый вход.
  const yOffset = -Math.sign(dY) * CELL_HEIGHT / 2;

  return [
    getDockingPoint(sourceMid, sourceBounds, 'r', dockingSource),
    { x: sourceMid.x + CELL_WIDTH / 2, y: sourceMid.y },
    { x: sourceMid.x + CELL_WIDTH / 2, y: targetMid.y + yOffset },
    { x: targetMid.x - CELL_WIDTH / 2, y: targetMid.y + yOffset },
    { x: targetMid.x - CELL_WIDTH / 2, y: targetMid.y },
    getDockingPoint(targetMid, targetBounds, 'l', dockingTarget),
  ];
}

/**
 * Ветка граничного события выходит из НИЖНЕЙ грани кружка (порт
 * `ensureExitBottom`): если маршрут не начинается в нижнем стыке, подменяем
 * начало на вертикаль вниз + горизонталь к прежнему маршруту.
 */
export function ensureExitBottom(source, waypoints, [ row, col ], env) {
  const sourceBounds = source.bounds;
  const sourceMid = getMid(sourceBounds);
  const dockingPoint = getDockingPoint(sourceMid, sourceBounds, 'b');

  if (waypoints[0].x === dockingPoint.x && waypoints[0].y === dockingPoint.y) {
    return;
  }

  const baseSourceGrid = baseGridOf(source, env);
  let bottomY = baseSourceGrid
    ? (row + baseSourceGrid.getGridDimensions()[0] + 1) * CELL_HEIGHT
    : (row + 1) * CELL_HEIGHT;

  // Подпись граничного события — наш слой (в bpmn-auto-layout подписей нет):
  // горизонталь выхода не должна идти сквозь текст, поэтому опускаем её ниже
  // подписи, если та оказалась ниже дна клетки.
  if (source.labelPos) {
    const labelBottom = source.labelPos.y + source.labelPos.height
      + LAYOUT.bpmnioBoundaryLabelClearance;
    if (labelBottom > bottomY) bottomY = labelBottom;
  }

  const rightX = baseSourceGrid
    ? (col + baseSourceGrid.getGridDimensions()[1] + 1) * CELL_WIDTH
    : (col + 1) * CELL_WIDTH;

  if (waypoints.length === 2) {
    const newStart = [
      dockingPoint,
      { x: dockingPoint.x, y: bottomY },
      { x: rightX, y: bottomY },
      { x: rightX, y: baseSourceGrid
        ? row * CELL_HEIGHT + CELL_HEIGHT / 2
        : (row + 0.5) * CELL_HEIGHT },
    ];

    waypoints.splice(0, 1, ...newStart);
    return;
  }

  const newStart = [
    dockingPoint,
    { x: dockingPoint.x, y: bottomY },
    { x: waypoints[1].x, y: bottomY },
  ];

  waypoints.splice(0, 1, ...newStart);
}
