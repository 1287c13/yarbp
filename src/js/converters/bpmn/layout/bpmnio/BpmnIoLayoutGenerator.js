// Модуль автораскладки BPMN по алгоритму bpmn-auto-layout@1.3.0 (bpmn-io, MIT).
//
// Порт: алгоритм перенесён с XML/moddle на нашу BpmnModel — контракт тот же,
// что у `layout/yarbp/BpmnLayoutGenerator.js` (см. `layout/index.js`):
// `new BpmnIoLayoutGenerator(model, options).generate()` заполняет геометрию
// (`bounds`, `labelPos`, `waypoints`, `lane.bounds`, `process.bounds`) и не
// меняет семантику модели. Зависимостей нет — чистый ES-модуль, как и весь
// рантайм проекта.
//
// Что перенесено из bpmn-auto-layout один в один:
//   - сетка 150×140 на узел (`Grid.js`) и посадка фигуры по центру клетки;
//   - обход графа в глубину с хендлерами `incoming`/`outgoing`/`attacher`;
//   - маршруты связей (`connectElements.js`), включая `ensureExitBottom` для
//     веток граничных событий;
//   - развёрнутые подпроцессы: своя сетка, рамка = сетка × клетка + фигура.
//
// Что добавлено, потому что без этого наша модель не пройдёт свой DI-конвейер:
//   - подписи (`labelPos`) шлюзов, событий и потоков — bpmn.io верстает их сам,
//     а `serializeBpmn` пишет рамки подписей из модели;
//   - пул и дорожки (`process.bounds`, `lane.bounds`) — в bpmn-auto-layout их
//     нет, у нас дорожки задаются `.роль`;
//   - раскладка ВСЕХ процессов документа (в bpmn-auto-layout — только первый
//     участник collaboration).
//
// Числа клетки — часть алгоритма: фигуры 100×80 / 50×50 / 36×36; в оригинале
// клетка 150×140, у нас шаг колонки/ряда = фигура + зазор из `layoutConfig.js`
// (`bpmnioColumnGap`, `bpmnioRowGap`).

import { isSubProcessTag } from '../../../shared/bpmnModel/definitions.js';
import {
  collectAllNodes, simplifyWaypoints,
  edgeLabelSize, gatewayLabelSize, eventLabelSize, LABELED_EVENT_TAGS,
  splitPoolName, poolNameHeight,
} from '../layoutUtils.js';
import { LAYOUT } from '../layoutConfig.js';
import { Grid } from './Grid.js';
import {
  TASK_WIDTH, TASK_HEIGHT, CELL_WIDTH, CELL_HEIGHT,
  connectElements, ensureExitBottom,
} from './connectElements.js';

const GATEWAY_TAGS = new Set([
  'exclusiveGateway', 'parallelGateway', 'inclusiveGateway',
  'eventBasedGateway', 'complexGateway',
]);

// `bpmn:Task` в bpmn-moddle — сама задача и её подтипы. `callActivity` —
// активность, а не задача (как и `subProcess`), поэтому его здесь нет.
const TASK_TAGS = new Set([
  'task', 'manualTask', 'userTask', 'serviceTask', 'scriptTask',
  'sendTask', 'receiveTask', 'businessRuleTask',
]);

const EVENT_TAGS = new Set([
  'startEvent', 'endEvent', 'intermediateCatchEvent', 'intermediateThrowEvent',
  'boundaryEvent',
]);

function isBoundaryEvent(node) {
  return !!node.attachedToRef;
}

// Развёрнутый подпроцесс (`isExpanded !== false`) — контейнер со своей сеткой.
function isExpandedContainer(node) {
  return isSubProcessTag(node.tag) && node.isExpanded !== false;
}

function getDefaultSize(node) {
  if (isSubProcessTag(node.tag)) return { width: TASK_WIDTH, height: TASK_HEIGHT };
  if (TASK_TAGS.has(node.tag)) return { width: TASK_WIDTH, height: TASK_HEIGHT };
  if (GATEWAY_TAGS.has(node.tag)) return { width: 50, height: 50 };
  if (EVENT_TAGS.has(node.tag)) return { width: 36, height: 36 };
  return { width: TASK_WIDTH, height: TASK_HEIGHT };
}

function containerNodes(container) {
  if (Array.isArray(container.flowNodes)) return container.flowNodes;
  if (Array.isArray(container.children)) return container.children;
  return [];
}

function containerFlows(container) {
  return Array.isArray(container.sequenceFlows) ? container.sequenceFlows : [];
}

function sortByType(arr, predicate) {
  const nonMatching = arr.filter(item => !predicate(item));
  const matching = arr.filter(item => predicate(item));
  return [ ...matching, ...nonMatching ];
}

export class BpmnIoLayoutGenerator {
  constructor(model, options = {}) {
    this.model = model;
    this.processes = (options && options.processes) || model.processes;
  }

  generate() {
    for (const process of this.processes) {
      this.layoutProcess(process);
    }
  }

  /**
   * Раскладка одного процесса: сетки контейнеров (снизу вверх), затем
   * отрисовка (сверху вниз), подписи, пул и дорожки.
   */
  layoutProcess(process) {
    this.positions = new Map();   // узел → { row, col }
    this.grids = new Map();       // контейнер (процесс/подпроцесс) → Grid
    this.scopes = new Map();      // контейнер → область (узлы, потоки, граничные)
    this.nodesById = new Map();   // id узла → узел (все контейнеры процесса)

    const containers = this.collectContainers(process);
    for (const item of containers) {
      for (const node of containerNodes(item.container)) {
        this.nodesById.set(node.id, node);
      }
    }

    // createGridsForProcesses: глубокие подпроцессы раньше — родительская сетка
    // расширяется по размерам дочерних (expandGridHorizontally/Vertically).
    const deepestFirst = [ ...containers ].sort((a, b) => b.level - a.level);
    for (const item of deepestFirst) {
      const scope = this.createScope(item.container);
      this.scopes.set(item.container, scope);

      const grid = this.createGridLayout(scope);
      scope.grid = grid;
      this.grids.set(item.container, grid);

      // Дорожки (`.роль`) — слой ЯРБП: в bpmn-auto-layout 1.3.0 их нет.
      // После DFS ряды режутся по дорожкам и собираются полосами в порядке
      // объявления ролей — иначе узлы разных исполнителей стоят в одном ряду
      // и полосы дорожек режут их пополам.
      if (item.level === 0 && item.container.lanes && item.container.lanes.length) {
        this.normalizeLaneRows(item.container, grid);
      }

      this.expandGridHorizontally(grid);
      this.expandGridVertically(grid);

      if (item.level > 0 && isExpandedContainer(item.container)) {
        const [ rows, cols ] = grid.getGridDimensions();
        if (rows === 0) grid.createRow();
        if (cols === 0) grid.createCol();
      }
    }

    // drawProcesses: корневая сетка задаёт рамку подпроцесса, дочерняя
    // рисуется уже внутри неё. Сдвиг — половина фигуры (`width / 2`,
    // `height / 2`): при исходной клетке 150×140 это ровно 50/40 оригинала
    // (`CELL_WIDTH / 2 - width / 4`, `CELL_HEIGHT - height - height / 4`).
    const smallestFirst = [ ...containers ].sort((a, b) => a.level - b.level);
    for (const item of smallestFirst) {
      const grid = this.grids.get(item.container);
      if (!grid || grid.getElementsTotal() === 0) continue;

      if (item.level === 0) {
        this.generateDi(item.container, grid, { x: 0, y: 0 });
        continue;
      }

      const node = item.container;
      if (!isExpandedContainer(node) || !node.bounds) continue;

      const { width, height } = getDefaultSize(node);
      this.generateDi(item.container, grid, {
        x: node.bounds.x + width / 2,
        y: node.bounds.y + height / 2,
      });
    }

    this.attachNodeLabels(process);
    this.attachFlowLabels();

    this.finalizeProcess(process);
  }

  collectContainers(process) {
    const result = [{ container: process, level: 0 }];

    const walk = (parent, level) => {
      for (const node of containerNodes(parent)) {
        if (!isSubProcessTag(node.tag)) continue;
        result.push({ container: node, level: level + 1 });
        walk(node, level + 1);
      }
    };

    walk(process, 0);
    return result;
  }

  createScope(container) {
    const nodes = containerNodes(container);
    const flows = containerFlows(container);

    const nodeById = new Map();
    for (const node of nodes) nodeById.set(node.id, node);

    const flowById = new Map();
    for (const flow of flows) flowById.set(flow.id, flow);

    // `bindBoundaryEventsWithHosts`: граничные события группируются у владельца
    // в порядке объявления.
    const attachersOf = new Map();
    for (const node of nodes) {
      if (!isBoundaryEvent(node)) continue;
      let list = attachersOf.get(node.attachedToRef);
      if (!list) {
        list = [];
        attachersOf.set(node.attachedToRef, list);
      }
      list.push(node);
    }

    return { container, nodes, flows, nodeById, flowById, attachersOf, grid: null };
  }

  incomingEdges(node, scope) {
    const result = [];
    for (const id of node.incoming || []) {
      const flow = scope.flowById.get(id);
      if (flow) result.push(flow);
    }
    return result;
  }

  outgoingEdges(node, scope) {
    const result = [];
    for (const id of node.outgoing || []) {
      const flow = scope.flowById.get(id);
      if (flow) result.push(flow);
    }
    return result;
  }

  /**
   * `hasOtherIncoming`: есть ли входящий поток не от самого узла и не от
   * граничного события ЭТОГО узла (ветка границы возвращается в своего же
   * владельца — стартовым узел от этого быть не перестаёт).
   */
  hasOtherIncoming(node, scope) {
    const incoming = this.incomingEdges(node, scope);

    const fromHost = incoming.filter(edge => {
      if (edge.sourceRef === node.id) return false;
      const source = scope.nodeById.get(edge.sourceRef);
      return !source || !isBoundaryEvent(source);
    });

    const fromAttached = incoming.filter(edge => {
      if (edge.sourceRef === node.id) return false;
      const source = scope.nodeById.get(edge.sourceRef);
      return !source || source.attachedToRef !== node.id;
    });

    return fromHost.length > 0 || fromAttached.length > 0;
  }

  findElementInTree(currentElement, targetElement, scope, visited = new Set()) {
    if (currentElement === targetElement) return true;
    if (visited.has(currentElement)) return false;
    visited.add(currentElement);

    const outgoing = this.outgoingEdges(currentElement, scope);
    if (!outgoing.length) return false;

    for (const edge of outgoing) {
      const next = scope.nodeById.get(edge.targetRef);
      if (next && this.findElementInTree(next, targetElement, scope, visited)) {
        return true;
      }
    }
    return false;
  }

  isFutureIncoming(element, scope, visited) {
    const incoming = this.incomingEdges(element, scope);
    if (incoming.length <= 1) return false;
    for (const edge of incoming) {
      const source = scope.nodeById.get(edge.sourceRef);
      if (source && !visited.has(source)) return true;
    }
    return false;
  }

  checkForLoop(element, scope, visited) {
    for (const edge of this.incomingEdges(element, scope)) {
      const source = scope.nodeById.get(edge.sourceRef);
      if (!source) continue;
      if (!visited.has(source)) {
        return this.findElementInTree(element, source, scope);
      }
    }
    return false;
  }

  createGridLayout(scope) {
    const grid = new Grid();
    const nodes = scope.nodes;

    if (!nodes.length && !scope.flows.length) {
      return grid;
    }

    const visited = new Set();
    const baseCount = nodes.filter(node => !isBoundaryEvent(node)).length;
    // Страховка от зацикливания на некорректном графе (в оригинале цикла нет).
    const limit = nodes.length * 4 + 16;
    let guard = 0;

    while (visited.size < baseCount && guard++ < limit) {
      const startingElements = nodes.filter(node =>
        !isBoundaryEvent(node) &&
        !visited.has(node) &&
        !this.hasOtherIncoming(node, scope));

      const stack = [ ...startingElements ];

      for (const el of startingElements) {
        grid.add(el);
        visited.add(el);
      }

      this.handleGrid(grid, scope, visited, stack);

      if (grid.getElementsTotal() !== nodes.length) {
        const gridElements = grid.getAllElements();
        const missingElements = nodes.filter(el =>
          !gridElements.includes(el) && !isBoundaryEvent(el));
        if (missingElements.length > 0) {
          stack.push(missingElements[0]);
          grid.add(missingElements[0]);
          visited.add(missingElements[0]);
          this.handleGrid(grid, scope, visited, stack);
        }
      }
    }

    return grid;
  }

  handleGrid(grid, scope, visited, stack) {
    while (stack.length > 0) {
      const currentElement = stack.pop();

      const nextElements = [
        ...this.incomingHandler(currentElement, grid, scope, visited),
        ...this.outgoingHandler(currentElement, grid, scope, visited, stack),
        ...this.attacherHandler(currentElement, grid, scope, visited),
      ];

      for (const el of nextElements) {
        if (!el) continue;
        stack.push(el);
        visited.add(el);
      }
    }
  }

  incomingHandler(element, grid, scope, visited) {
    const incoming = this.incomingEdges(element, scope)
      .map(edge => scope.nodeById.get(edge.sourceRef))
      .filter(Boolean);

    // Множественный вход: узел переезжает к своим источникам.
    if (incoming.length > 1) {
      grid.adjustColumnForMultipleIncoming(incoming, element);
      grid.adjustRowForMultipleIncoming(incoming, element);
    }
    return [];
  }

  outgoingHandler(element, grid, scope, visited, stack) {
    let nextElements = [];

    const outgoing = this.outgoingEdges(element, scope)
      .map(edge => scope.nodeById.get(edge.targetRef))
      .filter(Boolean);

    let previousElement = null;

    // Ветвление на задачи: сам шлюз уходит в последний столбец.
    if (outgoing.length > 1 && outgoing.every(el => TASK_TAGS.has(el.tag))) {
      grid.adjustGridPosition(element);
    }

    outgoing.forEach((nextElement, index, arr) => {
      if (visited.has(nextElement)) {
        return;
      }

      if ((previousElement || stack.length > 0) &&
          this.isFutureIncoming(nextElement, scope, visited) &&
          !this.checkForLoop(nextElement, scope, visited)) {
        return;
      }

      if (!previousElement) {
        grid.addAfter(element, nextElement);
      } else if (element.tag === 'exclusiveGateway' && nextElement.tag === 'exclusiveGateway') {
        grid.addAfter(previousElement, nextElement);
      } else {
        grid.addBelow(arr[index - 1], nextElement);
      }

      // Самопетля не становится «предыдущим элементом».
      if (nextElement !== element) {
        previousElement = nextElement;
      }

      nextElements.unshift(nextElement);
      visited.add(nextElement);
    });

    nextElements = sortByType(nextElements, el => el.tag === 'exclusiveGateway');
    return nextElements;
  }

  attacherHandler(element, grid, scope, visited) {
    const nextElements = [];

    const attachers = scope.attachersOf.get(element.id) || [];
    const attachedOutgoing = attachers
      .map(attacher => this.outgoingEdges(attacher, scope).slice().reverse())
      .flat()
      .map(edge => scope.nodeById.get(edge.targetRef))
      .filter(Boolean);

    attachedOutgoing.forEach(nextElement => {
      if (visited.has(nextElement)) return;
      this.insertIntoGrid(nextElement, element, grid);
      nextElements.push(nextElement);
      visited.add(nextElement);
    });

    return nextElements;
  }

  insertIntoGrid(newElement, host, grid) {
    const [ row, col ] = grid.find(host);

    // Клетка под владельцем занята — вставить ряд.
    if (grid.get(row + 1, col) || grid.get(row + 1, col + 1)) {
      grid.createRow(row);
    }

    grid.add(newElement, [ row + 1, col + 1 ]);
  }

  /**
   * Дорожки: строки сетки → полосы дорожек (слой ЯРБП).
   *
   * bpmn-auto-layout@1.3.0 дорожек не знает: цепочка одной строкой проходит
   * через всех исполнителей, и узлы разных `.роль` оказываются в одном ряду.
   * Полосы дорожек, выведенные из вертикального габарита узлов, в этом случае
   * режут ряд пополам (и дают нулевые высоты). Поэтому после DFS каждая строка
   * режется на серии подряд идущих узлов одной дорожки, серии собираются по
   * дорожкам в порядке `process.lanes` (сверху вниз) — каждая дорожка занимает
   * свои строки, и `layoutLanes` получает непересекающиеся габариты.
   */
  normalizeLaneRows(process, grid) {
    const laneOrder = process.lanes.map(lane => lane.id);
    if (!laneOrder.length) return;
    const laneRank = new Map(laneOrder.map((id, index) => [ id, index ]));
    const defaultLaneId = laneOrder[0];

    const runs = [];

    grid.grid.forEach((row, rowIndex) => {
      if (!row || !row.length) return;

      const cells = [];
      row.forEach((element, col) => {
        if (element) cells.push({ col, element });
      });
      if (!cells.length) return;

      let current = null;
      let lastLaneId = defaultLaneId;

      for (const cell of cells) {
        let laneId = cell.element.laneId || lastLaneId;
        if (!laneRank.has(laneId)) laneId = defaultLaneId;

        if (!current || current.laneId !== laneId) {
          current = { laneId, rowIndex, cells: [] };
          runs.push(current);
        }
        current.cells.push(cell);
        lastLaneId = laneId;
      }
    });

    const rows = [];

    for (const laneId of laneOrder) {
      const laneRuns = runs
        .filter(run => run.laneId === laneId)
        .sort((a, b) => (a.rowIndex - b.rowIndex) || (a.cells[0].col - b.cells[0].col));

      for (const run of laneRuns) {
        const line = [];
        for (const { col, element } of run.cells) {
          line[col] = element;
        }
        rows.push(line);
      }
    }

    grid.grid = rows;
  }

  /**
   * Развёрнутые подпроцессы в столбце: вставить столько пустых столбцов,
   * сколько нужно их дочерней сетке (не меньше двух).
   */
  expandGridHorizontally(grid) {
    const [ numRows, maxCols ] = grid.getGridDimensions();

    for (let i = maxCols - 1; i >= 0; i--) {
      const elementsInCol = [];
      for (let j = 0; j < numRows; j++) {
        const candidate = grid.get(j, i);
        if (candidate && isExpandedContainer(candidate)) elementsInCol.push(candidate);
      }

      if (!elementsInCol.length) continue;

      let maxColCount;
      for (const cur of elementsInCol) {
        const childGrid = this.grids.get(cur);
        const curCols = childGrid ? childGrid.getGridDimensions()[1] : 0;
        if (maxColCount === undefined || curCols > maxColCount) maxColCount = curCols;
      }

      const shift = !maxColCount ? 2 : maxColCount;
      grid.createCol(i, shift);
    }
  }

  /**
   * Развёрнутые подпроцессы в ряду: вставить столько пустых рядов, сколько
   * нужно их дочерней сетке (не меньше одного).
   */
  expandGridVertically(grid) {
    const [ numRows, maxCols ] = grid.getGridDimensions();

    for (let i = numRows - 1; i >= 0; i--) {
      const elementsInRow = [];
      for (let j = 0; j < maxCols; j++) {
        const candidate = grid.get(i, j);
        if (candidate && isExpandedContainer(candidate)) elementsInRow.push(candidate);
      }

      if (!elementsInRow.length) continue;

      let maxRowCount;
      for (const cur of elementsInRow) {
        const childGrid = this.grids.get(cur);
        const curRows = childGrid ? childGrid.getGridDimensions()[0] : 0;
        if (maxRowCount === undefined || curRows > maxRowCount) maxRowCount = curRows;
      }

      const shift = !maxRowCount ? 1 : maxRowCount;
      for (let index = 0; index < shift; index++) {
        grid.createRow(i);
      }
    }
  }

  /**
   * Отрисовка контейнера: фигуры/граничные события, затем связи.
   * Два прохода обязательны: связи читают bounds и позиции всех фигур.
   */
  generateDi(container, grid, shift) {
    const scope = this.scopes.get(container);
    const env = this.connectEnv();

    // Шаг 1: фигуры и граничные события — координаты и позиции в сетке.
    for (const { element, row, col } of grid.elementsByPosition()) {
      element.bounds = this.getBounds(element, row, col, shift);
      this.positions.set(element, { row, col });

      const attachers = scope.attachersOf.get(element.id) || [];
      attachers.forEach((attacher, index) => {
        attacher.bounds = this.getAttacherBounds(attacher, element, index, attachers.length);
        this.positions.set(attacher, { row, col });
        // Подпись граничного события ставим до маршрутизации: `ensureExitBottom`
        // опускает выход ветки ниже подписи, если она ниже дна клетки.
        if (attacher.name) attacher.labelPos = this.boundaryLabelPos(attacher, 'r');
      });
    }

    // Шаг 2: связи — когда у всех фигур уже есть bounds и позиции.
    for (const { element, row, col } of grid.elementsByPosition()) {
      for (const edge of this.outgoingEdges(element, scope)) {
        const target = scope.nodeById.get(edge.targetRef);
        if (!target || !target.bounds) continue;
        const waypoints = connectElements(element, target, grid, env);
        edge.waypoints = toPoints(waypoints);
      }

      const attachers = scope.attachersOf.get(element.id) || [];
      for (const attacher of attachers) {
        for (const edge of this.outgoingEdges(attacher, scope)) {
          const target = scope.nodeById.get(edge.targetRef);
          if (!target || !target.bounds) continue;
          const waypoints = connectElements(attacher, target, grid, env);
          ensureExitBottom(attacher, waypoints, [ row, col ], env);
          edge.waypoints = toPoints(waypoints);
        }
      }
    }

    // Подпись граничного события — после трасс: если коридор его ветки идёт
    // справа (вертикаль на `sourceMid.x + CELL_WIDTH / 2`), подпись уходит
    // влево от кружка, чтобы линия не шла сквозь текст.
    for (const { element } of grid.elementsByPosition()) {
      const attachers = scope.attachersOf.get(element.id) || [];
      for (const attacher of attachers) {
        if (attacher.labelPos) this.adjustBoundaryLabelSide(attacher, scope);
      }
    }
  }

  /**
   * Сторона подписи граничного события: справа по умолчанию; если трасса
   * ветки пересекает правую рамку подписи — пробуем левую.
   */
  adjustBoundaryLabelSide(node, scope) {
    const flows = this.outgoingEdges(node, scope);
    if (!flows.length) return;

    const right = this.boundaryLabelPos(node, 'r');
    if (!labelCrossedByFlows(right, flows)) return;

    const left = this.boundaryLabelPos(node, 'l');
    if (!labelCrossedByFlows(left, flows)) node.labelPos = left;
  }

  getBounds(element, row, col, shift) {
    const { width, height } = getDefaultSize(element);
    const { x, y } = shift;

    const left = (col * CELL_WIDTH) + (CELL_WIDTH - width) / 2 + x;
    const top = row * CELL_HEIGHT + (CELL_HEIGHT - height) / 2 + y;

    if (isExpandedContainer(element)) {
      const childGrid = this.grids.get(element);
      const [ rows, cols ] = childGrid ? childGrid.getGridDimensions() : [ 0, 0 ];
      return {
        width: cols * CELL_WIDTH + width,
        height: rows * CELL_HEIGHT + height,
        x: left,
        y: top,
      };
    }

    return { width, height, x: left, y: top };
  }

  getAttacherBounds(attacher, host, index, count) {
    const { width, height } = getDefaultSize(attacher);
    const hostBounds = host.bounds;

    // По центру нижней грани владельца, затем распределение по ней же.
    return {
      width,
      height,
      x: hostBounds.x + (index + 1) * (hostBounds.width / (count + 1)) - width / 2,
      y: Math.round(hostBounds.y + hostBounds.height - height / 2),
    };
  }

  connectEnv() {
    return {
      positionOf: node => this.positions.get(node),
      gridOf: node => this.grids.get(node) || null,
      nodeById: id => this.nodesById.get(id) || null,
    };
  }

  /**
   * Подписи фигур. bpmn-auto-layout их не ставит (DI-подпись пустая — рисует
   * рендерер), но наш `serializeBpmn` и конвейер DI работают с моделью:
   * шлюз — сверху, событие — под кружком, граничное — справа, задача и
   * подпроцесс — внутри фигуры (`labelPos` не нужен).
   */
  /**
   * Подпись граничного события: справа от кружка и ниже его центра.
   *
   * Центр кружка — это нижняя грань владельца, куда входит линия сообщения
   * (и выходит ветка); подпись по центру кружка ложилась на эту линию и на
   * границу владельца. Сдвиг `bpmnioBoundaryLabelOffsetY` опускает её ниже,
   * `bpmnioBoundaryLabelGap` уводит вправо от наконечника стрелки.
   */
  boundaryLabelPos(node, side = 'r') {
    const size = eventLabelSize(node.name);
    const gap = LAYOUT.bpmnioBoundaryLabelGap;
    const x = side === 'l'
      ? node.bounds.x - gap - size.width
      : node.bounds.x + node.bounds.width + gap;
    return {
      x,
      y: node.bounds.y + node.bounds.height / 2 + LAYOUT.bpmnioBoundaryLabelOffsetY,
      width: size.width,
      height: size.height,
    };
  }

  attachNodeLabels(process) {
    for (const node of collectAllNodes(process.flowNodes)) {
      if (!node.bounds) continue;

      if (!node.name) {
        node.labelPos = null;
        continue;
      }

      if (GATEWAY_TAGS.has(node.tag)) {
        const size = gatewayLabelSize(node.name);
        node.labelPos = {
          x: node.bounds.x + node.bounds.width / 2 - size.width / 2,
          y: node.bounds.y - LAYOUT.gatewayLabelAbove - size.height,
          width: size.width,
          height: size.height,
        };
      } else if (LABELED_EVENT_TAGS.has(node.tag)) {
        const size = eventLabelSize(node.name);
        node.labelPos = {
          x: node.bounds.x + node.bounds.width / 2 - size.width / 2,
          y: node.bounds.y + node.bounds.height + LAYOUT.eventLabelGap,
          width: size.width,
          height: size.height,
        };
      } else if (node.tag === 'boundaryEvent') {
        // Подпись уже поставлена при отрисовке (`boundaryLabelPos`) и при
        // необходимости уведена влево от коридора ветки — не перетираем.
      } else {
        node.labelPos = null;
      }
    }
  }

  /** Подписи потоков: у середины собственной трассы, сбоку от линии. */
  attachFlowLabels() {
    for (const scope of this.scopes.values()) {
      for (const flow of scope.flows) {
        if (!flow.name || !flow.waypoints || flow.waypoints.length < 2) {
          flow.labelPos = null;
          continue;
        }
        flow.labelPos = placeFlowLabel(flow.name, flow.waypoints);
      }
    }
  }

  /**
   * Пул, дорожки и сдвиг контента: контент начинается на `contentPadding`
   * (слева — ещё полоса повёрнутого имени роли `laneLabelWidth`), рамка пула —
   * как в алгоритме ЯРБП (`updatePool`): `x = -poolElemShift`, ширина с той же
   * полосой.
   */
  finalizeProcess(process) {
    const allNodes = collectAllNodes(process.flowNodes);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const growRect = (rect) => {
      if (!rect || rect.width === undefined || rect.height === undefined) return;
      minX = Math.min(minX, rect.x);
      minY = Math.min(minY, rect.y);
      maxX = Math.max(maxX, rect.x + rect.width);
      maxY = Math.max(maxY, rect.y + rect.height);
    };

    for (const node of allNodes) {
      growRect(node.bounds);
      growRect(node.labelPos);
    }
    for (const scope of this.scopes.values()) {
      for (const flow of scope.flows) {
        growRect(flow.labelPos);
        for (const point of flow.waypoints || []) {
          minX = Math.min(minX, point[0]);
          maxX = Math.max(maxX, point[0]);
          minY = Math.min(minY, point[1]);
          maxY = Math.max(maxY, point[1]);
        }
      }
    }
    if (!Number.isFinite(minX)) {
      minX = 0; minY = 0; maxX = 0; maxY = 0;
    }

    const padding = LAYOUT.contentPadding;
    const laneLabelW = process.lanes.length ? LAYOUT.laneLabelWidth : 0;
    const shiftX = -minX + padding + laneLabelW;
    const shiftY = -minY + padding;

    this.shiftProcessGeometry(process, shiftX, shiftY);

    const gridW = (maxX - minX) + 2 * padding + laneLabelW;
    const gridH = (maxY - minY) + 2 * padding;

    // Имя пула: bpmn.io переносит его по высоте пула — как в `updatePool`.
    const participant = this.model.collaboration
      ? this.model.collaboration.participants.find(p => p.processRef === process.id)
      : null;
    const poolName = (participant && participant.name) || process.name || process.id;
    const poolLines = splitPoolName(poolName, gridH);
    const poolH = poolNameHeight(poolLines, gridH);
    if (participant && poolLines.length > 1) {
      participant.name = poolLines.join('\n');
    }

    process.bounds = {
      x: -LAYOUT.poolElemShift,
      y: 0,
      width: gridW + LAYOUT.poolElemShift,
      height: poolH,
    };

    this.layoutLanes(process, allNodes, gridW, poolH);
  }

  shiftProcessGeometry(process, dx, dy) {
    if (!dx && !dy) return;

    for (const node of collectAllNodes(process.flowNodes)) {
      if (node.bounds) {
        node.bounds.x += dx;
        node.bounds.y += dy;
      }
      if (node.labelPos) {
        node.labelPos.x += dx;
        node.labelPos.y += dy;
      }
    }

    for (const scope of this.scopes.values()) {
      for (const flow of scope.flows) {
        if (flow.waypoints) {
          flow.waypoints = flow.waypoints.map(([ x, y ]) => [ x + dx, y + dy ]);
        }
        if (flow.labelPos) {
          flow.labelPos.x += dx;
          flow.labelPos.y += dy;
        }
      }
    }
  }

  /**
   * Дорожки (`.роль`). В bpmn-auto-layout дорожек нет, поэтому полосы
   * выводятся из итоговых координат: у каждой дорожки — габарит её узлов с
   * подписями, разделитель — середина зазора между соседними полосами (тот же
   * приём, что `updatePool` алгоритма ЯРБП). Вертикальный порядок дорожек —
   * по положению узлов, а не по порядку объявления ролей: в чужой сетке узлы
   * дорожек могут оказаться в любых рядах.
   */
  layoutLanes(process, allNodes, gridW, poolH) {
    if (!process.lanes.length) return;

    const spans = process.lanes.map(lane => {
      let top = null;
      let bottom = null;

      for (const node of allNodes) {
        if (node.laneId !== lane.id || !node.bounds) continue;
        const t = node.labelPos
          ? Math.min(node.bounds.y, node.labelPos.y)
          : node.bounds.y;
        const b = node.labelPos
          ? Math.max(node.bounds.y + node.bounds.height, node.labelPos.y + node.labelPos.height)
          : node.bounds.y + node.bounds.height;
        top = top === null ? t : Math.min(top, t);
        bottom = bottom === null ? b : Math.max(bottom, b);
      }

      return { lane, top, bottom };
    });

    const marked = spans
      .filter(span => span.top !== null)
      .sort((a, b) => a.top - b.top);

    if (!marked.length) {
      const each = poolH / process.lanes.length;
      process.lanes.forEach((lane, index) => {
        lane.bounds = { x: 0, y: each * index, width: gridW, height: each };
      });
      return;
    }

    const cuts = [ 0 ];
    for (let i = 1; i < marked.length; i++) {
      let cut = (marked[i - 1].bottom + marked[i].top) / 2;
      if (cut < cuts[i - 1]) cut = cuts[i - 1];
      cut = Math.min(Math.max(cut, 0), poolH);
      cuts.push(cut);
    }
    cuts.push(poolH);

    for (let i = 0; i < marked.length; i++) {
      const top = cuts[i];
      const bottom = Math.max(cuts[i + 1], top);
      marked[i].lane.bounds = { x: 0, y: top, width: gridW, height: bottom - top };
    }

    // Дорожки без узлов: делят свободное место между соседними размеченными
    // полосами (по порядку объявления ролей).
    let index = 0;
    while (index < process.lanes.length) {
      if (process.lanes[index].bounds) {
        index++;
        continue;
      }
      const start = index;
      while (index < process.lanes.length && !process.lanes[index].bounds) index++;
      const count = index - start;

      const top = start > 0
        ? process.lanes[start - 1].bounds.y + process.lanes[start - 1].bounds.height
        : 0;
      const nextTop = index < process.lanes.length
        ? process.lanes[index].bounds.y
        : poolH;
      const bottom = Math.max(top, nextTop);

      for (let k = 0; k < count; k++) {
        const bandTop = top + ((bottom - top) * k) / count;
        const bandBottom = top + ((bottom - top) * (k + 1)) / count;
        process.lanes[start + k].bounds = {
          x: 0,
          y: bandTop,
          width: gridW,
          height: bandBottom - bandTop,
        };
      }
    }
  }
}

/**
 * Пересекает ли трасса (ортогональные отрезки) рамку подписи.
 * Касание рамки не считается пересечением текста.
 */
function labelCrossedByFlows(box, flows) {
  for (const flow of flows) {
    const points = flow.waypoints || [];
    for (let i = 0; i + 1 < points.length; i++) {
      const [ x1, y1 ] = points[i];
      const [ x2, y2 ] = points[i + 1];

      if (Math.abs(x1 - x2) < 0.01) {
        const yLo = Math.max(Math.min(y1, y2), box.y);
        const yHi = Math.min(Math.max(y1, y2), box.y + box.height);
        if (x1 > box.x && x1 < box.x + box.width && yHi > yLo) return true;
      } else if (Math.abs(y1 - y2) < 0.01) {
        const xLo = Math.max(Math.min(x1, x2), box.x);
        const xHi = Math.min(Math.max(x1, x2), box.x + box.width);
        if (y1 > box.y && y1 < box.y + box.height && xHi > xLo) return true;
      }
    }
  }
  return false;
}

/**
 * Подпись потока: плашка у середины трассы, сбоку от линии (над горизонталью,
 * справа от вертикали). bpmn-auto-layout подписи не ставит, а `serializeBpmn`
 * пишет их координаты из модели.
 */
function placeFlowLabel(name, waypoints) {
  const size = edgeLabelSize(name);
  const gap = LAYOUT.edgeLabelGap;

  let total = 0;
  for (let i = 0; i + 1 < waypoints.length; i++) {
    total += Math.hypot(
      waypoints[i + 1][0] - waypoints[i][0],
      waypoints[i + 1][1] - waypoints[i][1]);
  }

  let remaining = total / 2;
  let x = waypoints[0][0];
  let y = waypoints[0][1];
  let horizontal = true;

  for (let i = 0; i + 1 < waypoints.length; i++) {
    const [ x1, y1 ] = waypoints[i];
    const [ x2, y2 ] = waypoints[i + 1];
    const length = Math.hypot(x2 - x1, y2 - y1);

    if (remaining <= length || i === waypoints.length - 2) {
      const t = length > 0 ? Math.min(1, remaining / length) : 0;
      x = x1 + (x2 - x1) * t;
      y = y1 + (y2 - y1) * t;
      horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
      break;
    }
    remaining -= length;
  }

  if (horizontal) {
    return {
      x: x - size.width / 2,
      y: y - gap - size.height,
      width: size.width,
      height: size.height,
    };
  }

  return {
    x: x + gap,
    y: y - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

function toPoints(waypoints) {
  const points = waypoints.map(point => [ point.x, point.y ]);
  return simplifyWaypoints(points);
}
