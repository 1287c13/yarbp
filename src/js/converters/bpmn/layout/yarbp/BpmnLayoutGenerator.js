// Порт BpmnLayoutGenerator с Python.

import { LAYOUT } from '../layoutConfig.js';
import { sizeFor, isTaskTag, isSubProcessTag, LABEL_CHAR_WIDTH } from '../../../shared/bpmnModel/definitions.js';
import {
  findAssocOwner, annotationSize,
  edgeLabelSize, gatewayLabelSize, eventLabelSize, simplifyWaypoints,
  taskLabelHeight, poolNameHeight, splitPoolName, LABELED_EVENT_TAGS,
} from '../layoutUtils.js';

/**
 * Допуск «касание не считается пересечением» для подписи события и вертикали
 * потока (px).
 *
 * Текст подписи стоит внутри рамки, а рамка не рисуется: вертикаль, идущая
 * вплотную к краю рамки, текст не перечёркивает. Тот же допуск у `overlaps`
 * (0.5) слишком мал — линия толщиной 1 px, прошедшая в 2 px от кружка, давала
 * пересечение 1 px, и подпись уезжала на полширины от своего события
 * (`bpmn_layout_hard`, EndEvent_1: вертикаль Flow_16 в 2 px от кружка, подпись
 * сдвинута на +19 px).
 */
const LABEL_STROKE_TOUCH = 1.5;


/**
 * Пересечение прямоугольников с ненулевой площадью (касание — не пересечение).
 */
function overlaps(first, second) {
  const dx = Math.min(first.x + first.width, second.x + second.width) -
    Math.max(first.x, second.x);
  const dy = Math.min(first.y + first.height, second.y + second.height) -
    Math.max(first.y, second.y);
  return dx > 0.5 && dy > 0.5;
}


/**
 * Страховка от наклонных стрелок: прямой отрезок между двумя точками, у которых
 * различаются и x, и y, разворачивается в ортогональный обход через середину.
 * Такой отрезок получается у обратного потока (цель левее источника) и при
 * ручной геометрии через `.х`/`.у` — наклонная стрелка в схеме читается как
 * «сломанная» раскладка.
 */
function orthogonalize(waypoints) {
  if (!waypoints || waypoints.length !== 2) return waypoints;
  const [[x1, y1], [x2, y2]] = waypoints;
  if (Math.abs(x1 - x2) < 0.01 || Math.abs(y1 - y2) < 0.01) return waypoints;
  const mid = (y1 + y2) / 2;
  return [[x1, y1], [x1, mid], [x2, mid], [x2, y2]];
}


/**
 * Растёт ли фигура от своей подписи.
 *
 * Подпись рисуется ВНУТРИ рамки только у задачи и у свёрнутого подпроцесса:
 * свёрнутый подпроцесс bpmn.io рисует фигурой задачи 100×80 и текст кладёт в
 * рамку. У развёрнутого подпроцесса подпись своя, у шлюза и события — снаружи
 * фигуры, поэтому их размер от текста не зависит.
 */
function labelGrowsFigure(elem) {
  if (isTaskTag(elem.tag)) return true;
  return isSubProcessTag(elem.tag) && elem.node && elem.node.isExpanded === false;
}


export class BpmnLayoutGenerator {
  constructor(model, options = {}) {
    this.model = model;

    // Контракт модуля раскладки (см. `layout/index.js`): `options.processes` —
    // подмножество процессов документа, если в нём смешаны алгоритмы. Без
    // опции раскладываются все процессы модели — прежнее поведение.
    this.processes = (options && options.processes) || model.processes;

    this.alignEndEvents = (options && options.alignEndEvents) !== false;

    this.branchCounter = 1;
    this.numOfBrunches = 0;

    this.nodesById       = new Map();
    this.laneIndexById   = new Map();
    this.repr            = new Map();
    this.subprocesses    = [];
    this.elemParams      = new Map();
    this.edgesParams     = new Map();
    this.grid            = { cols: [], rows: [] };
    this.entryNodesIds   = [];
    this.nodesToVisitIds = [];
    this.lanesCache      = new Map();
    this.boundaryOwners  = new Set();
    this.artifactsAboveTask = new Map();
    this.artifactsBelowTask = new Map();
    this.artifactsSideTask  = new Map();
    // Полосы глубины, добавленные веткам, чью фигуру перечёркивала вертикаль
    // трассы (см. `reserveCrossedBands`): ключ `<контейнер>:<номер ветки>`.
    this.branchSlotShift = new Map();

    // D87: вынесенные коридоры message flow. Если вертикаль связи в обычном
    // канале режет sequenceFlow/фигуру/подпись, связь уводится в полосу у края
    // пула: `messageEdge` — flowId → { processId, axis, side, width }.
    this.messageEdge = new Map();
    this.edgeCorridorProcesses = new Set();
  }

  generate() {
    this.collectMessageCorridors();
    for (const process of this.processes) {
      this.generateForProcess(process);
    }
  }

  /**
   * Коридоры сообщений: от какой задачи и в какую сторону пойдёт линия.
   *
   * `связь = --> <узел>` объявлена на задаче. Если целевой процесс объявлен
   * **ниже**, линия идёт вниз по колонке этой задачи, если выше — вверх.
   * Колонка задачи своя на этапе раскладки, поэтому коридор свободен по
   * построению; постпроцессинг обязан считать его препятствием — для этого
   * коридор попадает в виртуальные точки (`getVirtualWaypoints`) и в интервалы
   * сжатия (`compactDeadColumns`).
   */
  collectMessageCorridors() {
    this.messageCorridors = new Map();
    this.messageTargetCorridors = new Map();
    this.messageProcessOf = new Map();
    this.messageProcessIndex = new Map();
    const collab = this.model.collaboration;
    if (!collab || !collab.messageFlows.length) return;

    const processOf = new Map();
    const indexOf = new Map();
    const walk = (nodes, processId) => {
      for (const node of nodes) {
        processOf.set(node.id, processId);
        if (node.children && node.children.length) walk(node.children, processId);
      }
    };
    this.model.processes.forEach((proc, index) => {
      indexOf.set(proc.id, index);
      walk(proc.flowNodes, proc.id);
    });
    this.messageProcessOf = processOf;
    this.messageProcessIndex = indexOf;

    // Пул-чёрный-ящик (участник без процесса) — тоже конец связи (D82):
    // линия к нему идёт от источника вниз, в полосу-коридор источника.
    const blackBox = (id) => collab.participants.some(
      p => p.id === id && !p.processRef);

    for (const flow of collab.messageFlows) {
      const from = processOf.get(flow.sourceRef);
      const to = processOf.get(flow.targetRef);
      let dir = null;
      if (from && to) {
        if (from === to) continue;
        dir = (indexOf.get(to) || 0) > (indexOf.get(from) || 0) ? 'down' : 'up';
      } else if (from && !to && blackBox(flow.targetRef)) {
        dir = 'down';
      } else if (!from && to && blackBox(flow.sourceRef)) {
        dir = 'up';
      }
      if (!dir) continue;
      this.messageCorridors.set(flow.sourceRef, { dir, targetRef: flow.targetRef, flowId: flow.id });
      if (to) {
        if (!this.messageTargetCorridors.has(flow.targetRef)) {
          this.messageTargetCorridors.set(flow.targetRef, []);
        }
        this.messageTargetCorridors.get(flow.targetRef).push({
          dir, sourceRef: flow.sourceRef, flowId: flow.id,
        });
      }
    }
  }

  /** Коридор сообщения от узла: вертикальная линия по центру его колонки. */
  messageCorridorOf(nodeId) {
    if (!this.messageCorridors) return null;
    const item = this.messageCorridors.get(nodeId);
    if (!item) return null;

    const p = this.elemParams.get(nodeId);
    if (!p || p.x === undefined || p.y === undefined) return null;

    const realH = p.realH || p.h || 0;
    // D82: ось коридора — середина пустого канала за колонкой источника
    // (`resolveMessageCorridorAxes`), а не центр фигуры: вертикаль идёт по
    // свободной полосе сетки, а не сквозь соседей по столбцу.
    const x = p.messageCorridorX !== undefined
      ? p.messageCorridorX
      : p.x + (p.w || 0) / 2;
    return {
      nodeId,
      dir: item.dir,
      x,
      side: p.messageCorridorSide || null,
      width: p.messageCorridorWidth || LAYOUT.messageCorridorWidth,
      from: item.dir === 'down' ? p.y + realH : p.y,
      sourceTop: p.y,
      sourceBottom: p.y + realH,
    };
  }

  /** Коридоры сообщений текущего процесса (`owner` — контейнер, иначе все). */
  messageCorridorsFor(owner) {
    const result = [];
    if (!this.messageCorridors) return result;
    for (const nodeId of this.messageCorridors.keys()) {
      const p = this.elemParams.get(nodeId);
      // Источник другого процесса: в этой раскладке его параметров нет.
      if (!p) continue;
      if (owner && (p.p || null) !== owner) continue;
      const corridor = this.messageCorridorOf(nodeId);
      if (corridor) result.push(corridor);
    }
    return result;
  }

  /**
   * Раскладка процесса — с повтором, пока вертикали не встанут в свободные полосы.
   *
   * Гарантия «вверх/вниз/влево/вправо свободно» держится не трассой, а подсеткой:
   * номер ветки задаёт ряд, номер глубины — колонку. Вертикаль трассы стоит
   * ВНУТРИ колонки (на оси источника или цели, см. `twoSegmentRoute`), поэтому
   * колонка на всём протяжении вертикали обязана быть свободной от фигур. Если
   * её делит соседняя ветка (её фигура попадает в промежуточный ряд), эта ветка
   * получает следующую полосу глубины (`reserveCrossedBands`) и раскладка
   * повторяется: линия уже не может перечеркнуть рамку, потому что рамки в её
   * полосе нет. Сама трасса не переигрывается — обходных звеньев не появляется.
   */
  generateForProcess(process) {
    this.branchSlotShift = new Map();
    this.targetSlotShift = new Map();

    // Основные проходы идут БЕЗ вертикального сжатия (`pullRowsUp`): оно меняет
    // геометрию трасс, а `reserveCrossedBands` считает по ним полосы глубины
    // веток. На `bpmn_lanes_gateway` сжатая геометрия дала лишнюю полосу ветке
    // конца, и в следующем проходе задача «Зарезервировать» и `EndEvent_1`
    // вставали в один столбец и накладывались. Полосы считаются по базовой
    // сетке, а сжатие применяется последним проходом — когда полосы уже не
    // пересчитываются.
    this.compactRows = false;
    for (let pass = 0; pass < 3; pass++) {
      this.layoutProcess(process);
      if (!this.reserveCrossedBands()) break;
    }

    this.compactRows = true;
    this.layoutProcess(process);

    // D87: вертикаль message flow, которая в обычном канале режет sequenceFlow
    // или фигуру, переводится в полосу у края пула — и раскладка повторяется,
    // чтобы ось коридора и подпись события-цели считались уже по новой схеме.
    if (this.reserveEdgeCorridors(process)) {
      this.compactRows = false;
      for (let pass = 0; pass < 3; pass++) {
        this.layoutProcess(process);
        if (!this.reserveCrossedBands()) break;
      }
      this.compactRows = true;
      this.layoutProcess(process);
    }
  }

  layoutProcess(process) {
    this.branchCounter = 1;
    this.subprocesses = [];
    this.nodesById = new Map();
    this.laneIndexById = new Map();
    this.elemParams = new Map();
    this.edgesParams = new Map();
    this.grid = { cols: [], rows: [], corridorCols: [] };
    this.entryNodesIds = [];
    this.nodesToVisitIds = [];
    this.lanesCache = new Map();
    this.boundaryOwners = new Set();
    this.artifactsAboveTask = new Map();
    this.artifactsBelowTask = new Map();
    this.artifactsSideTask  = new Map();

    this.collectNodes(process.flowNodes, process);
    this.collectLaneIndexes(process);
    this.repr = this.buildRepr(process.flowNodes, process.sequenceFlows);
    this.collectSubprocesses(process.flowNodes, process);
    this.collectArtifactReserves(process);

    this.addStructureAttrs(this.repr);
    for (const sp of this.subprocesses) this.addStructureAttrs(sp.repr);

    this.calcGridStructure(this.repr);
    for (const sp of this.subprocesses) {
      this.calcGridStructure(sp.repr, sp.id);
    }

    // Дорожки узлов расставлены — можно понять, уходит ли ветка граничного
    // события в дорожку выше. Резерв нужен ДО `calcGridSizes`: он входит в
    // полосу артефактов над задачей (см. `reserveBoundaryBands`).
    this.reserveBoundaryBands(this.repr);

    this.calcGridSizes(process);

    this.calcElemsCoords(this.repr, this.grid);
    // Подписи фигур ставятся ДО раздвижки дорожек: рамка подписи — часть контента,
    // а дорожки раздвигаются по контенту. После сдвига рядов подписи переставляются.
    this.attachNodeLabels(this.repr);
    // Граничное событие висит на нижней границе своей задачи, то есть съедает
    // половину зазора до соседней дорожки. Значит, его координаты нужны ДО
    // раздвижки дорожек и пересчитываются в каждом проходе: без этого замер
    // дорожки выходил «сверху 18, снизу 9», а кружок торчал в дорожку соседа
    // (`bpmn_travel_booking`).
    this.attachBoundaryParams(this.repr);
    // Дорожки раздвигаются после первой посадки: их зазор считается по факту, а
    // не по сумме рядов сетки. Проход повторяется, потому что сдвиг дорожки сам
    // меняет замер — одного пересчёта не хватает.
    for (let pass = 0; pass < 4; pass++) {
      if (!this.padLaneRows(process)) break;
      this.calcElemsCoords(this.repr, this.grid);
      this.attachBoundaryParams(this.repr);
      this.attachNodeLabels(this.repr);
    }
    for (const sp of this.subprocesses) {
      this.calcElemsCoords(sp.repr, sp.grid, sp.id);
      const parent = this.elemParams.get(sp.id);
      sp.originX = parent ? parent.x : 0;
      sp.originY = parent ? parent.y : 0;
    }

    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);

    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) this.calcEdges(sp.repr);

    this.optimizeLayout();

    // X фигуры задаёт её клетка (`calcElemsCoords` → центр клетки). Пасс ниже
    // сводит подколонки ветвей одной логической колонки к общему левому краю
    // содержимого клетки — фигуры вместе с её подписью (D20).
    this.realignByLogicalColumns(this.repr);
    for (const sp of this.subprocesses) this.realignByLogicalColumns(sp.repr);

    // Первый resolveColumnOverlaps восстановлен: без него в 7.txt ветка
    // граничного события уходила влево после джойнта (Flow_10).
    this.resolveColumnOverlaps(this.repr);
    for (const sp of this.subprocesses) this.resolveColumnOverlaps(sp.repr);

    // Подпись потока должна влезать в промежуток между фигурами: ширина канала
    // уже резервирует плашку (`buildAxes`), а пасс остаётся страховкой для
    // нестандартных пролётов и пересчитывает столбцы после `optimizeLayout`.
    this.spreadForFlowLabels(this.repr, null);
    for (const sp of this.subprocesses) this.spreadForFlowLabels(sp.repr, sp.id);

    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);

    this.attachNodeLabels(this.repr);
    for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);

    // D63: spreadForEventLabels снят — подпись события входит в footprint/ширину
    // колонки, отдельный сдвиг столбца не нужен.

    // D21/D63: первый compactDeadColumns убран; финальный ниже остаётся.
    // D63: compactDeadRows снят — Y-сжатие делает pullRowsUp/interval packing.

    // D24 (сведение ветвей) больше не нужен отдельным пассом: клетка теперь —
    // логическая колонка (см. `calcElementGridParams`), и ветки стоят в одном
    // столбце с самого начала. Позднее выравнивание только мешало: оно тянуло
    // ветку назад к общей колонке, съедая промежуток, который
    // `spreadForFlowLabels` держит под подпись потока.

    // D63: alignVisualColumns удалён; resolveColumnOverlaps снят — колонки
    // держат optimizeLayout/compactDeadColumns, фигуры — свои c.

    // D25: подтягивание узлов влево к своим предшественникам (см. `pullNodesLeft`).
    // Колонки общие на все дорожки, поэтому широкая фигура одной дорожки уводит
    // следующую колонку и там, где в другой дорожке пусто.
    this.pullNodesLeft(null, this.repr);
    for (const sp of this.subprocesses) this.pullNodesLeft(sp.id, sp.repr);

    // D31: подпись события — по центру под кружком, даже если рядом прошла
    // вертикаль возвратного потока (см. `spreadEventLabelsFromStrokes`). Пасс
    // идёт после `pullNodesLeft`: подтягивание тянет концы влево по графу и
    // вернуло бы столбец на место, ничего не зная о коридоре трассы. Трассы
    // пересчитываются ДО проверки: коридор возврата выбирается по фактическим
    // координатам, и на устаревшей трассе проверка «свободно» ничего не значит.
    for (let pass = 0; pass < 3; pass++) {
      this.calcEdges(this.repr);
      if (!this.spreadEventLabelsFromStrokes(this.repr, null)) break;
      this.attachNodeLabels(this.repr);
    }
    for (const sp of this.subprocesses) {
      for (let pass = 0; pass < 3; pass++) {
        this.calcEdges(sp.repr);
        if (!this.spreadEventLabelsFromStrokes(sp.repr, sp.id)) break;
        this.attachNodeLabels(sp.repr);
      }
    }

    // D26: события конца снова на одной правой границе процесса (подтягивание
    // расставляет их лесенкой — каждый сразу за своей веткой).
    if (this.alignEndEvents) {
      this.alignEndEventRight(null, this.repr);
      for (const sp of this.subprocesses) this.alignEndEventRight(sp.id, sp.repr);
    }

    // D63: коридор сообщения — часть сетки (`channel`), отдельный пасс не нужен.

    // Подписи потоков пересчитываются ДО финального сжатия: после сведения
    // ветвей старые `labelBox` стоят в уже пустой полосе и не дают её убрать
    // (`bpmn_fanout`: оставалась полоса 49 px до закрывающего шлюза).
    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) this.calcEdges(sp.repr);

    // Полосы считаются по **свежим** подписям, как и плашки потоков выше.
    // Пассы, двигающие фигуры после последнего `attachNodeLabels`, оставляют
    // `labelPos` на старом месте. Оторванная подпись попадает в пустую полосу и
    // делит её на две: сдвиг правой части считается по каждой половине отдельно
    // и недожимает до `columnGap` (`bpmn_packed_lane_rows`: 59 px вместо 24,
    // проверка №11 — «мёртвая полоса»).
    this.attachNodeLabels(this.repr);
    for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);

    this.compactDeadColumns();

    // D30: зазор между дорожками держит `padLaneRows`; зазоры после подъёма
    // рядов закрывает `compactLaneGaps` внутри `pullRowsUp`.

    // D32: то же сжатие, но по вертикали и с пределом «то, что стоит выше в
    // СВОЁМ X-окне» — фигура, линия дорожки, верх пула (см. `pullRowsUp`).
    // `compactDeadRows` эту полосу не видит: справа от подпроцесса пусто, но по
    // всей ширине полоса занята его рамкой.
    if (this.compactRows) this.pullRowsUp(process);

    // D63: финальный alignVisualColumns снят — колонки держит общий компактор.

    // Подпись граничного события — часть ширины блока задачи. Поздние проходы
    // могли притянуть соседнюю колонку к фигуре; отодвигаем правую часть ровно
    // на ширину подписи, чтобы текст не лёг на шлюз/вертикаль.
    this.clearBoundaryLabelColumns(this.repr);
    for (const sp of this.subprocesses) this.clearBoundaryLabelColumns(sp.repr);

    // Ветка граничного события входит в левую грань цели горизонталью, и эта
    // горизонталь не должна вырождаться в наконечник: «штырёк» не короче
    // `columnGap` (см. `clearBoundaryPinIndent`). Сдвиг колонки делается здесь,
    // до `attachBoundaryParams`/`calcEdges`, чтобы трассы и подписи считались
    // уже по новой геометрии.
    this.clearBoundaryPinIndent(this.repr);
    for (const sp of this.subprocesses) this.clearBoundaryPinIndent(sp.repr);

    // D41: ветки дорожки, разведённые по X, делят полосу, а не строят лестницу
    // (см. `packLaneRows`). Пасс идёт ДО расчёта трасс и до пересчёта граничных
    // событий: всё, что зависит от `y`, считается ниже по новой геометрии, а
    // трассы строит прежний `calcEdges` — обходных звеньев пасс не добавляет.
    if (this.compactRows && this.packLaneRows(process)) {
      this.attachNodeLabels(this.repr);
      for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
    }

    // D65: финальная подтяжка логических рядов сверху-вниз. Идёт после
    // `clearBoundary*` и `packLaneRows`, поэтому меряет фактическую геометрию;
    // до финальных `attachBoundaryParams`/`syncSubprocessContents`/`calcEdges`,
    // поэтому рамки, кружки и трассы пересчитываются по новой геометрии.
    if (this.compactRows) {
      for (let round = 0; round < 2; round++) {
        const movedX = this.pullColumnsLeft();
        const movedDead = this.pullDeadEndNodes();
        const movedY = this.pullRowsTopDown(process);
        const movedJoints = this.pullGatewayFlowTargetsX();
        if (!movedX && !movedJoints && !movedY && !movedDead) break;
      }
      // Финальное выравнивание зазоров дорожек: `pullRowsUp` вызывает его
      // только при ведущем сдвиге, поэтому 6.txt держал 54 px вместо 36.
      // Сначала сжимаем ряды внутри подпроцессов (дети и рамка ещё в одной
      // системе координат), затем двигаем дорожки — `syncSubprocessContents`
      // перенесёт детей вместе с рамкой.
      for (const sp of this.subprocesses) this.compactSubprocessRows(sp);
      for (const sp of this.subprocesses) this.compactSubprocessColumns(sp);
      this.compactLaneGaps(process);
    }

    // Конец процесса — к правому краю контента: `pullColumnsLeft` и прочие
    // пассы сжатия могут сдвинуть правый столбец отдельно от конца, поэтому
    // выравнивание повторяется ПОСЛЕ сжатия (до финальных трасс и подписей).
    if (this.alignEndEvents) {
      this.alignEndEventRight(null, this.repr);
      for (const sp of this.subprocesses) this.alignEndEventRight(sp.id, sp.repr);
    }

    // После сжатия подписи и boundary-события снова привязаны к фигурам:
    // compactDeadColumns/compactDeadRows двигают только фигуры, а labelPos —
    // отдельное поле, которое иначе осталось бы на старом месте.
    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
    this.attachNodeLabels(this.repr);
    for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);

    // Рамка подпроцесса подгоняется ДО расчёта трасс. Пока `syncSubprocessContents`
    // стоял после `calcEdges`, поток, выходящий из рамки, начинался на её старом
    // правом краю: `fitSubprocessFrame` растягивал рамку, а точка истока оставалась
    // на 32.5 px левее грани (`bpmn_layout_hard`, Flow_16).
    this.syncSubprocessContents();

    // `fitSubprocessFrame` мог растянуть рамку — кружок граничного события
    // висит на её грани и считается от её размеров. Без пересчёта он остаётся
    // на старом месте: в «Закупке по заявке» рамка транзакции выросла на 63 px,
    // и поток «Заказ отменён» начинался в пустом месте левее своего кружка.
    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);

    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) this.calcEdges(sp.repr);

    // Рамка, выросшая по контенту, могла встать вплотную к оси следующей
    // колонки: поток из её правой грани получает штырёк в единицы пикселей и
    // идёт вертикалью вдоль рамки (`clearFrameColumns`). Условие ставится по
    // готовой трассе, поэтому пасс идёт после `calcEdges`, а сдвинутые рамки
    // увозят своё содержимое повторным `syncSubprocessContents`. Сдвиг правой
    // части может изменить зазор у ДРУГОЙ рамки, поэтому пара повторяется до
    // устойчивости — потолок тот же, что у цикла «подпись ↔ трасса».
    for (let pass = 0; pass < 3; pass++) {
      if (!this.clearFrameColumns()) break;
      this.syncSubprocessContents();
      // `fitSubprocessFrame` растянул рамку — кружок граничного события висит
      // на её грани и считается от её размеров. Без пересчёта он остаётся на
      // старом месте: в «Закупке по заявке» рамка транзакции выросла на 63 px,
      // и поток «Заказ отменён» начинался в пустом месте левее своего кружка.
      this.attachBoundaryParams(this.repr);
      for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
      this.calcEdges(this.repr);
      for (const sp of this.subprocesses) this.calcEdges(sp.repr);
    }

    // Сходимость «подпись ↔ трасса»: подпись события уходит с вертикальных
    // отрезков уже разложенных потоков, а трассы обходят рамки подписей. Одного
    // прохода не хватает — сдвинутая подпись может попасть на коридор, который
    // выберет следующий `calcEdges`, поэтому пара повторяется до устойчивости.
    // Потолок — 4 прохода, а не 2: на плотной сетке (`columnGap`) вертикаль,
    // сдвинувшая подпись, следующим `calcEdges` исчезала, и подпись оставалась
    // стоять на полширины в стороне от кружка (`bpmn_layout_hard`,
    // EndEvent_1: +19 px). Выход по устойчивости — чтобы лишние проходы не
    // пересчитывали трассы там, где всё уже сошлось.
    for (let pass = 0; pass < 4; pass++) {
      const before = this.labelsSignature();
      this.attachNodeLabels(this.repr);
      for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
      this.calcEdges(this.repr);
      for (const sp of this.subprocesses) this.calcEdges(sp.repr);
      // Подпись, которую вертикаль вытеснила из-под кружка (`placeEventLabel`
      // сдвигает текст вправо от штриха), возвращается на ось вместе со
      // столбцом: без этого «Готово» в `bpmn_layout_hard` стояло на 19 px вбок.
      // Двигается столбец, а не текст — проверка №13 требует центрирования.
      if (this.spreadEventLabelsFromStrokes(this.repr, null)) continue;
      let sub = false;
      for (const sp of this.subprocesses) {
        if (this.spreadEventLabelsFromStrokes(sp.repr, sp.id)) sub = true;
      }
      if (sub) continue;
      if (this.labelsSignature() === before) break;
    }

    // D63: рамка подпроцесса — derived-контейнер, подпись граничного события —
    // правый вынос footprint'а владельца. Отдельные пассы для этих двух правил
    // удалены: сосед не может сесть на рамку/подпись по построению.

    // Цикл выше заканчивается ПОСЛЕ `calcEdges`: последняя трасса могла пройти
    // мимо подписи граничного события, которую выбрали по предыдущей
    // геометрии (подпись на трассу не влияет — только наоборот). Отдельный
    // проход ставит подписи граничных событий по финальным вертикалям.
    this.attachBoundaryLabels(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryLabels(sp.repr);

    // D82: коридор сообщения — пустая полоса-канал за колонкой узла.
    // Оси считаем по итоговой геометрии (после сжатия); если канал зажат
    // соседями, раздвигаем правую/левую часть до ширины коридора.
    this.resolveMessageCorridorAxes(process);

    this.updatePool(process);

    // D87: оси вынесенных коридоров — от борта пула (после нормализации).
    this.applyEdgeCorridorAxes(process);

    // Оси сдвинулись вместе с нормализацией пула — публикуем в сетку.
    this.publishMessageCorridorCols();

    this.applyToModel(process);
    for (const sp of this.subprocesses) this.applyToSubprocess(sp);
  }


  /**
   * D82: ось коридора message flow — середина пустого канала сетки.
   *
   * Коридор — не центр фигуры (там стоят соседи по столбцу в других рядах),
   * а вертикальная полоса шириной `messageCorridorWidth` сбоку от колонки
   * узла-конца связи: справа, если там чистый канал, иначе слева. «Чисто» —
   * на всём отрезке вертикали от грани узла до края пула полосу не пересекает
   * ни одна фигура, подпись или артефакт.
   *
   * Для источника полоса пишется в `messageCorridorX` (канал сбоку колонки).
   * Для приёмника ось — АНКЕР ЕГО ГРАНИ (D82-fix): центр грани, а при
   * нескольких связях в одну грань — точки, разведённые по ней с шагом
   * `messageAnchorGap`. Тогда после выравнивания пула-приёмника
   * (`alignMessageFlowTargets`) вертикаль входит в грань по нормали, без
   * «полки» у цели. Каналом сбоку приёмник считается только как запасной
   * вариант — если анкер грани перечёркнут фигурой и раздвинуть не вышло.
   * Ось каждой связи приёмника лежит в `messageTargetCorridorXByFlow`.
   */
  resolveMessageCorridorAxes(process) {
    const collab = this.model.collaboration;
    if (this.grid) this.grid.corridorCols = [];
    this._corridorEntries = [];
    if (!collab || !collab.messageFlows.length) return;
    if (!this.messageCorridors || !this.messageCorridors.size) return;

    const width = LAYOUT.messageCorridorWidth;
    let poolTop = Infinity;
    let poolBottom = -Infinity;
    for (const p of this.elemParams.values()) {
      if (!p.id || p.p || p.spec || p.y === undefined) continue;
      poolTop = Math.min(poolTop, p.y);
      poolBottom = Math.max(poolBottom, p.y + (p.realH || p.h || 0));
    }
    if (!Number.isFinite(poolTop)) return;

    let nodes = [];
    let boxes = [];
    const rebuild = () => {
      nodes = [...this.elemParams.values()].filter(p =>
        p.id && !p.p && !p.spec && p.x !== undefined && p.y !== undefined);
      boxes = [];
      for (const p of nodes) {
        boxes.push({
          id: p.id,
          x1: p.x - (p.artifactsLeft || 0),
          x2: p.x + (p.w || 0) + (p.artifactsRight || 0),
          y1: p.y - (p.artifactsH || 0) - (p.labelsAbove || 0),
          y2: p.y + (p.realH || p.h || 0) + (p.artifactsBelow || 0) + (p.labelsBelow || 0),
        });
        const label = p.node && p.node.labelPos;
        if (label && label.width) {
          boxes.push({
            id: p.id,
            x1: label.x, x2: label.x + label.width,
            y1: label.y, y2: label.y + label.height,
          });
        }
      }
    };
    rebuild();

    const segmentOf = (nodeId, dir, role) => {
      const p = this.elemParams.get(nodeId);
      if (!p || p.p || p.spec || p.x === undefined || p.y === undefined) return null;
      const realH = p.realH || p.h || 0;
      let y1, y2;
      if (role === 'source') {
        if (dir === 'up') { y1 = poolTop; y2 = p.y; }
        else { y1 = p.y + realH; y2 = poolBottom; }
      } else {
        if (dir === 'up') { y1 = p.y + realH; y2 = poolBottom; }
        else { y1 = poolTop; y2 = p.y; }
      }
      if (y2 < y1) return null;

      let colLeft = p.x - (p.artifactsLeft || 0);
      let colRight = p.x + (p.w || 0) + (p.artifactsRight || 0);
      for (const n of nodes) {
        if (n.id === nodeId || n.c !== p.c) continue;
        for (const b of boxes) {
          if (b.id !== n.id) continue;
          if (!(b.y1 < y2 && b.y2 > y1)) continue;
          colLeft = Math.min(colLeft, b.x1);
          colRight = Math.max(colRight, b.x2);
        }
      }
      return { p, y1, y2, colLeft, colRight };
    };

    const hitsOf = (x1, x2, y1, y2) => boxes.filter(b =>
      b.x1 < x2 - 0.01 && b.x2 > x1 + 0.01 &&
      b.y1 < y2 - 0.01 && b.y2 > y1 + 0.01);

    const plain = (nodeId, dir, role) => {
      const g = segmentOf(nodeId, dir, role);
      if (!g) return null;
      for (const side of ['right', 'left']) {
        const axis = side === 'right'
          ? g.colRight + width / 2
          : g.colLeft - width / 2;
        if (hitsOf(axis - width / 2, axis + width / 2, g.y1, g.y2).length) continue;
        return { axis, side, width, col: g.p.c };
      }
      return null;
    };

    const widen = (nodeId, dir, role) => {
      const g = segmentOf(nodeId, dir, role);
      if (!g) return false;

      const ownerOf = (id) => nodes.find(n => n.id === id) || g.p;
      const options = [];

      // Справа: полоса [colRight, colRight + width], сдвигаем правую часть.
      {
        const x1 = g.colRight;
        const x2 = g.colRight + width;
        const hits = hitsOf(x1, x2, g.y1, g.y2);
        if (hits.length) {
          const owners = [...new Set(hits.map(b => b.id))].map(ownerOf);
          const dx = x2 - Math.min(...hits.map(b => b.x1));
          options.push({ side: 'right', dx, owners });
        }
      }
      // Слева: полоса [colLeft - width, colLeft], сдвигаем левую часть.
      {
        const x1 = g.colLeft - width;
        const x2 = g.colLeft;
        const hits = hitsOf(x1, x2, g.y1, g.y2);
        if (hits.length) {
          const owners = [...new Set(hits.map(b => b.id))].map(ownerOf);
          const dx = Math.max(...hits.map(b => b.x2)) - x1;
          options.push({ side: 'left', dx, owners });
        }
      }
      if (!options.length) return false;
      options.sort((a, b) => a.dx - b.dx || (a.side === 'right' ? -1 : 1));
      const chosen = options[0];
      if (!(chosen.dx > 0.5)) return false;


      if (chosen.side === 'right') {
        const minX = Math.min(...chosen.owners.map(n => n.x));
        const cols = chosen.owners.map(n => n.c).filter(v => v !== undefined);
        const minCol = cols.length ? Math.min(...cols) : Infinity;
        const moving = [...this.elemParams.values()].filter(p =>
          p.id && !p.spec && !p.p &&
          (p.x >= minX - 0.5 || (p.c !== undefined && p.c >= minCol)));
        for (const p of moving) this.shiftParamX(p, chosen.dx);
      } else {
        const maxX = Math.max(...chosen.owners.map(n => n.x + (n.w || 0)));
        const cols = chosen.owners.map(n => n.c).filter(v => v !== undefined);
        const maxCol = cols.length ? Math.max(...cols) : -Infinity;
        const moving = [...this.elemParams.values()].filter(p =>
          p.id && !p.spec && !p.p &&
          (p.x + (p.w || 0) <= maxX + 0.5 ||
            (p.c !== undefined && p.c <= maxCol)));
        for (const p of moving) this.shiftParamX(p, -chosen.dx);
      }
      // `shiftParamX` намеренно не двигает `labelPos` (его переставляют пассы
      // подписей), но `boxes` уже сейчас считает попадания по подписям. Без
      // пересчёта подпись соседа остаётся на старом месте, и канал выглядит
      // занятым: источник `Activity_21` в КАСКО не получал ось (в обоих
      // каналах «висели» старые подписи `EndEvent_7` и
      // `IntermediateThrowEvent_1`).
      this.attachNodeLabels(this.repr);
      for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
      rebuild();
      return true;
    };

    // D82-fix: анкеры входа цели. Ось цели — точка на её грани: центр грани,
    // а для нескольких связей в одну грань — ряд точек с шагом не меньше
    // `messageAnchorGap`. Тогда вертикаль входит в грань по нормали и «полка»
    // у цели не нужна.
    const targetAnchors = new Map();
    const anchorsFor = (nodeId, dir) => {
      const key = nodeId + '|' + dir;
      if (targetAnchors.has(key)) return targetAnchors.get(key);
      const p = this.elemParams.get(nodeId);
      if (!p || p.p || p.spec || p.x === undefined || p.y === undefined) {
        targetAnchors.set(key, []);
        return [];
      }
      const list = ((this.messageTargetCorridors &&
        this.messageTargetCorridors.get(nodeId)) || [])
        .filter(item => item.dir === dir);
      const ordered = [...list].sort((a, b) =>
        String(a.flowId || a.sourceRef).localeCompare(String(b.flowId || b.sourceRef)));
      const n = ordered.length;
      const w = p.w || 0;
      const gap = LAYOUT.messageAnchorGap || 4;
      let inset = Math.min(LAYOUT.messageAxisInset, Math.max(1, w / 2 - 1));
      let step = 0;
      if (n > 1) {
        step = (w - 2 * inset) / (n - 1);
        if (step < gap - 0.01) {
          inset = Math.min(LAYOUT.messageAxisInsetMin, Math.max(1, w / 2 - 1));
          step = (w - 2 * inset) / (n - 1);
        }
      }
      const out = [];
      for (let i = 0; i < n; i++) {
        const item = ordered[i];
        const axis = n === 1 ? p.x + w / 2 : p.x + inset + step * i;
        out.push({ flowId: item.flowId, sourceRef: item.sourceRef, axis });
      }
      targetAnchors.set(key, out);
      return out;
    };

    const anchorClear = (nodeId, dir, axis) => {
      const p = this.elemParams.get(nodeId);
      if (!p) return false;
      const realH = p.realH || p.h || 0;
      const y1 = dir === 'up' ? p.y + realH : poolTop;
      const y2 = dir === 'up' ? poolBottom : p.y;
      if (y2 < y1) return false;
      return hitsOf(axis - width / 2, axis + width / 2, y1, y2)
        .every(b => b.id === nodeId);
    };

    const targetEntry = (e) => {
      const anchors = anchorsFor(e.nodeId, e.dir);
      const anchor = anchors.find(a => a.flowId === e.flowId) ||
        (anchors.length === 1 ? anchors[0] : null);
      if (!anchor) return null;
      if (!anchorClear(e.nodeId, e.dir, anchor.axis)) return null;
      const p = this.elemParams.get(e.nodeId);
      return { axis: anchor.axis, side: 'center', width, col: p.c };
    };

    const entryFor = (e) => {
      if (e.role === 'target') {
        const entry = targetEntry(e);
        if (entry) return entry;
      }
      return plain(e.nodeId, e.dir, e.role);
    };

    const endpoints = [];
    for (const [nodeId, item] of this.messageCorridors) {
      endpoints.push({ nodeId, dir: item.dir, role: 'source', flowId: item.flowId });
    }
    if (this.messageTargetCorridors) {
      for (const [nodeId, list] of this.messageTargetCorridors) {
        for (const item of list) {
          endpoints.push({
            nodeId, dir: item.dir, role: 'target',
            flowId: item.flowId, sourceRef: item.sourceRef,
          });
        }
      }
    }

    let widened = false;
    for (const e of endpoints) {
      if (this.isEdgeFlow(e.flowId)) continue;   // D87: ось задаёт полоса у края пула
      if (entryFor(e)) continue;
      // Ширина может не сойтись с первого раза: `widen` считает dx по
      // подписям, а после сдвига подпись переставляется по центру новой
      // позиции фигуры. Повтор берёт уже пересчитанные подписи и добивает
      // канал (в КАСКО `Activity_21`: правый канал очищался только вторым
      // проходом — подпись `EndEvent_7` после первого сдвига ещё заходила
      // на 3.5 px в полосу).
      for (let attempt = 0; attempt < 4; attempt++) {
        if (entryFor(e)) break;
        if (!widen(e.nodeId, e.dir, e.role)) break;
        widened = true;
      }
    }

    if (widened) {
      this.attachBoundaryParams(this.repr);
      for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
      this.attachNodeLabels(this.repr);
      for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
      this.attachBoundaryLabels(this.repr);
      for (const sp of this.subprocesses) this.attachBoundaryLabels(sp.repr);
      this.calcEdges(this.repr);
      for (const sp of this.subprocesses) this.calcEdges(sp.repr);
      rebuild();
    }

    const assigned = new Map();
    for (const e of endpoints) {
      if (this.isEdgeFlow(e.flowId)) continue;   // D87
      const entry = entryFor(e);
      if (!entry) continue;
      const p = this.elemParams.get(e.nodeId);
      if (!p) continue;
      if (!assigned.has(e.nodeId)) assigned.set(e.nodeId, []);
      assigned.get(e.nodeId).push({ ...entry, role: e.role, flowId: e.flowId });
      if (e.role === 'source') {
        p.messageCorridorX = entry.axis;
        p.messageCorridorSide = entry.side;
        p.messageCorridorWidth = entry.width;
      } else {
        p.messageTargetCorridorX = entry.axis;
        p.messageTargetCorridorSide = entry.side;
        p.messageTargetCorridorWidth = entry.width;
        if (e.flowId !== undefined) {
          if (!p.messageTargetCorridorXByFlow) p.messageTargetCorridorXByFlow = {};
          p.messageTargetCorridorXByFlow[e.flowId] = entry.axis;
        }
      }
    }
    for (const [nodeId, list] of assigned) {
      for (const item of list) {
        this._corridorEntries.push({
          nodeId, role: item.role, side: item.side,
          width: item.width, col: item.col, flowId: item.flowId,
        });
      }
    }
  }

  /** D87: связь обслуживается вынесенной полосой у края пула. */
  isEdgeFlow(flowId) {
    return Boolean(flowId !== undefined && this.messageEdge && this.messageEdge.has(flowId));
  }

  /** D87: полоса-коридор у края пула — добавить запись для публикации в сетку. */
  pushCorridorEntry(entry) {
    if (!this._corridorEntries) this._corridorEntries = [];
    const duplicate = this._corridorEntries.some(item =>
      item.nodeId === entry.nodeId && item.role === entry.role &&
      item.flowId === entry.flowId);
    if (!duplicate) this._corridorEntries.push(entry);
  }

  /**
   * D87: нужна ли связи вынесенная полоса у края пула.
   *
   * Обычный коридор — «первый свободный канал справа от колонки источника»
   * (`resolveMessageCorridorAxes`). Если вертикаль по нему режет sequenceFlow,
   * фигуру или подпись, связь получает полосу у правого края пула: там
   * вертикаль не пересекает ничего — контент и подписи заканчиваются на
   * `contentPadding` левее борта. Возвращает true, если набор связей вырос и
   * раскладку процесса нужно повторить.
   */
  reserveEdgeCorridors(process) {
    const collab = this.model.collaboration;
    if (!collab || !collab.messageFlows.length) return false;
    if (!process.bounds) return false;

    const poolTop = process.bounds.y;
    const poolBottom = process.bounds.y + process.bounds.height;
    let changed = false;

    for (const flow of collab.messageFlows) {
      if (this.messageEdge.has(flow.id)) continue;

      const sourceItem = this.messageCorridors && this.messageCorridors.get(flow.sourceRef);
      const isSource = sourceItem && sourceItem.flowId === flow.id;
      const targetList = (this.messageTargetCorridors &&
        this.messageTargetCorridors.get(flow.targetRef)) || [];
      const targetItem = targetList.find(item => item.flowId === flow.id);

      let params = null;
      let role = null;
      let dir = null;
      if (isSource && this.elemParams.get(flow.sourceRef)) {
        params = this.elemParams.get(flow.sourceRef);
        role = 'source';
        dir = sourceItem.dir;
      } else if (targetItem && this.elemParams.get(flow.targetRef)) {
        params = this.elemParams.get(flow.targetRef);
        role = 'target';
        dir = targetItem.dir;
      }
      if (!params || params.x === undefined) continue;

      const realH = params.realH || params.h || 0;
      const centerX = params.x + (params.w || 0) / 2;
      let axis = centerX;
      if (role === 'source' && params.messageCorridorX !== undefined) {
        axis = params.messageCorridorX;
      } else if (role === 'target') {
        const byFlow = params.messageTargetCorridorXByFlow &&
          params.messageTargetCorridorXByFlow[flow.id];
        if (byFlow !== undefined) axis = byFlow;
        else if (params.messageTargetCorridorX !== undefined) {
          axis = params.messageTargetCorridorX;
        }
      }

      let y1 = null;
      let y2 = null;
      if (role === 'source') {
        if (dir === 'down') { y1 = params.y + realH; y2 = poolBottom; }
        else { y1 = poolTop; y2 = params.y; }
      } else if (dir === 'up') { y1 = params.y + realH; y2 = poolBottom; }
      else { y1 = poolTop; y2 = params.y; }
      if (!(y2 - y1 > 1)) continue;

      // Полосу у края пула получает связь, чья вертикаль режет несколько
      // препятствий. Одиночное пересечение (принятые эталоны 3, 7, 8) и
      // прямая по оси узла остаются в обычном коридоре — их геометрия не
      // меняется.
      const blockers = this.corridorVerticalBlocked(axis, y1, y2);
      if (blockers < 2) continue;
      if (role === 'source' && Math.abs(axis - centerX) < 0.5) continue;

      this.messageEdge.set(flow.id, {
        processId: process.id, side: 'right', width: LAYOUT.messageCorridorWidth,
      });
      this.edgeCorridorProcesses.add(process.id);
      changed = true;
    }
    return changed;
  }

  /**
   * D87: режет ли вертикаль `axis` на отрезке `y1..y2` поток, фигуру или
   * подпись процесса (условие выноса коридора к краю пула).
   */
  corridorVerticalBlocked(axis, y1, y2) {
    const thin = { x: axis - 0.5, y: y1, width: 1, height: y2 - y1 };
    let hits = 0;

    // Фигуры; рамка развёрнутого подпроцесса — контейнер, не препятствие
    // (линия выходит из задачи внутри него через рамку).
    for (const p of this.elemParams.values()) {
      if (!p.id || p.spec || p.x === undefined || p.y === undefined) continue;
      if (p.node && isSubProcessTag(p.node.tag) && p.node.isExpanded !== false) continue;
      const rect = {
        x: p.x + 1, y: p.y + 1,
        width: (p.w || 0) - 2, height: (p.realH || p.h || 0) - 2,
      };
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (overlaps(rect, thin)) hits++;
    }

    // Трассы sequenceFlow.
    for (const edge of this.edgesParams.values()) {
      const points = edge && edge.waypoints;
      if (!points || points.length < 2) continue;
      for (let i = 0; i + 1 < points.length; i++) {
        const from = points[i];
        const to = points[i + 1];
        const seg = {
          x: Math.min(from[0], to[0]) - 0.5,
          y: Math.min(from[1], to[1]) - 0.5,
          width: Math.abs(to[0] - from[0]) + 1,
          height: Math.abs(to[1] - from[1]) + 1,
        };
        if (overlaps(seg, thin)) hits++;
      }
    }

    // Подписи фигур и плашки потоков.
    const checkLabel = (label) => {
      if (!label || !label.width) return false;
      return overlaps({
        x: label.x, y: label.y, width: label.width, height: label.height,
      }, thin);
    };
    for (const [, elem] of this.repr) {
      if (elem.node && checkLabel(elem.node.labelPos)) hits++;
    }
    for (const sp of this.subprocesses) {
      for (const [, elem] of sp.repr) {
        if (elem.node && checkLabel(elem.node.labelPos)) hits++;
      }
    }
    for (const edge of this.edgesParams.values()) {
      if (edge && checkLabel(edge.labelBox)) hits++;
    }
    return hits;
  }

  /**
   * D87: оси вынесенных коридоров.
   *
   * Полоса — за правым бортом пула (ширина `messageCorridorWidth`); несколько
   * связей одного пула делят её параллельными осями (`width / (n + 1)` шага).
   * Ось пишется и узлу-источнику (`messageCorridorX`), и узлу-приёмнику
   * (`messageTargetCorridorXByFlow`), чтобы `alignMessageFlowTargets` и
   * `messageFlowRoutes` видели одну и ту же координату.
   */
  applyEdgeCorridorAxes(process) {
    if (!this.messageEdge || !this.messageEdge.size) return;
    const collab = this.model.collaboration;
    if (!collab) return;
    if (!process.bounds) return;
    const width = LAYOUT.messageCorridorWidth;
    const poolRight = process.bounds.x + process.bounds.width;

    const own = [];
    for (const [flowId, edge] of this.messageEdge) {
      if (edge.processId === process.id) own.push(flowId);
    }
    own.sort();
    const count = own.length;
    own.forEach((flowId, index) => {
      const edge = this.messageEdge.get(flowId);
      edge.axis = poolRight + width * (index + 1) / (count + 1);
      edge.side = 'right';
      edge.width = width;
    });

    for (const [flowId, edge] of this.messageEdge) {
      if (!Number.isFinite(edge.axis)) continue;
      const flow = collab.messageFlows.find(item => item.id === flowId);
      if (!flow) continue;
      const source = this.elemParams.get(flow.sourceRef);
      if (source && source.id) {
        source.messageCorridorX = edge.axis;
        source.messageCorridorSide = edge.side || 'right';
        source.messageCorridorWidth = edge.width || width;
        source.messageCorridorMode = 'edge';
        this.pushCorridorEntry({
          nodeId: source.id, role: 'source', side: edge.side || 'right',
          width: edge.width || width, col: source.c, flowId,
        });
      }
      const target = this.elemParams.get(flow.targetRef);
      if (target && target.id) {
        target.messageTargetCorridorX = edge.axis;
        target.messageTargetCorridorSide = edge.side || 'right';
        target.messageTargetCorridorWidth = edge.width || width;
        target.messageTargetCorridorMode = 'edge';
        if (!target.messageTargetCorridorXByFlow) target.messageTargetCorridorXByFlow = {};
        target.messageTargetCorridorXByFlow[flowId] = edge.axis;
        this.pushCorridorEntry({
          nodeId: target.id, role: 'target', side: edge.side || 'right',
          width: edge.width || width, col: target.c, flowId,
        });
      }
    }
  }

  /** D82: перенести оси коридоров из elemParams в сетку после updatePool. */
  publishMessageCorridorCols() {
    if (!this.grid) return;
    this.grid.corridorCols = [];
    const collab = this.model.collaboration;
    if (!collab || !collab.messageFlows.length) return;
    for (const item of this._corridorEntries || []) {
      const p = this.elemParams.get(item.nodeId);
      if (!p) continue;
      let axis = item.role === 'source'
        ? p.messageCorridorX
        : p.messageTargetCorridorX;
      if (item.role === 'target' && item.flowId !== undefined &&
          p.messageTargetCorridorXByFlow &&
          p.messageTargetCorridorXByFlow[item.flowId] !== undefined) {
        axis = p.messageTargetCorridorXByFlow[item.flowId];
      }
      if (axis === undefined) continue;
      const flows = collab.messageFlows
        .filter(f => f.sourceRef === p.id || f.targetRef === p.id)
        .map(f => f.id);
      this.grid.corridorCols.push({
        col: item.col, x: axis, width: item.width,
        side: item.side, role: item.role, nodeId: item.nodeId, flows,
      });
    }
  }


  /**
   * Полоса глубины, добавленная ветке (0 — обычная клетка логической колонки).
   */
  branchSlotShiftOf(elem, processId) {
    if (!elem) return 0;
    const branchShift = elem.branch === undefined ? 0
      : (this.branchSlotShift.get((processId || '') + ':' + elem.branch) || 0);
    // D83: точечная полоса узла (ветка целиком остаётся на месте). Нужна для
    // коридоров сообщений: в столбце приёмника уходит только фигура-жертва и
    // её потомки (`enforceColumnOrder`), а префикс ветки сжимается левее.
    const elemShift = this.targetSlotShift
      ? (this.targetSlotShift.get((processId || '') + '|' + elem.id) || 0)
      : 0;
    return branchShift + elemShift;
  }


  /**
   * Полосы глубины для веток, чью фигуру перечёркивает вертикаль.
   *
   * Вертикаль трассы стоит ВНУТРИ колонки: `twoSegmentRoute` ведёт её по оси
   * источника либо цели, `boundaryUpRoute` — по оси кружка. Значит, вся колонка
   * на протяжении вертикали обязана быть пустой, а ряд ей даёт номер ветки.
   * Соседняя ветка, чья фигура стоит в той же колонке в промежуточном ряду,
   * получает следующую полосу глубины: у вертикали появляется свой коридор, и
   * пересечение исчезает до того, как построена первая линия — трасса потом не
   * переигрывается.
   *
   * Возвращает true, если полосы прибавились (раскладка процесса повторяется).
   * Предел в две полосы на ветку — страховка от раскачки: если и там фигура на
   * линии, значит дело не в полосе, и молчаливое расширение схемы хуже ошибки
   * (её поймает проверка «поток не пересекает фигуру»).
   */
  reserveCrossedBands() {
    const victims = new Set();
    this._messageTargetCols = new Map();

    const scan = (repr) => {
      for (const [id, elem] of repr) {
        if (elem.tag !== 'sequenceFlow') continue;
        const route = this.edgesParams.get(id);
        if (!route || !route.waypoints) continue;
        const source = this.elemParams.get(elem.sourceRef);
        if (!source) continue;
        const container = source.p || null;

        for (let i = 0; i + 1 < route.waypoints.length; i++) {
          const from = route.waypoints[i];
          const to = route.waypoints[i + 1];
          const thin = {
            x: Math.min(from[0], to[0]) - 0.5,
            y: Math.min(from[1], to[1]) - 0.5,
            width: Math.abs(to[0] - from[0]) + 1,
            height: Math.abs(to[1] - from[1]) + 1,
          };

          for (const params of this.elemParams.values()) {
            if (!params.id || params.x === undefined) continue;
            if (params.id === elem.sourceRef || params.id === elem.targetRef) continue;
            if ((params.p || null) !== container) continue;
            // Рамка подпроцесса — не препятствие: трасса соседей, идущая мимо,
            // её не пересекает, а содержимое живёт внутри неё.
            if (isSubProcessTag(params.node && params.node.tag)) continue;

            const rect = {
              x: params.x + 1,
              y: params.y + 1,
              width: (params.w || 0) - 2,
              height: (params.realH || params.h || 0) - 2,
            };
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (!overlaps(rect, thin)) continue;

            const victim = repr.get(params.id);
            if (!victim || victim.branch === undefined) continue;
            // Своя же ветка: перенос полосы ничего не даст (рядом стоит её же
            // ветка того же номера) — оставляем как есть.
            if (victim.branch === elem.branch) continue;
            victims.add((container || '') + ':' + victim.branch);
          }
        }
      }
    };

    scan(this.repr);
    for (const sp of this.subprocesses) scan(sp.repr);
    // D82: полосы глубины под коридоры сообщений ОСТАВЛЕНЫ (отклонение от
    // плана): их снятие меняет колонки ветвей и даёт новые пересечения
    // sequence flow (`Flow_12/15/42` в КАСКО). Коридор при этом — пустой
    // канал сетки (`resolveMessageCorridorAxes`), а не центр фигуры.
    const messageTargetVictims = new Set();
    this.scanMessageCorridors(victims, messageTargetVictims);

    let changed = false;
    for (const key of victims) {
      const current = this.branchSlotShift.get(key) || 0;
      if (current >= 2) continue;
      this.branchSlotShift.set(key, current + 1);
      changed = true;
    }

    // D83: коридор приёмника освобождается ТОЧЕЧНО — из столбца приёмника
    // уходит только фигура-жертва (и её потомки по `enforceColumnOrder`), а не
    // вся ветка. В КАСКО ветка 6 занимала столбец `WaitConclusion` шлюзом
    // `Gateway_7`; сдвиг ветки целиком уводил вправо и её префикс (`Event_2`
    // «Блок расчёта»), хотя слева от коридора было пусто.
    for (const key of messageTargetVictims) {
      const idx = key.lastIndexOf(':');
      const container = key.slice(0, idx);
      const branch = Number(key.slice(idx + 1));
      const repr = container === ''
        ? this.repr
        : (this.subprocesses.find(sp => sp.id === container) || {}).repr;
      if (!repr) continue;
      const targetCols = this._messageTargetCols.get(key) || new Set();
      for (const [id, elem] of repr) {
        if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
        if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
        if (elem.tag === 'endEvent' || elem.col === undefined) continue;
        if (elem.branch !== branch) continue;
        if (!targetCols.has(elem.col)) continue;
        const elemKey = (container || '') + '|' + id;
        const current = this.targetSlotShift.get(elemKey) || 0;
        if (current >= 4) continue;
        this.targetSlotShift.set(elemKey, current + 1);
        changed = true;
      }
    }
    return changed;
  }


  /**
   * Полосы глубины под КОРИДОРЫ СВЯЗЕЙ (B-14).
   *
   * Вертикаль message flow стоит на оси источника — на центре его колонки.
   * Две задачи одного столбца, шлющие в один узел, дают две вертикали на одной
   * оси: нижняя проходит сквозь верхнюю задачу. Сдвиг анкеров по грани не
   * спасает — обе грани в одном диапазоне X, и любая вертикаль из нижней задачи
   * пересекает верхнюю.
   *
   * Лечится тем же, чем пересечение sequence flow: ветка, чью фигуру перечёркивает
   * коридор, получает свою полосу глубины и уезжает из столбца. Тогда у каждой
   * связи свой свободный коридор, и раскладка повторяется.
   */
  scanMessageCorridors(victims, targetVictims) {
    this.scanMessageTargetCorridors(targetVictims || victims);
    if (!this.messageCorridors || !this.messageCorridors.size) return;

    for (const nodeId of this.messageCorridors.keys()) {
      const source = this.elemParams.get(nodeId);
      if (!source || source.x === undefined) continue;
      if (source.spec) continue;

      const container = source.p || null;
      // D82: ось уже может быть вынесена в свободный канал за колонкой
      // (`resolveMessageCorridorAxes`); проверяем ту же вертикаль, что рисует
      // трасса, а не центр фигуры — иначе ложная жертва уводит ветку.
      const corridorAxis = this.messageCorridorOf(nodeId);
      const x = corridorAxis
        ? corridorAxis.x
        : source.x + (source.w || 0) / 2;
      const sourceTop = source.y;
      const sourceBottom = source.y + (source.realH || source.h || 0);

      // Отрезок коридора внутри СВОЕГО контейнера: от грани источника до
      // дальней границы контента. Выше/ниже контейнера фигур нет — там зазор
      // между пулами, его раскладка не двигает.
      let top = Infinity;
      let bottom = -Infinity;
      for (const params of this.elemParams.values()) {
        if (params.x === undefined) continue;
        if ((params.p || null) !== container) continue;
        top = Math.min(top, params.y);
        bottom = Math.max(bottom, params.y + (params.realH || params.h || 0));
      }
      if (top === Infinity) continue;

      const dir = this.messageCorridors.get(nodeId).dir;
      const y1 = dir === 'up' ? top - 0.5 : sourceBottom;
      const y2 = dir === 'up' ? sourceTop : bottom + 0.5;
      if (y2 - y1 <= 1) continue;

      const thin = { x: x - 0.5, y: y1, width: 1, height: y2 - y1 };

      const repr = container === null ? this.repr
        : (this.subprocesses.find(sp => sp.id === container) || {}).repr;
      const sourceElem = repr ? repr.get(nodeId) : null;
      const sourceBranch = sourceElem ? sourceElem.branch : undefined;

      for (const params of this.elemParams.values()) {
        if (!params.id || params.x === undefined) continue;
        if (params.id === nodeId) continue;
        if ((params.p || null) !== container) continue;
        if (isSubProcessTag(params.node && params.node.tag)) continue;

        const rect = {
          x: params.x + 1,
          y: params.y + 1,
          width: (params.w || 0) - 2,
          height: (params.realH || params.h || 0) - 2,
        };
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (!overlaps(rect, thin)) continue;

        const victim = repr ? repr.get(params.id) : null;
        if (!victim || victim.branch === undefined) continue;
        // Полосу получает ветка-ИСТОЧНИК: коридор стоит на оси своей задачи, и
        // вместе с ней переезжает в свободный столбец. Ветке жертвы полосу не
        // даём: её предок — тот же шлюз, и сдвиг утащил бы весь первый путь,
        // то есть обе ветки разом (эффект нулевой).
        if (sourceBranch === undefined) continue;
        if (victim.branch === sourceBranch) continue;
        victims.add((container || '') + ':' + sourceBranch);
      }
    }
  }


  /**
   * Полосы глубины под коридоры связей у ПРИЁМНИКА.
   *
   * Связь входит в узел-цель с грани, обращённой к источнику: вертикаль идёт
   * от этой грани до края контента пула. Если в столбце цели стоит фигура
   * соседней ветки (ловящие события двух ветвей событийного шлюза лежат друг
   * под другом в одном столбце), вертикаль перечёркивала бы её. Ветка-жертва
   * получает свою полосу глубины и уезжает из столбца — у каждой ветви
   * появляется свой свободный коридор. Это зеркало `scanMessageCorridors`:
   * там полосу получает ветка-источник, здесь — ветка, чья фигура загородила
   * вход цели. По той же причине, что и там, своей ветке полоса не даётся:
   * сдвиг ветки цели утащил бы загородившую фигуру вместе с целью.
   */
  scanMessageTargetCorridors(victims) {
    if (!this.messageTargetCorridors || !this.messageTargetCorridors.size) return;

    for (const [targetId, corridors] of this.messageTargetCorridors) {
      const target = this.elemParams.get(targetId);
      if (!target || target.x === undefined || target.spec) continue;
      const container = target.p || null;
      const repr = container === null ? this.repr
        : (this.subprocesses.find(sp => sp.id === container) || {}).repr;
      if (!repr) continue;
      const targetElem = repr.get(targetId);
      if (!targetElem || targetElem.branch === undefined) continue;
      const targetBranch = targetElem.branch;

      const x = target.x + (target.w || 0) / 2;
      const targetTop = target.y;
      const targetBottom = target.y + (target.realH || target.h || 0);

      let top = Infinity;
      let bottom = -Infinity;
      for (const params of this.elemParams.values()) {
        if (params.x === undefined) continue;
        if ((params.p || null) !== container) continue;
        top = Math.min(top, params.y);
        bottom = Math.max(bottom, params.y + (params.realH || params.h || 0));
      }
      if (top === Infinity) continue;

      for (const corridor of corridors) {
        // dir — направление самой связи: 'up' — источник ниже, вход в НИЖНЮЮ
        // грань цели, вертикаль идёт вниз до края пула; 'down' — вход в
        // верхнюю грань, вертикаль идёт вверх.
        const y1 = corridor.dir === 'up' ? targetBottom : top - 0.5;
        const y2 = corridor.dir === 'up' ? bottom + 0.5 : targetTop;
        if (y2 - y1 <= 1) continue;
        const thin = { x: x - 0.5, y: y1, width: 1, height: y2 - y1 };

        for (const params of this.elemParams.values()) {
          if (!params.id || params.x === undefined) continue;
          if (params.id === targetId) continue;
          if ((params.p || null) !== container) continue;
          if (isSubProcessTag(params.node && params.node.tag)) continue;

          const rect = {
            x: params.x + 1,
            y: params.y + 1,
            width: (params.w || 0) - 2,
            height: (params.realH || params.h || 0) - 2,
          };
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (!overlaps(rect, thin)) continue;

          const victim = repr.get(params.id);
          if (!victim || victim.branch === undefined) continue;
          if (victim.branch === targetBranch) continue;
          const key = (container || '') + ':' + victim.branch;
          victims.add(key);
          if (!this._messageTargetCols.has(key)) {
            this._messageTargetCols.set(key, new Set());
          }
          if (target.c !== undefined) this._messageTargetCols.get(key).add(target.c);
        }
      }
    }
  }


  collectNodes(nodes, process) {
    for (const node of nodes) {
      this.nodesById.set(node.id, node);
      if (node.tag === 'boundaryEvent' && node.attachedToRef) {
        this.boundaryOwners.add(node.attachedToRef);
      }
      if (node.children && node.children.length) {
        this.collectNodes(node.children, process);
      }
    }
  }

  /**
   * Резервы под артефакты вокруг владельца.
   *
   * `.положение` задаёт сторону, `.внутри-дорожки` — входит ли артефакт в полосу
   * (тогда место резервируется, и рамка/дорожка его накрывают) или рисуется
   * снаружи пула (место не резервируется). Несколько артефактов на одной стороне
   * делят один резерв: `applyArtifactBounds` ставит их рядом (над/под — в ряд,
   * справа/слева — в столбик).
   */
  collectArtifactReserves(process) {
    const DATA_H = LAYOUT.dataObjectHeight;
    const DATA_GAP = LAYOUT.dataObjectAbove;
    const STORE_H = LAYOUT.dataStoreHeight;
    const STORE_GAP = LAYOUT.dataStoreBelow;
    const TA_GAP = LAYOUT.textAnnotationAbove;

    const addAbove = (owner, need) => {
      const cur = this.artifactsAboveTask.get(owner.id) || 0;
      this.artifactsAboveTask.set(owner.id, cur + need);
    };
    const addBelow = (owner, need) => {
      const cur = this.artifactsBelowTask.get(owner.id) || 0;
      this.artifactsBelowTask.set(owner.id, Math.max(cur, need));
    };
    const addSide = (owner, side, need) => {
      if (!this.artifactsSideTask.has(owner.id)) {
        this.artifactsSideTask.set(owner.id, { left: 0, right: 0 });
      }
      const cur = this.artifactsSideTask.get(owner.id);
      if (side === 'l') cur.left = Math.max(cur.left, need);
      else cur.right = Math.max(cur.right, need);
    };

    const place = (ref, owner, size, gap) => {
      const side = ref.side || 't';
      if (ref.insideLane === false) return;
      // Подпись артефакта тоже контент: у объектов данных и баз она стоит сбоку
      // от входа ассоциации (см. `placeArtifactLabel`) и свисает за фигуру.
      const labelH = ref.name
        ? eventLabelSize(ref.name).height + LAYOUT.artifactLabelGap
        : 0;
      if (side === 't') addAbove(owner, size.height + gap + labelH);
      else if (side === 'b') addBelow(owner, size.height + gap + labelH);
      // Сбоку артефакт ставится на `visualIndent` от фигуры (см. `placeArtifactGroup`).
      else addSide(owner, side, size.width + LAYOUT.visualIndent);
    };

    // Объекты данных одной задачи стоят в ряд (см. `applyArtifactBounds`), поэтому
    // полоса резерва у них одна: раньше каждый объект добавлял свои 80 px, и над
    // задачей оставалась пустая полоса высотой в лишний объект — «сверху много».
    // Подпись объекта ушла НАД фигуру (ассоциация входит снизу), поэтому в резерв
    // входит и её высота — и брать её нужно по САМОЙ ВЫСОКОЙ подписи ряда:
    // «Накладная» (15) и «Приходный ордер» (30) над одной задачей давали резерв
    // на 15 px меньше нужного, и подпись второго объекта вылезала в дорожку выше.
    const dataOwners = new Map();
    for (const ref of process.dataObjectRefs) {
      const owner = findAssocOwner(process, ref.id);
      if (!owner) continue;
      const labelH = ref.name
        ? eventLabelSize(ref.name).height + LAYOUT.artifactLabelGap
        : 0;
      if ((ref.side || 't') === 't' && ref.insideLane !== false) {
        dataOwners.set(owner.id, Math.max(dataOwners.get(owner.id) || 0, labelH));
        continue;
      }
      place(ref, owner, { width: LAYOUT.dataObjectWidth, height: DATA_H }, DATA_GAP);
    }
    for (const [ownerId, labelH] of dataOwners) {
      addAbove({ id: ownerId }, DATA_H + DATA_GAP + labelH);
    }

    for (const ref of process.dataStores) {
      const owner = findAssocOwner(process, ref.id);
      if (!owner) continue;
      place(ref, owner, { width: LAYOUT.dataStoreWidth, height: STORE_H }, STORE_GAP);
    }

    const collab = this.model.collaboration;
    if (collab) {
      for (const assoc of collab.associations) {
        const ta = collab.textAnnotations.find(t => t.id === assoc.targetRef);
        if (!ta) continue;
        const owner = this.nodesById.get(assoc.sourceRef);
        if (!owner) continue;
        // Резерв считается по фактической высоте комментария: рамка размера
        // текста выше прежних 30 px, и фиксированный резерв оставлял её без
        // места — она уезжала за верхнюю границу пула.
        const size = annotationSize(ta.text);
        place(ta, owner, size, TA_GAP);
      }
    }
  }

  collectLaneIndexes(process) {
    let idx = 1;
    for (const lane of process.lanes) this.laneIndexById.set(lane.id, idx++);
  }

  buildRepr(flowNodes, sequenceFlows) {
    const repr = new Map();
    for (const node of flowNodes) {
      repr.set(node.id, {
        id: node.id, tag: node.tag, name: node.name, node,
        incoming: [...node.incoming], outgoing: [...node.outgoing],
      });
    }
    for (const flow of sequenceFlows) {
      repr.set(flow.id, {
        id: flow.id, tag: 'sequenceFlow',
        sourceRef: flow.sourceRef, targetRef: flow.targetRef,
        name: flow.name, flow,
      });
    }
    return repr;
  }

  collectSubprocesses(flowNodes, process) {
    for (const node of flowNodes) {
      // Свёрнутый подпроцесс содержимого не показывает — его дети не получают
      // ни клетки, ни DI. Собирать их как контейнер нельзя.
      if (isSubProcessTag(node.tag) && node.isExpanded !== false) {
        const sp = {
          id: node.id,
          lane: this.laneIndexById.get(node.laneId) || 1,
          flowNodes: node.children || [],
          sequenceFlows: node.sequenceFlows || [],
          repr: null,
          grid: { cols: [], rows: [] },
          node,
        };
        sp.repr = this.buildRepr(sp.flowNodes, sp.sequenceFlows);
        this.subprocesses.push(sp);
      }
      if (node.children && node.children.length) {
        this.collectSubprocesses(node.children, process);
      }
    }
  }


  addStructureAttrs(repr) {
    this.branchCounter = 1;
    this.entryNodesIds = this.getEntryNodesIds(repr);

    for (const startId of this.entryNodesIds) {
      this.traverseAndAssignBranchNumbers(startId, repr);
    }

    for (const [id, elem] of repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      if (elem.branch !== undefined) continue;
      const ownerId = elem.node && elem.node.attachedToRef;
      if (!ownerId) continue;
      const owner = repr.get(ownerId);
      if (owner && owner.branch !== undefined) elem.branch = owner.branch;
    }

    const boundaryNodes = [...repr.entries()]
      .filter(([id, e]) => e.tag === 'boundaryEvent' && e.branch !== undefined);

    for (const [id, boundary] of boundaryNodes) {
      const targetIds = this.getConnectedNodesIds(id, repr, 'target');
      for (const tId of targetIds) {
        const t = repr.get(tId);
        if (!t || t.branch !== undefined) continue;
        const branch = this.branchCounter;
        this.branchCounter++;
        this.assignBranchChain(tId, repr, branch);
      }
    }
  }

  assignBranchChain(startId, repr, branch) {
    const start = repr.get(startId);
    if (!start || start.branch !== undefined) return;
    start.branch = branch;

    let nextId = this.exploreNeighboringNodes(startId, repr, branch);
    while (nextId) {
      nextId = this.exploreNeighboringNodes(nextId, repr, branch);
    }

    let queued = this.nodesToVisitIds.pop();
    while (queued !== undefined) {
      const q = repr.get(queued);
      if (q && q.branch === undefined) {
        const newBranch = this.branchCounter;
        this.branchCounter++;
        this.assignBranchChain(queued, repr, newBranch);
      }
      queued = this.nodesToVisitIds.pop();
    }
  }

  getStartEventsIds(repr) {
    const result = [];
    for (const [id, elem] of repr) if (elem.tag === 'startEvent') result.push(id);
    return result;
  }

  // Ловящие события-ссылки без входящего потока: начало своей ветки.
  // Идут ПОСЛЕ стартовых событий — их ветки получают свои номера рядов
  // (порядок обхода задаёт и порядок рядов).
  getLinkEntryNodesIds(repr) {
    const result = [];
    for (const [id, elem] of repr) {
      if (elem.tag !== 'intermediateCatchEvent') continue;
      if (elem.incoming && elem.incoming.length) continue;
      const node = elem.node;
      const link = !!node && (node.eventDefinitions || [])
        .some(item => item.definition === 'linkEventDefinition');
      if (link) result.push(id);
    }
    return result;
  }

  // Узлы, с которых начинается сетка.
  //
  // Входов может быть несколько: кроме стартовых событий — ловящие события-
  // ссылки (`.тип ссылка`, `.направление ловящее`). Пара «бросающее →
  // ловящее» не соединяется sequence flow (`buildModel`, D80), поэтому
  // ловящая ссылка остаётся корнем графа. Пока она не попадала в волну BFS,
  // ни она, ни её цепочка не получали колонки: `c: elem.col || 1` сажал всю
  // цепочку в клетку старта — фигуры ложились друг на друга (кейс «КАСКО»,
  // блок «Выплаты» после «Блок расчёта»).
  getEntryNodesIds(repr) {
    const starts = this.getStartEventsIds(repr);
    const links = this.getLinkEntryNodesIds(repr);
    if (starts.length) return starts.concat(links);

    const entries = [];
    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;
      if (elem.incoming && elem.incoming.length) continue;
      entries.push(id);
    }
    return entries;
  }

  traverseAndAssignBranchNumbers(initialElemId, repr) {
    const elem = repr.get(initialElemId);
    if (!elem || elem.branch !== undefined) return;

    elem.branch = this.branchCounter;
    if (isSubProcessTag(elem.tag)) this.addSubprocessRef(elem.id);

    let nextElemId = this.exploreNeighboringNodes(initialElemId, repr, this.branchCounter);
    while (nextElemId) {
      const nextElem = repr.get(nextElemId);
      if (nextElem && isSubProcessTag(nextElem.tag)) this.addSubprocessRef(nextElemId);
      nextElemId = this.exploreNeighboringNodes(nextElemId, repr, this.branchCounter);
    }

    this.branchCounter++;

    // Стек разбирается ДО КОНЦА, а не одним `pop`: наверху стека может лежать
    // точка слияния, которая уже получила номер по первой ветке. Одного `pop`
    // хватало, чтобы разбор бросить: `traverseAndAssignBranchNumbers` для
    // занятого узла выходит сразу, а оставшиеся в стеке ветки не разбирает
    // никто — они остаются без номера, то есть без своего ряда.
    // Так (`шлюз` → ветка со вложенным `шлюз` → ветка с одиночным `шлюз`)
    // третий шлюз получал `branch = undefined`: сдвиг полосы его не двигал, и он
    // садился в столбец старта, перечёркнутый собственной стрелкой к слиянию.
    let queued = this.nodesToVisitIds.pop();
    while (queued !== undefined) {
      const nextElem = repr.get(queued);
      if (nextElem && nextElem.branch === undefined) {
        this.traverseAndAssignBranchNumbers(queued, repr);
      }
      queued = this.nodesToVisitIds.pop();
    }
  }

  addSubprocessRef(subprocessId) {
    const sp = this.subprocesses.find(s => s.id === subprocessId);
    if (sp && sp.node.laneId) sp.lane = this.laneIndexById.get(sp.node.laneId) || sp.lane;
  }

  exploreNeighboringNodes(parentNodeId, repr, branch) {
    const targetNodesIds = this.getConnectedNodesIds(parentNodeId, repr, 'target');
    // Стек (`pop`) разбирает хвост в обратном порядке: без `reverse` ветки
    // получали ряды не по порядку объявления — у шлюза с тремя ветками вторая и
    // третья менялись местами (`bpmn_ide_example`: w1, w3, w2). Порядок рядов
    // обязан совпадать с порядком `ветка` в разметке.
    if (targetNodesIds.length > 1) {
      this.nodesToVisitIds.push(...targetNodesIds.slice(1).reverse());
    }
    if (targetNodesIds.length === 0) return null;
    const first = targetNodesIds[0];
    const elem = repr.get(first);
    if (elem && elem.branch === undefined) elem.branch = branch;
    return first;
  }

  getConnectedNodesIds(parentNodeId, repr, direction) {
    const elem = repr.get(parentNodeId);
    if (!elem) return [];
    const flowIds = direction === 'target' ? elem.outgoing : elem.incoming;
    const result = [];
    for (const flowId of flowIds) {
      const flow = repr.get(flowId);
      if (!flow) continue;
      result.push(direction === 'target' ? flow.targetRef : flow.sourceRef);
    }
    return result;
  }


  calcGridStructure(repr, processId) {
    const currentColElemsIds = this.getEntryNodesIds(repr);
    const delayedProcessingQueue = new Set();
    const sourceNodesIdsCache = new Map();
    const targetNodesIdsCache = new Map();

    let col = 1;
    while (currentColElemsIds.length) {
      const nextColElemsIds = [];

      for (const id of currentColElemsIds) {
        const elem = repr.get(id);
        if (!elem || elem.col !== undefined) continue;

        targetNodesIdsCache.set(id, this.getConnectedNodesIds(id, repr, 'target'));
        sourceNodesIdsCache.set(id, this.getConnectedNodesIds(id, repr, 'source'));

        const sourceIds = sourceNodesIdsCache.get(id);
        if (sourceIds.length < 2) {
          elem.col = col;
          for (const targId of targetNodesIdsCache.get(id)) nextColElemsIds.push(targId);
        } else {
          delayedProcessingQueue.add(id);
        }
      }

      const toRemove = [];
      for (const id of delayedProcessingQueue) {
        const elem = repr.get(id);
        const sourceIds = sourceNodesIdsCache.get(id);
        const allSourcesHaveCol = sourceIds.every(s => repr.get(s) && repr.get(s).col !== undefined);
        const anySourceInThisCol = sourceIds.some(s => repr.get(s) && repr.get(s).col === col);

        if (allSourcesHaveCol && !anySourceInThisCol) {
          toRemove.push(id);
          if (elem.col === undefined) {
            elem.col = col;
            for (const targId of targetNodesIdsCache.get(id)) nextColElemsIds.push(targId);
          }
        }
      }
      for (const id of toRemove) delayedProcessingQueue.delete(id);

      currentColElemsIds.length = 0;
      currentColElemsIds.push(...nextColElemsIds);
      col++;
    }

    for (const [id, elem] of repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      if (elem.col !== undefined) continue;
      const ownerId = elem.node && elem.node.attachedToRef;
      if (!ownerId) continue;
      const owner = repr.get(ownerId);
      if (owner && owner.col !== undefined) elem.col = owner.col;
    }

    let changed = true;
    let safety = 1000;
    while (changed && safety-- > 0) {
      changed = false;
      for (const [id, elem] of repr) {
        if (elem.tag === 'sequenceFlow') continue;
        if (elem.tag === 'laneSet') continue;
        if (elem.col !== undefined) continue;

        const sourceIds = this.getConnectedNodesIds(id, repr, 'source');
        if (!sourceIds.length) continue;

        const allHaveCol = sourceIds.every(s => {
          const n = repr.get(s);
          return n && n.col !== undefined;
        });

        if (allHaveCol) {
          const maxSrcCol = Math.max(...sourceIds.map(s => repr.get(s).col || 0));
          elem.col = maxSrcCol + 1;
          changed = true;
        }
      }
    }

    // Отсоединённые контейнеры (событийные подпроцессы) в потоке не участвуют
    // и в обходе выше не получают ни столбца, ни ряда. Без места они делят
    // клетку со стартом процесса — ставим их отдельным нижним рядом.
    this.placeDetachedNodes(repr);

    // Ветке, чью фигуру перечёркивала вертикаль чужого потока, — своя полоса
    // глубины (`reserveCrossedBands`). Столбец двигаем здесь, до `updateGrid`:
    // тогда его видят ВСЕ пассы, которые группируют фигуры по `col`/`c`
    // (`realignByLogicalColumns`, `alignVisualColumns`, `pullNodesLeft`,
    // правило конца процесса в `calcGridStructure`). Поправка клетки в
    // `calcElementGridParams` этого
    // не даёт: фигура остаётся в логической колонке соседа, и выравнивание по
    // ней ставит её в шов между полосами — вплотную к той самой вертикали.
    this.applyBranchSlots(repr, processId);

    // Полоса сдвинула колонку ветки, а ветка ПОТОМКА может быть другой: у шлюза
    // первая ветка продолжает ветку шлюза, вторая получает свой номер, и её
    // колонка полосой не двигается. Тогда источник уезжает правее своего
    // потомка (`7.txt`: `Gateway_3` в c8, а «Оплатить счёт» осталась в c7 —
    // на 1183 px ЛЕВЕЕ шлюза). Монотонность восстанавливается по графу.
    this.enforceColumnOrder(repr);

    // Конец процесса — в последнем столбце сетки. Двигаем логический столбец,
    // а не координату: событие встаёт в последний столбец контейнера, и стрелка
    // считается уже под него. Дорожка и ряд не меняются.
    let maxCol = 0;
    for (const [, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.col === undefined) continue;
      if (elem.tag === 'endEvent') continue;   // концы столбец не задают
      maxCol = Math.max(maxCol, elem.col);
    }
    if (maxCol >= 1) {
      for (const [, elem] of repr) {
        if (elem.tag !== 'endEvent') continue;
        if (elem.col === undefined) continue;
        if (elem.outgoing && elem.outgoing.length) continue;
        elem.col = maxCol + 1;
      }
    }
  }


  /**
   * Логическая колонка потомка — строго правее колонки источника.
   *
   * Инвариант держится сам по себе, пока колонки раздаёт обход (`волна BFS`:
   * цель всегда в следующей волне). Его ломает `applyBranchSlots`: полосу
   * глубины получает ВЕТКА, а потомок шлюза часто живёт в другой ветке (первая
   * ветка продолжает ветку шлюза, вторая получает свой номер). Полоса двигает
   * шлюз и не двигает его ветку — потомок остаётся слева от источника, и
   * стрелка идёт влево через полсхемы.
   *
   * Здесь колонка цели поднимается до `col(источника) + 1`; сдвиг цели тянет её
   * потомков, поэтому проход повторяется до устойчивости. Колонка только растёт —
   * раскачки нет.
   *
   * Конечные события пропускаются: их место задаёт правило конца процесса в
   * `calcGridStructure` (общий правый столбец контейнера), и личный сдвиг
   * одного конца сломал бы общую границу. Граничные события переезжают вместе
   * с владельцем: они висят на его грани и обязаны стоять в его колонке.
   */
  enforceColumnOrder(repr) {
    let changed = false;

    for (let pass = 0; pass < 200; pass++) {
      let moved = false;
      for (const [, elem] of repr) {
        if (elem.tag !== 'sequenceFlow') continue;
        const source = repr.get(elem.sourceRef);
        const target = repr.get(elem.targetRef);
        if (!source || !target) continue;
        if (source.col === undefined || target.col === undefined) continue;
        if (target.tag === 'endEvent') continue;
        if (target.col > source.col) continue;
        target.col = source.col + 1;
        moved = true;
        changed = true;
      }
      if (!moved) break;
    }

    if (!changed) return false;

    for (const [, elem] of repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      const ownerId = elem.node && elem.node.attachedToRef;
      const owner = ownerId ? repr.get(ownerId) : null;
      if (owner && owner.col !== undefined) elem.col = owner.col;
    }

    return true;
  }


  /**
   * Полоса глубины ветки: сдвинуть её узлы на `branchSlotShift` столбцов.
   *
   * Сдвигается вся ветка (ряд не меняется), поэтому её внутренняя форма и
   * подписи сохраняются. Конечные события пропускаются: их место задаёт правило
   * конца процесса в `calcGridStructure` — общий правый столбец контейнера, и
   * личный сдвиг одного конца сломал бы общую границу.
   */
  applyBranchSlots(repr, processId) {
    if (!this.branchSlotShift.size &&
      !(this.targetSlotShift && this.targetSlotShift.size)) return;

    for (const [, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'endEvent') continue;
      if (elem.col === undefined) continue;

      const shift = this.branchSlotShiftOf(elem, processId);
      if (!shift) continue;
      elem.col += shift;
    }
  }


  /**
   * Место для узлов, которых нет в графе потоков.
   *
   * Событийный подпроцесс запускается событием и стоит вне sequence flow —
   * в раскладке это отдельный ряд под остальными ветками, слева направо по
   * порядку объявления. Обычные узлы сюда не попадают: у них нет ни входа,
   * ни выхода только при ошибке в разметке, и их место — ряд старта.
   */
  placeDetachedNodes(repr) {
    let maxBranch = 0;

    for (const [, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'boundaryEvent') continue;
      if (elem.branch !== undefined) maxBranch = Math.max(maxBranch, elem.branch);
    }

    const detached = [];
    for (const [, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'boundaryEvent') continue;
      if (elem.col !== undefined || elem.branch !== undefined) continue;
      if (!isSubProcessTag(elem.tag)) continue;
      detached.push(elem);
    }

    if (!detached.length) return;

    const branch = maxBranch + 1;
    detached.forEach((elem, index) => {
      elem.col = index + 1;
      elem.branch = branch;
    });
  }


  calcGridSizes(process) {
    const filtered = [...this.repr.values()].filter(
      x => x.tag !== 'sequenceFlow' && x.tag !== 'laneSet');

    this.numOfBrunches = filtered.reduce(
      (acc, item) => Math.max(acc, item.branch || 0), 0);

    for (let i = this.subprocesses.length - 1; i >= 0; i--) {
      const sp = this.subprocesses[i];
      const paramsList = [];
      for (const [id, elem] of sp.repr) {
        if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
        if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
        if (elem.tag === 'boundaryEvent') continue;
        paramsList.push(this.calcElementGridParams(elem, sp.lane, sp.id));
      }
      // Каналы подпроцесса пока не считаются: `repr` по умолчанию — корневой,
      // поэтому ширина канала остаётся `columnGap` (см. buildAxes).
      this.buildAxes(sp.grid, paramsList);
      // Сверху — пустой ряд-поле рамки. Снизу пустого ряда нет: каждая клетка
      // уже держит `visualIndent` ПОД фигурой (`calcElemsCoords`), поэтому
      // нижний пустой ряд считал тот же отступ второй раз — рамка выходила на
      // 18 px выше нужного, и низ подпроцесса был заметно пустее верха.
      // Низ рамки задаёт `subProcessBottomPad` (полоса под маркер, если он есть).
      sp.grid.rows = [LAYOUT.visualIndent, ...sp.grid.rows];
      for (const v of this.elemParams.values()) {
        if (v.p === sp.id) v.r += 1;
      }
    }

    const paramsList = [];
    for (const [id, elem] of this.repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;

      let lane;
      if (elem.tag.includes('Event') || elem.tag.includes('Gateway')) {
        const sourceIds = this.getConnectedNodesIds(id, this.repr, 'source');
        const own = this.getElemLaneNumber(id);
        // Явная дорожка узла главнее наследования: событие/шлюз получают laneId
        // из модели (`.роль`), а наследование от источника — только когда своей
        // дорожки нет. Иначе `.роль` у события/шлюза/авто-слияния игнорировалась
        // и узел рисовался в полосе соседней дорожки.
        const hasOwn = !!(elem.node && elem.node.laneId);
        if (hasOwn) {
          lane = own;
        } else if (sourceIds.length && elem.branch === this.repr.get(sourceIds[0])?.branch) {
          lane = this.lanesCache.get(sourceIds[0]) || this.getElemLaneNumber(sourceIds[0]);
          this.lanesCache.set(id, lane);
        } else {
          lane = own;
        }
      } else {
        lane = this.getElemLaneNumber(id);
      }

      paramsList.push(this.calcElementGridParams(elem, lane));
    }

    this.buildAxes(this.grid, paramsList);

    // Подписи потоков и шлюзов живут в полосе ряда: без резерва плашка
    // уезжает в соседний ряд или за верхнюю границу пула.
    // D63: резерв под подписи ряда считается внутри buildAxes.
  }


  /**
   * Ширина самой широкой подписи исходящего потока шлюза.
   *
   * Подписи ветвей стоят справа от открывающего шлюза (фиксированная точка
   * старта, см. `placeFlowLabel`), поэтому их ширина — часть клетки шлюза:
   * столбец становится шире, соседняя колонка отъезжает, и текст ни на что не
   * наезжает. Возвращается уже с боковыми полями плашки.
   */
  outgoingFlowLabelWidth(nodeId) {
    let widest = 0;
    for (const [, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
      if (elem.sourceRef !== nodeId) continue;
      const width = edgeLabelSize(elem.name).width + 4;
      widest = Math.max(widest, width);
    }
    return widest;
  }


  /**
   * Ширина подписи граничного события, висящего на задаче.
   *
   * Подпись стоит справа от кружка, за правой гранью задачи, — с какой бы грани
   * задачи ни свисал кружок: на верхней он при ветке вверх, на нижней при ветке
   * вниз (`attachBoundaryParams`). Ширина подписи входит в клетку
   * задачи-родителя (`contentRight`), поэтому соседняя колонка отъезжает, а
   * текст не пересекает чужие вертикали. Раньше в клетку входила только подпись
   * события с веткой ВВЕРХ: у события с веткой вниз текст рисовал bpmn.io под
   * кружком, и он ложился на стрелку и на соседнюю колонку.
   */
  boundaryLabelWidth(ownerId) {
    let widest = 0;
    for (const [, elem] of this.repr) {
      if (elem.tag !== 'boundaryEvent' || !elem.name) continue;
      if (!elem.node || elem.node.attachedToRef !== ownerId) continue;
      widest = Math.max(widest, eventLabelSize(elem.name).width);
    }
    return widest;
  }


  /**
   * Есть ли у подпроцесса маркер в нижней границе рамки.
   *
   * bpmn.io рисует такие маркеры по центру НИЗА фигуры (`MARKER_LOOP`,
   * `MARKER_PARALLEL`, `MARKER_SEQUENTIAL`, `MARKER_COMPENSATION`,
   * `MARKER_ADHOC` в `vendor/bpmn-js`): глиф занимает полосу
   * `height − 20 … height − 7`, то есть нижние 20 px рамки. Пунктирная рамка
   * событийного подпроцесса и двойная транзакции — не маркеры: места внизу они
   * не просят.
   */
  subProcessHasMarker(node) {
    if (!node) return false;
    if (node.loopCharacteristics) return true;
    if (node.isForCompensation) return true;
    return node.tag === 'adHocSubProcess';
  }


  /**
   * Нижнее поле рамки подпроцесса — полоса под маркер-иконку, и только если
   * маркер действительно есть.
   *
   * Иконка живёт в нижних 20 px рамки (`subProcessPaddingBottom`), но
   * подпроцессу без иконки эта полоса не нужна: там низ равен верхнему полю
   * (`subProcessPaddingTop`, 10) и рамка читается симметричной. Пока 20 стояли
   * константой для всех, каждый подпроцесс держал внизу пустую полосу под
   * несуществующую иконку (`bpmn_travel_booking`: отступ снизу 56 при верхнем
   * 28, `bpmn_layout_hard`, `bpmn_parallel_subprocess` — то же).
   */
  subProcessBottomPad(node) {
    return this.subProcessHasMarker(node)
      ? LAYOUT.subProcessPaddingBottom
      : LAYOUT.subProcessPaddingTop;
  }


  calcElementGridParams(elem, lane, processId) {
    let subprocessWidth = null;
    let subprocessHeight = null;

    if (isSubProcessTag(elem.tag)) {
      const sp = this.subprocesses.find(x => x.id === elem.id);
      if (sp) {
        subprocessWidth  = sp.grid.cols.reduce((a, b) => a + b, 0)
          + LAYOUT.subProcessPaddingLeft
          + LAYOUT.subProcessPaddingRight;
        subprocessHeight = sp.grid.rows.reduce((a, b) => a + b, 0)
          + LAYOUT.subProcessPaddingTop
          + this.subProcessBottomPad(elem.node);
      }
    }

    const size = sizeFor(elem.tag, { collapsed: elem.node && elem.node.isExpanded === false });
    const artifactsH = this.artifactsAboveTask.get(elem.id) || 0;
    const artifactsBelow = this.artifactsBelowTask.get(elem.id) || 0;
    const sideReserve = this.artifactsSideTask.get(elem.id) || null;
    // Подпись события по умолчанию под кружком; если message flow входит в
    // событие снизу — над кружком (`eventLabelAbove`), и резерв уходит вверх.
    const labelReserve = this.eventLabelReserve(elem);
    const labelAbove = labelReserve > 0 && this.eventLabelAbove(elem);
    // Над кружком подпись стоит вплотную к нему (`eventLabelGapAbove`).
    const labelsAbove = labelAbove ? this.eventLabelReserve(elem, true) : 0;
    const labelsBelow = labelAbove ? 0 : labelReserve;

    // Ширина задачи фиксированная, высота — по числу строк подписи: длинный
    // текст не растягивает фигуру вширь (иначе поедет вся схема), но и не
    // обрезается. Считается только там, где подпись живёт внутри рамки: у
    // задачи и у свёрнутого подпроцесса (он рисуется фигурой задачи). У шлюза и
    // события подпись стоит снаружи фигуры и в её размер не входит.
    const labelH = labelGrowsFigure(elem)
      ? taskLabelHeight(elem.name, size.width)
      : 0;

    const realH = subprocessHeight || Math.max(size.height, labelH);
    const w = subprocessWidth || size.width;

    // Клетка = рамка подписи (если она шире фигуры) плюс поля под артефакты
    // сбоку. Поля считаются по отдельности, а не «пополам»: артефакт стоит
    // ровно на `size + gap` от фигуры, и фигура внутри клетки смещается так,
    // чтобы это расстояние выдержать (см. `calcElemsCoords`).
    const labelW = Math.max(w, this.labelWidth(elem));
    const labelPad = Math.max(0, (labelW - w) / 2);
    const sideLeft = sideReserve ? sideReserve.left : 0;
    const sideRight = sideReserve ? sideReserve.right : 0;
    // Подписи ветвей открывающего шлюза стоят справа от него — их ширина тоже
    // часть клетки (столбец шире, подпись ни на что не наезжает).
    const flowLabelW = this.isGatewayId(elem.id) ? this.outgoingFlowLabelWidth(elem.id) : 0;
    // Подпись граничного события — справа от кружка. Её ширина — правый вынос
    // клетки задачи: столбец шире, соседняя колонка отъезжает, текст не режется.
    const boundaryW = this.boundaryLabelWidth(elem.id);
    const boundaryOverhang = boundaryW
      ? Math.max(0, boundaryW + 2.25 * LAYOUT.eventLabelGap
          + LAYOUT.boundarySize / 2 - LAYOUT.boundaryRightShift)
      : 0;

    return {
      id: elem.id,
      // D25: клетка — логическая колонка, а не подколонка ветки.
      //
      // Пока клетка нумеровалась как `(col−1)*B + branch`, вторая ветка шлюза
      // всегда стояла правее первой на ширину её клетки. На верхнем уровне эту
      // «лесенку» съедало сжатие, а внутри подпроцесса его нет — кадры вставали
      // по диагонали, а рамка держала ширину опустевшей подколонки. Ветки одного
      // шлюза обязаны делить столбец, поэтому клетка — это `col`.
      c: elem.col || 1,
      r: ((lane || 1) - 1) * this.numOfBrunches + (elem.branch || 1),
      w,
      // Ширина клетки — с учётом рамки подписи (см. `labelWidth`): подпись
      // события шире кружка, подпись шлюза шире ромба, и без этого запаса текст
      // повисает над соседним столбцом — на вертикальной стрелке соседней ветки.
      // Сбоку стоящие артефакты (`.положение право/лево`) добавляют поля слева и
      // справа: фигура смещается внутри клетки так, чтобы артефакт встал ровно
      // на `size + gap` от неё (см. `calcElemsCoords`). Подписи ветвей шлюза
      // занимают правую часть клетки тем же полем. Полная ширина — `xFootprint`.
      contentLeft: labelPad + sideLeft,
      contentRight: labelPad + sideRight + flowLabelW + boundaryOverhang,
      h: realH + artifactsH + labelsAbove + labelsBelow + artifactsBelow,
      realH,
      artifactsH,
      artifactsBelow,
      artifactsLeft: sideLeft,
      artifactsRight: sideRight,
      labelsH: 0,
      labelsAbove,
      labelsBelow,
      p: processId || null,
      node: elem.node,
    };
  }


  /**
   * Ширина рамки подписи фигуры (0 — подпись не рисуется).
   *
   * Подпись события стоит под кружком, подпись шлюза — над ромбом: и то и другое
   * шире самой фигуры. Рамка подписи — контент, поэтому её ширина входит в ширину
   * клетки ряда (`cellW`), а не только в габарит пула.
   */
  labelWidth(elem) {
    if (!elem.name) return 0;
    // По тегу, а не по `isGatewayId`: на этом шаге `elemParams` ещё не заполнен
    // (ширина клетки нужна как раз для его расчёта).
    if (String(elem.tag).includes('Gateway')) return gatewayLabelSize(elem.name).width;
    if (LABELED_EVENT_TAGS.has(elem.tag)) return eventLabelSize(elem.name).width;
    return 0;
  }


  /**
   * Резерв под подписью события.
   *
   * Подпись события рисуется под кружком и в габарит фигуры не входит. Пока она
   * не считалась контентом, «Заявка отклонена» садилась на линию-разделитель
   * дорожки, а нижняя подпись уезжала за нижнюю границу пула. Резерв входит в
   * высоту клетки ряда, поэтому место под текст появляется по построению.
   */
  eventLabelReserve(elem, above = false) {
    if (!elem.name) return 0;
    if (!LABELED_EVENT_TAGS.has(elem.tag)) return 0;
    const gap = above ? LAYOUT.eventLabelGapAbove : LAYOUT.eventLabelGap;
    return eventLabelSize(elem.name).height + gap;
  }


  /** Элемент repr своего процесса или подпроцесса по id. */
  findReprElem(id) {
    const own = this.repr.get(id);
    if (own) return own;
    for (const sp of this.subprocesses) {
      const found = sp.repr.get(id);
      if (found) return found;
    }
    return null;
  }


  /**
   * Подпись события уходит НАД кружком, когда в событие входит message flow
   * снизу: линия занимает полосу под кружком и перечёркивала текст.
   *
   * Направление берётся из модели, а не из готовой геометрии: пулы ставятся в
   * порядке объявления (как в `collectMessageCorridors`), поэтому связь из
   * нижнего процесса в верхний идёт вверх и входит в НИЖНЮЮ грань цели. Для
   * связи внутри процесса сторону задают дорожка и ряд источника и цели.
   */
  eventLabelAbove(elem) {
    const collab = this.model.collaboration;
    if (!collab || !collab.messageFlows.length) return false;
    if (!this.messageProcessOf) return false;

    for (const flow of collab.messageFlows) {
      if (flow.targetRef !== elem.id) continue;
      const fromProcess = this.messageProcessOf.get(flow.sourceRef);
      const toProcess = this.messageProcessOf.get(flow.targetRef);
      if (fromProcess && toProcess && fromProcess !== toProcess) {
        const fromIdx = this.messageProcessIndex.get(fromProcess) || 0;
        const toIdx = this.messageProcessIndex.get(toProcess) || 0;
        if (fromIdx > toIdx) return true;
        continue;
      }

      const sourceElem = this.findReprElem(flow.sourceRef);
      const sourceNode = this.nodesById.get(flow.sourceRef);
      const targetNode = this.nodesById.get(elem.id);
      if (!sourceElem || !sourceNode || !targetNode) continue;
      const sourceLane = this.laneIndexById.get(sourceNode.laneId) || 1;
      const targetLane = this.laneIndexById.get(targetNode.laneId) || 1;
      if (sourceLane !== targetLane) {
        if (sourceLane > targetLane) return true;
        continue;
      }
      if ((sourceElem.branch || 1) > (elem.branch || 1)) return true;
    }
    return false;
  }

  /**
   * D63: X-размер клетки — фигура плюс выносы контента.
   *
   * `contentLeft`/`contentRight` уже включают рамку подписи, боковые артефакты,
   * плашки ветвей шлюза и подпись граничного события. Отдельного `cellW` больше
   * нет: ширина клетки и позиция фигуры считаются из одного места.
   */
  xFootprint(params) {
    const p = params || {};
    const left = p.contentLeft || 0;
    const right = p.contentRight || 0;
    return { left, right, width: (p.w || 0) + left + right };
  }

  /**
   * D63: сетка как полосы `Axis`/`Band`.
   *
   * X: `content`-полоса колонки — максимум `xFootprint` (фигура плюс выносы
   * контента) по всем её клеткам; между полосами — `channel`. Ширина канала —
   * `columnGap`, но не меньше плашки подписи потока
   * (`edgeLabelSize + 2*edgeLabelGapX`), поэтому подпись живёт в промежутке,
   * а не в клетке источника.
   * Y: `content`-полоса ряда — максимум footprint'а (`h`) по клеткам ряда;
   * `channel` внутри дорожки — `visualIndent`, между дорожками его расширяет
   * `padLaneRows` до `2*contentPadding`.
   *
   * Пока `calcElemsCoords` центрирует фигуру по полной клетке
   * (`content + channel`), поэтому формулы повторяют прежний `updateGrid` один
   * в один. Переход на фактический интервал контента и один компрессор —
   * следующий шаг; тогда пост-пассы, компенсировавшие ручные размеры, снимаются.
   */
  buildAxes(grid, paramsList, repr = this.repr) {
    for (const p of paramsList) this.elemParams.set(p.id, p);

    if (!paramsList.length) {
      grid.cols = [];
      grid.contentCols = [];
      grid.rows = [];
      return;
    }

    // Резерв под подписи ряда: подпись потока и шлюза лежит выше фигуры.
    // Считается один раз до раскладки полос; для подпроцесса резерв не
    // добавляется (как и раньше — `applyLabelReserves` вызывался только для
    // корневой сетки).
    if (grid === this.grid) {
      const reserves = new Map();
      for (const [, elem] of repr) {
        if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
        const source = this.elemParams.get(elem.sourceRef);
        const target = this.elemParams.get(elem.targetRef);
        if (!source || !target) continue;
        if (source.r !== target.r || (target.c || 0) <= (source.c || 0)) continue;
        const need = edgeLabelSize(elem.name).height + LAYOUT.edgeLabelGap;
        reserves.set(source.r, Math.max(reserves.get(source.r) || 0, need));
      }
      for (const [id, elem] of repr) {
        if (!elem.name || !this.isGatewayId(id)) continue;
        const p = this.elemParams.get(id);
        if (!p) continue;
        const need = gatewayLabelSize(elem.name).height + LAYOUT.gatewayLabelAbove;
        reserves.set(p.r, Math.max(reserves.get(p.r) || 0, need));
      }
      for (const p of paramsList) {
        const need = reserves.get(p.r) || 0;
        const labelsH = Math.max(0, need - LAYOUT.visualIndent);
        if (labelsH <= 0 || (p.labelsH || 0) >= labelsH) continue;
        p.labelsH = labelsH;
        p.h = (p.realH || 0) + (p.artifactsH || 0) + (p.labelsAbove || 0) +
          (p.labelsBelow || 0) + (p.artifactsBelow || 0) + labelsH;
      }
    }

    const maxC = Math.max(...paramsList.map(x => x.c));
    const maxR = Math.max(...paramsList.map(x => x.r));

    // Плашка подписи потока — часть `channel` между колонками, а не клетки
    // источника: ширина канала = max(columnGap, плашка + 2*edgeLabelGapX).
    const channelNeed = new Map();
    for (const [, elem] of repr) {
      if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (source.r !== target.r || (target.c || 0) <= (source.c || 0)) continue;
      const need = edgeLabelSize(elem.name).width + 2 * LAYOUT.edgeLabelGapX;
      channelNeed.set(source.c, Math.max(channelNeed.get(source.c) || 0, need));
    }

    grid.cols = new Array(maxC).fill(0);
    grid.contentCols = new Array(maxC).fill(0);
    grid.rows = new Array(maxR).fill(0);

    let x = 0;
    for (let i = 0; i < maxC; i++) {
      const inCol = paramsList.filter(y => y.c === i + 1);
      if (!inCol.length) continue;
      const width = Math.max(...inCol.map(x => this.xFootprint(x).width));
      const channel = Math.max(LAYOUT.columnGap, channelNeed.get(i + 1) || 0);
      grid.contentCols[i] = width;
      grid.cols[i] = width + channel;
      for (const p of inCol) {
        p.bandStartX = x;
        p.bandWidth = width;
      }
      x += width + channel;
    }
    grid.totalWidth = x;

    // Вертикальный зазор между фигурами — `visualIndent` (18), вдвое меньше
    // горизонтального `columnGap`: между рядами внутри дорожки и так нет
    // ничего, кроме стрелки, а схема становится заметно компактнее. Внутри
    // подпроцесса зазор тот же: рамка (`fitSubprocessFrame`) считается по сумме
    // рядов, поэтому шаг и высота рамки сжимаются вместе.
    const rowPad = LAYOUT.visualIndent;
    for (let i = 0; i < grid.rows.length; i++) {
      const inRow = paramsList.filter(y => y.r === i + 1);
      grid.rows[i] = inRow.length ? Math.max(...inRow.map(x => x.h)) + rowPad : 0;
    }
  }

  getElemLaneNumber(elemId) {
    const node = this.nodesById.get(elemId);
    if (!node || !node.laneId) return 1;
    return this.laneIndexById.get(node.laneId) || 1;
  }

  /**
   * D62: единственный ответ «сколько занимает узел».
   *
   * `contentRect` собирает всё, что участвует в измерении: фигуру, поставленную
   * подпись (её кладёт `attachNodeLabels`) и резервы артефактов. Сверху —
   * `aboveTop` (как в прежнем `contentTop`: у ребёнка подпроцесса резерв не
   * поднимает верх) и `above` (полный резерв — как в `occupiedRects`).
   * `window` и `bands` считаются лениво: `contentTop` вызывается в O(n²)-циклах
   * и не должен верстать текст подписи.
   *
   * Фаза 1 не меняет геометрию: формулы повторяют прежние `contentTop`,
   * `contentBottom`, `occupiedRects`, `windowOf` и `nodeLabelBands` один в один.
   * `labels` — фактически поставленная подпись (`labelPos`); её замена
   * кандидатами solver'а — фаза 3.
   */
  contentRect(params) {
    const p = params || {};
    const layout = this;
    const figure = {
      x: p.x,
      y: p.y,
      width: p.w || 0,
      height: p.realH || p.h || 0,
    };
    const artifacts = {
      aboveTop: p.p ? 0 : (p.artifactsH || 0),
      above: p.artifactsH || 0,
      below: p.artifactsBelow || 0,
      left: p.artifactsLeft || 0,
      right: p.artifactsRight || 0,
    };
    const labels = [];
    const label = p.node && p.node.labelPos;
    if (label && label.width) labels.push(label);

    // Полоса под подписи потоков (`labelsH`) сюда НЕ входит: она принадлежит
    // ряду целиком, а не каждой фигуре.
    let top = figure.y - artifacts.aboveTop - (p.labelsAbove || 0);
    let bottom = figure.y + figure.height + artifacts.below;
    if (label && label.width) {
      top = Math.min(top, label.y);
      bottom = Math.max(bottom, label.y + label.height);
    } else {
      bottom += p.labelsBelow || 0;
    }

    const occupied = [{
      x: figure.x,
      y: figure.y - artifacts.above,
      width: figure.width,
      height: figure.height + artifacts.above,
    }].concat(labels);

    return {
      figure,
      labels,
      artifacts,
      // Кружок граничного события — отдельный параметр; в клетку владельца
      // он войдёт в фазе 4 вместе со стеком артефактов.
      pin: null,
      top,
      bottom,
      occupied,
      // Плашка подписи по тексту — для резерва соседей (`nodeLabelBands`).
      get bands() {
        return layout.labelBandsOf(p);
      },
      // X-окно фигуры: фигура + артефакты сбоку + текст подписи (`windowOf`).
      get window() {
        let left = figure.x - artifacts.left;
        let right = figure.x + figure.width + artifacts.right;
        const textW = p.node ? layout.labelWidth(p.node) : 0;
        if (textW > 0) {
          const center = figure.x + figure.width / 2;
          left = Math.min(left, center - textW / 2);
          right = Math.max(right, center + textW / 2);
        }
        for (const item of labels) {
          left = Math.min(left, item.x);
          right = Math.max(right, item.x + item.width);
        }
        return [left, right];
      },
    };
  }

  /** Верх контента фигуры — из `contentRect`. */
  contentTop(params) {
    return this.contentRect(params).top;
  }

  /** Низ контента фигуры — из `contentRect`. */
  contentBottom(params) {
    return this.contentRect(params).bottom;
  }

  /**
   * Уходит ли ветка граничного события в дорожку ВЫШЕ своей задачи.
   *
   * Сравниваются ДОРОЖКИ, а не ряды сетки: «сверху» здесь — это дорожка другой
   * роли, а не ряд другой ветки. От ответа зависят три вещи: грань задачи, на
   * которой висит кружок (`attachBoundaryParams`), сторона выхода стрелки
   * (`calcEdges`) и полоса над задачей (`reserveBoundaryBands`).
   */
  boundaryBranchGoesUp(repr, elem) {
    const ownerId = elem && elem.node && elem.node.attachedToRef;
    if (!ownerId) return false;
    const owner = this.nodesById.get(ownerId);
    if (!owner || !owner.laneId) return false;
    const ownerLane = this.laneIndexById.get(owner.laneId) || 1;

    for (const flowId of elem.outgoing || []) {
      const flow = repr.get(flowId);
      if (!flow) continue;
      const target = this.nodesById.get(flow.targetRef);
      if (!target || !target.laneId) continue;
      if ((this.laneIndexById.get(target.laneId) || 1) < ownerLane) return true;
    }

    return false;
  }


  /**
   * Полоса над задачей, занятая граничным событием с ветвью вверх.
   *
   * Кружок висит на ВЕРХНЕЙ грани задачи, его подпись — над кружком. Оба живут
   * в полосе над фигурой — там же, где стоит комментарий (`collectArtifactReserves`
   * резервирует под него место). Без резерва подпись ложится на текст
   * комментария, а сама полоса считается «пустой» (проверка №11). Поэтому
   * резерв входит в `artifactsAboveTask`: комментарий поднимается выше, клетка
   * задачи и дорожка растут вместе с ним, а кружок с подписью встают под ним.
   *
   * Резерв — половина кружка (вынос над гранью), зазор подписи и сама подпись:
   * те же числа, что в `attachBoundaryParams`. Подписи нет — остаётся вынос.
   */
  reserveBoundaryBands(repr) {
    for (const [, elem] of repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      const ownerId = elem.node && elem.node.attachedToRef;
      if (!ownerId) continue;
      const need = LAYOUT.boundarySize / 2;

      if (this.boundaryBranchGoesUp(repr, elem)) {
        // Подпись стоит РОВНО СПРАВА от кружка, по его центру, поэтому сверху
        // нужен резерв только под половину кружка, выступающую над гранью задачи.
        // Пока в полосу входили ещё `2 * contentPadding` (54 px вместо 18), над
        // задачей с граничным событием висела пустая полоса воздуха: в
        // `bpmn_travel_booking` («Напомнить руководителю») круг стоял на 54 px ниже
        // верха своей клетки, а между ним и комментарием выше оставалось 36 px
        // пустоты. Высота подписи в верхнюю полосу не входит — она справа.
        // Резервы над задачей перекрываются: объект данных и полоса кружка
        // делят один верх. Складывать их нельзя — на «Принять товар» (6.txt)
        // объект (112) + кружок (18) давали 130 и 18 px пустоты над подписью.
        // Верх полосы — самый высокий из резервов, а не их сумма.
        const cur = this.artifactsAboveTask.get(ownerId) || 0;
        this.artifactsAboveTask.set(ownerId, Math.max(cur, need));
        continue;
      }

      // Кружок на НИЖНЕЙ грани РАМКИ (развёрнутый подпроцесс) свисает за её низ.
      // Низ контента фигуры — `y + realH + artifactsBelow`, и без резерва дорожка
      // считает низом контента саму рамку: полоса границы дорожек встаёт по низу
      // рамки, кружок уходит за неё, а полоса под ним оказывается «мёртвой» —
      // `pullRowsUp` поднимает туда блок следующей дорожки. В «Закупке по заявке»
      // это давало отступ −2.2 у двух дорожек сразу (проверка №7): подпись
      // объекта данных «Накладная» из нижней дорожки ложилась на кружок
      // «Заказ отменён» из верхней.
      //
      // У задачи резерв не нужен: кружок свисает внутрь поля клетки, а не за
      // границу контейнера.
      const ownerElem = repr.get(ownerId);
      if (!ownerElem || !isSubProcessTag(ownerElem.tag)) continue;
      if (ownerElem.node && ownerElem.node.isExpanded === false) continue;
      // Ветка может уйти к цели, которая стоит ВЫШЕ кружка (в том же ряду
      // рамки, но выше её низа): тогда трасса вылетает из нижнего стыка вниз,
      // идёт коридором и поднимается (`calcEdges`). Вылет — контент дорожки,
      // и без места под него горизонталь встаёт на 9 px от разделителя
      // (`bpmn_procurement`, «Заказ отменён» → «Сообщить инициатору»).
      const cur = this.artifactsBelowTask.get(ownerId) || 0;
      this.artifactsBelowTask.set(ownerId,
        Math.max(cur, need));
    }
  }


  attachBoundaryParams(repr) {
    for (const [id, elem] of repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      const ownerId = elem.node && elem.node.attachedToRef;
      if (!ownerId) continue;
      const owner = this.elemParams.get(ownerId);
      if (!owner) continue;
      const ownerRealH = owner.realH || owner.h;
      // Центр boundary-события — на границе задачи (как в BPMN): раньше x
      // считался «внутри», а y «снаружи», и кружок залезал в текст.
      //
      // Грань — по направлению ветки: эскалация вверх (`boundaryBranchGoesUp`)
      // ставит кружок на ВЕРХНЮЮ грань. Пока он висел внизу при ветке наверх,
      // стрелка выходила из нижнего стыка и шла вертикально вверх — то есть
      // сквозь тело самой задачи (`bpmn_travel_booking`, «Напомнить
      // руководителю»).
      const up = this.boundaryBranchGoesUp(repr, elem);
      const half = LAYOUT.boundarySize / 2;
      const x = owner.x + owner.w - half - LAYOUT.boundaryRightShift;
      const y = up ? owner.y - half : owner.y + ownerRealH - half;

      this.elemParams.set(id, {
        id,
        x,
        y,
        w: LAYOUT.boundarySize,
        h: LAYOUT.boundarySize,
        realH: LAYOUT.boundarySize,
        boundaryUp: up,
        c: owner.c, r: owner.r, p: owner.p || null, node: elem.node,
      });
      if (elem.node) elem.node.boundaryUp = up;

      // Подпись граничного события bpmn.io ставит под кружком — на верхней
      // грани она легла бы на текст задачи, на нижней — на стрелку ветки. Своя
      // рамка СБОКУ от кружка: РОВНО СПРАВА от него, по его центру по высоте.
      // Сторона одна и та же при любой грани, поэтому подпись входит в ширину
      // клетки владельца (`boundaryLabelWidth` → `contentRight`).
      //
      // Ветка выходит из кружка по нормали к грани: вверх при ветке вверх
      // (`boundaryUpRoute`), вниз при ветке вниз. Центрированная подпись (снизу
      // по умолчанию) стоит ровно на этой оси и оказывается перечёркнутой
      // стрелкой, поэтому подпись уводится с оси выхода, вплотную к кружку —
      // тот же приём, что у объекта данных над задачей (артефакт уводят с
      // осевой линии потока).
      if (elem.name && elem.node) {
        elem.node.labelPos = this.placeBoundaryLabel(id, elem, { x, y, w: LAYOUT.boundarySize });
      }
    }
  }


  /**
   * Рамка подписи граничного события: РОВНО СПРАВА от кружка, по его центру.
   *
   * Подпись входит в ширину клетки задачи-родителя (`contentRight`), а не в
   * вертикальную полосу над ней: резерв сверху нужен только под половину
   * кружка, выступающую над гранью задачи.
   */
  placeBoundaryLabel(id, elem, p) {
    const size = eventLabelSize(elem.name);
    // Подпись отодвинута от кружка на 13.5 px (2.25 обычного зазора).
    const gap = 2.25 * LAYOUT.eventLabelGap;
    const eventH = p.realH || p.h || LAYOUT.boundarySize;
    return {
      x: p.x + (p.w || LAYOUT.boundarySize) + gap,
      y: p.y + (eventH - size.height) / 2,
      width: size.width,
      height: size.height,
    };
  }

  /**
   * Отпечаток расстановки подписей: `id:x:y` по всем фигурам с `labelPos`.
   *
   * Нужен циклу «сходимость подпись ↔ трасса» (`optimizeLayout`): он повторяет
   * `attachNodeLabels` + `calcEdges`, пока подписи не перестанут двигаться.
   * Сравниваются координаты, а не флаг «что-то сдвинулось»: `attachNodeLabels`
   * каждый раз ПЕРЕсчитывает рамки, и флаг пришлось бы поднимать на любое
   * присваивание, включая совпадающее.
   */
  labelsSignature() {
    const parts = [];
    const collect = (repr) => {
      for (const [id, elem] of repr) {
        const label = elem.node && elem.node.labelPos;
        if (!label) continue;
        parts.push(id + ':' + label.x + ':' + label.y);
      }
    };
    collect(this.repr);
    for (const sp of this.subprocesses) collect(sp.repr);
    return parts.join('|');
  }


  attachNodeLabels(repr) {
    for (const [id, elem] of repr) {
      if (!this.isGatewayId(id)) continue;
      if (!elem.name) continue;      // безымянному шлюзу подпись в DI не нужна
      const p = this.elemParams.get(id);
      if (!p) continue;
      // bpmn.io рисует подпись шлюза над ромбом и уважает заданные `dc:Bounds`:
      // пишем настоящую рамку, иначе текст ломается по буквам в узкую полоску.
      const size = gatewayLabelSize(elem.name);
      const above = {
        x: p.x + p.w / 2 - size.width / 2,
        y: p.y - LAYOUT.gatewayLabelAbove - size.height,
        width: size.width,
        height: size.height,
      };
      // Если из верхнего стыка ромба уходит ветка, подпись над ромбом стоит ровно
      // на её вертикали — текст перечёркивается стрелкой. Тогда подпись уходит
      // под ромб: там вертикали нет.
      // Второй случай — ЧУЖАЯ вертикаль над ромбом (обводная ветка, см.
      // `labelCrossedByFlow`): правило то же, но сторон у подписи две, поэтому
      // низ выбирается только если он сам свободен. Если штрих и там и там,
      // остаётся верх (место под ромбом может быть занято и сильнее).
      const under = {
        x: above.x,
        y: p.y + p.h + LAYOUT.gatewayLabelAbove,
        width: size.width,
        height: size.height,
      };
      const topExit = this.gatewayHasTopExit(id, repr);
      // Занятость = трасса ИЛИ подпись соседней фигуры: текст на текст —
      // такой же дефект, как перечёркнутый текст.
      const busy = this.nodeLabelRects(repr, id);
      const busyWith = (box) => busy.some(rect => this.labelsOverlap(box, rect));
      const crossedAbove = this.labelCrossedByFlow(repr, above) || busyWith(above);
      const crossedUnder = this.labelCrossedByFlow(repr, under) || busyWith(under);
      const below = topExit
        || (!crossedUnder && crossedAbove);
      let labelPos = {
        x: above.x,
        y: below ? under.y : above.y,
        width: size.width,
        height: size.height,
      };
      // Обе горизонтальные посадки перечёркнуты: сверху вертикаль ВХОДИТ в грань
      // ромба (слияние), снизу — выходит ветка. Подпись шире ромба (113 против
      // 50), поэтому сдвиг по вертикали внутри полосы ничего не меняет, а любая
      // посадка попадает на ось потока. Тогда подпись уходит СБОКУ от ромба, по
      // его центру по высоте: там вертикалей нет (`bpmn_procurement`,
      // «Приёмка и оплата»: `Flow_29` входил в верхнюю грань, `Flow_26` выходил
      // из нижней, и текст перечёркивался при любой посадке над/под).
      if (crossedAbove && crossedUnder) {
        const side = this.gatewaySideLabel(repr, p, size, busy);
        if (side) labelPos = side;
      }
      elem.node.labelPos = labelPos;
    }

    for (const [id, elem] of repr) {
      if (!LABELED_EVENT_TAGS.has(elem.tag)) continue;
      if (!elem.name) continue;      // безымянному событию подпись не нужна
      const p = this.elemParams.get(id);
      if (!p) continue;
      elem.node.labelPos = this.placeEventLabel(id, elem, p);
    }

    // Подпись граничного события тоже зависит от трасс: сторона «над кружком»
    // выбирается по вертикалям потоков (`placeBoundaryLabel`). В цикле
    // «подпись ↔ трасса» пересчитывается вместе с остальными, иначе сторона
    // остаётся выбранной по устаревшей геометрии, а новая вертикаль ложится
    // на текст.
    this.attachBoundaryLabels(repr);
  }


  /**
   * Подписи граничных событий — справа от кружка, по его центру.
   *
   * Направление ветки здесь уже не важно: подпись стоит сбоку при любой грани
   * (`attachBoundaryParams`), а пересчитывается в цикле «подпись ↔ трасса»,
   * потому что столбец правого соседа мог уехать (`clearBoundaryLabelColumns`).
   */
  attachBoundaryLabels(repr) {
    for (const [id, elem] of repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      if (!elem.name) continue;
      const p = this.elemParams.get(id);
      if (!p) continue;
      elem.node.labelPos = this.placeBoundaryLabel(id, elem, p);
    }
  }


  /**
   * Уходит ли из верхнего стыка ромба ветка (`tl`), которая не первая.
   *
   * Ветка из верхнего стыка идёт вертикально вверх — ровно там, где bpmn.io
   * рисует подпись шлюза. Подпись тогда ставится под ромб (`attachNodeLabels`).
   * Слияние в другой шлюз (`rb`) сюда не входит: там вертикали от верхнего стыка
   * нет, линия выходит справа.
   */
  gatewayHasTopExit(id, repr) {
    const gateway = repr.get(id);
    if (!gateway || !gateway.outgoing) return false;

    const source = this.elemParams.get(id);
    if (!source) return false;

    for (const flowId of gateway.outgoing) {
      const flow = repr.get(flowId);
      if (!flow) continue;
      if (this.isUpperBranchOfGateway(id, flowId)) continue;
      if (this.isGatewayId(flow.targetRef)) continue;
      const target = this.elemParams.get(flow.targetRef);
      if (target && target.r < source.r) return true;
    }
    return false;
  }
  gatewaySideLabel(repr, p, size, labelRects = []) {
    const gap = LAYOUT.visualIndent;
    const y = p.y + (p.realH || p.h) / 2 - size.height / 2;
    const candidates = [
      { x: p.x + (p.w || 0) + gap, y, width: size.width, height: size.height },
      { x: p.x - gap - size.width, y, width: size.width, height: size.height },
    ];
    const figures = this.occupiedRects();
    return candidates.find(box =>
      !this.labelCrossedByFlow(repr, box)
      && !figures.some(rect => overlaps(box, rect))
      && !labelRects.some(rect => overlaps(box, rect))) || null;
  }


  /**
   * Рамки подписей фигур своего контейнера (`node.labelPos`).
   *
   * Подпись шлюза выбирает сторону по трассам (`labelCrossedByFlow`), но текст
   * ложится на текст: у граничного события подпись стоит СПРАВА от кружка, а
   * ромб, стоящий ниже и правее, рисует свою подпись над верхним стыком. Пока
   * подписи других фигур не входили в анализ занятости, «Согласовано?» наезжало
   * на «Ответа нет два дня» (`7.txt`: 809..895 × 423..440 против
   * 802.5..870.5 × 413..443).
   *
   * Касание на `LABEL_STROKE_TOUCH` занятостью не считается: иначе решение
   * «над/под» дёргалось бы на границе в 1 px, как и в `labelCrossedByFlow`.
   */

  nodeLabelRects(repr, skipId) {
    const rects = [];
    for (const [id, elem] of repr) {
      if (id === skipId) continue;
      const label = elem.node && elem.node.labelPos;
      if (!label || !label.width) continue;
      rects.push(label);
    }
    return rects;
  }


  /**
   * Возможные посадки подписи фигуры — по ГЕОМЕТРИИ, без `labelPos`.
   *
   * `labelPos` соседа на этом шаге бывает от прежней геометрии: пассы перед
   * `clearBoundaryLabelColumns` двигали фигуры. Решение обязано быть устойчивым,
   * иначе разводка срабатывает на состоянии, которого в схеме уже нет (`4.txt`:
   * +18 px к ширине пула из-за подписи шлюза, стоявшей над ромбом до сжатия), —
   * или, наоборот, молчит там, где подписи действительно наезжают (`7.txt`).
   *
   * Позиция подписи считается так же, как её ставит `attachNodeLabels`: по
   * центру фигуры, ширина — по тексту. У шлюза посадок две (над и под ромбом),
   * и берутся обе: какую выберет правило трасс — не важно, место нужно резервировать
   * под любую. У события посадка одна — под кружком.
   */
  labelBandsOf(p) {
    const node = p && p.node;
    if (!node || !node.name) return [];
    const bands = [];
    if (String(node.tag).includes('Gateway')) {
      const size = gatewayLabelSize(node.name);
      const x = p.x + (p.w || 0) / 2 - size.width / 2;
      bands.push({ x, y: p.y - LAYOUT.gatewayLabelAbove - size.height,
        width: size.width, height: size.height });
      bands.push({ x, y: p.y + (p.realH || p.h || 0) + LAYOUT.gatewayLabelAbove,
        width: size.width, height: size.height });
    } else if (LABELED_EVENT_TAGS.has(node.tag)) {
      const size = eventLabelSize(node.name);
      const above = (p.labelsAbove || 0) > 0;
      bands.push({ x: p.x + (p.w || 0) / 2 - size.width / 2,
        y: above ? p.y - LAYOUT.eventLabelGapAbove - size.height
          : p.y + (p.realH || p.h || 0) + LAYOUT.eventLabelGap,
        width: size.width, height: size.height });
    }
    return bands;
  }

  /** Возможные посадки подписи фигуры — из `contentRect` (D62). */
  nodeLabelBands(p) {
    return this.contentRect(p).bands;
  }



  /**
   * Перекрываются ли две рамки подписей — с допуском `LABEL_STROKE_TOUCH`.
   *
   * Нулевой допуск слишком чуток: `attachNodeLabels` берёт `labelPos` соседей из
   * ПРЕДЫДУЩЕГО прохода (подписи ставятся после выбора стороны), и подпись,
   * стоявшая на полпикселя ближе, навсегда сдвигала правую часть (`4.txt`:
   * +18 px к ширине пула из-за касания, которого в готовой схеме нет).
   */
  labelsOverlap(one, two) {
    const pad = LABEL_STROKE_TOUCH;
    const a = { x: one.x + pad, y: one.y + pad,
      width: one.width - 2 * pad, height: one.height - 2 * pad };
    const b = { x: two.x + pad, y: two.y + pad,
      width: two.width - 2 * pad, height: two.height - 2 * pad };
    if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
    return overlaps(a, b);
  }


  /**
   * Пересекает ли трасса потока рамку подписи шлюза.
   *
   * Подпись шлюза стоит над ромбом (`attachNodeLabels`), и штрих может пройти по
   * ней не только от собственной верхней ветки (`gatewayHasTopExit`), но и от
   * чужой трассы. Так бывает у обводной ветки шлюза с одной объявленной веткой:
   * второй, пустой выход (см. `buildGateway`) идёт под рядом фигур, а вертикаль
   * коридора поднимается ровно по оси шлюза — то есть по оси его подписи
   * (`шлюз` → ветка со вложенным шлюзом → ветка с одиночным шлюзом: подпись «3»
   * стояла под вертикалью обводного потока и читалась перечёркнутой).
   *
   * Проверяются трассы ТОЛЬКО своего контейнера: подпись внутри подпроцесса не
   * должна зависеть от линий снаружи рамки. Касание края рамки дефектом не
   * считаем (`LABEL_STROKE_TOUCH`), иначе решение «над/под» дёргалось бы на
   * границе в 1 px.
   */
  labelCrossedByFlow(repr, box) {
    const inner = {
      x: box.x + LABEL_STROKE_TOUCH,
      y: box.y + LABEL_STROKE_TOUCH,
      width: box.width - 2 * LABEL_STROKE_TOUCH,
      height: box.height - 2 * LABEL_STROKE_TOUCH,
    };
    if (inner.width <= 0 || inner.height <= 0) return false;

    for (const [id, elem] of repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const edge = this.edgesParams.get(id);
      const points = (edge && edge.waypoints) || [];
      for (let i = 0; i + 1 < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[i + 1];
        const thin = {
          x: Math.min(x1, x2) - 0.5,
          y: Math.min(y1, y2) - 0.5,
          width: Math.abs(x2 - x1) + 1,
          height: Math.abs(y2 - y1) + 1,
        };
        if (overlaps(inner, thin)) return true;
      }
    }

    return false;
  }


  /**
   * Горизонтальные пределы рамки подписи события.
   *
   * Слева и справа — соседи по ряду в том же контейнере (подпись не налезает на
   * фигуру), а снаружи — рамка контейнера: подпись события внутри подпроцесса не
   * должна выезжать за его контур. Пока правого предела не было вовсе,
   * `bpmn_travel_booking` ставил «Поездка собрана» за правую границу подпроцесса
   * на 22 px: end-событие прижато к правому краю рамки, а подпись шире кружка.
   */
  eventLabelBounds(id, p) {
    let left  = -Infinity;
    let right = Infinity;
    for (const other of this.elemParams.values()) {
      if (!other.id || other.id === id) continue;
      if (other.spec || other.x === undefined) continue;
      if (other.r !== p.r) continue;
      if ((other.p || null) !== (p.p || null)) continue;
      const otherRight = other.x + (other.w || 0);
      if (otherRight <= p.x + 0.5) {
        left = Math.max(left, otherRight + LAYOUT.visualIndent);
      }
      if (other.x >= p.x + p.w - 0.5) {
        right = Math.min(right, other.x - LAYOUT.visualIndent);
      }
    }

    // Контур контейнера: подпроцесс рисуется рамкой, и подпись его содержимого
    // выходит за неё только если места внутри нет совсем (тогда `placeEventLabel`
    // отдаёт центр кружка — текст важнее контура).
    const parent = p.p ? this.elemParams.get(p.p) : null;
    if (parent && parent.x !== undefined) {
      left  = Math.max(left,  parent.x + LAYOUT.subProcessPaddingLeft);
      right = Math.min(right, parent.x + (parent.w || 0) - LAYOUT.subProcessPaddingRight);
    }

    return { left, right };
  }


  /**
   * Размер подписи события по месту: если в одну строку не влезает — переносим.
   *
   * Перенос считается по промежутку между пределами (`eventLabelBounds`), а не
   * по общему `eventLabelMaxWidth`: текст, которому тесно между соседом и рамкой
   * контейнера, верстается в две строки и остаётся внутри контура.
   *
   * Уже самого длинного слова не сужаем: `textBlockSize` иначе рвёт слово по
   * символам, и подпись «Поездка собрана» в узком промежутке (42 px) выходила
   * четырьмя строками по шесть букв. Тесноту, которая осталась, снимает
   * `spreadForEventLabels` — он двигает столбец под подпись.
   */
  eventLabelSizeFor(id, elem, p) {
    const size = eventLabelSize(elem.name);
    const { left, right } = this.eventLabelBounds(id, p);
    const avail = right - left;
    if (!Number.isFinite(avail) || avail < 40) return size;
    if (size.width <= avail + 0.5) return size;
    const width = Math.max(Math.floor(avail), this.longestWordWidth(elem.name));
    return eventLabelSize(elem.name, width);
  }


  /** Ширина самого длинного слова подписи — предел, ниже которого не переносим. */
  longestWordWidth(text) {
    const words = String(text === null || text === undefined ? '' : text).split(/\s+/);
    const longest = words.reduce((acc, word) => Math.max(acc, word.length), 0);
    return Math.ceil(longest * LABEL_CHAR_WIDTH);
  }


  /**
   * Рамка подписи события: по центру под кружком и внутри контура контейнера.
   *
   * Позицию выбирает не просмотрщик, а раскладка: без `dc:Bounds` bpmn.io ставит
   * текст по-своему, и «Заявка отклонена» ложилась на линию дорожки. Подпись
   * шире кружка (36 px), поэтому её центрирование поджимается по свободному
   * промежутку ряда (`eventLabelBounds`) не больше чем на `eventLabelMaxShift`;
   * если текст не влезает даже так — он верстается в две строки.
   */
  placeEventLabel(id, elem, p) {
    const { left, right } = this.eventLabelBounds(id, p);
    const size = this.eventLabelSizeFor(id, elem, p);

    const centered = p.x + p.w / 2 - size.width / 2;
    let x = centered;
    // Зажим по соседу и контуру — не больше `eventLabelMaxShift`: сильнее
    // двигать нельзя, текст читается съехавшим с события. Остаток снимает
    // `spreadForEventLabels`: он двигает столбец целиком, и подпись остаётся
    // по центру кружка.
    const maxShift = LAYOUT.eventLabelMaxShift;
    if (x + size.width > right) x = Math.max(right - size.width, centered - maxShift);
    if (x < left) x = Math.min(left, centered + maxShift);

    // Подпись не должна ложиться на вертикальный отрезок уже разложенного
    // потока (текст читался перечёркнутым). Сторона сдвига — та, где текст
    // встаёт от штрихов свободно и ближе к центру кружка. Раньше сдвиг был
    // только вправо («влево — межколоночный коридор»), и на плотной сетке
    // подпись уезжала от кружка на 60+ px, оставаясь под линией: у граничного
    // события коридор занят с обеих сторон — вертикалью своей ветки и осью
    // шлюза соседнего столбца (`bpmn_travel_booking`: «Нет ответа двое суток»
    // между `Flow_11` и верхним стыком «Согласовано?»).
    // Касание рамкой не в счёт (`LABEL_STROKE_TOUCH`): рамка не рисуется, а
    // текст стоит внутри неё.
    const labelY = p.labelsAbove
      ? p.y - LAYOUT.eventLabelGapAbove - size.height
      : p.y + (p.realH || p.h) + LAYOUT.eventLabelGap;
    const strokes = this.strokeRects(id);
    const clearOfStrokes = (candidate) => {
      const rect = {
        x: candidate + LABEL_STROKE_TOUCH,
        y: labelY,
        width: size.width - 2 * LABEL_STROKE_TOUCH,
        height: size.height,
      };
      return !strokes.some(stroke => overlaps(rect, stroke));
    };

    if (!clearOfStrokes(x)) {
      // Свободное место ищем РЯДОМ с кружком и только внутри ряда (`left..right`):
      // подпись, улетевшая на пол-схемы, читается как подпись ЧУЖОГО события.
      // Пока брался глобальный максимум по вертикалям чужих потоков, три подписи
      // событий транзакции собрались у правого края пула и легли друг на друга
      // (D45).
      const candidates = [];
      for (const stroke of strokes) {
        candidates.push(stroke.x + stroke.width + LAYOUT.visualIndent);
        candidates.push(stroke.x - LAYOUT.visualIndent - size.width);
      }
      const inRow = (candidate) =>
        (!Number.isFinite(left) || candidate >= left - 0.5) &&
        (!Number.isFinite(right) || candidate + size.width <= right + 0.5);
      const byDistance = (a, b) => Math.abs(a - centered) - Math.abs(b - centered);
      const near = candidates.filter(inRow).sort(byDistance);
      const free = near.find(clearOfStrokes);
      if (free !== undefined) {
        x = free;
      } else if (near.length) {
        // Рядом свободного места нет — подпись остаётся максимально близко:
        // пересечение со штрихом видно и лечится раскладкой, «подпись без
        // события» — нет.
        x = near[0];
      }
    }

    return {
      x,
      y: labelY,
      width: size.width,
      height: size.height,
    };
  }


  calcElemsCoords(repr, grid, processId) {
    let subprocessShiftLeft = 0;
    let subprocessShiftTop = 0;

    if (processId) {
      const parentParams = this.elemParams.get(processId);
      if (parentParams) {
        subprocessShiftLeft = (parentParams.x || 0) + LAYOUT.subProcessPaddingLeft;
        subprocessShiftTop  = (parentParams.y || 0) + LAYOUT.subProcessPaddingTop;
      }
    }

    // Ряд, в котором у кого-то есть артефакты, раньше выравнивался по НИЗУ
    // фигур: низ события (36) и задачи (80) совпадал, а центры расходились на
    // половину разницы высот — и поток между ними рисовался наклонной линией.
    // Выравниваем по центру общей полосы ряда: горизонтальная стрелка остаётся
    // горизонтальной при любой разнице высот фигур.
    const rowRealH = new Map();
    // D94: полоса ряда ребёнка подпроцесса. Клетка несёт ВЕРХНИЙ резерв
    // (`artifactsH`, `labelsAbove`, `labelsH`) и НИЖНИЙ (`artifactsBelow`,
    // `labelsBelow`); полоса прижата к низу клетки, поэтому раньше нижний
    // резерв поднимал фигуру на свою высоту и оставлял над ней пустую полосу
    // (в «Согласовать смету» — 97 px над «Проверить смету»). В корневой сетке
    // этот сдвиг снимает нормализация пула по контенту (`updatePool`), а рамка
    // подпроцесса считается по сумме рядов и не нормализуется — поэтому для
    // детей подпроцесса полосу ставит только верхний резерв, а нижний уходит
    // под фигуру (`belowH`).
    const rowAboveTop = new Map();
    const rowContentH = new Map();
    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;
      const rowParams = this.elemParams.get(id);
      if (!rowParams) continue;
      if ((rowParams.p || null) !== (processId || null)) continue;
      const realH = rowParams.realH || rowParams.h;
      rowRealH.set(rowParams.r, Math.max(rowRealH.get(rowParams.r) || 0, realH));
      const above = (rowParams.artifactsH || 0) + (rowParams.labelsAbove || 0) +
        (rowParams.labelsH || 0);
      rowAboveTop.set(rowParams.r,
        Math.max(rowAboveTop.get(rowParams.r) || 0, above + realH));
      rowContentH.set(rowParams.r,
        Math.max(rowContentH.get(rowParams.r) || 0, rowParams.h || 0));
    }

    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;

      const params = this.elemParams.get(id);
      if (!params) continue;

      // Полная клетка = content + channel: так фигура центрируется ровно как
      // до D63. `contentCols` уже посчитан и станет входом компрессора, когда
      // клетка перейдёт на фактический интервал контента.
      const cellWidth  = grid.cols[params.c - 1] || 0;
      const cellHeight = grid.rows[params.r - 1] || 0;

      const accumulatedWidth  = grid.cols.slice(0, params.c - 1).reduce((a, b) => a + b, 0);
      const accumulatedHeight = grid.rows.slice(0, params.r - 1).reduce((a, b) => a + b, 0);

      const taskH = params.realH || params.h;
      const rowH  = Math.max(rowRealH.get(params.r) || 0, taskH);

      // D94: `belowH` — нижний резерв клетки ребёнка подпроцесса; он держит
      // полосу сверху, а не поднимает фигуру. Остаток клетки (верхний резерв и
      // добавка `padLaneRows` на зазор дорожек) по-прежнему двигает полосу вниз.
      const maxContentH = rowContentH.get(params.r) || 0;
      const aboveTop = Math.max(rowAboveTop.get(params.r) || 0, rowH);
      const belowH = processId ? Math.max(0, maxContentH - aboveTop) : 0;
      const rowCenter = accumulatedHeight + cellHeight - LAYOUT.visualIndent - belowH - rowH / 2;

      // Поля клетки: рамка подписи и место под артефакты сбоку. Остаток ширины
      // клетки (если сосед по колонке шире) делится поровну — фигура остаётся
      // по центру свободного места.
      const footprint = this.xFootprint(params);
      const free = Math.max(0, cellWidth - footprint.width);

      params.x = accumulatedWidth + footprint.left + free / 2 + subprocessShiftLeft;
      params.y = rowCenter - taskH / 2 + subprocessShiftTop;
    }
  }


  calcEdges(repr) {
    for (const [id, elem] of repr) {
      if (elem.tag !== 'sequenceFlow') continue;

      const sourceParams = this.elemParams.get(elem.sourceRef);
      const targetParams = this.elemParams.get(elem.targetRef);
      if (!sourceParams || !targetParams) continue;

      const sourceIsBoundary = sourceParams.node && sourceParams.node.tag === 'boundaryEvent';

      if (sourceIsBoundary) {
        // Ветка граничного события в дорожку ВЫШЕ: кружок висит на верхней
        // грани задачи (`attachBoundaryParams`), и стрелка выходит из его
        // верхнего стыка ПЕРПЕНДИКУЛЯРНО грани — вверх по оси кружка, затем
        // горизонталь в левую грань цели (`boundaryUpRoute`). Пока стрелка
        // стартовала вбок, она уходила из верхней точки кружка по касательной.
        //
        // Пока маршрут всегда стартовал из нижнего стыка и шёл вертикально
        // вверх по оси кружка, линия проходила сквозь тело задачи, на которой
        // кружок висит.
        if (sourceParams.boundaryUp) {
          const firstWaypoint = this.getNodeHandleCoords(sourceParams.id, 't');
          this.setEdgeParams(id, this.boundaryUpRoute(firstWaypoint, targetParams), elem);
          continue;
        }

        const firstWaypoint = this.getNodeHandleCoords(sourceParams.id, 'b');
        // Вход — в БЛИЖНЮЮ к источнику грань. Граничное событие висит на нижнем
        // краю владельца, то есть правее своей цели, если ветка уходит влево:
        // вход в левую грань тянул горизонталь по ВСЕМУ телу задачи, и
        // наконечник садился на её дальний край (`bpmn_procurement`, «Сообщить
        // инициатору» под рамкой «Оформить заказ»: линия 900 px шла сквозь
        // задачу и читалась как «задача уехала влево от своей стрелки»).
        const targetRight = targetParams.x + (targetParams.w || 0);
        const targetFace = targetRight <= firstWaypoint[0] + 0.5 ? 'r' : 'l';
        const lastWaypoint  = this.getNodeHandleCoords(targetParams.id, targetFace);
        // Цель ВЫШЕ нижнего стыка: прямая вертикаль из него прошла бы СКВОЗЬ
        // собственный кружок — он висит на нижней грани владельца
        // (`attachBoundaryParams`), и отрезок вверх перечёркивает сам кружок и
        // всё, что стоит выше в его колонке (`bpmn_procurement`: «Заказ
        // отменён» → «Сообщить инициатору» шло через кружок и сквозь конечное
        // событие транзакции). Выход остаётся НОРМАЛЬЮ к грани: короткий вылет
        // вниз, затем коридор `columnGap` между рамкой и целью, затем подъём.
        // Место под вылет резервирует `reserveBoundaryBands`.
        if (targetFace === 'l' && lastWaypoint[1] < firstWaypoint[1] - 0.5) {
          const drop = firstWaypoint[1] + LAYOUT.visualIndent / 2;
          const corridor = ((sourceParams.x + (sourceParams.w || 0)) + targetParams.x) / 2;
          this.setEdgeParams(id, [
            firstWaypoint,
            [firstWaypoint[0], drop],
            [corridor, drop],
            [corridor, lastWaypoint[1]],
            lastWaypoint,
          ], elem);
          continue;
        }

        const waypoints = [
          firstWaypoint,
          [firstWaypoint[0], lastWaypoint[1]],
          lastWaypoint,
        ];
        this.setEdgeParams(id, waypoints, elem);
        continue;
      }

      const isRightShift = sourceParams.c < targetParams.c;
      const isDownShift  = sourceParams.r < targetParams.r;
      const isUpShift    = sourceParams.r > targetParams.r;

      let arrowType = 'rl';
      // Вертикаль ВВЕРХ в нижнюю грань цели (`upColumnRoute`): стык цели
      // выбирается по фактическим препятствиям в колонке, поэтому одним
      // `arrowType` не описать.
      let upColumn = false;

      const sourceIsGateway = this.isGatewayId(sourceParams.id);
      const targetHasBoundary = this.boundaryOwners.has(targetParams.id);

      // Закрывающий шлюз (слияние): первая, «верхняя» ветка входит в ЛЕВЫЙ джойнт
      // ромба, остальные — в нижний. Раньше первая ветка тоже входила в грань
      // (сверху или снизу), и на картинке слияние читалось наоборот: будто
      // верхняя ветка — такая же боковая, как нижние.
      const isFirstIntoGateway = isRightShift && this.isFirstIncomingBranch(targetParams.id, id);

      if (isFirstIntoGateway) {
        arrowType = 'rlj';
      } else if (isRightShift && isDownShift
          && (sourceIsGateway || targetHasBoundary)
          && !this.isUpperBranchOfGateway(sourceParams.id, id)) {
        arrowType = 'bl';
      } else if (isRightShift && isDownShift) {
        arrowType = 'rt';
      } else if (isRightShift && isUpShift && sourceIsGateway
          && !this.isGatewayId(targetParams.id)
          && !this.isUpperBranchOfGateway(sourceParams.id, id)) {
        // Ветка шлюза, ушедшая ВВЕРХ (обычно в дорожку другой роли). У ветвей
        // шлюза свои стыки ромба: первая выходит из ПРАВОГО, остальные — из
        // верхнего или нижнего по положению цели. Двум НЕ ПЕРВЫМ веткам
        // разрешено выходить из одного стыка (общий ствол, который потом
        // расходится) — запрещать это нельзя: вторая ветка уедет вбок и схема
        // соврёт про развилку. Пока здесь стоял `rlv`, все ветки выходили из
        // правого стыка: две стрелки стартовали из одной точки и читались как
        // одна линия с развилкой («Согласовано?»: `да` — вправо, `нет` — тоже
        // вправо и вверх).
        //
        // Слияние в другой ШЛЮЗ сюда не входит: там вход в его грань идёт по
        // вертикали, а она из центра верхней грани прошла бы сквозь ромб, —
        // остаётся правый стык (`rb`).
        arrowType = 'tl';
      } else if (isRightShift && isUpShift
          && this.isGatewayId(targetParams.id)
          && !this.isUpperBranchOfGateway(targetParams.id, id)) {
        arrowType = 'rb';
      } else if (isRightShift && isUpShift) {
        // Возврат из нижнего ряда в верхний (обычно ветка, ушедшая в дорожку
        // другой роли): вправо из правого джойнта, вертикаль в свободном
        // коридоре между столбцами, вправо в левый джойнт цели (см.
        // `upShiftRoute`). Раньше здесь стояла вертикаль сразу от правой грани:
        // она шла вплотную к фигуре источника и насквозь через подпись события,
        // в которое входит.
        //
        // Выход из ВЕРХНЕГО стыка (`tl`) здесь нельзя: у задачи верхняя грань
        // часто уже занята входящей стрелкой, и тогда две линии ложатся друг на
        // друга (`bpmn_travel_booking`: стрелка `да` входит в верх «Оформить
        // заказ», а возврат наверх стартовал ровно из этой же точки). Верхний
        // стык — привилегия ветвей шлюза, у них своя развилка и своих стрелок на
        // грани нет (см. выше).
        arrowType = 'rlv';
      } else if (this.isGatewayId(sourceParams.id)
          && this.isGatewayId(targetParams.id)
          && !this.isUpperBranchOfGateway(sourceParams.id, id)) {
        arrowType = 'bb';
      } else if (!isRightShift && isDownShift) {
        // Цель НИЖЕ и левее источника — обратный поток вниз. Выход из НИЖНЕЙ
        // грани, вход в верхнюю (`bt`): сначала горизонталь на уровне нижней грани,
        // затем вертикаль в центр верхней грани цели.
        //
        // Пока здесь стоял `tt` (верх источника → верх цели), двузвенная трасса
        // разворачивалась `orthogonalize` в Z через середину промежутка: линия
        // начиналась на ВЕРХНЕМ стыке и шла вниз СКВОЗЬ собственную фигуру. В
        // «Закупке по заявке» `Flow_26` («Приёмка и оплата» → «Оплатить счёт»)
        // выходил из верхней вершины ромба, перечёркивал тело ромба и упирался в
        // его подпись, а `Flow_29` не мог войти в тот же шлюз сверху — подпись
        // оставалась перечёркнутой и с другой стороны, потому что под ромбом
        // проходила та же линия.
        arrowType = 'bt';
      } else if (!isRightShift && isUpShift
          && Math.abs(this.getNodeHandleCoords(sourceParams.id, 't')[0]
            - this.getNodeHandleCoords(targetParams.id, 'b')[0]) < 0.5) {
        // Цель ровно НАД источником — вход в её НИЖНЮЮ грань (`upColumnRoute`).
        // Стык `tt` (верх источника → верх цели) вёл вертикаль сквозь кружок и
        // подпись самой цели; если же между ними в той же колонке стояла ещё и
        // фигура (общий правый столбец конечных событий), то и сквозь неё:
        // `Flow_32` «Gateway_4» → «Закупка завершена» проходил по «Закупке
        // отменена» и по обоим подписям этих событий.
        arrowType = 'tt';
        upColumn = true;
      } else if (!isRightShift) {
        arrowType = 'tt';
      }

      const firstWaypoint = this.getNodeHandleCoords(sourceParams.id, arrowType[0]);
      const lastWaypoint  = this.getNodeHandleCoords(targetParams.id, arrowType[1]);

      let waypoints;
      const routeSkip = new Set([sourceParams.id, targetParams.id]);
      const routeOwner = sourceParams.p || null;

      if (arrowType === 'rlj') {
        // Слияние: первая ветка входит в левый джойнт ромба, то есть СБОКУ, —
        // подход обязан быть горизонтальным (см. `jointRoute`).
        waypoints = this.jointRoute(firstWaypoint, lastWaypoint, routeOwner, routeSkip);
      } else if (arrowType === 'bl') {
        // Ветка шлюза ВНИЗ (не первая ветка, цель ниже) — всегда уголок из двух
        // звеньев: вертикаль от нижнего стыка ромба, горизонталь в левую грань
        // цели. Обход подписей здесь запрещён, как и у ветки вверх: `corridorRoute`
        // давал третье звено (КАСКО, «по рынку»: (1820,1195)→(1879.25,1195)→
        // (1879.25,1310.5)→(1934,1310.5) из-за подписи граничного события под
        // шлюзом). Перечёркивание подписи — задача её размещения, а не формы
        // трассы.
        waypoints = this.gatewayCornerRoute(firstWaypoint, lastWaypoint);
      } else if (arrowType === 'tl') {
        // Ветка шлюза вверх — всегда уголок «вверх → вправо», без обхода
        // подписей (`gatewayCornerRoute`).
        waypoints = this.gatewayCornerRoute(firstWaypoint, lastWaypoint);
      } else if (arrowType === 'rlv') {
        // Возврат в верхний ряд: три звена, вертикаль — в коридоре между
        // столбцами (`upShiftRoute`), вход в левый джойнт цели.
        waypoints = this.upShiftRoute(firstWaypoint, lastWaypoint, routeOwner, routeSkip);
      } else if (arrowType === 'rb' || arrowType === 'rt') {
        // Горизонталь от правой грани, затем вертикаль в центр горизонтальной
        // грани цели (`faceEntryRoute`: анкер — центр грани, при занятой осевой
        // линии меняется форма трассы, а не точка входа).
        waypoints = this.faceEntryRoute(firstWaypoint, lastWaypoint, targetParams,
                                        routeOwner, routeSkip);
      } else if (arrowType === 'bb') {
        const lowerRow = Math.max(sourceParams.r, targetParams.r);
        const elemsOfRow = [...this.elemParams.values()].filter(x => x.r === lowerRow && x.id);
        const elemsOfStructure = elemsOfRow.filter(e => repr.has(e.id));
        // Ряд может оказаться пустым — в подпроцессах своих узлов не видно, — и
        // reduce с `elemsOfStructure[0]` падал на undefined. Ведём напрямую.
        const largestElem = elemsOfStructure.reduce(
          (acc, x) => (this.elemParams.get(x.id).h > this.elemParams.get(acc.id).h ? x : acc),
          elemsOfStructure[0] || sourceParams);
        const lep = this.elemParams.get(largestElem.id);
        const y = lep.y + (lep.realH || lep.h) + LAYOUT.visualIndent;
        waypoints = [firstWaypoint, [firstWaypoint[0], y], [lastWaypoint[0], y], lastWaypoint];
      } else if (arrowType === 'bt') {
        // Вертикаль вниз: сначала горизонталь, потом вертикаль в верхнюю грань
        // цели. Двузвенная трасса «вертикаль → горизонталь» шла бы по оси
        // источника — ровно по подписи ромба, которая стоит под ним, когда из
        // верхнего стыка уходит ветка (`upShiftRoute`, `placeFlowLabel`).
        waypoints = this.twoSegmentRoute(firstWaypoint, lastWaypoint, true, routeOwner, routeSkip);
      } else if (upColumn) {
        // Вертикаль вверх в нижнюю грань цели, при занятой колонке — обход
        // сбоку с входом в левую грань (`upColumnRoute`).
        waypoints = this.upColumnRoute(firstWaypoint, targetParams, routeOwner, routeSkip);
      } else {
        waypoints = [firstWaypoint, lastWaypoint];
      }

      this.setEdgeParams(id, waypoints, elem);
    }
  }


  /**
   * Двухзвенная трасса «уголком»: один излом, никаких промежуточных коридоров.
   *
   * Это правило исходного алгоритма — вертикаль от грани источника и горизонталь
   * в грань цели (`bl`/`tl`/`rlv`). Стрелка читается ровно тем боком, каким
   * должна: «вниз-влево», «вниз-вправо», «вправо-вниз». Маршрут «вправо →
   * вертикаль → вправо» ставил лишний излом и разворачивал стрелку не туда.
   *
   * Слияние (`rlj`) сюда не относится: там вход в левый джойнт ромба, и подход
   * к нему считается по-своему — см. `jointRoute`.
   *
   * `corridorRoute` — только страховка: если прямая трасса перечёркивает подпись
   * фигуры, уголок сдвигается в промежуток между столбцами.
   */
  twoSegmentRoute(firstWaypoint, lastWaypoint, horizontalFirst, owner, skipIds) {
    const straight = horizontalFirst
      ? [firstWaypoint, [lastWaypoint[0], firstWaypoint[1]], lastWaypoint]
      : [firstWaypoint, [firstWaypoint[0], lastWaypoint[1]], lastWaypoint];

    return this.labelBlocked(straight, owner, skipIds)
      ? this.corridorRoute(firstWaypoint, lastWaypoint, owner, skipIds)
      : straight;
  }


  /**
   * Трасса ветки граничного события ВВЕРХ: вертикаль от верхнего стыка кружка,
   * затем горизонталь в левую грань цели.
   *
   * Кружок висит на ВЕРХНЕЙ грани задачи (`attachBoundaryParams`), значит ветка
   * выходит ПЕРПЕНДИКУЛЯРНО этой грани — вверх, по оси кружка. Пока трасса
   * начиналась горизонталью, стрелка уходила из верхнего стыка вбок, по
   * касательной к кружку (`bpmn_travel_booking`: «Нет ответа двое суток» →
   * «Напомнить руководителю» — линия из верхней точки кружка шла вправо и только
   * потом вверх). По картинке нельзя было понять, из какой грани вышел поток, а
   * горизонталь у самого кружка проходила вплотную к задаче.
   *
   * Вход — в левую грань цели: подход к ней горизонтальный, поэтому вертикаль
   * стоит на оси КРУЖКА, а не на оси цели (вертикаль по оси цели прошла бы сквозь
   * задачу-владельца или сквозь сам кружок).
   *
   * Свободное место под вертикаль и горизонталь даёт подсетка: ветка получает
   * свой номер и полосу, поэтому трасса не переигрывается на препятствиях —
   * никаких обходных звеньев здесь нет.
   */
  boundaryUpRoute(firstWaypoint, targetParams) {
    const lastWaypoint = this.getNodeHandleCoords(targetParams.id, 'l');
    return [
      firstWaypoint,
      [firstWaypoint[0], lastWaypoint[1]],
      lastWaypoint,
    ];
  }


  /**
   * Ветка шлюза (не первая, цель выше или ниже): строго уголок из двух звеньев —
   * вертикаль от верхнего/нижнего стыка ромба перпендикулярно грани, затем
   * горизонталь в левую грань цели.
   *
   * Форма зафиксирована правилом для ОБЕИХ сторон. Обход подписей здесь
   * запрещён: `corridorRoute` ставил вертикаль в свободный коридор за подписью
   * соседа, и трасса получала третье звено по `columnGap`/2 у самого ромба —
   * «вправо → вверх → вправо» (`bpmn_travel_booking`: «нет» от «Согласовано?»)
   * или «вправо → вниз → вправо» (КАСКО, «по рынку» от «Оценка достаточна?»).
   * Стрелка читалась как выходящая вбок, а не из стыка ромба.
   *
   * Перечёркивание подписи, из-за которого включался обход, — задача размещения
   * подписей (`placeEventLabel`/`spreadEventLabelsFromStrokes`), а не трассы:
   * точки входа и выхода в фигуры не двигаются.
   */
  gatewayCornerRoute(firstWaypoint, lastWaypoint) {
    return [
      firstWaypoint,
      [firstWaypoint[0], lastWaypoint[1]],
      lastWaypoint,
    ];
  }


  /**
   * Трасса возврата в верхний ряд: вправо, вверх, вправо в левый джойнт цели.
   *
   * `rlv` — единственный вид потока, который поднимается в верхнюю дорожку и
   * входит в левый джойнт: подход обязан быть горизонтальным, поэтому вертикаль
   * не может стоять на оси цели. Двузвенная трасса «вертикаль → горизонталь»
   * ставила её прямо на правую грань источника: линия шла вплотную к фигуре (на
   * картинке сливалась с её рамкой) и насквозь через подпись события, в которое
   * входит, — `placeEventLabel` вынужденно сдвигал подпись вправо, и текст
   * читался «съехавшим» с кружка (`bpmn_branch_deadend`).
   *
   * Вертикаль встаёт в свободном коридоре между столбцами (`freeCorridor`:
   * сначала по фактической геометрии, затем «сразу за источником» → середина →
   * «перед целью»). Точки входа и выхода в фигуры не меняются — приспосабливается
   * форма трассы. Отступ «штырька» — не больше половины промежутка между гранями:
   * при плотной сетке (`columnGap` 24) промежуток уже `2 * visualIndent`, и
   * фиксированный отступ падал бы на правую грань источника.
   */
  upShiftRoute(firstWaypoint, lastWaypoint, owner, skipIds) {
    const span = lastWaypoint[0] - firstWaypoint[0];

    // Промежутка на вертикаль нет (цель на той же вертикали) — работает прежний
    // уголок, иначе получился бы нулевой «штырёк».
    if (span < 2) {
      return this.twoSegmentRoute(firstWaypoint, lastWaypoint, false, owner, skipIds);
    }

    // Отступ «штырька» — не больше половины промежутка. Прежнее условие
    // (`span < 2 * visualIndent` → уголок) при `columnGap` 24 отдавало трассу
    // уголку всегда: вертикаль вставала ровно на правую грань источника и шла по
    // краю всех фигур столбца, через который поднималась (`bpmn_travel_booking`,
    // Flow_13: по граням «Вернуть заявку на доработку» и «Напомнить
    // руководителю», которые стоят в том же столбце, что и «Выписать билеты»).
    // Половина промежутка держит вертикаль посередине коридора, а ширину
    // промежутка задаёт сжатие колонок.
    const indent = Math.min(LAYOUT.visualIndent, span / 2);
    const x = this.freeCorridor([
      firstWaypoint[0] + indent,
      (firstWaypoint[0] + lastWaypoint[0]) / 2,
      lastWaypoint[0] - indent,
    ], firstWaypoint, lastWaypoint, owner, skipIds);

    return [firstWaypoint, [x, firstWaypoint[1]], [x, lastWaypoint[1]], lastWaypoint];
  }
  upColumnRoute(firstWaypoint, targetParams, owner, skipIds) {
    const bottom = this.getNodeHandleCoords(targetParams.id, 'b');
    const straight = [firstWaypoint, bottom];
    if (Math.abs(firstWaypoint[0] - bottom[0]) < 0.5
        && !this.verticalBlocked(firstWaypoint[0], bottom[1], firstWaypoint[1],
                                 owner, skipIds)) {
      return straight;
    }

    const left = this.getNodeHandleCoords(targetParams.id, 'l');
    const indent = LAYOUT.columnGap;
    const candidates = [
      left[0] - indent,
      left[0] - 2 * indent,
      firstWaypoint[0] + indent,
    ];
    const x = candidates.find(candidate => !this.verticalBlocked(candidate,
      left[1], firstWaypoint[1], owner, skipIds));

    // Обходить некуда — остаётся прямая вертикаль: трасса не должна «врать»
    // про направление потока ради обхода, которого нет.
    if (x === undefined) return straight;

    return [firstWaypoint, [x, firstWaypoint[1]], [x, left[1]], left];
  }


  /**
   * Уголок «горизонталь от правой грани → вертикаль в центр верхней (нижней) грани»
   * цели (`rt`/`rb`).
   *
   * Точка входа — центр грани, и она не двигается никогда: сдвинутая вдоль грани
   * стрелка читается как вход в угол блока («да» входила в 18 px от правого
   * угла «Оформить заказ поставщику»). Если осевая линия колонки занята подписью
   * соседнего события или фигурой между рядами, меняется не анкер, а **форма
   * трассы**: вертикаль уходит в свободный коридор между столбцами, и поток
   * входит в левую грань цели по её центру (`corridorRoute` — три звена, тот же
   * приём, что в `jointRoute`).
   */
  faceEntryRoute(firstWaypoint, lastWaypoint, targetParams, owner, skipIds) {
    const straight = [firstWaypoint, [lastWaypoint[0], firstWaypoint[1]], lastWaypoint];
    if (!this.labelBlocked(straight, owner, skipIds)) return straight;

    const sideEntry = this.getNodeHandleCoords(targetParams.id, 'l');
    return this.corridorRoute(firstWaypoint, sideEntry, owner, skipIds);
  }


  /**
   * Вход в левый джойнт закрывающего шлюза (`rlj`).
   *
   * Первая (верхняя) ветка слияния входит в ромб СБОКУ — в левую вершину, — и
   * подход к ней обязан быть горизонтальным. Пока источник стоит в одной дорожке
   * с шлюзом, это одна горизонталь. Но узел ветки часто смещён вверх или вниз
   * (своя роль → своя дорожка): тогда двузвенная трасса «горизонталь →
   * вертикаль» приходила в вершину СНИЗУ или СВЕРХУ — вертикаль шла вдоль левого
   * края ромба и упиралась в джойнт, а стрелка читалась как вход в грань, то есть
   * как боковая ветка, которой она не является.
   *
   * Это отдельный случай — три звена: вправо, вертикаль в свободном коридоре
   * между столбцами, вправо в вершину. Других веток слияния правило не касается:
   * они входят в верхнюю или нижнюю грань (`rb`/`bl`) и остаются двузвенными.
   *
   * Коридор ищется всегда, когда есть смещение по вертикали: «места на коридор
   * нет» больше не повод входить в вершину снизу — вертикаль вдоль левого края
   * ромба читается как вход в грань. Свободное место ищет `freeCorridor` по
   * фактическим препятствиям, а не по фиксированным отступам.
   */
  jointRoute(firstWaypoint, lastWaypoint, owner, skipIds) {
    if (Math.abs(firstWaypoint[1] - lastWaypoint[1]) < 0.5) {
      return [firstWaypoint, lastWaypoint];
    }

    // Коридор — ближе к цели: последний отрезок получается коротким «штырьком»
    // в вершину, а длинная вертикаль стоит между фигурами. Коридор «сразу за
    // источником» уводил бы вертикаль вплотную к нему и растягивал нижнюю
    // горизонталь на весь промежуток до ромба.
    const x = this.freeCorridor([
      lastWaypoint[0] - LAYOUT.columnGap,
      (firstWaypoint[0] + lastWaypoint[0]) / 2,
      firstWaypoint[0] + LAYOUT.columnGap,
    ], firstWaypoint, lastWaypoint, owner, skipIds);

    return [firstWaypoint, [x, firstWaypoint[1]], [x, lastWaypoint[1]], lastWaypoint];
  }


  /**
   * Перечёркивает ли трасса подпись фигуры.
   *
   * Подпись события висит под кружком, подпись шлюза — над ромбом: вертикальный
   * отрезок соседнего потока проходит прямо по тексту («Оплата» под ловящим
   * событием оказывалась под стрелкой от «Отмены»). Проверяются только подписи
   * фигур своего контейнера: сами фигуры и рамки подпроцессов прямой маршрут
   * «от грани источника в грань цели» не задевает по построению, и лишняя
   * проверка только гнала бы трассу в коридор без причины.
   */
  labelBlocked(waypoints, owner, skipIds) {
    for (let i = 0; i + 1 < waypoints.length; i++) {
      const [x1, y1] = waypoints[i];
      const [x2, y2] = waypoints[i + 1];
      const isVertical = Math.abs(x1 - x2) < 0.5;

      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec) continue;
        if (skipIds && skipIds.has(p.id)) continue;
        if ((p.p || null) !== (owner || null)) continue;

        const label = p.node && p.node.labelPos;
        if (!label || !label.width) continue;

        const hit = isVertical
          ? x1 > label.x + 0.5 && x1 < label.x + label.width - 0.5
            && Math.min(y1, y2) < label.y + label.height - 0.5
            && Math.max(y1, y2) > label.y + 0.5
          : y1 > label.y + 0.5 && y1 < label.y + label.height - 0.5
            && Math.min(x1, x2) < label.x + label.width - 0.5
            && Math.max(x1, x2) > label.x + 0.5;
        if (hit) return true;
      }
    }

    return false;
  }


  /**
   * Трасса «вправо → вертикаль → вправо» в левую грань цели.
   *
   * Страховка для `labelBlocked`: вертикаль ставится в один из трёх коридоров —
   * сразу за столбцом источника, прямо перед целью или посередине. Берётся
   * первый, который не режет фигуры, их подписи и рамки подпроцессов:
   * «сразу за источником» годится для соседних столбцов, «перед целью» — когда
   * между ними лежит подпроцесс (`Flow_14` в `bpmn_layout_hard` иначе шёл
   * сквозь рамку «Проектирование»).
   */
  corridorRoute(firstWaypoint, lastWaypoint, owner, skipIds) {
    const indent = LAYOUT.columnGap;
    const span = lastWaypoint[0] - firstWaypoint[0];

    // Кандидаты — только там, где остаётся место на подход к цели: коридор
    // вплотную к её грани давал вход сверху в левую грань (стрелка «ставит
    // точку» в середину грани) и лишнюю точку трассы.
    const corridors = [];
    if (span >= 2 * indent) {
      corridors.push(firstWaypoint[0] + indent);
      corridors.push(lastWaypoint[0] - indent);
    }
    corridors.push((firstWaypoint[0] + lastWaypoint[0]) / 2);

    const x = this.freeCorridor(corridors, firstWaypoint, lastWaypoint, owner, skipIds);
    return [firstWaypoint, [x, firstWaypoint[1]], [x, lastWaypoint[1]], lastWaypoint];
  }


  /**
   * Первый свободный коридор из списка кандидатов.
   *
   * Кандидаты «по правилу» (за источником → середина → перед целью) задают
   * приоритетное место вертикали. Если все они заняты фигурами и подписями,
   * коридор ищется по фактической геометрии (`freeCorridorsByGeometry`):
   * промежуток между столбцами делят границы препятствий, и вертикаль встаёт в
   * середину свободного участка. Трасса остаётся ортогональной, а точки входа и
   * выхода в фигуры не двигаются — приспосабливается только форма трассы.
   */
  freeCorridor(candidates, firstWaypoint, lastWaypoint, owner, skipIds) {
    const indent = LAYOUT.columnGap;

    // Середина свободного промежутка — самый устойчивый вариант: вертикаль не
    // прижимается ни к фигуре, ни к подписи.
    const derived = this.freeCorridorsByGeometry(firstWaypoint, lastWaypoint, owner, skipIds);
    if (derived.length) return derived[derived.length - 1];   // ближайший к цели

    const inRange = candidates.filter(x => x > firstWaypoint[0] + 0.5
      && x < lastWaypoint[0] - 0.5);

    const free = inRange.find(x => !this.verticalBlocked(x, firstWaypoint[1],
      lastWaypoint[1], owner, skipIds));
    if (free !== undefined) return free;

    return Math.min(firstWaypoint[0] + indent, (firstWaypoint[0] + lastWaypoint[0]) / 2);
  }


  /**
   * Свободные коридоры по фактическим препятствиям.
   *
   * Прямоугольники фигур, их подписей и артефактов, попавшие в полосу перехода,
   * режут промежуток между источником и целью на свободные участки. Возвращаются
   * середины участков шириной не меньше `visualIndent`, по возрастанию X.
   *
   * Это и есть «сначала размеры, потом стрелки»: раскладка уже расставила клетки,
   * подписи и отступы, поэтому маршрут выбирает свободное место, а не сдвигает
   * точки входа в фигуры.
   */
  freeCorridorsByGeometry(firstWaypoint, lastWaypoint, owner, skipIds) {
    const left = firstWaypoint[0] + 0.5;
    const right = lastWaypoint[0] - 0.5;
    const top = Math.min(firstWaypoint[1], lastWaypoint[1]);
    const bottom = Math.max(firstWaypoint[1], lastWaypoint[1]);

    const edges = [left, right];
    for (const p of this.elemParams.values()) {
      if (!p.id || p.spec || p.x === undefined || p.y === undefined) continue;
      if (skipIds && skipIds.has(p.id)) continue;
      if ((p.p || null) !== (owner || null)) continue;

      const height = (p.realH || p.h || 0) + (p.artifactsH || 0);
      const boxes = [{
        x: p.x, width: p.w || 0,
        y: p.y - (p.artifactsH || 0), height,
      }];
      const label = p.node && p.node.labelPos;
      if (label && label.width) boxes.push(label);

      for (const box of boxes) {
        if (box.y + box.height < top + 0.5 || box.y > bottom - 0.5) continue;
        edges.push(box.x, box.x + box.width);
      }
    }

    edges.sort((a, b) => a - b);

    const corridors = [];
    for (let i = 0; i + 1 < edges.length; i++) {
      if (edges[i + 1] - edges[i] < LAYOUT.visualIndent) continue;
      const x = (edges[i] + edges[i + 1]) / 2;
      if (x <= left || x >= right) continue;
      if (corridors.includes(x)) continue;
      if (this.verticalBlocked(x, firstWaypoint[1], lastWaypoint[1], owner, skipIds)) continue;
      corridors.push(x);
    }
    return corridors.sort((a, b) => a - b);
  }


  /** Мешает ли что-нибудь вертикальному отрезку `x` от `y1` до `y2`. */
  verticalBlocked(x, y1, y2, owner, skipIds) {
    const top = Math.min(y1, y2);
    const bottom = Math.max(y1, y2);

    for (const p of this.elemParams.values()) {
      if (!p.id || p.spec || p.x === undefined || p.y === undefined) continue;
      if (skipIds && skipIds.has(p.id)) continue;
      if ((p.p || null) !== (owner || null)) continue;

      const height = (p.realH || p.h || 0) + (p.artifactsH || 0);
      const top1 = p.y - (p.artifactsH || 0);
      const crossesShape = x > p.x + 0.5 && x < p.x + (p.w || 0) - 0.5
        && top < top1 + height - 0.5 && bottom > top1 + 0.5;
      if (crossesShape) return true;

      const label = p.node && p.node.labelPos;
      if (label && label.width) {
        const crossesLabel = x > label.x + 0.5 && x < label.x + label.width - 0.5
          && top < label.y + label.height - 0.5 && bottom > label.y + 0.5;
        if (crossesLabel) return true;
      }
    }

    return false;
  }


  /**
   * Трасса потока и плашка его подписи.
   *
   * `label` остаётся точкой (её двигает `optimizeLayout`), `labelBox` — полная
   * рамка для DI: bpmn.io рисует подпись строго по ней.
   */
  setEdgeParams(id, waypoints, elem) {
    const route = simplifyWaypoints(orthogonalize(waypoints));
    const labelBox = this.placeFlowLabel(id, elem, route);
    this.edgesParams.set(id, {
      waypoints: route,
      label: labelBox
        ? [labelBox.x, labelBox.y]
        : [route[0][0] + LAYOUT.edgeLabelOffsetX, route[0][1] + LAYOUT.edgeLabelOffsetY],
      labelBox,
    });
  }


  /**
   * Номер ветви шлюза по порядку сверху вниз.
   *
   * Подписи ветвей встают столбиком в том же порядке, что и задачи веток
   * (по Y цели), а не в порядке обхода графа: иначе «w2» оказывалась ниже «w3».
   */
  gatewayBranchSlot(flowId, gatewayId) {
    const flows = [];
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
      if (elem.sourceRef !== gatewayId) continue;
      const target = this.elemParams.get(elem.targetRef);
      if (!target || target.y === undefined) continue;
      flows.push({ id, y: target.y });
    }
    flows.sort((a, b) => a.y - b.y);
    const index = flows.findIndex(item => item.id === flowId);
    return index < 0 ? 0 : index;
  }


  /**
   * Место плашки подписи потока.
   *
   * Кандидаты в порядке предпочтения: над горизонтальным сегментом по центру
   * промежутка между фигурами, под ним, те же два варианта у начала сегмента,
   * затем под трассой, над трассой и, в крайнем случае, у начала стрелки. Берётся
   * первый, который не налезает ни на фигуры, ни на резерв артефактов, ни на
   * вертикальный отрезок чужого потока: плашка, перечёркнутая стрелкой соседней
   * ветки, читается как ошибка модели (в «Закупке по заявке» подпись «нет»
   * оказывалась ровно под вертикалью «да», когда та ушла в коридор).
   */
  placeFlowLabel(id, elem, waypoints) {
    if (!elem.name) return null;

    const size = edgeLabelSize(elem.name);
    const gap = LAYOUT.edgeLabelGap;
    const gapX = LAYOUT.edgeLabelGapX;
    const box = (x, y) => ({ x, y, width: size.width, height: size.height });
    const centred = [];
    const atStart = [];
    const nearGateway = [];

    // Открывающий шлюз: подпись ветви стоит в фиксированной точке рядом с ним.
    // Горизонтальный выход — над (или под) отрезком сразу за правой гранью
    // ромба; вертикальный — справа от ромба на уровне выхода. Место под подпись
    // зарезервировано в клетке шлюза (`outgoingFlowLabelWidth`), поэтому
    // фиксированная точка не зависит от длины пролёта и не садится на линию.
    const source = this.elemParams.get(elem.sourceRef);
    if (this.isGatewayId(elem.sourceRef) && source && source.x !== undefined
        && waypoints.length >= 2) {
      const right = source.x + (source.w || 0);
      const [x1, y1] = waypoints[0];
      const [, y2] = waypoints[1];
      if (Math.abs(y1 - y2) <= 0.5) {
        // Ветвь вправо: плашка вплотную к линии и к грани ромба — «у вэйпойнта».
        const startX = Math.max(x1, right) + 2;
        nearGateway.push(box(startX, y1 - 2 - size.height));
        nearGateway.push(box(startX, y1 + 2));
      } else {
        // Ветви вниз: подпись стоит у СВОЕЙ ветки — над её горизонтальным
        // отрезком, сразу за вертикалью. Столбик у ромба — только запасной
        // вариант, если место у ветки занято.
        const x = x1 + 2;
        let branchY = null;
        for (let i = waypoints.length - 2; i >= 0; i--) {
          const [, ay] = waypoints[i];
          const [, by] = waypoints[i + 1];
          if (Math.abs(ay - by) <= 0.5) { branchY = ay; break; }
        }
        if (branchY !== null) {
          nearGateway.push(box(x, branchY - 2 - size.height));
          nearGateway.push(box(x, branchY + 2));
        }

        // Ветка уходит ВВЕРХ — место подписи над ромбом, у начала ветки.
        // Столбик ниже ромба предназначен ветвям вниз; для верхней он и давал
        // подпись далеко от линии (bpmn_travel_booking: «нет» на 89 px ниже шлюза).
        if (y2 < y1) {
          nearGateway.push(box(x1 + gapX, y1 - gap - size.height));
          nearGateway.push(box(x1 - gapX - size.width, y1 - gap - size.height));
        }

        const slot = this.gatewayBranchSlot(id, elem.sourceRef);
        const step = size.height + gapX;
        for (let k = 0; k < 4; k++) {
          nearGateway.push(box(x, y1 + 2 + (slot + k) * step));
        }
        nearGateway.push(box(x, y1 - 2 - size.height));
      }
    }

    for (let i = 0; i + 1 < waypoints.length; i++) {
      const [x1, y1] = waypoints[i];
      const [x2, y2] = waypoints[i + 1];
      if (Math.abs(y1 - y2) > 0.5) continue;              // не горизонталь
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      if (right - left + 0.5 < size.width) continue;      // плашка не влезает

      const centreX = (left + right) / 2 - size.width / 2;
      centred.push(box(centreX, y1 - gap - size.height));
      centred.push(box(centreX, y1 + gap));
      atStart.push(box(left + LAYOUT.edgeLabelGapX, y1 - gap - size.height));
      atStart.push(box(left + LAYOUT.edgeLabelGapX, y1 + gap));
    }

    const xs = waypoints.map(point => point[0]);
    const ys = waypoints.map(point => point[1]);
    const middleX = (Math.min(...xs) + Math.max(...xs)) / 2;

    const candidates = nearGateway.concat(centred, atStart, [
      box(middleX - size.width / 2, Math.max(...ys) + gap),
      box(middleX - size.width / 2, Math.min(...ys) - gap - size.height),
      box(waypoints[0][0] + LAYOUT.edgeLabelOffsetX,
          waypoints[0][1] + LAYOUT.edgeLabelOffsetY),
    ]);

    const occupied = this.occupiedRects()
      .concat(this.strokeRects(id), this.flowLabelRects(id));
    for (const candidate of candidates) {
      if (!occupied.some(rect => overlaps(candidate, rect))) return candidate;
    }
    return candidates[0];
  }


  /** Уже поставленные плашки других потоков — тоже препятствие. */
  flowLabelRects(skipId) {
    const result = [];
    for (const [flowId, edge] of this.edgesParams) {
      if (flowId === skipId) continue;
      const box = edge && edge.labelBox;
      if (box) result.push(box);
    }
    return result;
  }


  /**
   * Тонкие прямоугольники вертикальных отрезков уже разложенных потоков.
   *
   * Плашка подписи не должна вставать на чужую вертикаль. Горизонтальные отрезки
   * сюда не входят: плашка садится над своей линией, а линия соседа в том же ряду
   * идёт по той же Y — проверка запретила бы любую подпись в ряду.
   */
  strokeRects(skipId) {
    const result = [];
    for (const [flowId, edge] of this.edgesParams) {
      if (flowId === skipId) continue;
      const points = (edge && edge.waypoints) || [];
      for (let i = 0; i + 1 < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[i + 1];
        if (Math.abs(x1 - x2) > 0.5) continue;
        result.push({
          x: x1 - 0.5, y: Math.min(y1, y2), width: 1, height: Math.abs(y2 - y1),
        });
      }
    }
    return result;
  }


  /** Прямоугольники, занятые фигурами, их артефактами и подписями шлюзов. */
  occupiedRects() {
    const result = [];
    for (const p of this.elemParams.values()) {
      if (!p.id || p.x === undefined || p.y === undefined) continue;
      if (p.spec) continue;   // дорожки и laneSet
      // Рамка подпроцесса — контейнер, а не препятствие: его содержимое живёт в
      // тех же координатах и проверяется отдельными прямоугольниками. Пока
      // рамка считалась препятствием, подпись потока внутри подпроцесса не
      // находила свободного места и падала в последний вариант — поверх ромба.
      if (p.node && isSubProcessTag(p.node.tag)) continue;
      // D62: фигура, резерв артефактов над ней и поставленная подпись — одним
      // ответом `contentRect`, без отдельных чтений `artifactsH`/`labelPos`.
      result.push(...this.contentRect(p).occupied);
    }
    return result;
  }


  /**
   * Раздвигает столбцы под подписи потоков.
   *
   * Подпись висит в промежутке между фигурами: если промежуток уже плашки,
   * сдвигаем весь столбец цели и всё, что правее, — фигуры не растягиваются,
   * а схема становится шире ровно на столько, чтобы текст не наезжал.
   */
  spreadForFlowLabels(repr, processId) {
    const owner = processId || null;

    for (const [, elem] of repr) {
      if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if ((source.p || null) !== owner || (target.p || null) !== owner) continue;
      if (source.r !== target.r || (target.c || 0) <= (source.c || 0)) continue;
      if (source.x === undefined || target.x === undefined) continue;

      const need = edgeLabelSize(elem.name).width + 2 * LAYOUT.edgeLabelGapX;
      const gap = target.x - (source.x + (source.w || 0));
      if (gap + 0.5 >= need) continue;

      const dx = need - gap;
      const moving = [];
      for (const p of this.elemParams.values()) {
        if (!p.id || p.x === undefined) continue;
        if ((p.p || null) !== owner) continue;
        if ((p.c || 0) < (target.c || 0)) continue;
        moving.push(p);
      }
      this.shiftSuffixX(moving, dx);
    }
  }

  /**
   * Подпись события не должна упираться в вертикаль возвратного потока.
   *
   * Подпись стоит по центру под кружком, а её ширина заметно больше кружка
   * (36 px). Вертикальный отрезок потока, который возвращается из нижней дорожки
   * в верхнюю, идёт по коридору между столбцами — ровно через полосу подписи.
   * `placeEventLabel` в этом случае сдвигает подпись вправо от вертикали, и текст
   * читается «съехавшим» с события (`bpmn_branch_deadend`: «Закупка завершена»
   * стояла на 19 px правее центра кружка, «Заявка отклонена» — на 22).
   *
   * Правило то же, что у соседа слева в `spreadForEventLabels`: двигается не
   * подпись, а столбец события — на столько, чтобы центрированная подпись встала
   * от вертикали на `visualIndent`. Трассы и подписи пересчитываются вызывающим
   * кодом: коридор возврата зависит от координат события.
   */
  spreadEventLabelsFromStrokes(repr, processId) {
    const owner = processId || null;
    let shifted = false;

    for (const [id, elem] of repr) {
      if (!LABELED_EVENT_TAGS.has(elem.tag)) continue;
      if (!elem.name) continue;
      const p = this.elemParams.get(id);
      if (!p || p.x === undefined) continue;
      if ((p.p || null) !== owner) continue;

      const size = eventLabelSize(elem.name);
      const rect = {
        x: p.x + (p.w || 0) / 2 - size.width / 2,
        y: p.labelsAbove
          ? p.y - LAYOUT.eventLabelGapAbove - size.height
          : p.y + (p.realH || p.h) + LAYOUT.eventLabelGap,
        width: size.width,
        height: size.height,
      };

      let dx = 0;
      for (const stroke of this.strokeRects(id)) {
        if (!overlaps(rect, stroke)) continue;
        dx = Math.max(dx, stroke.x + stroke.width + LAYOUT.visualIndent - rect.x);
      }
      if (dx <= 0.5) continue;

      const moving = [];
      for (const other of this.elemParams.values()) {
        if (!other.id || other.x === undefined) continue;
        if (other.spec) continue;
        if ((other.p || null) !== owner) continue;
        if ((other.c || 0) < (p.c || 0)) continue;
        moving.push(other);
      }
      this.shiftSuffixX(moving, dx);
      shifted = true;
    }

    return shifted;
  }


  getNodeHandleCoords(nodeId, handleType) {
    const p = this.elemParams.get(nodeId);
    if (!p) return [0, 0];
    const h = p.realH || p.h;
    if (handleType === 'r') return [p.x + p.w, p.y + h / 2];
    if (handleType === 'l') return [p.x, p.y + h / 2];
    if (handleType === 'b') return [p.x + p.w / 2, p.y + h];
    if (handleType === 't') return [p.x + p.w / 2, p.y];
    return [0, 0];
  }

  // Шлюз определяется по тегу, а не по виду идентификатора: при явном `.ид`
  // (`шлюз = Развилка .ид Проверка`) в id нет «Gateway», и раскладка переставала
  // видеть в узле шлюз — стрелки шли как к обычной задаче, ветки наезжали.
  isGatewayId(id) {
    const params = this.elemParams.get(id);
    const node = (params && params.node) || this.nodesById.get(id);
    if (node && node.tag) return String(node.tag).includes('Gateway');
    return id.includes('Gateway');
  }

  isUpperBranchOfGateway(gatewayId, flowId) {
    const tryIn = (repr) => {
      const gateway = repr.get(gatewayId);
      if (!gateway) return null;
      const outFlows = gateway.outgoing.map(fid => repr.get(fid)).filter(Boolean);
      if (!outFlows.length) return null;
      const withBranch = outFlows.map(f => {
        const t = repr.get(f.targetRef);
        return { flowId: f.id, branch: (t && t.branch !== undefined) ? t.branch : Infinity };
      });
      const minBranch = Math.min(...withBranch.map(x => x.branch));
      const upper = withBranch.find(x => x.branch === minBranch);
      return upper ? upper.flowId : null;
    };

    let res = tryIn(this.repr);
    if (res) return res === flowId;
    for (const sp of this.subprocesses) {
      res = tryIn(sp.repr);
      if (res) return res === flowId;
    }
    return false;
  }


  /**
   * Первая (верхняя) ветка среди ВХОДЯЩИХ потоков закрывающего шлюза.
   *
   * У открывающего шлюза ветки нумеруются по исходящим потокам
   * (`isUpperBranchOfGateway`), у закрывающего их нет — там ветки различаются по
   * номеру ветки ИСТОЧНИКА: первая ветка (`.да`) получает меньший номер, чем
   * остальные. Если номера не проставлены, «первой» считаем первую в списке
   * входящих: порядок в модели совпадает с порядком разметки.
   */
  isFirstIncomingBranch(gatewayId, flowId) {
    const tryIn = (repr) => {
      const gateway = repr.get(gatewayId);
      if (!gateway) return null;
      const inFlows = (gateway.incoming || []).map(fid => repr.get(fid)).filter(Boolean);
      if (inFlows.length < 2) return null;      // не слияние
      const numbered = inFlows.map(f => {
        const source = repr.get(f.sourceRef);
        return {
          flowId: f.id,
          branch: (source && source.branch !== undefined) ? source.branch : Infinity,
        };
      });
      const minBranch = Math.min(...numbered.map(x => x.branch));
      return minBranch === Infinity ? inFlows[0].id : numbered.find(x => x.branch === minBranch).flowId;
    };

    let res = tryIn(this.repr);
    if (res) return res === flowId;
    for (const sp of this.subprocesses) {
      res = tryIn(sp.repr);
      if (res) return res === flowId;
    }
    return false;
  }


  /**
   * D21: убирает вертикальные полосы, в которых нет ни фигур, ни подписей.
   *
   * Работает по фактическим координатам, а не по `grid.cols`: к этому моменту
   * `realignByLogicalColumns` / `resolveColumnOverlaps` / `spreadFor*` уже
   * двигали фигуры, и границы сетки могли разойтись с геометрией. Полоса
   * определяется как промежуток между объединёнными интервалами содержимого;
   * если он шире `columnGap`, вся часть схемы справа от полосы едет влево
   * на `ширина - columnGap`. Внутри правой части относительное положение
   * фигур не меняется — поэтому конец процесса не может «заехать» в задачу.
   *
   * Подписи шлюзов и событий входят в интервалы: иначе полоса, занятая только
   * подписью, считалась бы мёртвой, и сжатие наложило бы текст на фигуру.
   */
  /**
   * Штырёк ветки граничного события: последнее звено не короче `columnGap`.
   *
   * Ветка выходит из кружка по нормали к грани, идёт вертикалью по ОСИ КРУЖКА и
   * входит в ЛЕВУЮ грань цели горизонталью (`boundaryUpRoute` в `calcEdges`).
   * Длину этой горизонтали задаёт геометрия: ось кружка —
   * `owner.x + owner.w − boundarySize / 2 − boundaryRightShift`, а левый край
   * цели — край клетки следующей колонки. Когда они сходятся почти вплотную,
   * поворот стрелки читается точкой на фигуре, а не звеном: в
   * `notes/cases/bpmn-golden/6.txt` (`Flow_4`: «Срок приёмки истёк» →
   * «Согласовать новый срок») оставалось 8.5 px при вертикали 217 px —
   * горизонталь целиком пряталась под наконечником стрелки.
   *
   * Норма — `columnGap` (24): столько же `clearFrameColumns` требует от потока
   * из рамки подпроцесса (тот же дефект — «штырёк в единицы пикселей»), и
   * столько же читается как звено, а не как один наконечник. Дефицит снимается
   * сдвигом КОЛОНКИ: цель уходит вправо вместе со всей правой частью, как в
   * `clearBoundaryLabelColumns`, поэтому зазоры между остальными столбцами не
   * меняются, а трассы пересчитываются ниже по конвейеру (`calcEdges`).
   *
   * Вход в ПРАВУЮ грань цели (ветка вниз, цель левее кружка) сюда не входит:
   * там звено уходит влево, и «отступ» означал бы сдвиг всей левой части.
   */
  clearBoundaryPinIndent(repr) {
    const minPin = LAYOUT.columnGap;
    let changed = false;

    for (const [, elem] of repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (!source.node || source.node.tag !== 'boundaryEvent') continue;
      if (source.x === undefined || target.x === undefined) continue;

      // Ось выхода — центр кружка: по ней идёт первая вертикаль трассы.
      const axis = source.x + (source.w || LAYOUT.boundarySize) / 2;
      if (target.x < axis - 0.5) continue;

      const dx = axis + minPin - target.x;
      if (dx <= 0.5) continue;

      // Цель и вся правая часть — на дефицит: колонка отходит целиком, как в
      // `clearBoundaryLabelColumns`. Кружок и его владелец остаются левее
      // предела, иначе ветка отступала бы от собственного выхода.
      const limit = target.x - 0.5;
      const moving = [];
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined) continue;
        if (p.x >= limit) moving.push(p);
      }
      this.shiftSuffixX(moving, dx);
      changed = true;
    }

    return changed;
  }


  /**
   * Раздвигает правую часть схемы под подпись граничного события.
   *
   * Подпись стоит справа от кружка, за правой гранью задачи. Клетка задачи уже
   * шире (`contentRight`), но поздние проходы (`compactDeadColumns`,
   * `alignVisualColumns`) тянут соседнюю колонку к фигуре и снова кладут её на
   * текст. Здесь правый сосед отодвигается ровно на ширину подписи: блок задачи
   * фактически становится шире, а трассы пересчитываются после сдвига.
   */
  clearBoundaryLabelColumns(repr) {
    // Кружок обязан стоять на грани владельца. К этому проходу фигуры уже
    // двигали `pullNodesLeft`, `compactDeadColumns` и `alignVisualColumns`, а
    // `attachBoundaryParams` после них не вызывался: кружок и его подпись
    // оставались на прежнем месте, и дефицит считался по призраку — в 7.txt
    // `BoundaryEvent_1` держал 144 px лишнего сдвига правой части (кружок уже
    // на 153.5, а мерили от 291.5), и колонка «Согласовать заявку» отъезжала
    // от «Заполнить заявку» на 203 px вместо `columnGap`.
    this.attachBoundaryParams(repr);

    for (const [id, elem] of repr) {
      if (elem.tag !== 'boundaryEvent' || !elem.node || !elem.node.labelPos) continue;
      const owner = this.elemParams.get(elem.node.attachedToRef);
      if (!owner || owner.x === undefined) continue;
      // Подпись меряется по ФАКТИЧЕСКОМУ кружку, а не по `labelPos`: подпись
      // граничного события переставляется только в конце
      // (`attachBoundaryLabels`), поэтому к этому проходу она отстаёт.
      const label = elem.name
        ? this.placeBoundaryLabel(id, elem, this.elemParams.get(id))
        : null;
      const box = label || elem.node.labelPos;
      const ownerRight = owner.x + (owner.w || 0);

      let nearest = Infinity;
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined) continue;
        if (p.id === owner.id || p.id === id) continue;
        if (p.node && isSubProcessTag(p.node.tag)) continue;
        if (p.x < ownerRight - 0.5) continue;
        nearest = Math.min(nearest, p.x);
      }
      if (!Number.isFinite(nearest)) continue;

      const need = box.x + box.width + LAYOUT.visualIndent - nearest;
      if (need <= 0.5) continue;

      const moving = [];
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined) continue;
        if (p.x >= ownerRight - 0.5) moving.push(p);
      }
      this.shiftSuffixX(moving, need);
    }
  }


  /**
   * Отодвигает правую часть от правой грани подпроцесса, вдоль которой идёт
   * вертикаль потока.
   *
   * Поток из правой грани (`rt`/`rb`) выводит вертикаль на ось верхней (нижней)
   * грани цели, поэтому штырёк от рамки равен «ось цели − правая грань».
   * Колонки раскладка держит через `columnGap`, но рамка растягивается по
   * контенту (`fitSubprocessFrame`) уже ПОСЛЕ сжатия и может «доехать» до оси
   * следующей колонки: у `bpmn_travel_booking` правая грань «Забронировать
   * поездку» — 764, ось «Согласовать командировку» — 768, штырёк 4 px, и
   * вертикаль 310 px идёт вдоль рамки вплотную к ней. Линия читается второй
   * границей контейнера, а не потоком.
   *
   * Двигается не трасса и не анкер (точка входа — центр грани), а КОЛОНКА: цель
   * отходит вправо вместе со всей правой частью, и коридор снова равен
   * `columnGap` — как у обычной фигуры, где поля клетки и есть зазор между
   * колонками.
   *
   * Условие — по фактической трассе, а не по близости фигур: только рамка, у
   * которой вертикаль потока стоит ближе `columnGap`. У обычной фигуры такой
   * зазор допустим — 12 px от грани задачи читаются коридором
   * (`bpmn_branch_deadend`, `Flow_6`), у рамки линия сливается с её краем.
   *
   * Порог сдвига — левый край цели: фигура, начавшаяся левее (артефакт,
   * перекрывающий колонку), остаётся на месте, как и в
   * `clearBoundaryLabelColumns`. Возвращает `true`, если что-то сдвинулось —
   * трассы после этого надо пересчитать.
   */
  clearFrameColumns() {
    const need = LAYOUT.columnGap;
    const reprs = [this.repr, ...this.subprocesses.map(sp => sp.repr)];
    let changed = false;

    for (const repr of reprs) {
      for (const [, flow] of repr) {
        if (flow.tag !== 'sequenceFlow') continue;

        const source = this.elemParams.get(flow.sourceRef);
        const target = this.elemParams.get(flow.targetRef);
        if (!source || !target || source.x === undefined || target.x === undefined) continue;
        if (!source.node || !isSubProcessTag(source.node.tag)) continue;
        if (source.node.isExpanded === false) continue;   // свёрнутый — обычная фигура

        const edge = this.edgesParams.get(flow.id);
        const wp = edge && edge.waypoints;
        if (!wp || !wp.length) continue;

        const frameRight = source.x + (source.w || 0);
        if (Math.abs(wp[0][0] - frameRight) > 0.5) continue;   // выходит не из правой грани

        // Чем меряется коридор: вертикаль звена после выхода из рамки (уголок,
        // обход) — либо сама цель, если поток идёт прямой горизонталью. Прямой
        // поток тоже обязан начинаться справа от рамки: у выросшей рамки он
        // вырождался в огрызок влево (`3.txt`: подпроцесс → `Activity_2`).
        const corridorX = wp.length >= 3 ? wp[1][0] : target.x;
        // Вертикаль звена обязана идти в коридоре СПРАВА от рамки: не ближе
        // `columnGap` к ней и не под ней. Раньше проверялось только «не ближе»,
        // а случай «цель ушла под правый край рамки» (`corridorX <= frameRight`)
        // молча пропускался — и поток выходил огрызком ВЛЕВО под рамку. Так
        // ломался `Flow_12` в `notes/cases/bpmn-golden/4.txt` («Поездка собрана»
        // → «Согласовать командировку»), как только рамка доросла по контенту
        // (`fitSubprocessFrame`): вертикаль 768 при правом крае рамки 770.
        const dx = frameRight + need - corridorX;
        if (dx <= 0.5) continue;                          // коридор уже выдержан
        // Сдвигается вся правая часть КОЛОНКИ цели, а не «всё, что правее по
        // `x`»: порог фиксируется ДО цикла (цель — тоже фигура из `elemParams`,
        // и в цикле она уезжает вместе с правой частью; живой `target.x` рос бы
        // вместе с ней, и соседи, стоявшие левее цели по `x`, выпадали из
        // сдвига — в `7.txt` `Gateway_3` отъезжал на 198.5, а его ветки
        // «Принять товар»/«Оплатить счёт» оставались на месте, и потомок вставал
        // ЛЕВЕЕ источника). Логическая колонка добавляет к порогу тех, кто уже
        // стоит правее цели по `col`, но левее по `x`: раскладка знает, что они
        // в одной правой части, и двигает колонку целиком.
        const limit = target.x - 0.5;
        const limitCol = target.c || 0;
        const owner = source.p || null;
        for (const p of this.elemParams.values()) {
          if (!p.id || p.spec || p.x === undefined) continue;
          // Только свой уровень: содержимое подпроцессов живёт в координатах
          // своего контейнера и едет вместе с рамкой (`syncSubprocessContents`).
          // Общий сдвиг по `x` утащил бы контент из рамки — а рамка, растущая по
          // контенту (`fitSubprocessFrame`), вернула бы себе прежний зазор, и
          // штырёк остался бы тем же.
          if ((p.p || null) !== owner) continue;
          if (p.x >= limit || (p.c || 0) >= limitCol) this.shiftParamX(p, dx);
        }
        changed = true;
      }
    }

    return changed;
  }


  /**
   * Колонки раздвигаются, если их фигуры делят высоту и левый край следующей
   * ближе `prevRight + columnGap`. Первый resolveColumnOverlaps возвращён:
   * без него ветка boundary уходила влево после джойнта (7.txt, Flow_10).
   */
  resolveColumnOverlaps(repr) {
    const byCol = new Map();

    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;
      if (elem.col === undefined) continue;

      const p = this.elemParams.get(id);
      if (!p || p.x === undefined) continue;
      if (!byCol.has(elem.col)) byCol.set(elem.col, []);
      byCol.get(elem.col).push(p);
    }

    const sortedCols = [...byCol.keys()].sort((a, b) => a - b);
    const placed = [];

    for (const col of sortedCols) {
      const elems = byCol.get(col);
      let dx = 0;
      for (const e of elems) {
        const eBottom = (e.y || 0) + (e.realH || e.h || 0);
        for (const prev of placed) {
          const overlapY = Math.min(eBottom, (prev.y || 0) + (prev.realH || prev.h || 0)) -
            Math.max(e.y || 0, prev.y || 0);
          if (overlapY <= 1) continue;
          dx = Math.max(dx, prev.x + (prev.w || 0) + LAYOUT.columnGap - e.x);
        }
      }
      if (dx > 0) {
        for (const e of elems) e.x += dx;
      }
      placed.push(...elems);
    }
  }


  compactDeadColumns() {
    const threshold = LAYOUT.columnGap;
    const params = [...this.elemParams.values()].filter(
      p => p.id && !p.p && p.x !== undefined && p.w !== undefined);

    const intervals = [];
    for (const p of params) {
      // Сбоку стоящий артефакт (`.положение право/лево`) зарезервировал поля
      // клетки — это контент, сжатие не должно съесть его место.
      intervals.push([p.x - (p.artifactsLeft || 0),
                      p.x + (p.w || 0) + (p.artifactsRight || 0)]);
      const labelWidth = p.node ? this.labelWidth(p.node) : 0;
      if (labelWidth > 0) {
        const center = p.x + (p.w || 0) / 2;
        intervals.push([center - labelWidth / 2, center + labelWidth / 2]);
      }
      // Подпись граничного события — тоже контент: её полоса справа от кружка
      // не должна считаться мёртвой и сжиматься (`bpmn_travel_booking`).
      const boundaryLabel = p.node && p.node.labelPos;
      if (boundaryLabel && boundaryLabel.width) {
        intervals.push([boundaryLabel.x, boundaryLabel.x + boundaryLabel.width]);
      }
    }

    // Плашки подписей потоков — тоже контент: `spreadForFlowLabels` уже
    // зарезервировал под них промежуток, и сжатие не должно его «съесть».
    for (const edge of this.edgesParams.values()) {
      const label = edge && edge.labelBox;
      if (!label) continue;
      intervals.push([label.x, label.x + (label.width || 0)]);
    }

    // Коридор сообщения — препятствие: по этой вертикали пойдёт линия связи
    // между пулами, и сжатие не должно сдвинуть фигуры ей навстречу (D28).
    for (const corridor of this.messageCorridorsFor(null)) {
      intervals.push([corridor.x - 0.5, corridor.x + 0.5]);
    }

    // Зарезервированное место под подпись потока — тоже контент, и считать его
    // надо по **ширине текста**, а не по текущей плашке: плашка пересчитывается
    // уже после сжатия, и по «старым» рамкам сжатие съедало ровно тот промежуток,
    // который `spreadForFlowLabels` оставил под текст (`bpmn_layout_hard`,
    // Flow_1: 146 → 36, и подпись ложилась на шлюз и задачу).
    for (const [, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (source.r !== target.r || (target.c || 0) <= (source.c || 0)) continue;
      if (source.x === undefined || target.x === undefined) continue;

      const need = edgeLabelSize(elem.name).width + 2 * LAYOUT.edgeLabelGapX;
      const left = source.x + (source.w || 0);
      const right = target.x;
      if (right - left > need + 0.5) continue;

      intervals.push([left, Math.min(right, left + need)]);
    }

    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const interval of intervals) {
      const last = merged[merged.length - 1];
      if (last && interval[0] <= last[1] + 1e-6) {
        last[1] = Math.max(last[1], interval[1]);
      } else {
        merged.push([interval[0], interval[1]]);
      }
    }

    const gaps = [];
    for (let i = 0; i < merged.length - 1; i++) {
      const width = merged[i + 1][0] - merged[i][1];
      if (width > threshold + 1e-6) {
        gaps.push({ right: merged[i + 1][0], width });
      }
    }

    // Справа налево: сдвиг правой части не меняет координаты полос левее.
    for (let i = gaps.length - 1; i >= 0; i--) {
      const gap = gaps[i];
      const shift = gap.width - threshold;
      if (shift <= 0) continue;
      for (const p of params) {
        // Рамка подпроцесса едет ВМЕСТЕ со своим содержимым (`shiftParamX`):
        // иначе `syncSubprocessContents` догоняет детей только на разницу
        // `parent.x − originX`, и в рамке остаётся пустое поле сбоку.
        if (p.x >= gap.right - 1e-6) this.shiftParamX(p, -shift);
      }
    }
  }

  optimizeLayout() {
    // Исторический проход по X. Ось `rows` в `shiftElements` не включаем:
    // она двигает фигуры по устаревшим `grid.rows` и на bpmn_layout_hard
    // накладывает рамку подпроцесса на задачу. Вертикальное сжатие делает
    // `compactDeadRows` в конце конвейера — по фактическим размерам (D21).
    let col = this.grid.cols.length;
    let safety = 1000;
    while (col > 0 && safety-- > 0) {
      const prev = col;
      col = this.shiftElements(col, 'cols');
      if (col === prev) break;
    }
  }

  shiftElements(idx, axis) {
    const otherAxis = axis === 'cols' ? 'rows' : 'cols';
    const elementsToShift = [...this.filterElements(idx, axis, 'end')];
    const restEls         = [...this.filterElements(idx, axis, 'begin')];
    const dim = axis === 'cols' ? 'x' : 'y';

    const distances = [];
    for (let i = 0; i < this.grid[otherAxis].length; i++) {
      let borderShifting = { x: Infinity, y: Infinity };
      const filteredShifting = [...this.filterElements(i + 1, otherAxis, 'exact', elementsToShift)];
      if (filteredShifting.length) {
        borderShifting = filteredShifting.reduce((acc, e) => (e[dim] < acc[dim] ? e : acc));
      }

      let borderStatic = { x: 0, y: 0 };
      const filteredStatic = [...this.filterElements(i + 1, otherAxis, 'exact', restEls)];
      if (filteredStatic.length) {
        borderStatic = filteredStatic.reduce((acc, e) => (e[dim] > acc[dim] ? e : acc));
      }

      let shiftingProj = borderShifting[dim];
      if (borderShifting.add_gap) shiftingProj -= LAYOUT.gatewayGap;
      // Поля клетки под артефакты сбоку — тоже контент: иначе исторический проход
      // съедал место, зарезервированное под `.положение право/лево`, и артефакт
      // ложился на фигуру соседнего столбца. У обычных фигур оба поля нулевые,
      // поэтому их геометрия не меняется.
      if (dim === 'x') shiftingProj -= (borderShifting.artifactsLeft || 0);
      let staticProj = borderStatic[dim];
      if (borderStatic.add_gap) staticProj += LAYOUT.gatewayGap;
      if (dim === 'x') staticProj += (borderStatic.artifactsRight || 0);

      distances.push(shiftingProj - staticProj);
    }

    if (!distances.length) return Math.max(idx - 1, 0);
    const shiftValue = Math.max(Math.min(...distances) - LAYOUT.columnGap, 0);
    if (!shiftValue) return Math.max(idx - 1, 0);

    let closestShiftedDot = Infinity;
    for (const elem of elementsToShift) {
      if (elem.id) {
        elem[dim] -= shiftValue;
        // Рамка подпроцесса едет ВМЕСТЕ со своим содержимым: дети живут в
        // абсолютных координатах и в `filterElements` не попадают (там только
        // `!p.p`), а `syncSubprocessContents` догоняет их лишь на разницу
        // `parent.x − originX`. Без этого сдвиг исторического прохода оседал в
        // контенте пустым полем внутри рамки (`7.txt`: транзакция уехала на
        // 412 px влево, содержимое осталось — слева 187.5 px пустоты).
        if (this.isExpandedFrame(elem)) {
          this.shiftSubprocessContent(elem.id, dim === 'x' ? -shiftValue : 0,
            dim === 'y' ? -shiftValue : 0);
        }
        closestShiftedDot = Math.min(elem[dim], closestShiftedDot);
      } else if (!elem.is_label) {
        this.shiftSingleWaypoint(elem, shiftValue, dim);
      }
    }

    if (closestShiftedDot === Infinity) return Math.max(idx - 1, 0);
    const affectedLane = this.getLaneForCoord(closestShiftedDot, axis) + 1;
    return affectedLane >= idx ? Math.max(idx - 1, 0) : Math.max(affectedLane, 0);
  }

  getLaneForCoord(dot, axis) {
    let acc = 0;
    for (let i = 0; i < this.grid[axis].length; i++) {
      acc += this.grid[axis][i];
      if (dot < acc) return i;
    }
    return this.grid[axis].length - 1;
  }

  shiftSingleWaypoint(wpData, shiftValue, dim) {
    const edge = this.edgesParams.get(wpData.parent);
    if (!edge) return;
    const wp = edge.waypoints[wpData.idx];
    if (!wp) return;
    if (dim === 'x') edge.waypoints[wpData.idx] = [wp[0] - shiftValue, wp[1]];
    else edge.waypoints[wpData.idx] = [wp[0], wp[1] - shiftValue];
  }

  getConvertedWaypoints() {
    const result = [];
    for (const [flowId, edge] of this.edgesParams) {
      const waypoints = edge.waypoints;
      for (let i = 0; i < waypoints.length; i++) {
        const wp = waypoints[i];
        result.push({
          x: wp[0], y: wp[1], idx: i, is_label: false,
          parent: flowId, is_virtual: false, is_intermediate: false, add_gap: false,
        });
      }
      // Подпись потока — контент только когда она есть. У трассы без имени
      // `label` — служебная точка у старта (`edgeLabelOffsetX/Y`), и как
      // ограничитель она запрещала сдвигать правую часть ближе `columnGap` к
      // началу собственной трассы: `Flow_12` (`bpmn_travel_booking`) держала
      // сдвиг на 14 px, и «Согласовать командировку» не подъезжала к
      // подпроцессу.
      if (edge.labelBox) {
        result.push({
          x: edge.label[0], y: edge.label[1], is_label: true, idx: -1,
          parent: flowId, is_virtual: false, is_intermediate: true, add_gap: false,
        });
      }
    }
    return result;
  }

  /**
   * Виртуальные точки трасс — по одной на каждую полосу сетки, которую отрезок
   * пересекает **поперёк** оси сжатия.
   *
   * Точка ставится в середину полосы, на постоянной координате отрезка. Без неё
   * сжатие «проезжает» сквозь трассу: вертикаль длинного потока не держит ни
   * один ряд, и правая часть схемы уезжает влево, пока не упрётся в первое
   * препятствие, которое оказалось в её ряду. Раньше диапазон отрезка считался
   * по одной оси (`start < acc < end` — Y), а кумулята бралась по другой
   * (`grid[axis]` — X): точки вставали в случайные полосы, и вертикаль
   * `Flow_12` (`bpmn_travel_booking`) не ограничивала сдвиг правой части —
   * «Согласовать командировку» стояла на 74 px правее подпроцесса. `add_gap`
   * здесь не нужен: точка не препятствие, а координата самой трассы, и запас
   * `gatewayGap` раздувал бы зазор между колонками.
   */
  getVirtualWaypoints(axis) {
    const axisIdx = axis === 'cols' ? 0 : 1;
    const otherIdx = 1 - axisIdx;
    const axisXY = axis === 'cols' ? 'x' : 'y';
    const otherXY = axis === 'cols' ? 'y' : 'x';

    const filteredData = new Map();
    for (const [key, val] of this.edgesParams) {
      const wp = val.waypoints;
      const counts = new Map();
      for (const [x, y] of wp) {
        const v = axis === 'cols' ? x : y;
        counts.set(v, (counts.get(v) || 0) + 1);
      }
      const newWp = wp.filter(p => counts.get(axis === 'cols' ? p[0] : p[1]) > 1);
      if (newWp.length) filteredData.set(key, newWp);
    }

    const result = [];
    for (const [key, waypoints] of filteredData) {
      const coords = waypoints.map(p => p[otherIdx]);
      const start = Math.min(...coords);
      const end   = Math.max(...coords);
      const constComp = waypoints[0][axisIdx];

      let acc = 0;
      for (const bar of this.grid[otherIdx === 0 ? 'cols' : 'rows']) {
        const lower = acc;
        acc += bar;
        if (bar <= 0) continue;
        // Полосы, которые отрезок реально пересекает: точка нужна в каждой.
        if (Math.max(start, lower) >= Math.min(end, acc)) continue;
        result.push({
          is_label: false, parent: key, idx: null, add_gap: false,
          is_virtual: true, [axisXY]: constComp, [otherXY]: lower + bar / 2,
        });
      }
    }

    // Коридоры сообщений — такие же виртуальные точки: они держат вертикаль
    // свободной при сжатии по X (D28). Координата берётся из `elemParams`,
    // поэтому точка едет вместе с источником.
    if (axis === 'cols') {
      for (const corridor of this.messageCorridorsFor(null)) {
        result.push({
          is_label: false, parent: null, idx: null, add_gap: true,
          is_virtual: true, x: corridor.x, y: corridor.from,
        });

        // D56: коридор, ради которого ветка получила полосу глубины
        // (`reserveCrossedBands` → `scanMessageCorridors`), держит свободной ВСЮ
        // свою вертикаль, а не только точку у грани источника. Без точек в
        // полосах ПЕРЕСЕЧЁННЫХ рядов `optimizeLayout` схлопывает поставленную
        // полосу: коридор едет вместе с источником, и расстояние до чужой фигуры
        // ничто не удерживает — задача возвращается в тот же столбец.
        const sourceParams = this.elemParams.get(corridor.nodeId);
        if (!sourceParams || sourceParams.r === undefined) continue;
        const container = sourceParams.p || null;
        const repr = container === null ? this.repr
          : (this.subprocesses.find(sp => sp.id === container) || {}).repr;
        const sourceElem = repr ? repr.get(corridor.nodeId) : null;
        if (!sourceElem || !this.branchSlotShiftOf(sourceElem, container)) continue;

        let acc = 0;
        for (let i = 0; i < this.grid.rows.length; i++) {
          const height = this.grid.rows[i];
          const center = acc + height / 2;
          acc += height;
          if (corridor.dir === 'up' && i >= sourceParams.r - 1) continue;
          if (corridor.dir === 'down' && i <= sourceParams.r - 1) continue;
          result.push({
            is_label: false, parent: null, idx: null, add_gap: false,
            is_virtual: true, x: corridor.x, y: center,
          });
        }
      }
    }

    return result;
  }

  filterElements(idx, axis, direction, elsToFilter) {
    if (!this.grid[axis] || !this.grid[axis][idx - 1]) return [];
    const axisXY = axis === 'cols' ? 'x' : 'y';
    const lower = this.grid[axis].slice(0, idx - 1).reduce((a, b) => a + b, 0);
    const upper = lower + this.grid[axis][idx - 1];

    const match = (x) => {
      const v = x[axisXY];
      if (direction === 'begin') return v < lower;
      if (direction === 'end')   return v >= lower;
      return lower <= v && v < upper;
    };

    if (!elsToFilter) {
      const converted = this.getConvertedWaypoints();
      const virtual   = this.getVirtualWaypoints(axis);
      return [
        // Содержимое подпроцесса живёт в координатах своего контейнера: его двигает не общая сетка процесса, а…
        ...[...this.elemParams.values()].filter(p => !p.p).filter(match),
        ...converted.filter(match),
        ...virtual.filter(match),
      ];
    }
    return elsToFilter.filter(match);
  }


  /**
   * Выравнивает содержимое **одной подколонки**: у элементов одного `c` общий
   * левый край содержимого клетки.
   *
   * Сетка нумерует подколонки ветвей отдельно (`c = (col-1)*B + branch`).
   * Раньше пасс группировал по `elem.col` и сводил подколонки **разных ветвей**
   * к одному левому краю. Визуально это давало один столбец, но `grid.cols`
   * сохранял ширину обеих подколонок — перед закрывающим шлюзом оставался
   * фантомный пустой столбец (`bpmn_join`: зазор 125 px вместо 25).
   *
   * D21: выравниваем только внутри подколонки (`c`), а не между ветками.
   * Пустые подколонки должно убирать сжатие в конце конвейера, а не схлопывание
   * разных веток в один x.
   *
   * Содержимое клетки — фигура **и её подпись**: `cellW = max(w, labelWidth)`
   * (D17). Центр колонки не годится: если в колонке стоит подпроцесс-рамка
   * (1080 px), центрирование уводит остальные ветки на пол-рамки вправо
   * (`bpmn_layout_hard`: пул шире на 360 px).
   */
  realignByLogicalColumns(repr) {
    const byCol = new Map();

    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;
      if (elem.col === undefined) continue;

      const p = this.elemParams.get(id);
      if (!p || p.x === undefined) continue;

      const key = p.c !== undefined ? p.c : elem.col;
      if (!byCol.has(key)) byCol.set(key, []);
      byCol.get(key).push({ elem, p });
    }

    for (const [, elems] of byCol) {
      if (elems.length < 2) continue;

      // Ключ выравнивания — положение фигуры в клетке **без бокового резерва**
      // под артефакт. `contentLeft` этот резерв включает (клетка шире на ширину
      // артефакта + отступ), и клетка с артефактом становилась «самой левой»:
      // остальные фигуры подколонки уезжали к её краю, а владелец артефакта
      // оставался сдвинутым вправо на пол-резерва. Столбец распадался на 54 px.
      const contentLeft = e =>
        e.x - (e.contentLeft || 0) + (e.artifactsLeft || 0);
      // Линию подколонки задают клетки без бокового артефакта: у них
      // `contentLeft` — это только отступ подписи, и их край и есть центр
      // столбца. Владелец артефакта подтягивается к этой линии, а не наоборот;
      // если артефакт есть у всех клеток подколонки — считаем по всем.
      //
      // D86: линию может задавать и рамка развёрнутого подпроцесса из соседней
      // дорожки — она на порядок шире прочих фигур (КАСКО: `Activity_9` 624 px
      // в столбце 10, где стоит и `Gateway_8`). Тогда выравнивание тянет узкую
      // фигуру к левому краю рамки, а он после сжатия колонок оказывается ЛЕВЕЕ
      // её источника по потоку: закрывающий шлюз «Клиент согласен?» уезжал на
      // 337 px влево, под собственную задачу `Activity_20` (1289), и `Flow_43`
      // шёл назад. Для такой линии увод влево ограничен правым краем
      // источников по входящим потокам (`realignFlowFloorX`).
      const plain = elems.filter(e => !e.p.artifactsLeft && !e.p.artifactsRight);
      const pool = plain.length ? plain : elems;
      let anchor = pool[0];
      for (const item of pool) {
        if (contentLeft(item.p) < contentLeft(anchor.p)) anchor = item;
      }
      const target = contentLeft(anchor.p);
      const frameLine = this.isExpandedFrame(anchor.p);

      for (const item of elems) {
        const e = item.p;
        let dx = target - contentLeft(e);
        if (Math.abs(dx) < 0.5) continue;
        if (dx < 0 && frameLine) {
          const floor = this.realignFlowFloorX(item.elem, e, repr);
          if (floor - e.x < 0) dx = Math.max(dx, floor - e.x);
        }
        if (Math.abs(dx) < 0.5) continue;
        e.x += dx;
      }
    }
  }


  /**
   * D86: левый предел выравнивания по входящим потокам.
   *
   * `realignByLogicalColumns` сводит фигуры подколонки к общему левому краю
   * клетки. Если линию задаёт развёрнутая рамка подпроцесса из соседней
   * дорожки, левый край клетки оказывается левее источника фигуры по потоку —
   * и фигура встаёт «до» своего источника (поток идёт назад). Предел — правый
   * край содержимого источника плюс зазор. Шлюз-слияние
   * (несколько входящих потоков) обязан стоять правее ВСЕХ своих ветвей,
   * поэтому здесь это жёсткое правило; узел с одним входящим потоком колонка
   * может подтянуть к общей линии без нарушения порядка (3.txt:
   * `Activity_3` 148 при `Gateway_1` 122 — принятая эталонная геометрия).
   * Источников нет — предела нет (`-Infinity`).
   */
  realignFlowFloorX(elem, p, repr) {
    const flows = (elem.incoming || [])
      .map(flowId => repr.get(flowId))
      .filter(flow => flow && repr.get(flow.sourceRef));
    if (flows.length < 2) return -Infinity;
    let floor = -Infinity;
    for (const flow of flows) {
      const source = this.elemParams.get(flow.sourceRef);
      if (!source || source.x === undefined) continue;
      floor = Math.max(floor,
        source.x + (source.w || 0) + (source.contentRight || 0) + LAYOUT.columnGap);
    }
    return floor;
  }


  /**
   * D30: промежуток между дорожками — ровно `2*contentPadding`.
   *
   * `padLaneRows` выравнивает его размерами рядов и упирается в контент: у
   * рамки подпроцесса есть резервы под артефакты/подписи, сжать ряд ниже них
   * нельзя, и между содержимым дорожек остаётся лишний зазор. Тогда разделитель
   * встаёт в середину этого зазора, и отступ дорожки получается «сверху 25,
   * снизу 18» вместо 18/18. Здесь остаток снимается сдвигом содержимого нижней
   * дорожки и всех, что ниже (рамки подпроцессов едут вместе с содержимым в
   * `syncSubprocessContents`, трассы и подписи пересчитываются после).
   */
  compactLaneGaps(process) {
    if (!process || process.lanes.length < 2) return;

    const index = new Map();
    process.lanes.forEach((lane, i) => index.set(lane.id, i));

    // Дорожка узла: явная ссылка главнее ряда. У событий/шлюзов `laneId` нет,
    // и только `p.r` относит их к полосе; у рамки подпроцесса наоборот —
    // `p.r` может быть внутренним рядом, а `laneId` задаёт дорожку.
    const laneIndexOf = (p) => {
      const explicit = p.node && p.node.laneId;
      if (explicit && index.has(explicit)) return index.get(explicit);
      const B = Math.max(1, this.numOfBrunches || 1);
      return Math.floor((((p && p.r) || 1) - 1) / B);
    };

    const spans = process.lanes.map(() => ({ top: null, bottom: null }));
    for (const p of this.elemParams.values()) {
      if (!p.id || p.spec || p.p || p.y === undefined) continue;
      const i = laneIndexOf(p);
      if (i < 0 || i >= process.lanes.length) continue;
      const top = this.contentTop(p);
      const bottom = this.contentBottom(p);
      spans[i].top = spans[i].top === null ? top : Math.min(spans[i].top, top);
      spans[i].bottom = spans[i].bottom === null ? bottom : Math.max(spans[i].bottom, bottom);
    }
    // Обводная трасса — тоже контент дорожки (D23): по ней и меряется низ.
    process.lanes.forEach((lane, i) => {
      const bypass = this.laneBypassBottom(lane);
      if (spans[i].bottom !== null) spans[i].bottom = Math.max(spans[i].bottom, bypass);
    });

    const target = 2 * LAYOUT.contentPadding;
    for (let i = 1; i < process.lanes.length; i++) {
      const upper = spans[i - 1];
      const lower = spans[i];
      if (upper.bottom === null || lower.top === null) continue;

      // Только сжимаем: если промежуток меньше нормы, его растит `padLaneRows`
      // размерами ряда, а не сдвиг контента.
      const need = (lower.top - upper.bottom) - target;
      if (need <= 0.5) continue;

      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.p || p.y === undefined) continue;
        const laneIndex = laneIndexOf(p);
        if (laneIndex < i) continue;
        p.y -= need;
      }
      for (let k = i; k < spans.length; k++) {
        if (spans[k].top !== null) spans[k].top -= need;
        if (spans[k].bottom !== null) spans[k].bottom -= need;
      }
    }
  }


  // ==== B-26/D65: подтяжка логических колонок и рядов ====

  /**
   * D65: Y-сжатие сверху-вниз.
   *
   * Идёт по дорожкам сверху вниз. Внутри дорожки ряды (`p.r`) подтягиваются к
   * верху своей дорожки: если выше в том же X-окне есть контент — до
   * `visualIndent`, если нет — до верхней границы контента дорожки. Сама
   * дорожка подтягивается к нижней границе контента предыдущей дорожки на
   * `2*contentPadding`.
   *
   * Пасс финальный (`compactRows`): до него сетка, полосы и трассы уже
   * посчитаны, после него — только финальные `attachBoundaryParams`,
   * `syncSubprocessContents` и `calcEdges`.
   */
  pullRowsTopDown(process) {
    if (!this.compactRows) return false;

    const lanesCount = (process && process.lanes.length) || 1;
    let movedAny = false;

    for (let round = 0; round < 2; round++) {
      this.pullRefreshAll();
      let moved = false;
      let floorBottom = -Infinity;

      for (let laneNo = 1; laneNo <= lanesCount; laneNo++) {
        const laneParams = this.pullLaneParams(laneNo);
        if (!laneParams.length) continue;

        const laneTop = this.pullLaneTop(laneNo);
        if (floorBottom !== -Infinity) {
          const dy = laneTop - (floorBottom + 2 * LAYOUT.contentPadding);
          if (dy > 0.5) {
            const applied = this.pullApplyYShift(laneParams, dy);
            if (applied > 0.5) moved = true;
          }
        }

        const groups = this.pullRowGroupsOfLane(laneNo);
        for (let i = 1; i < groups.length; i++) {
          const laneTopNow = this.pullLaneTop(laneNo);
          const dy = this.pullShiftForY(groups, i, laneTopNow, process);
          if (!(dy > 0.5)) continue;

          const applied = this.pullApplyYShift(groups.slice(i).flatMap(g => g.items), dy);
          if (applied > 0.5) moved = true;
        }

        floorBottom = this.pullLaneBottom(laneNo, process);
      }

      if (!moved) break;
      movedAny = true;
    }

    return movedAny;
  }


  /**
   * D65: X-сжатие слева-направо по логическим колонкам (`p.c`).
   *
   * Подтягивает суффикс `c >= k` к prefix `c < k`. Ограничения — пары коробок
   * с перекрытием по Y: зазор не меньше `columnGap` (или ширины плашки
   * пересекающего именованного потока). Если перекрытий по Y нет, колонка не
   * двигается: визуально подтягивать нечего.
   */
  pullColumnsLeft() {
    if (!this.compactRows) return false;

    let movedAny = false;
    for (let round = 0; round < 2; round++) {
      this.pullRefreshAll();
      const groups = this.pullColumnGroups();
      if (groups.length < 2) break;

      let moved = false;
      for (let i = 1; i < groups.length; i++) {
        const dx = this.pullShiftForX(groups, i);
        if (!(dx > 0.5)) continue;

        const shape = this.pullRouteShape();
        const crossings = this.pullCrossings();
        this.pullShiftParamsX(groups.slice(i).flatMap(g => g.items), dx);
        this.pullRefreshAll();
        // X-пасс допускает +1 звено: подтяжка колонки может добавить один
        // поворот соседнему возвратному потоку. Критично не пересечь фигуру —
        // это проверяет `pullCrossings`.
        const worse = this.pullRoutesWorse(shape, 1);
        const crossed = this.pullHasNewCrossings(crossings);
        if (worse || crossed) {
          this.pullShiftParamsX(groups.slice(i).flatMap(g => g.items), -dx);
          this.pullRefreshAll();
          continue;
        }
        moved = true;
      }

      if (!moved) break;
      movedAny = true;
    }
    return movedAny;
  }


  /**
   * Y-сжатие рядов внутри подпроцесса.
   *
   * Корневой `pullRowsTopDown` не видит детей: у них `p.p = sp.id`, а рамка
   * подпроцесса живёт в абсолютных координатах. В 7.txt из-за этого событие
   * «Отменить резерв» оставалось на 36 px ниже boundary-события «Резерв
   * отменён», хотя соседний ряд выше. Сжимаем ряды по фактическим коробкам
   * детей; горизонтальное соседство до `columnGap` считаем перекрытием, иначе
   * boundary-кружок, стоящий в 24 px левее, не ограничивал бы подъём.
   */
  compactSubprocessRows(sp) {
    const params = [...this.elemParams.values()].filter(p =>
      p.id && !p.spec && p.p === sp.id && p.y !== undefined);
    if (params.length < 2) return;

    const byRow = new Map();
    for (const p of params) {
      const key = p.r === undefined ? 'y' + Math.round(p.y) : p.r;
      if (!byRow.has(key)) byRow.set(key, { key, items: [] });
      byRow.get(key).items.push(p);
    }
    const groups = [...byRow.values()];
    for (const group of groups) {
      group.top = Math.min(...group.items.map(p => this.pullTop(p)));
    }
    groups.sort((a, b) => a.top - b.top || a.key - b.key);

    const parent = this.elemParams.get(sp.id);
    for (let i = 1; i < groups.length; i++) {
      const prefix = groups.slice(0, i).flatMap(g => g.items);
      const suffix = groups.slice(i).flatMap(g => g.items);
      const prefixIds = new Set(prefix.map(p => p.id));
      const prefixBoxes = this.pullBoxes(prefix)
        .concat(this.pullBoundaryBoxes(prefixIds));
      const suffixBoxes = this.pullBoxes(suffix);

      let limit = Infinity;
      for (const a of prefixBoxes) {
        for (const b of suffixBoxes) {
          // Соседство по X считаем перекрытием с допуском `columnGap`:
          // boundary-кружок стоит сбоку от события, но его низ — ближайшее
          // препятствие для подъёма.
          const overlapX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
          if (overlapX < -LAYOUT.columnGap) continue;
          limit = Math.min(limit, b.y1 - a.y2 - LAYOUT.visualIndent);
        }
      }
      if (parent) {
        const rowTop = Math.min(...groups[i].items.map(p => this.pullTop(p)));
        limit = Math.min(limit, rowTop - (parent.y + LAYOUT.contentPadding));
      }
      if (!(limit > 0.5)) continue;
      this.pullShiftParamsY(suffix, limit);
      for (let k = i; k < groups.length; k++) groups[k].top -= limit;
    }
  }


  /**
   * D88 (B-27): горизонтальное сжатие внутри развёрнутой рамки.
   *
   * Пасс включается для рамок с боковым артефактом внутри (`.положение лево /
   * право`): его резерв — часть клетки, и по фигурам зазоры выглядят вдвое
   * шире `columnGap`, а рамка держит лишнее поле справа (полу-канал последней
   * колонки + отступ подписи). Сначала колонки детей подтягиваются до
   * `columnGap` по фактическим коробкам контента, затем рамка ставится ровно
   * по bbox фигур детей + `subProcessPaddingLeft/Right` (рамка derived, а не
   * только растущая). Дети остаются на месте — `originX` синхронизируется,
   * чтобы `syncSubprocessContents` не сдвинул их второй раз; подписи и
   * граничные кружки переставляются следующими пассами. Эталоны без боковых
   * артефактов внутри рамок (3.txt, 4.txt, 7.txt) не затрагиваются.
   */
  compactSubprocessColumns(sp) {
    const params = [...this.elemParams.values()].filter(p =>
      p.id && !p.spec && p.p === sp.id && p.x !== undefined && p.y !== undefined
      && !(p.node && p.node.tag === 'boundaryEvent'));
    if (params.length < 2) return;

    const hasSideArtifact = params.some(p =>
      (p.artifactsLeft || 0) > 0.5 || (p.artifactsRight || 0) > 0.5);
    if (!hasSideArtifact) return;

    const byCol = new Map();
    for (const p of params) {
      const key = p.c === undefined ? 'x' + Math.round(p.x) : p.c;
      if (!byCol.has(key)) byCol.set(key, { key, items: [] });
      byCol.get(key).items.push(p);
    }
    const groups = [...byCol.values()];
    for (const group of groups) {
      group.left = Math.min(...group.items.map(p => p.x));
    }
    groups.sort((a, b) => a.left - b.left || a.key - b.key);

    for (let i = 1; i < groups.length; i++) {
      const prefix = groups.slice(0, i).flatMap(g => g.items);
      const suffix = groups.slice(i).flatMap(g => g.items);
      const prefixBoxes = prefix.flatMap(p => this.pullBoxes([p]));
      const suffixBoxes = suffix.flatMap(p => this.pullBoxes([p]));
      let limit = Infinity;
      for (const a of prefixBoxes) {
        for (const b of suffixBoxes) {
          const overlapY = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
          if (overlapY <= 0.5) continue;
          limit = Math.min(limit, (b.x1 - a.x2) - LAYOUT.columnGap);
        }
      }
      if (!(limit > 0.5)) continue;
      for (const p of suffix) this.shiftParamX(p, -limit);
      for (let k = i; k < groups.length; k++) groups[k].left -= limit;
    }

    const parent = this.elemParams.get(sp.id);
    if (!parent) return;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const p of params) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x + (p.w || 0));
    }
    if (minX === Infinity) return;
    const newX = minX - LAYOUT.subProcessPaddingLeft;
    const newW = maxX + LAYOUT.subProcessPaddingRight - newX;
    if (Math.abs(newX - parent.x) > 0.01 || Math.abs(newW - (parent.w || 0)) > 0.01) {
      parent.x = newX;
      parent.w = newW;
      sp.originX = parent.x;
      sp.compactFrame = true;
    }
  }


  /** Логические колонки корневого контейнера, слева-направо. */
  pullColumnGroups() {
    const byCol = new Map();
    for (const p of this.elemParams.values()) {
      if (!p.id || p.spec || p.p) continue;
      if (p.x === undefined || p.y === undefined || p.c === undefined) continue;
      if (p.node && p.node.tag === 'boundaryEvent') continue;
      if (!byCol.has(p.c)) byCol.set(p.c, { key: p.c, items: [] });
      byCol.get(p.c).items.push(p);
    }
    return [...byCol.values()].sort((a, b) => a.key - b.key);
  }


  pullShiftForX(groups, index) {
    const prefix = groups.slice(0, index).flatMap(g => g.items);
    const suffix = groups.slice(index).flatMap(g => g.items);
    const prefixIds = new Set(prefix.map(p => p.id));
    const suffixIds = new Set(suffix.map(p => p.id));

    for (const p of this.elemParams.values()) {
      if (!p.id || !p.node || p.node.tag !== 'boundaryEvent') continue;
      if (prefixIds.has(p.node.attachedToRef)) prefixIds.add(p.id);
    }

    const prefixBoxes = this.pullBoxes(prefix)
      .concat(this.pullBoundaryBoxes(prefixIds))
      .concat(this.pullFlowBoxes('cols', prefixIds, null));
    const suffixBoxes = this.pullBoxes(suffix)
      .concat(this.pullBoundaryBoxes(suffixIds))
      .concat(this.pullCrossingFlowBoxesX(prefixIds));

    const target = this.pullTargetX(groups[index].key);
    let limit = Infinity;
    for (const a of prefixBoxes) {
      for (const b of suffixBoxes) {
        const overlapY = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
        if (overlapY <= 0.5) continue;
        const gap = b.x1 - a.x2;
        const flow = a.flowLine || b.flowLine;
        let need = target;
        if (flow) {
          if (a.label || b.label) need = LABEL_STROKE_TOUCH;
          else need = LAYOUT.columnGap;
        }
        limit = Math.min(limit, gap - need);
      }
    }
    limit = Math.min(limit, this.pullFlowShiftLimitX(groups[index].key));
    return Number.isFinite(limit) ? Math.max(0, limit) : 0;
  }


  /** Целевой зазор X: `columnGap` или ширина плашки пересекающего потока. */
  pullTargetX(k) {
    let target = LAYOUT.columnGap;
    for (const [, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow' || !elem.name) continue;
      const source = this.elemParams.get(elem.sourceRef);
      const targetParams = this.elemParams.get(elem.targetRef);
      if (!source || !targetParams) continue;
      if (source.p || targetParams.p) continue;
      if (source.c === undefined || targetParams.c === undefined) continue;
      if ((source.c < k) === (targetParams.c < k)) continue;
      target = Math.max(target,
        edgeLabelSize(elem.name).width + 2 * LAYOUT.edgeLabelGapX);
    }
    return target;
  }


  /**
   * Подтяжка тупикового узла ветки влево (`.прервать-поток да` / нет
   * исходящего потока).
   *
   * Тупик не продолжает поток, но колонку делит с остальным суффиксом:
   * `pullColumnsLeft` двигает суффикс целиком, и конечное событие соседнего
   * ряда (стоящее на `columnGap` от предыдущей фигуры) блокирует сдвиг — узел
   * остаётся в глубине от своего шлюза. Здесь такой узел подтягивается сам,
   * по фактической геометрии: до ближайшего препятствия в своём ряду и до
   * плашки своего входящего потока; конечные события не двигаются.
   */
  pullDeadEndNodes() {
    if (!this.compactRows) return false;
    let moved = false;

    for (const [id, elem] of this.repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'endEvent' || elem.tag === 'startEvent' || elem.tag === 'boundaryEvent') continue;
      if (elem.outgoing && elem.outgoing.length) continue;
      if (!this.branchSlotShiftOf(elem, null)) continue;
      const p = this.elemParams.get(id);
      if (!p || p.x === undefined || p.p) continue;
      const box = this.pullBoxes([p])[0];
      if (!box) continue;

      let shift = Infinity;
      for (const other of this.elemParams.values()) {
        if (!other.id || other.spec || other.p || other.id === id) continue;
        if (other.node && other.node.tag === 'boundaryEvent') continue;
        for (const ob of this.pullBoxes([other])) {
          const overlapY = Math.min(box.y2, ob.y2) - Math.max(box.y1, ob.y1);
          if (overlapY <= 0.5) continue;
          if (ob.x2 > box.x1 + 0.5) continue;
          const need = ob.label ? LABEL_STROKE_TOUCH : LAYOUT.columnGap;
          shift = Math.min(shift, box.x1 - ob.x2 - need);
        }
      }
      for (const [, felem] of this.repr) {
        if (felem.tag !== 'sequenceFlow' || felem.targetRef !== id) continue;
        if (!felem.name) continue;
        const source = this.elemParams.get(felem.sourceRef);
        if (!source || source.x === undefined) continue;
        const need = edgeLabelSize(felem.name).width + 2 * LAYOUT.edgeLabelGapX;
        shift = Math.min(shift,
          box.x1 - (source.x + (source.w || 0)) - need);
      }
      if (!(shift > 0.5)) continue;
      this.shiftParamX(p, -shift);
      moved = true;
    }

    if (moved) this.pullRefreshAll();
    return moved;
  }


  pullShiftParamsX(params, dx) {
    for (const p of params) {
      // Развёрнутая рамка подпроцесса не двигается этим пассом: её содержимое
      // живёт в абсолютных координатах, а B-26 не сжимает подпроцессы (B-27).
      if (p.node && isSubProcessTag(p.node.tag) && p.node.isExpanded !== false) continue;
      this.shiftParamX(p, -dx);
    }
  }


  /**
   * Предел X-сдвига по рёбрам, пересекающим границу: правый поток не должен
   * стать левым. Сравниваются ФАКТИЧЕСКИЕ концы трассы, а не левый край
   * фигуры цели: стрелка из правого джойнта шлюза может идти вертикально вниз,
   * когда фигура цели уже левее источника.
   */
  pullFlowShiftLimitX(k) {
    let limit = Infinity;
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (source.p || target.p) continue;
      if (source.c === undefined || target.c === undefined) continue;
      if ((source.c < k) === (target.c < k)) continue;

      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints || route.waypoints.length < 2) continue;
      const points = route.waypoints;
      const first = points[0];
      const last = points[points.length - 1];
      const prev = points[points.length - 2];

      const sourcePrefix = source.c < k;
      const targetPrefix = target.c < k;
      if (sourcePrefix === targetPrefix) continue;

      const verticalIntoGatewayTarget = this.isGatewayId(source.id)
        && !targetPrefix && sourcePrefix
        && Math.abs(last[0] - prev[0]) <= 0.5
        && Math.abs(last[1] - prev[1]) > 0.5;

      if (verticalIntoGatewayTarget) {
        // Поток из правого джойнта шлюза вертикально вниз: второй вэйпойнт
        // держит columnGap до правого джойнта, как и до любой фигуры.
        if (last[0] >= first[0] - 0.5) {
          limit = Math.min(limit, last[0] - first[0] - LAYOUT.columnGap);
        }
        continue;
      }

      // Зазор считается по СВОЕМУ ребру: плашка «нет» соседней ветки не
      // должна запрещать подтяжку колонки из-за неразмеченного потока.
      const need = elem.name
        ? Math.max(LAYOUT.columnGap,
            edgeLabelSize(elem.name).width + 2 * LAYOUT.edgeLabelGapX)
        : LAYOUT.columnGap;
      const sourceRight = source.x + (source.w || 0);
      const targetRight = target.x + (target.w || 0);
      if (sourcePrefix && target.x >= sourceRight - 0.5) {
        limit = Math.min(limit, target.x - sourceRight - need);
      } else if (!sourcePrefix && source.x >= targetRight - 0.5) {
        limit = Math.min(limit, source.x - targetRight - need);
      }
    }
    return limit;
  }


  /**
   * Вертикальные сегменты пересекающих потоков, которые едут с suffix.
   *
   * Ребро «prefix → suffix» может иметь несколько вертикалей: у цели, в
   * коридоре, у источника. С suffix едут те, что стоят правее левой грани
   * цели (для обратного ребра — левее правой грани источника). Их и учитываем
   * как виртуальные вэйпойнты: с фигурой/рамкой зазор `columnGap`, с подписью —
   * касание `LABEL_STROKE_TOUCH`. Иначе вертикаль возврата прилипает к задаче
   * (`Flow_5` в 2.txt, `Flow_28` в 5.txt).
   */
  pullCrossingFlowBoxesX(prefixIds) {
    const result = [];
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints || route.waypoints.length < 2) continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (source.p || target.p) continue;

      const sourcePrefix = prefixIds.has(source.id);
      const targetPrefix = prefixIds.has(target.id);
      if (sourcePrefix === targetPrefix) continue;

      const targetLeft = target.x;
      const sourceRight = source.x + (source.w || 0);
      const points = route.waypoints;
      for (let i = 0; i + 1 < points.length; i++) {
        const [x1, y1] = points[i];
        const [x2, y2] = points[i + 1];
        if (Math.abs(x1 - x2) > 0.5 || Math.abs(y1 - y2) <= 0.5) continue;
        const x = x1;
        if (sourcePrefix && !targetPrefix) {
          if (x < targetLeft - 0.5) continue;
        } else {
          if (x > sourceRight + 0.5) continue;
        }
        result.push({
          x1: x - 0.5, x2: x + 0.5,
          y1: Math.min(y1, y2), y2: Math.max(y1, y2),
          flowLine: true,
        });
      }
    }
    return result;
  }


  /**
   * Точечная подтяжка цели к правому джойнту шлюза-источника.
   *
   * Общий X-пасс двигает суффикс целиком и останавливается, если хоть одна
   * пара в другой дорожке уже стоит на `columnGap` (в 5.txt это блокировало
   * задачу «4»). Здесь цель одного правого потока едет сама: вертикаль входит
   * в неё сверху, а второй вэйпойнт доводится до правого джойнта шлюза.
   * Столкновения с контентом в своём X-окне проверяются как в общем пассе.
   */
  pullGatewayFlowTargetsX() {
    let moved = false;
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (source.p || target.p) continue;
      if (!this.isGatewayId(source.id)) continue;
      if (source.c === undefined || target.c === undefined) continue;
      if ((target.c || 0) <= (source.c || 0)) continue;

      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints || route.waypoints.length < 3) continue;
      const points = route.waypoints;
      const first = points[0];
      const last = points[points.length - 1];
      const prev = points[points.length - 2];
      const sourceRight = source.x + (source.w || 0);
      if (Math.abs(first[0] - sourceRight) > 0.5) continue;      // выход не из правой грани
      if (Math.abs(last[0] - prev[0]) > 0.5) continue;           // последний отрезок не вертикаль
      if (Math.abs(last[1] - prev[1]) <= 0.5) continue;

      let shift = last[0] - (sourceRight + LAYOUT.columnGap);
      if (shift <= 0.5) continue;

      const targetBoxes = this.pullBoxes([target])
        .concat(this.pullBoundaryBoxes(new Set([target.id])));
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.p || p.id === target.id) continue;
        const boxes = this.pullBoxes([p]);
        for (const tb of targetBoxes) {
          for (const ob of boxes) {
            const overlapY = Math.min(tb.y2, ob.y2) - Math.max(tb.y1, ob.y1);
            if (overlapY <= 0.5) continue;
            if (ob.x2 > tb.x1 + 0.5) continue;                   // препятствие не слева
            const need = ob.label ? LABEL_STROKE_TOUCH : LAYOUT.columnGap;
            shift = Math.min(shift, tb.x1 - ob.x2 - need);
          }
        }
      }
      if (shift <= 0.5) continue;

      const shape = this.pullRouteShape();
      const crossings = this.pullCrossings();
      const labels = this.pullLabelCrossings();
      this.shiftParamX(target, -shift);
      this.pullRefreshAll();
      const worse = this.pullRoutesWorse(shape, 1);
      const crossed = this.pullHasNewCrossings(crossings);
      const labelCrossed = this.pullHasNewLabelCrossings(labels);
      if (worse || crossed || labelCrossed) {
        this.shiftParamX(target, shift);
        this.pullRefreshAll();
        continue;
      }
      moved = true;
    }
    return moved;
  }


  pullLaneNo(p) {
    const B = Math.max(1, this.numOfBrunches || 1);
    return Math.floor((((p && p.r) || 1) - 1) / B) + 1;
  }


  /** Верх контента узла с учётом полосы под подписи потока/шлюза. */
  pullTop(p) {
    return Math.min(this.contentTop(p), p.y - (p.labelsH || 0));
  }


  /** Низ контента узла. */
  pullBottom(p) {
    return this.contentBottom(p);
  }


  /** Узлы дорожки, которые двигаются пассом (без boundary — они едут с владельцем). */
  pullLaneParams(laneNo) {
    return [...this.elemParams.values()].filter(p =>
      p.id && !p.spec && !p.p && p.x !== undefined && p.y !== undefined
      && !(p.node && p.node.tag === 'boundaryEvent')
      && this.pullLaneNo(p) === laneNo);
  }


  pullLaneTop(laneNo) {
    const params = this.pullLaneParams(laneNo);
    return params.length ? Math.min(...params.map(p => this.pullTop(p))) : Infinity;
  }


  pullLaneBottom(laneNo, process) {
    const params = this.pullLaneParams(laneNo);
    let bottom = params.length ? Math.max(...params.map(p => this.pullBottom(p))) : -Infinity;
    if (process && process.lanes && process.lanes[laneNo - 1]) {
      const bypass = this.laneBypassBottom(process.lanes[laneNo - 1]);
      if (bypass > 0) bottom = Math.max(bottom, bypass);
    }
    return bottom;
  }


  /** Логические ряды одной дорожки, сверху вниз. */
  pullRowGroupsOfLane(laneNo) {
    const byRow = new Map();
    for (const p of this.pullLaneParams(laneNo)) {
      const key = p.r === undefined ? 'y' + Math.round(p.y) : p.r;
      if (!byRow.has(key)) byRow.set(key, { key, items: [] });
      byRow.get(key).items.push(p);
    }
    const groups = [...byRow.values()];
    for (const group of groups) {
      group.top = Math.min(...group.items.map(p => this.pullTop(p)));
    }
    groups.sort((a, b) => a.top - b.top || a.key - b.key);
    return groups;
  }


  /** Сдвиг набора узлов по Y вверх на `dy` (положительное — вверх). */
  pullShiftParamsY(params, dy) {
    for (const p of params) this.shiftParamY(p, -dy);
  }


  /**
   * Применить максимально возможный безопасный подъём набора по Y.
   *
   * Полный сдвиг часто упирается в исходящую трассу: у задачи «1» в 5.txt
   * `Flow_33` идёт горизонталью ниже задач «2»/«3», и при подъёме на всю
   * свободную полосу линия проходит сквозь них. Раньше пасс откатывал сдвиг
   * целиком, хотя задача могла подняться до момента, когда линия встаёт в
   * `visualIndent` под задачами. Здесь ищется граница бинарным поиском:
   * проверяем сдвиг, откатываем, сужаем интервал. Так «виртуальные» точки
   * маршрута подходят к препятствию на минимальный допустимый зазор, а не
   * запрещают движение вовсе.
   *
   * Возвращает фактически применённый сдвиг (0 — места нет).
   */
  pullApplyYShift(params, dy) {
    const shape = this.pullRouteShape();
    const crossings = this.pullCrossings();
    const clearances = this.pullFlowClearances();
    const moving = new Set(params.map(p => p.id));

    const tryShift = (amount) => {
      this.pullShiftParamsY(params, amount);
      this.pullRefreshAll();
      const ok = !this.pullRoutesWorse(shape)
        && !this.pullHasNewCrossings(crossings)
        && !this.pullHasNewClearances(clearances)
        && !this.pullBoundaryJointTooClose(moving);
      this.pullShiftParamsY(params, -amount);
      this.pullRefreshAll();
      return ok;
    };

    if (tryShift(dy)) {
      this.pullShiftParamsY(params, dy);
      this.pullRefreshAll();
      return dy;
    }

    let low = 0;
    let high = dy;
    let best = 0;
    for (let i = 0; i < 10; i++) {
      const mid = (low + high) / 2;
      if (tryShift(mid)) {
        best = mid;
        low = mid;
      } else {
        high = mid;
      }
    }

    if (best <= 0.5) return 0;
    this.pullShiftParamsY(params, best);
    this.pullRefreshAll();
    return best;
  }


  /**
   * Пары «трасса × фигура», которые сейчас пересекаются.
   *
   * Критерий тот же, что в `reserveCrossedBands`: свой контейнер, без источника
   * и цели, рамка подпроцесса — не препятствие. Нужен, чтобы сжатие не
   * «сажало» вертикаль возвратного потока на фигуру, не добавляя звеньев.
   */
  pullCrossings() {
    const result = new Set();
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints) continue;
      const source = this.elemParams.get(elem.sourceRef);
      if (!source) continue;
      const container = source.p || null;

      for (let i = 0; i + 1 < route.waypoints.length; i++) {
        const from = route.waypoints[i];
        const to = route.waypoints[i + 1];
        const thin = {
          x: Math.min(from[0], to[0]) - 0.5,
          y: Math.min(from[1], to[1]) - 0.5,
          width: Math.abs(to[0] - from[0]) + 1,
          height: Math.abs(to[1] - from[1]) + 1,
        };

        for (const params of this.elemParams.values()) {
          if (!params.id || params.x === undefined) continue;
          if (params.id === elem.sourceRef || params.id === elem.targetRef) continue;
          if ((params.p || null) !== container) continue;
          if (isSubProcessTag(params.node && params.node.tag)) continue;

          const rect = {
            x: params.x + 1,
            y: params.y + 1,
            width: (params.w || 0) - 2,
            height: (params.realH || params.h || 0) - 2,
          };
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (!overlaps(rect, thin)) continue;
          result.add(id + '|' + params.id);
        }
      }
    }
    return result;
  }


  /** Появились ли после сдвига новые пары «трасса × фигура». */
  pullHasNewCrossings(before) {
    for (const key of this.pullCrossings()) {
      if (!before.has(key)) return true;
    }
    return false;
  }


  /**
   * Пары «трасса × чужая фигура», где зазор меньше `visualIndent`.
   *
   * `pullCrossings` ловит только фактическое перечёркивание. Для Y-подтяжки
   * этого мало: линия, идущая в 1 px от задачи, формально не пересекает её,
   * но читается как прилипшая. Здесь фигура расширяется на `visualIndent`,
   * и попадание отрезка в расширенный прямоугольник считается новым
   * препятствием. Базовая геометрия уже может иметь такие пары (узкие
   * коридоры) — сравниваем только с ней и запрещаем НОВЫЕ.
   */
  pullFlowClearances() {
    const result = new Set();
    const gap = LAYOUT.visualIndent;

    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints) continue;
      const source = this.elemParams.get(elem.sourceRef);
      if (!source) continue;
      const container = source.p || null;

      for (let i = 0; i + 1 < route.waypoints.length; i++) {
        const from = route.waypoints[i];
        const to = route.waypoints[i + 1];
        const thin = {
          x: Math.min(from[0], to[0]) - 0.5,
          y: Math.min(from[1], to[1]) - 0.5,
          width: Math.abs(to[0] - from[0]) + 1,
          height: Math.abs(to[1] - from[1]) + 1,
        };

        for (const params of this.elemParams.values()) {
          if (!params.id || params.spec || params.x === undefined) continue;
          if (params.id === elem.sourceRef || params.id === elem.targetRef) continue;
          if ((params.p || null) !== container) continue;

          const rect = {
            x: params.x - gap,
            y: params.y - gap,
            width: (params.w || 0) + 2 * gap,
            height: (params.realH || params.h || 0) + 2 * gap,
          };
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (!overlaps(rect, thin)) continue;
          result.add(id + '|' + params.id);
        }
      }
    }
    return result;
  }


  pullHasNewClearances(before) {
    for (const key of this.pullFlowClearances()) {
      if (!before.has(key)) return true;
    }
    return false;
  }


  /**
   * Второй вэйпойнт ветки граничного события не должен прилипать к стыку.
   *
   * Ветка выходит из нижнего/верхнего стыка кружка и только вторым вэйпойнтом
   * поворачивает к цели. Если компакция подтянет цель к кружку, вертикальный
   * вылет схлопывается до 0–2 px и линия читается как горизонтальная,
   * выходящая из середины кружка (7.txt: `Flow_2`, `Flow_10`). Держим тот же
   * `columnGap`, что и для всех вэйпойнтов у фигур/джойнтов.
   */
  pullBoundaryJointTooClose(movingIds) {
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target) continue;
      if (!source.node || source.node.tag !== 'boundaryEvent') continue;
      if (!movingIds.has(target.id)) continue;

      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints || route.waypoints.length < 2) continue;
      const first = route.waypoints[0];
      const second = route.waypoints[1];

      // Ветка вверх выходит из верхнего стыка, вниз — из нижнего.
      const up = !!source.boundaryUp;
      const gap = up ? first[1] - second[1] : second[1] - first[1];
      if (gap >= LAYOUT.columnGap - 0.5) continue;
      return true;
    }
    return false;
  }


  /** Новые пары «трасса × подпись фигуры» (INV-9) — для точечных сдвигов. */
  pullLabelCrossings() {
    const result = new Set();
    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const route = this.edgesParams.get(id);
      if (!route || !route.waypoints) continue;
      for (let i = 0; i + 1 < route.waypoints.length; i++) {
        const from = route.waypoints[i];
        const to = route.waypoints[i + 1];
        const thin = {
          x: Math.min(from[0], to[0]) - 0.5,
          y: Math.min(from[1], to[1]) - 0.5,
          width: Math.abs(to[0] - from[0]) + 1,
          height: Math.abs(to[1] - from[1]) + 1,
        };
        for (const p of this.elemParams.values()) {
          if (!p.id || p.spec || p.p || !p.node) continue;
          const label = p.node.labelPos;
          if (!label || !label.width) continue;
          if (overlaps(label, thin)) result.add(id + '|' + p.id);
        }
      }
    }
    return result;
  }


  pullHasNewLabelCrossings(before) {
    for (const key of this.pullLabelCrossings()) {
      if (!before.has(key)) return true;
    }
    return false;
  }


  pullRouteShape() {
    const shape = new Map();
    for (const [id, edge] of this.edgesParams) {
      shape.set(id, edge.waypoints.length);
    }
    return shape;
  }


  pullRoutesWorse(before, tolerance = 0) {
    for (const [id, count] of before) {
      const edge = this.edgesParams.get(id);
      if (edge && edge.waypoints.length > count + tolerance) return true;
    }
    return false;
  }


  /**
   * Фактическая геометрия после сдвига: подписи, boundary-кружки и трассы.
   * Для нового пасса этого мало — нужен ещё сдвиг детей подпроцесса, его
   * делает `shiftParamY` вместе с рамкой.
   */
  pullRefreshAll() {
    this.attachBoundaryParams(this.repr);
    this.attachNodeLabels(this.repr);
    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) {
      this.attachBoundaryParams(sp.repr);
      this.attachNodeLabels(sp.repr);
      this.calcEdges(sp.repr);
    }
  }

  /**
   * На сколько можно поднять ряд `groups[index]` вверх.
   *
   * Ограничения:
   * - пары коробок `prefix × suffix` с перекрытием по X: зазор до `visualIndent`;
   * - верх дорожки: ряд не поднимается выше её верхнего контента (`laneTop`).
   *
   * Если X-пересечений с контентом выше нет, ряд поднимается ровно до
   * `laneTop` — так «Обработать сбой» встаёт вплотную к дорожке «Руководитель»,
   * хотя в своём X-окне над ним никого нет.
   */
  pullShiftForY(groups, index, laneTop, process) {
    const prefix = groups.slice(0, index).flatMap(g => g.items);
    const suffix = groups.slice(index).flatMap(g => g.items);
    const prefixIds = new Set(prefix.map(p => p.id));
    const suffixIds = new Set(suffix.map(p => p.id));

    for (const p of this.elemParams.values()) {
      if (!p.id || !p.node || p.node.tag !== 'boundaryEvent') continue;
      if (prefixIds.has(p.node.attachedToRef)) prefixIds.add(p.id);
    }

    const prefixBoxes = this.pullBoxes(prefix)
      .concat(this.pullBoundaryBoxes(prefixIds))
      .concat(this.pullGroupBoxes(process, prefixIds))
      .concat(this.pullFlowBoxes('rows', prefixIds, process));
    const suffixBoxes = this.pullBoxes(suffix)
      .concat(this.pullBoundaryBoxes(suffixIds))
      .concat(this.pullGroupBoxes(process, suffixIds));

    let limit = Infinity;
    for (const a of prefixBoxes) {
      for (const b of suffixBoxes) {
        const overlapX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
        if (overlapX <= 0.5) continue;
        const gap = b.y1 - a.y2;
        limit = Math.min(limit, gap - this.pullTargetY(a, b));
      }
    }

    const rowTop = Math.min(...groups[index].items.map(p => this.pullTop(p)));
    limit = Math.min(limit, rowTop - laneTop);
    if (!Number.isFinite(limit)) limit = rowTop - laneTop;
    return Math.max(0, limit);
  }


  /**
   * Коробки контента узла: фигура, подписи, артефакты, полоса подписей ряда.
   * Набор, а не один общий прямоугольник: широкий вынос подписи не должен
   * запрещать сжатие там, где его нет.
   */
  pullBoxes(params) {
    const result = [];
    for (const p of params) {
      if (p.x === undefined || p.y === undefined) continue;
      const w = p.w || 0;
      const h = p.realH || p.h || 0;
      if (w <= 0 || h <= 0) continue;
      const laneNo = this.pullLaneNo(p);
      result.push({
        x1: p.x, x2: p.x + w, y1: p.y, y2: p.y + h,
        laneNo, gateway: this.isGatewayId(p.id),
      });

      const label = p.node && p.node.labelPos;
      if (label && label.width) {
        result.push({
          x1: label.x, x2: label.x + label.width,
          y1: label.y, y2: label.y + label.height, laneNo, label: true,
        });
      }
      if (p.artifactsH) {
        result.push({ x1: p.x, x2: p.x + w, y1: p.y - p.artifactsH, y2: p.y, laneNo });
      }
      if (p.artifactsBelow) {
        result.push({
          x1: p.x, x2: p.x + w,
          y1: p.y + h, y2: p.y + h + p.artifactsBelow, laneNo,
        });
      }
      if (p.artifactsLeft) {
        result.push({ x1: p.x - p.artifactsLeft, x2: p.x, y1: p.y, y2: p.y + h, laneNo });
      }
      if (p.artifactsRight) {
        result.push({ x1: p.x + w, x2: p.x + w + p.artifactsRight, y1: p.y, y2: p.y + h, laneNo });
      }
      if (p.labelsH) {
        result.push({ x1: p.x, x2: p.x + w, y1: p.y - p.labelsH, y2: p.y, laneNo, label: true });
      }
      // Подписи ветвей шлюза стоят справа и в `labelPos` не попадают.
      const right = p.contentRight || 0;
      if (this.isGatewayId(p.id) && right > (p.artifactsRight || 0)) {
        result.push({
          x1: p.x + w + (p.artifactsRight || 0), x2: p.x + w + right,
          y1: p.y, y2: p.y + h, laneNo, label: true,
        });
      }
    }
    return result;
  }

  /** Кружки и подписи граничных событий владельцев из набора. */
  pullBoundaryBoxes(ownerIds) {
    const result = [];
    for (const p of this.elemParams.values()) {
      if (!p.id || p.spec || p.p || !p.node) continue;
      if (p.node.tag !== 'boundaryEvent') continue;
      if (!ownerIds.has(p.node.attachedToRef)) continue;
      const laneNo = this.pullLaneNo(p);
      const w = p.w || LAYOUT.boundarySize;
      const h = p.realH || p.h || LAYOUT.boundarySize;
      result.push({ x1: p.x, x2: p.x + w, y1: p.y, y2: p.y + h, laneNo });
      const label = p.node.labelPos;
      if (label && label.width) {
        result.push({
          x1: label.x, x2: label.x + label.width,
          y1: label.y, y2: label.y + label.height, laneNo, label: true,
        });
      }
    }
    return result;
  }


  /**
   * Рамки групп, все владельцы которых лежат в наборе.
   *
   * `applyGroupBounds` строит рамку в конце раскладки по объединению владельцев
   * плюс `groupPadding`; пассы сжатия о ней не знали и могли поднять чужую
   * фигуру в эту рамку (КАСКО: подпроцесс `Activity_22` встал на 8 px в
   * `Group_1`). Рамка группы здесь — такой же контент, как и её владельцы.
   */
  pullGroupBoxes(process, ownerIds) {
    const result = [];
    if (!process || !process.groups || !ownerIds || !ownerIds.size) return result;
    for (const group of process.groups) {
      const owners = group.owners && group.owners.length
        ? group.owners
        : (group.ownerId ? [group.ownerId] : []);
      if (!owners.length || !owners.every(id => ownerIds.has(id))) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let laneNo = null;
      for (const id of owners) {
        const p = this.elemParams.get(id);
        if (!p || p.x === undefined || p.y === undefined) continue;
        const w = p.w || 0;
        const h = p.realH || p.h || 0;
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + w);
        maxY = Math.max(maxY, p.y + h);
        if (laneNo === null) laneNo = this.pullLaneNo(p);
      }
      if (!Number.isFinite(minX)) continue;
      const pad = LAYOUT.groupPadding || 0;
      result.push({
        x1: minX - pad, x2: maxX + pad,
        y1: minY - pad, y2: maxY + pad,
        laneNo, group: true,
      });
    }
    return result;
  }


  /**
   * Неподвижные препятствия от трасс: реальные отрезки и плашки рёбер, у
   * которых ОБА конца в prefix. Рёбра через границу будут пересчитаны и
   * сжатие не запрещают (для них резервируется целевой зазор).
   *
   * `pullFlowBoxes('cols', ...)` дополнительно отдаёт коридоры message flow;
   * `pullFlowBoxes('rows', ...)` — обводную трассу дорожки.
   */
  pullFlowBoxes(axis, prefixIds, process) {
    const result = [];
    const addEdges = (repr) => {
      for (const [id, elem] of repr) {
        if (elem.tag !== 'sequenceFlow') continue;
        if (!prefixIds.has(elem.sourceRef) || !prefixIds.has(elem.targetRef)) continue;
        const source = this.elemParams.get(elem.sourceRef);
        const laneNo = source ? this.pullLaneNo(source) : null;
        const edge = this.edgesParams.get(id);
        if (!edge) continue;
        const points = edge.waypoints || [];
        for (let i = 0; i + 1 < points.length; i++) {
          const [x1, y1] = points[i];
          const [x2, y2] = points[i + 1];
          result.push({
            x1: Math.min(x1, x2) - 0.5, x2: Math.max(x1, x2) + 0.5,
            y1: Math.min(y1, y2) - 0.5, y2: Math.max(y1, y2) + 0.5,
            laneNo, flowLine: true,
          });
        }
        const box = edge.labelBox;
        if (box) {
          result.push({
            x1: box.x, x2: box.x + box.width,
            y1: box.y, y2: box.y + box.height, laneNo, label: true,
          });
        }
      }
    };
    addEdges(this.repr);
    for (const sp of this.subprocesses) addEdges(sp.repr);

    if (axis === 'cols') {
      for (const corridor of this.messageCorridorsFor(null)) {
        const source = this.elemParams.get(corridor.nodeId);
        if (!source || !prefixIds.has(source.id)) continue;
        result.push({
          x1: corridor.x - 0.5, x2: corridor.x + 0.5,
          y1: Math.min(corridor.sourceTop, corridor.from),
          y2: Math.max(corridor.sourceBottom, corridor.from),
          laneNo: null, flowLine: true,
        });
      }
    } else if (process && process.lanes && process.lanes.length) {
      process.lanes.forEach((lane, index) => {
        const y = this.laneBypassBottom(lane);
        if (!(y > 0)) return;
        const laneNo = index + 1;
        const params = this.pullLaneParams(laneNo);
        if (!params.length) return;
        const minX = Math.min(...params.map(p => p.x));
        const maxX = Math.max(...params.map(p => p.x + (p.w || 0)));
        result.push({
          x1: minX, x2: maxX, y1: y - 0.5, y2: y + 0.5, laneNo,
        });
      });
    }

    return result;
  }


  /** Целевой зазор по Y: внутри дорожки — `visualIndent`, между — `2*contentPadding`. */
  pullTargetY(a, b) {
    const same = (a.laneNo || null) === (b.laneNo || null);
    return same ? LAYOUT.visualIndent : 2 * LAYOUT.contentPadding;
  }


  /**
   * D32: вертикальный аналог `compactDeadColumns` — сжатие пустых полос по Y
   * внутри области.






   *
   * `compactDeadRows` ищет мёртвую полосу по ВСЕЙ ширине схемы, и полоса справа
   * от подпроцесса для него не пуста: её перекрывает рамка. Поэтому правый блок
   * (`bpmn_travel_booking`: «Отправить», «Вернуть», «Напомнить» с концами) стоял
   * на 265 px ниже, чем нужно, и пул вырастал на высоту рамки. Здесь та же
   * мёртвая полоса ищется в пределах области — правой части дорожки с рамкой и
   * каждой следующей дорожки целиком.
   *
   * Полоса снимается целком (`regionRowGaps`): всё, что ниже неё, едет вверх
   * на одну величину, поэтому шаг рядов внутри блока сохраняется. Поштучный
   * подъём фигур (по пределу «что стоит выше в моём X-окне») на этой схеме
   * рассыпал ветки: у «Напомнить» выше в её окне пусто, и оно уезжало на верх
   * дорожки, на место первой ветки.
   *
   * Принадлежность дорожке не пересчитывается и из `y` не выводится: она живёт в
   * `node.laneId` (`collectNodes`), а полосы дорожек и линии разделителей
   * считаются в `updatePool` уже по НОВОЙ геометрии — по
   * `contentTop`/`contentBottom` узлов каждой дорожки. Линии бассейна строятся
   * после сжатия и едут за содержимым, поэтому сдвиг не может оторвать узел от
   * своей дорожки.
   *
   * Двигается только `y` фигуры вместе с её подписью. Рамки подпроцессов, кружки
   * граничных событий и трассы пересчитываются следом (`attachBoundaryParams`,
   * `syncSubprocessContents`, `calcEdges`) — так же, как после
   * `compactDeadColumns`.
   */
  pullRowsUp(process) {
    if (!process || !process.lanes.length) return;

    // Дети подпроцесса стоят в координатах своего контейнера и едут вместе с
    // рамкой (`syncSubprocessContents`). Кружок граничного события привязан к
    // грани владельца (`attachBoundaryParams`): его собственный `y` здесь уже
    // устарел и работал бы препятствием против своего же владельца.
    const params = [...this.elemParams.values()].filter(p => p.id
      && !p.p && p.x !== undefined && p.y !== undefined && p.h !== undefined
      && !(p.node && p.node.tag === 'boundaryEvent'));

    if (params.length < 2) return;

    // Сжимаются не отдельные фигуры, а мёртвые полосы в ОБЛАСТИ. Поштучный
    // подъём фигуры рассыпает ряд: над ней в её узком X-окне пусто, она уезжает
    // на верх дорожки и отрывается от своей ветки (в `bpmn_travel_booking`
    // «Напомнить» вставало на y=0, а «Отправить» — на место первой ветки).
    // Полоса же снимается целиком: всё, что ниже неё в области, едет вверх на
    // одну величину, и шаг рядов (высота задачи плюс `visualIndent`) остаётся.
    //
    // Область — дорожка. В дорожке с рамкой подпроцесса левее рамки области нет:
    // там полоса занята самой рамкой, «пусто» только в окне отдельной фигуры, и
    // подъём оторвал бы стартовое событие от задачи, в которую оно втекает.
    const wall = this.containerWall(params);
    const wallRight = wall ? wall.x + (wall.w || 0) : -Infinity;
    const wallLane = (wall && wall.node && wall.node.laneId) || null;

    // Концы потоков нужны для отсева плашек чужой дорожки (см. `regionRowGaps`).
    const flowEnds = new Map();
    const collectFlows = (repr) => {
      for (const [id, elem] of repr) {
        if (elem.tag === 'sequenceFlow') flowEnds.set(id, [elem.sourceRef, elem.targetRef]);
      }
    };
    collectFlows(this.repr);
    for (const sp of this.subprocesses) collectFlows(sp.repr);

    const gaps = [];

    const wallTop = wall ? this.contentTop(wall) : null;

    let leadingShift = false;

    for (const lane of process.lanes) {
      const laneId = lane.id || null;
      const besideWall = laneId === wallLane;

      const region = params.filter((p) => {
        if (((p.node && p.node.laneId) || null) !== laneId) return false;
        if (besideWall && p.x < wallRight - 0.5) return false;
        return true;
      });

      // Потолок области — уровень, выше которого она не поднимается.
      //
      // У дорожки со «стеной» это верх рамки подпроцесса: выше идут полосы
      // других веток (см. проверку в цикле ниже), и подъём туда уводил конец
      // ветки на чужой ряд. У остальных дорожек потолок — верх СВОЕГО контента
      // вне области (обычно фигура, с которой область делит ряд). Нет такого
      // контента — выравнивать не с чем, ведущая полоса не снимается.
      //
      // Ряд, связанный с фигурой вне области ГОРИЗОНТАЛЬНЫМ потоком, не
      // двигается вовсе (`regionLinkedToOutside`): вертикаль такого ряда задана
      // этой связью, а не свободным местом.
      let ceil = null;
      for (const p of params) {
        if (((p.node && p.node.laneId) || null) !== laneId) continue;
        if (region.indexOf(p) >= 0) continue;
        const top = this.contentTop(p);
        ceil = ceil === null ? top : Math.min(ceil, top);
      }
      if (besideWall && wallTop !== null) ceil = wallTop;
      if (this.regionLinkedToOutside(region, flowEnds)) ceil = null;

      for (const gap of this.regionRowGaps(region, lane, flowEnds, ceil)) {
        // Справа от рамки контент поднимается только в пределах высоты рамки.
        // Выше её верха идут полосы других веток: подъём туда переносил конец
        // «Проверка_1 → EndEvent_2» на полосу задачи, и связь шла сквозь неё
        // (`bpmn_layout_hard`: 1154 px горизонталь через Activity_3).
        // Ведущая полоса проверена иначе: её верх и есть `ceil` (у дорожки со
        // стеной — ровно верх рамки), поэтому под это условие она не попадает.
        if (!gap.leading && besideWall && wallTop !== null
          && gap.bottom - gap.shift < wallTop + 0.5) continue;
        gap.region = region;
        gap.laneId = laneId;
        gaps.push(gap);
      }
    }

    // Полосы снимаются снизу вверх: сдвиг нижней не меняет интервалы выше неё, а
    // проверки препятствий видят уже актуальные координаты.
    gaps.sort((a, b) => b.bottom - a.bottom);

    for (const gap of gaps) {
      // Полоса мёртвая только в своей области. Если её занимает чужой контент —
      // фигура другой дорожки, рамка подпроцесса на своём участке, — сдвигать
      // нельзя: содержимое уехало бы в чужую полосу (в `bpmn_ide_example` вторая
      // дорожка поднималась в первую). По X полоса ограничена областью: рамка
      // слева от правого блока в его полосе не мешает.
      const busy = params.some(p => gap.region.indexOf(p) < 0
        && p.x + (p.w || 0) > gap.minX + 0.5 && p.x < gap.maxX - 0.5
        && this.contentBottom(p) > gap.from + 1e-6
        && this.contentTop(p) < gap.bottom - 1e-6);
      if (busy) continue;

      // Полоса снимается ОБЩИМ сдвигом (см. ниже), значит поднимается и контент
      // нижних дорожек — он не должен въехать в неподвижный контент СВОЕЙ
      // дорожки. В `bpmn_deep_branch_lane` справа от рамки подпроцесса была
      // полоса 102 px до расчётной обводной трассы дорожки (`laneBypassBottom`),
      // и задача «проблема» из второй дорожки поднималась на 265 px — выше низа
      // рамки первой дорожки. Граница дорожек считается по ним, поэтому линия
      // разделителя проходила НАД фигурой: задача оказывалась в чужой дорожке.
      //
      // Сравнивается именно с контентом нижних дорожек, а не с низом своей:
      // правый блок `bpmn_travel_booking` снимает полосу, которая ниже рамки,
      // хотя её начало выше низа рамки — но фигуры следующей дорожки стоят
      // много ниже, и подъём на 94 px их из своей полосы не выводит.
      if (!gap.leading) {
        const laneNo = this.laneIndexById.get(gap.laneId) || 1;
        let rest = -Infinity;      // низ неподвижного контента своей дорожки
        let lowerTop = Infinity;   // верх контента нижних дорожек, который поедет
        for (const p of params) {
          if (p.y < gap.bottom - 1e-6) {
            if (((p.node && p.node.laneId) || null) === gap.laneId) {
              rest = Math.max(rest, this.contentBottom(p));
            }
            continue;
          }
          const otherLane = (p.node && p.node.laneId
            && this.laneIndexById.get(p.node.laneId)) || 1;
          if (otherLane > laneNo) lowerTop = Math.min(lowerTop, this.contentTop(p));
        }
        if (lowerTop !== Infinity && lowerTop - gap.shift < rest - 1e-6) continue;
      }

      // Сдвиг ОБЩИЙ, не в пределах области: иначе освобождённое место не
      // исчезает, а переезжает в верх следующей дорожки. В
      // `bpmn_travel_booking` после сжатия правого блока первой дорожки вторая
      // получала 199 px пустоты сверху, и пул сохранял прежнюю высоту.
      //
      // Ведущая полоса — исключение: она снимается только с самой области.
      // Остальной контент дорожки (рамка подпроцесса слева) стоит на месте, и
      // общий сдвиг увёл бы её вместе с блоком. Выросший после этого зазор до
      // следующей дорожки закрывает `compactLaneGaps` ниже — он и меряет зазоры
      // по факту, а не по рядам сетки.
      const shifted = gap.leading ? gap.region : params;
      const moving = shifted.filter(p => p.y >= gap.bottom - 1e-6);
      if (!moving.length) continue;

      // Правило вертикальной компрессии: полоса снимается, только если это не
      // перестраивает трассы. `pullRowsUp` идёт ДО финального `calcEdges`,
      // поэтому цена подъёма видна лишь после пересчёта: координаты двигаются,
      // трассы считаются заново, и если хотя бы одна получила больше звеньев,
      // чем было, сдвиг отменяется (см. `routesLostShape`).
      const shape = this.routeShape();
      for (const p of moving) this.shiftParamY(p, -gap.shift);
      if (this.routesLostShape(shape)) {
        for (const p of moving) this.shiftParamY(p, gap.shift);
        this.calcEdges(this.repr);
        continue;
      }

      if (gap.leading) leadingShift = true;
    }

    // Область поднялась внутри своей дорожки — зазор до нижних дорожек вырос.
    // `compactLaneGaps` возвращает его к `2*contentPadding` сдвигом их
    // содержимого (и всех, что ниже), поэтому пул не остаётся с пустой полосой.
    if (leadingShift) this.compactLaneGaps(process);
  }


  /** Форма трасс: сколько звеньев у каждой (для правила вертикальной компрессии). */
  routeShape() {
    const shape = new Map();
    for (const [id, edge] of this.edgesParams) {
      shape.set(id, edge.waypoints.length);
    }
    return shape;
  }


  /**
   * Правило вертикальной компрессии: подъём не должен добавлять трассам звеньев.
   *
   * Компрессия по вертикали снимает мёртвую полосу, поднимая контент под ней.
   * Само по себе это законно, но у поднятой фигуры может съехать ряд: её поток
   * начинает обходить соседей и получает лишние точки. В «Закупке по заявке»
   * так поднималась «Сообщить инициатору»: поток «Заказ отменён» из кружка на
   * нижней грани рамки транзакции шёл вниз 9 px, вбок, вверх 158 px и снова
   * вбок — четыре отрезка вместо двух, и наконечник садился в левый край.
   *
   * Поэтому сдвиг проверяется по факту: трассы пересчитываются по новой
   * геометрии (`calcEdges` — единственный источник истины о маршруте) и
   * сравниваются с исходной формой. Выросло число точек хотя бы у одной трассы
   * — подъём отменяется вызывающей стороной (`pullRowsUp`), и геометрия линий
   * остаётся прежней. Уменьшение точек и сдвиг концов вместе с фигурами
   * нарушением не считаются: это та же линия, просто короче.
   */
  routesLostShape(before) {
    this.calcEdges(this.repr);
    for (const [id, count] of before) {
      const edge = this.edgesParams.get(id);
      if (edge && edge.waypoints.length > count) return true;
    }
    return false;
  }


  /**
   * D41: ветки дорожки, разведённые по X, делят полосу, а не строят лестницу.
   *
   * Ряд сетки задан парой (дорожка, номер ветки) — `r = (lane-1)*B + branch`
   * (`calcElementGridParams`), — и ветка получает свой ряд независимо от того,
   * где стоят её столбцы. Поэтому дорожка из трёх веток всегда выше, чем нужно:
   * даже когда ветки разведены по X и в одном ряду не мешают друг другу, между
   * их рядами остаются пустые полосы по 18 px (шаг рядов). `pullRowsUp` эту
   * полосу не видит: он снимает МЁРТВЫЕ полосы — промежутки шире
   * `2*visualIndent`, — а здесь промежуток нормальный, лишний не промежуток, а
   * сам ряд.
   *
   * Схема, на которой это видно (три дорожки, шлюз `1` → шлюз `2` → шлюз `5`):
   * задачи «2» и «3» стоят на x 578..802 над шлюзом «6», задача «4» — на
   * x 1202..1302, окна не пересекаются, а дорожка «3» держит три ряда вместо
   * двух. Цель — чтобы «2» и «3» встали на уровень «4».
   *
   * Перенос разрешён только в ПЕРВУЮ полосу дорожки и только из СОСЕДНЕГО ряда.
   * Первая полоса — ряд, с которого дорожка начинается (ряд её первой ветки);
   * ниже идут ветки, ответвлённые от шлюзов этой же дорожки, и перенос туда
   * ставит продолжение ветки на ряд соседней — то самое, из-за чего поштучный
   * подъём в `pullRowsUp` рассыпал `bpmn_travel_booking`. Через промежуточные
   * ряды — тем более нельзя: в `bpmn_ide_example` конец `e8` уезжал из пятого
   * ряда в первый (между ними ещё три ряда фигур), поток «g4 → e8» шёл
   * вертикалью через всю дорожку, а правый край схемы разъезжался на 102 px.
   *
   * Второй перенос за проход тоже запрещён — ряд переносится только соседу
   * первой полосы: в этой схеме задача «1» (x 380..480) по X свободна ровно так
   * же, как «2» и «3», но её ряд остаётся своим — дорожка не сжимается в одну
   * строку.
   *
   * Ряд переносится ЦЕЛИКОМ и только по Y — на разницу центров фигур, поэтому
   * форма ветки и её подпись сохраняются. Вместе с рядом переезжает номер ряда
   * (`r`): маршрутизатор считает «один ряд» синонимом «одна высота»
   * (`source.r === target.r` → прямой отрезок, `flow.name && source.r === p.r` →
   * плашка над своим рядом), и без переноса поток внутри слипшейся полосы шёл бы
   * ступенькой.
   *
   * Сдвиг ОБЩИЙ: вместе с рядом вверх едет всё, что ниже него, — иначе
   * освободившееся место не исчезает, а переезжает в низ дорожки (то же решение,
   * что в `pullRowsUp`). Полосы дорожек и высоту пула пересчитывает `updatePool`
   * по фактическому контенту, освободившийся зазор закрывает `compactLaneGaps`.
   *
   * Пасс идёт ДО `calcEdges`: трассы строятся уже по новой геометрии. Тот же
   * перенос ПОСЛЕ расчёта трасс рвёт стрелки — `waypoints` остаются на старых
   * рядах, и поток идёт сквозь фигуру (проверка №17).
   */
  packLaneRows(process) {
    if (!process || !process.lanes.length) return false;

    // Дети подпроцесса стоят в координатах своего контейнера и едут вместе с
    // рамкой (`syncSubprocessContents`); кружок граничного события привязан к
    // грани владельца (`attachBoundaryParams`), и его `y` здесь уже устарел.
    const params = [...this.elemParams.values()].filter(p => p.id
      && !p.p && !p.spec && p.x !== undefined && p.y !== undefined
      && p.h !== undefined
      && !(p.node && p.node.tag === 'boundaryEvent'));
    if (params.length < 2) return false;

    // X-окно фигуры: сама фигура, резервы под артефакты и подписи. Подписи
    // переставляются после пасса, поэтому рамка подписи берётся по ширине
    // текста, а не по текущему `labelPos`, — та же причина, что в
    // `compactDeadColumns`. D62: всё это — `contentRect.window`.
    const windowOf = (p) => this.contentRect(p).window;

    // Ряды собираются по `r`: шлюз (50×50) и задача (100×80) одной ветки стоят в
    // одном ряду, но их `y` и `contentTop` разные, и по геометрии их не слить.
    const byLane = new Map();
    for (const lane of process.lanes) byLane.set(lane.id || null, new Map());
    for (const p of params) {
      const laneId = (p.node && p.node.laneId) || null;
      const rowsOfLane = byLane.get(laneId);
      if (!rowsOfLane) continue;
      const key = p.r === undefined ? 'y' + Math.round(p.y) : p.r;
      if (!rowsOfLane.has(key)) rowsOfLane.set(key, { laneId, items: [] });
      rowsOfLane.get(key).items.push(p);
    }

    const rows = [];
    for (const rowsOfLane of byLane.values()) {
      for (const row of rowsOfLane.values()) rows.push(row);
    }

    // Ветка граничного события с кружком на НИЖНЕЙ грани живёт в СВОЁМ ряду:
    // `calcEdges` ведёт её из нижнего стыка кружка ВНИЗ, к ряду цели. Пока ряд
    // ветки переносился в ряд владельца (ряды разведены по X — «не мешают»),
    // цель вставала на высоту владельца, и стрелка шла вверх, сквозь тело
    // задачи, на которой висит кружок («Закупка по заявке»: «Заявка не
    // заполнена» → «Напомнить инициатору» — проверка №17). Подъём вверх ветке,
    // ушедшей в дорожку выше, не запрещён: там кружок стоит на ВЕРХНЕЙ грани и
    // стрелка идёт вверх по построению.
    const bottomBranchOwner = new Map();
    for (const [, elem] of this.repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      const ownerId = elem.node && elem.node.attachedToRef;
      if (!ownerId) continue;
      const ownerParams = this.elemParams.get(ownerId);
      if (ownerParams && ownerParams.boundaryUp) continue;
      for (const flowId of elem.outgoing || []) {
        const flow = this.repr.get(flowId);
        if (flow) bottomBranchOwner.set(flow.targetRef, ownerId);
      }
    }

    const measure = (row) => {
      row.top = Infinity;
      row.center = 0;
      row.windows = [];
      for (const p of row.items) {
        row.top = Math.min(row.top, this.contentTop(p));
        row.windows.push(windowOf(p));
        // Центр ФИГУРЫ, а не полосы контента: в сетке все фигуры ряда стоят на
        // одной оси, а `contentTop`/`contentBottom` включают резерв под чужую
        // подпись — совмещение по ним сдвигало фигуру на высоту чужой подписи.
        row.center += p.y + (p.realH || p.h || 0) / 2;
      }
      row.center /= row.items.length;
    };
    for (const row of rows) measure(row);
    if (rows.length < 2) return false;

    // Ряд встаёт в чужую полосу только с тем же зазором, что между столбцами:
    // иначе две ветки встанут вплотную друг к другу.
    const clearance = LAYOUT.columnGap;
    let changed = false;

    // Дорожки идут сверху вниз, ряды внутри — тоже: общий сдвиг меняет
    // координаты всех нижних, поэтому замер повторяется после каждого переноса.
    for (const lane of process.lanes) {
      const laneId = lane.id || null;
      const laneRows = rows.filter(r => r.laneId === laneId)
        .sort((a, b) => a.top - b.top);

      let first = null;
      laneRows.forEach((row, idx) => {
        if (!first) {
          first = {
            idx,
            r: row.items[0].r,
            center: row.center,
            windows: row.windows.slice(),
            items: row.items.slice(),
          };
          return;
        }

        // Перенос — только в соседнюю полосу: между первой полосой дорожки и
        // рядом должен стоять ровно один ряд. Через промежуточный ряд переносить
        // нельзя (см. шапку метода), а второй перенос за проход означал бы, что
        // ряд встал уже не к соседу первой ветки, а к чужой полосе.
        if (idx !== first.idx + 1) return;

        // Ветка граничного события снизу остаётся в своём ряду: кружок висит на
        // нижней грани владельца, и стрелка от него идёт вниз (см. шапку).
        const tiedToFirst = row.items.some((p) => {
          const ownerId = bottomBranchOwner.get(p.id);
          return ownerId && first.items.some(item => item.id === ownerId);
        });
        if (tiedToFirst) return;

        const disjoint = first.windows.every(w1 => row.windows.every(w2 =>
          w1[1] + clearance <= w2[0] + 1e-6 || w2[1] + clearance <= w1[0] + 1e-6));
        if (!disjoint) return;

        const dy = first.center - row.center;
        const from = row.top;
        if (Math.abs(dy) > 0.5) {
          // Сдвиг ОБЩИЙ: иначе освободившееся место не исчезает, а переезжает в
          // низ дорожки и пул сохраняет прежнюю высоту.
          for (const p of params) {
            if (this.contentTop(p) >= from - 0.5) this.shiftParamY(p, dy);
          }
          for (const other of rows) {
            if (other.top >= from - 0.5) measure(other);
          }
          changed = true;
        }

        // Номер ряда переезжает вместе с рядом: маршрутизатор считает «один ряд»
        // синонимом «одна высота» (`source.r === target.r` → прямой отрезок,
        // `flow.name && source.r === p.r` → плашка над своим рядом).
        if (first.r !== undefined) {
          for (const p of row.items) p.r = first.r;
        }
        first.windows.push(...row.windows);
      });
    }

    return changed;
  }


  /**
   * Связан ли ряд области горизонтальным потоком с фигурой ВНЕ области.
   *
   * Такой поток рисовался прямой линией по центру ряда, а вертикаль ряда задана
   * фигурой вне области: подъём области отрывает цель от источника, и связь идёт
   * лесенкой. В `bpmn_branches_artifacts` это разрывало «Собрать заказ» →
   * «Готово?» (шлюз уезжал на 155 px выше своей задачи), в
   * `bpmn_collapsed_lanes` — задачу с длинной подписью → закрывающий шлюз:
   * центрированный в ряду шлюз вставал на верхнюю грань ряда, и поток шёл через
   * два излома. В `bpmn_travel_booking` у правого блока таких связей нет (его
   * ряды начинаются от шлюза чужой дорожки), поэтому там подъём законен.
   */
  regionLinkedToOutside(region, flowEnds) {
    if (!flowEnds || !flowEnds.size) return false;

    const inside = new Set(region.map(p => p.id));

    for (const [, [sourceRef, targetRef]] of flowEnds) {
      const sourceIn = inside.has(sourceRef);
      if (sourceIn === inside.has(targetRef)) continue;   // обе внутри или обе вне

      const outer = this.elemParams.get(sourceIn ? targetRef : sourceRef);
      const inner = this.elemParams.get(sourceIn ? sourceRef : targetRef);
      if (!outer || !inner || !inner.id) continue;
      if ((inner.r || 0) !== (outer.r || 0)) continue;
      return true;
    }

    return false;
  }


  /**
   * Самая крупная фигура контейнера — обычно рамка подпроцесса.
   *
   * Она задаёт «стену»: фигуры, стоящие с ней в одной полосе (левее её правого
   * края и не ниже её низа), делят с ней ряд и подниматься не должны. Подъём
   * отрывал стартовое событие от задачи, в которую оно втекает: поток
   * разворачивался вверх, его вертикаль ложилась на подпись события, а
   * `spreadEventLabelsFromStrokes` сдвигал вместе с подписью весь правый край —
   * и так до потолка цикла (сцена уезжала на 418 px вправо).
   */
  containerWall(params) {
    let wall = null;
    for (const p of params) {
      const w = p.w || 0;
      const h = p.realH || p.h || 0;
      if (w <= 0 || h <= 0) continue;
      if (!wall || w * h > (wall.w || 0) * (wall.realH || wall.h || 0)) wall = p;
    }
    return wall;
  }


  /**
   * Кандидаты на снятие мёртвых полос по Y внутри области (дорожки или её части).
   *
   * Алгоритм тот же, что у `compactDeadRows`: интервалы контента сливаются,
   * промежуток шире двух отступов объявляется мёртвым. Отличие — интервалы
   * собираются только по фигурам ОБЛАСТИ, поэтому полоса, занятая рамкой
   * подпроцесса слева, мёртвой не считается: справа от рамки в этой полосе пусто,
   * и правый блок поднимается на её высоту. Занимает ли полосу чужой контент,
   * проверяет вызывающий (`pullRowsUp`), уже перед самим сдвигом.
   *
   * Плашки подписей потоков — препятствие, а не контент: полоса, в которой стоит
   * плашка, не мёртвая. Трассы не учитываются вовсе, они пересчитываются после
   * сжатия (`calcEdges`); вместо них — расчётная горизонталь обхода дорожки
   * (`laneBypassBottom`), как в `compactDeadRows`.
   *
   * Возвращает список `{ from, bottom, shift }`: снять полосу `from..bottom`,
   * сдвинув всё, что ниже, на `shift`.
   */
  regionRowGaps(region, lane, flowEnds, ceil = null) {
    if (region.length < 2) return [];

    // Порог «мёртвой полосы» — два отступа. Зазор в один-два отступа схема держит
    // сама: у фигуры с подписью снизу (`contentBottom` включает её резерв) до
    // следующего ряда выходит 25 px, и снятие такого зазора до `visualIndent`
    // сдвигало готовые блоки на 7–15 px, ломая принятые эталоны (`bpmn_ide_example`,
    // `bpmn_branches_artifacts`), хотя пустых полос там нет.
    const limit = 2 * LAYOUT.visualIndent;

    let minX = Infinity, maxX = -Infinity;
    for (const p of region) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x + (p.w || 0));
    }

    const intervals = region.map(p => [this.contentTop(p), this.contentBottom(p)]);

    const laneId = (lane && lane.id) || null;
    const laneOfRef = (ref) => {
      const p = this.elemParams.get(ref);
      return p && p.node ? (p.node.laneId || null) : null;
    };

    // Плашки подписей потоков — препятствие, а не контент. Плашка стоит над
    // своей трассой и после сжатия пересчитывается заново (`calcEdges`), но
    // полоса, в которой она стоит сейчас, не мёртвая: снятие зазора «плашка →
    // фигура» сдвигало весь нижний блок и меняло принятые эталоны на 7 px
    // (`bpmn_ide_example`), а пустых полос там нет.
    const labels = [];
    for (const [edgeId, edge] of this.edgesParams) {
      const label = edge && edge.labelBox;
      if (!label) continue;
      if (label.x + (label.width || 0) <= minX + 0.5) continue;   // левее области
      if (label.x >= maxX - 0.5) continue;                        // правее области
      // Плашка принадлежит потоку СВОЕЙ дорожки: подпись соседней дорожки иначе
      // становится «контентом» области, и снятие зазора над ней уводит содержимое
      // вверх, в полосу соседа.
      const ends = flowEnds && flowEnds.get(edgeId);
      if (ends && laneId
        && laneOfRef(ends[0]) !== laneId && laneOfRef(ends[1]) !== laneId) continue;
      labels.push([label.y, label.y + (label.height || 0)]);
    }

    if (lane && lane.id) {
      const bottom = this.laneBypassBottom(lane);
      if (bottom > 0) intervals.push([bottom, bottom]);
    }

    intervals.sort((a, b) => a[0] - b[0]);

    const merged = [];
    for (const interval of intervals) {
      const last = merged[merged.length - 1];
      if (last && interval[0] <= last[1] + 1e-6) {
        last[1] = Math.max(last[1], interval[1]);
      } else {
        merged.push([interval[0], interval[1]]);
      }
    }

    const found = [];
    for (let i = 0; i < merged.length - 1; i++) {
      const top = merged[i][1];
      const bottom = merged[i + 1][0];
      const width = bottom - top;
      if (width <= limit + 1e-6) continue;
      const shift = width - limit;
      if (shift <= 0.5) continue;
      // Полоса, из которой уезжает контент, не должна задевать плашку подписи.
      const from = bottom - shift;
      if (labels.some(l => l[1] > from + 1e-6 && l[0] < bottom - 1e-6)) continue;
      found.push({ from, bottom, width, shift, minX, maxX });
    }

    // Ведущая полоса области — место между её потолком и первым контентом.
    //
    // Ряд области сдвинут вниз высоким соседом СЛЕВА: рамка подпроцесса занимает
    // свои 332 px в том же ряду, а справа от неё эта полоса пуста. Промежутков
    // выше первого интервала функция раньше не собирала, поэтому правый блок
    // `bpmn_travel_booking` («Отправить», «Вернуть», «Напомнить» с концами)
    // стоял на 126 px ниже верха своей дорожки, хотя справа от рамки места
    // хватало: снимался только промежуток 94 px между двумя нижними рядами.
    //
    // Снимается полоса ЦЕЛИКОМ, без остатка `limit`: `ceil` — это уже уровень
    // верхнего контента дорожки, он сам отстоит от её края на `contentPadding`.
    // Остаток здесь означал бы «поднять не до конца», а именно этого воздуха
    // над блоком и не должно остаться.
    if (ceil !== null && merged.length) {
      const bottom = merged[0][0];
      const width = bottom - ceil;
      if (width > limit + 1e-6) {
        // Плашка подписи в полосе — препятствие, как и у промежутков ниже.
        if (!labels.some(l => l[1] > ceil + 1e-6 && l[0] < bottom - 1e-6)) {
          found.push({ from: ceil, bottom, width, shift: width, minX, maxX, leading: true });
        }
      }
    }

    return found;
  }


  /**
   * Сдвиг фигуры по вертикали вместе с её подписью.
   *
   * Подпись — отдельное поле (`labelPos`), и без этого сдвига `contentTop` и
   * `contentBottom` возвращали бы её старую рамку: следующий раунд считал бы
   * фигуру «всё ещё ниже» и не пускал цепочку вверх.
   */
  shiftParamY(p, dy) {
    p.y += dy;
    const label = p.node && p.node.labelPos;
    if (label && label.width) label.y += dy;
    if (this.isExpandedFrame(p)) this.shiftSubprocessContent(p.id, 0, dy);
  }


  /**
   * Сдвиг фигуры по X и — для рамки подпроцесса — вместе с её содержимым.
   *
   * Содержимое подпроцесса живёт в АБСОЛЮТНЫХ координатах (`calcElemsCoords`
   * ставит детей на `parent.x + paddingLeft + сетка`), а `syncSubprocessContents`
   * догоняет рамку по `originX`. Пока пасс, двигающий фигуры по X/Y, трогает
   * рамку и НЕ трогает её детей, эта разница оседает в контенте: рамка уезжает,
   * дети остаются, и подпроцесс получает пустое поле сбоку (`7.txt`: рамка
   * транзакции уехала на 412 px влево на `compactDeadColumns`, содержимое
   * осталось, `syncSubprocessContents` догнал его только на разницу
   * `parent.x − originX` — и слева осталось 187.5 px пустоты).
   */
  shiftParamX(p, dx) {
    p.x += dx;
    // Подпись не трогаем: её переставляют пассы подписей
    // (`attachNodeLabels`/`attachBoundaryLabels`), а `labelPos` участвует в
    // подсчёте полос — сдвиг здесь дал бы расхождение на 1 px (`3.txt`).
    if (this.isExpandedFrame(p)) this.shiftSubprocessContent(p.id, dx, 0);
  }


  /**
   * Сдвиг «правой части» по X: рамка подпроцесса — вместе со своим содержимым.
   *
   * `moving` — уже отобранные фигуры (те, что правее порога). Дети рамки,
   * попавшей в набор, едут ВМЕСТЕ с ней и второй раз не двигаются, даже если
   * сами тоже попали в набор по своему `x`. Дети рамки, которая осталась левее
   * порога, двигаются как обычные фигуры — прежнее поведение, на котором стоят
   * принятые эталоны (`3.txt`).
   */
  shiftSuffixX(moving, dx) {
    const carried = new Set();
    for (const p of moving) {
      if (!this.isExpandedFrame(p)) continue;
      const sp = this.subprocesses.find(s => s.id === p.id);
      if (sp) for (const childId of sp.repr.keys()) carried.add(childId);
    }
    for (const p of moving) {
      if (carried.has(p.id)) continue;
      this.shiftParamX(p, dx);
    }
  }


  /** Развёрнутая рамка подпроцесса (свёрнутый рисуется фигурой задачи). */
  isExpandedFrame(p) {
    return Boolean(p && p.node && isSubProcessTag(p.node.tag)
      && p.node.isExpanded !== false);
  }


  /**
   * Сдвиг содержимого подпроцесса вместе с его рамкой.
   *
   * Двигаются фигуры детей, их подписи и `originX/originY`: содержимое остаётся
   * на том же месте ОТНОСИТЕЛЬНО рамки, а `syncSubprocessContents` больше не
   * добавляет к нему ту же дельту второй раз.
   */
  shiftSubprocessContent(id, dx, dy) {
    if (!dx && !dy) return;
    const sp = this.subprocesses.find(s => s.id === id);
    if (!sp) return;
    for (const childId of sp.repr.keys()) {
      const p = this.elemParams.get(childId);
      if (p && p.x !== undefined) { p.x += dx; p.y += dy; }
      const elem = sp.repr.get(childId);
      if (elem && elem.node && elem.node.labelPos) {
        elem.node.labelPos.x += dx;
        elem.node.labelPos.y += dy;
      }
    }
    if (dx) sp.originX = (sp.originX || 0) + dx;
    if (dy) sp.originY = (sp.originY || 0) + dy;
  }


  /**
   * D26: события конца — на одной правой границе процесса.
   *
   * `pullNodesLeft` ставит каждый узел сразу за своей веткой, поэтому концы
   * разъезжаются лесенкой (`bpmn_ide_example`: 394, 682.5, 906). Конвенция схемы
   * другая: все концы стоят на правом краю процесса, и именно этот край задаёт
   * правый отступ пула (18 px). Пасс ставит концы контейнера по общей правой
   * границе — по самому правому из них; трассы пересчитываются следом
   * (`calcEdges`), коридорный роутер обводит их вокруг фигур.
   */
  alignEndEventRight(processId, repr) {
    const owner = processId || null;

    const ends = [];
    let right = -Infinity;
    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'boundaryEvent') continue;
      const p = this.elemParams.get(id);
      if (!p || p.x === undefined || p.spec) continue;
      if ((p.p || null) !== owner) continue;
      if (elem.tag === 'endEvent') ends.push(p);
      right = Math.max(right, p.x + (p.w || 0));
    }

    if (!ends.length || right === -Infinity) return;
    for (const p of ends) p.x = right - (p.w || 0);
  }


  /**
   * D25: подтянуть узлы влево к своим предшественникам.
   *
   * Колонки сетки общие на все дорожки. Широкая фигура одной дорожки растягивает
   * колонку и уводит следующую — даже там, где в другой дорожке пусто:
   * `bpmn_ide_example`, колонка 3 шириной 508 px (подпроцесс `s1` на 472), из-за
   * неё `g4` и `e5` второй дорожки стоят на 684, хотя `t3` кончается на 276.
   * `compactDeadColumns` этого не лечит: полоса не пустая, в ней фигура соседней
   * дорожки.
   *
   * Предел для узла — «правый край содержимого источника + `2*visualIndent`» и то
   * же для соседа по ряду; двигаем только влево. Пределы берутся от текущих
   * координат, поэтому пасс идёт раундами до неподвижной точки: подтянутый
   * источник меняет предел своей цели.
   *
   * Фигуры одной логической колонки (`elem.col`), чьи черновые центры близки,
   * встают на ОДНУ линию, и линия выбирается по самой широкой из них: иначе
   * задача (100 px) садится на линию шлюза (50 px) и левым краем наезжает на
   * предыдущую фигуру на (100−50)/2 = 25 px — ровно случай `bpmn_ide_example`
   * (`t6` ↔ `g4`). Дальние фигуры одной колонки (там же `t2` первой дорожки и
   * `g4` второй) остаются разными линиями: поэтому колонка целиком сдвинуться не
   * может, и нужен подетальный подтяг.
   */
  pullNodesLeft(processId, repr) {
    const owner = processId || null;

    const nodes = [];
    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;      // x считается от владельца
      if (elem.col === undefined) continue;
      // Ветка получила собственную полосу глубины (`reserveCrossedBands`).
      // Подтягивать её к источнику нельзя: полоса нужна вертикали чужого
      // потока, и подтянутая фигура снова встанет на её пути.
      if (this.branchSlotShiftOf(elem, owner)) continue;

      const p = this.elemParams.get(id);
      if (!p || p.x === undefined || p.spec) continue;
      if ((p.p || null) !== owner) continue;
      nodes.push({ elem, params: p });
    }

    if (nodes.length < 2) return;

    // Раунды до неподвижной точки: цепочка `g4 → t6 → параллельный блок → …`
    // подтягивается шаг за шагом, каждый узел от уже сдвинутого источника.
    for (let round = 0; round < 6; round++) {
      if (!this.pullNodesLeftRound(nodes, repr, owner)) break;
    }
  }

  /** Один раунд `pullNodesLeft`; `true` — что-то сдвинулось. */
  pullNodesLeftRound(nodes, repr, owner) {
    const gap = LAYOUT.columnGap;
    const rightOf = p => p.x + (p.w || 0);
    // Правый край содержимого клетки: фигура + её поля (рамка подписи и место
    // под артефакт сбоку). Без этого подтягивание сжимало колонку под текст и
    // подписи ложились на соседей, а артефакт — на соседнюю фигуру.
    const contentRightOf = p => rightOf(p) + (p.contentRight || 0);
    const contentPadOf = p => p.contentLeft || 0;

    // 1. Минимальный левый край содержимого: источники входящих потоков (по
    //    графу) и соседи по ряду.
    const drafts = [];
    for (const node of nodes) {
      const p = node.params;
      let minLeft = -Infinity;

      for (const flowId of node.elem.incoming || []) {
        const flow = repr.get(flowId);
        if (!flow) continue;
        const source = this.elemParams.get(flow.sourceRef);
        if (!source || source.x === undefined) continue;

        // Подпись потока резервирует промежуток шире `2*indent`
        // (`spreadForFlowLabels`), подтягивание не должно его съедать.
        let distance = gap;
        if (flow.name && source.r === p.r) {
          distance = Math.max(distance,
            edgeLabelSize(flow.name).width + 2 * LAYOUT.edgeLabelGapX);
        }
        minLeft = Math.max(minLeft, contentRightOf(source) + distance);
      }

      for (const other of nodes) {
        if (other === node) continue;
        if (other.params.r !== p.r) continue;
        if (other.params.x + (other.params.w || 0) > p.x + 0.5) continue;
        minLeft = Math.max(minLeft, contentRightOf(other.params) + gap);
      }

      if (minLeft === -Infinity) continue;
      drafts.push({
        p,
        col: node.elem.col,
        minLeft,
        centre: minLeft + contentPadOf(p) + (p.w || 0) / 2
      });
    }

    if (drafts.length === 0) return false;

    // 2. Линии колонок: одна логическая колонка и близкие черновые центры.
    //    Порог — ширина более широкой фигуры: задача и шлюз одной колонки должны
    //    попасть в общую линию даже при разнице черновых центров в ползадачи.
    const roots = new Map(drafts.map(d => [d.p.id, d.p.id]));
    const find = (id) => {
      let root = id;
      while (roots.get(root) !== root) root = roots.get(root);
      while (roots.get(id) !== root) {
        const next = roots.get(id);
        roots.set(id, root);
        id = next;
      }
      return root;
    };

    for (let i = 0; i < drafts.length; i++) {
      for (let j = i + 1; j < drafts.length; j++) {
        const first = drafts[i];
        const second = drafts[j];
        if (first.col !== second.col) continue;
        if (Math.abs(first.centre - second.centre) >= Math.max(first.p.w || 0, second.p.w || 0)) continue;
        const firstRoot = find(first.p.id);
        const secondRoot = find(second.p.id);
        if (firstRoot !== secondRoot) roots.set(firstRoot, secondRoot);
      }
    }

    // 3. Линия встаёт по самой широкой фигуре (у неё самый большой полуразмер),
    //    поэтому узкая фигура не вылезает левым краем на предыдущую.
    const lines = new Map();
    for (const draft of drafts) {
      const root = find(draft.p.id);
      if (!lines.has(root)) lines.set(root, []);
      lines.get(root).push(draft);
    }

    let moved = false;
    for (const [, line] of lines) {
      let target = -Infinity;
      for (const draft of line) target = Math.max(target, draft.centre);
      for (const draft of line) {
        const p = draft.p;
        const targetX = Math.max(target - (p.w || 0) / 2, draft.minLeft + contentPadOf(p));
        if (targetX >= p.x - 0.5) continue;
        p.x = targetX;
        moved = true;
      }
    }

    return moved;
  }



  /**
   * Низ «обводной» трассы внутри дорожки (0 — такой трассы нет).
   *
   * Поток шлюз→шлюз, который не является верхней веткой, рисуется типом `bb`:
   * горизонталь идёт по низу ряда плюс `visualIndent` (`calcEdges`). Это такой
   * же контент дорожки, как фигура и подпись, и в зазор между дорожками он
   * обязан входить: пока трасса контентом не считалась, её горизонталь попадала
   * ровно на середину зазора `2 * contentPadding` — то есть на линию-разделитель
   * (`bpmn_bypass_lane`: y = 179 при разделителе 179, зазор 0).
   */
  laneBypassBottom(lane) {
    let bottom = 0;

    for (const [id, elem] of this.repr) {
      if (elem.tag !== 'sequenceFlow') continue;

      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      if (!source || !target || !source.id || !target.id) continue;
      if (source.p || target.p) continue;        // дети подпроцесса — своя сетка

      // Обводная ветка — внутри своей дорожки; поток между дорожками рисуется
      // по-другому (rb/rt) и границы дорожек не касается.
      const sourceLane = source.node && source.node.laneId;
      const targetLane = target.node && target.node.laneId;
      if (sourceLane !== lane.id || targetLane !== lane.id) continue;

      // Условия ровно те же, что в `calcEdges` для типа `bb`.
      if (source.r !== target.r || (source.c || 0) >= (target.c || 0)) continue;
      if (!this.isGatewayId(source.id) || !this.isGatewayId(target.id)) continue;
      if (this.isUpperBranchOfGateway(source.id, id)) continue;

      const rowElems = [...this.elemParams.values()]
        .filter(x => x.r === source.r && x.id && !x.spec);
      const deepest = rowElems.reduce((acc, x) => (
        (x.y || 0) + (x.realH || x.h || 0) > (acc.y || 0) + (acc.realH || acc.h || 0)
          ? x : acc), rowElems[0] || source);
      const y = (deepest.y || 0) + (deepest.realH || deepest.h || 0) + LAYOUT.visualIndent;
      bottom = Math.max(bottom, y);
    }

    return bottom;
  }


  /**
   * Доводит зазор между содержимым соседних дорожек до `2 * contentPadding`.
   *
   * Линия-разделитель стоит посередине зазора, поэтому от контента каждой из двух
   * дорожек до неё ровно `contentPadding` — тот же отступ, что и от рамки пула.
   * Двойка здесь не «удвоение отступа», а два отступа соседних дорожек: пока
   * зазор был `4 * contentPadding`, между содержимым дорожек получалось вдвое
   * больше, чем от пула до контента.
   *
   * Контент дорожки — фигуры, их подписи, артефакты **и обводные трассы**
   * (`laneBypassBottom`): линия обхода идёт ниже фигур и без этого запаса
   * ложилась ровно на линию-разделитель.
   *
   * Место добавляется ряду, в котором дорожка начинается, поэтому фигуры не
   * меняют взаимного расположения: дорожка просто съезжает вниз.
   */
  padLaneRows(process) {
    const lanesCount = process.lanes.length;
    if (lanesCount < 2) return false;

    const spans = [];
    for (const lane of process.lanes) {
      let top = null;
      let bottom = null;
      for (const p of this.elemParams.values()) {
        const node = p.node;
        if (!node || node.laneId !== lane.id) continue;
        if (p.y === undefined) continue;
        const t = this.contentTop(p);
        const b = this.contentBottom(p);
        top = top === null ? t : Math.min(top, t);
        bottom = bottom === null ? b : Math.max(bottom, b);
      }
      if (bottom !== null) bottom = Math.max(bottom, this.laneBypassBottom(lane));
      spans.push({ top, bottom });
    }

    const B = this.numOfBrunches || 1;
    const target = 2 * LAYOUT.contentPadding;
    let changed = false;
    let extra = 0;

    for (let i = 1; i < lanesCount; i++) {
      const upper = spans[i - 1];
      const lower = spans[i];
      if (upper.bottom === null || lower.top === null) continue;

      const gap = (lower.top + extra) - upper.bottom;
      const need = target - gap;
      if (Math.abs(need) <= 0.5) continue;

      const rowIndex = i * B;             // ряд (дорожка i+1, ветка 1)
      if (rowIndex >= this.grid.rows.length) continue;

      const rowH = this.grid.rows[rowIndex];
      if (need > 0) {
        this.grid.rows[rowIndex] = rowH + need;
        extra += need;
        changed = true;
        continue;
      }

      // Зазор шире цели: ряд поджимается, но не ниже собственного контента —
      // иначе фигуры ряда вылезут за свою клетку (и за свою дорожку).
      const shrink = Math.min(-need, Math.max(0, rowH - this.rowContentHeight(rowIndex + 1)));
      if (shrink <= 0.5) continue;

      this.grid.rows[rowIndex] = rowH - shrink;
      extra -= shrink;
      changed = true;
    }

    return changed;
  }


  /** Минимальная высота ряда: его контент плюс поля клетки. */
  rowContentHeight(row) {
    let maxH = 0;
    for (const p of this.elemParams.values()) {
      if (!p.id || p.r !== row) continue;
      maxH = Math.max(maxH, p.h || 0);
    }
    return maxH + LAYOUT.visualIndent;
  }


  updatePool(process) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of this.elemParams.values()) {
      if (!p.id) continue;
      if (p.x === undefined || p.y === undefined) continue;
      if (p.spec) continue;
      // Низ фигуры — вместе с резервом под подписью события: подпись это контент,
      // иначе у нижнего события текст остаётся за границей пула.
      const h = (p.realH || p.h) + (p.labelsBelow || 0) + (p.artifactsBelow || 0);
      // Резерв под артефакты над фигурой — часть её габарита. Без него пул
      // обрезал комментарий и объект данных сверху. Подпись события над
      // кружком (`labelsAbove`) — тоже контент сверху.
      const above = p.p ? 0 : (p.artifactsH || 0) + (p.labelsAbove || 0);
      minX = Math.min(minX, p.x - (p.artifactsLeft || 0));
      minY = Math.min(minY, p.y - above);
      maxX = Math.max(maxX, p.x + (p.w || 0) + (p.artifactsRight || 0));
      maxY = Math.max(maxY, p.y + h);
    }

    // Рамки подписей фигур — тоже контент: подпись события шире кружка, подпись
    // шлюза выше ромба. Раньше в габарит входили только фигуры, и текст торчал
    // за пулом и за дорожкой.
    const includeLabel = (node) => {
      const label = node && node.labelPos;
      if (!label || !label.width) return;
      minX = Math.min(minX, label.x);
      minY = Math.min(minY, label.y);
      maxX = Math.max(maxX, label.x + label.width);
      maxY = Math.max(maxY, label.y + label.height);
    };
    for (const [, elem] of this.repr) includeLabel(elem.node);
    for (const sp of this.subprocesses) {
      for (const [, elem] of sp.repr) includeLabel(elem.node);
    }

    // Плашки подписей потоков тоже занимают место: подпись под трассой иначе
    // остаётся за нижней границей пула.
    for (const [, edge] of this.edgesParams) {
      const box = edge.labelBox;
      if (!box) continue;
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }

    // Трассы — тоже контент. Пока в габарит входили только фигуры и подписи,
    // обходная стрелка, идущая ниже всех фигур (шлюз → слияние в обход задачи),
    // ложилась ровно на нижнюю границу пула: она отстояла от фигур на
    // `contentPadding`, а пул рисовался по фигурам плюс тот же отступ.
    for (const [, edge] of this.edgesParams) {
      for (const [x, y] of edge.waypoints || []) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }

    if (minX === Infinity) {
      minX = 0; minY = 0; maxX = 0; maxY = 0;
    }

    const padding = LAYOUT.contentPadding;

    // Полоса под повёрнутое имя дорожки: bpmn.io рисует роль слева ВНУТРИ
    // дорожки, и без запаса текст роли наезжает на первое событие. Резерв
    // добавляется к ширине пула, поэтому правый отступ не меняется.
    const laneLabelW = process.lanes.length ? LAYOUT.laneLabelWidth : 0;

    const shiftX = -minX + padding + laneLabelW;
    const shiftY = -minY + padding;

    for (const p of this.elemParams.values()) {
      if (!p.id) continue;
      if (p.x === undefined) continue;
      p.x += shiftX;
      p.y += shiftY;
      if (p.messageCorridorX !== undefined) p.messageCorridorX += shiftX;
      if (p.messageTargetCorridorX !== undefined) p.messageTargetCorridorX += shiftX;
      if (p.messageTargetCorridorXByFlow) {
        for (const id of Object.keys(p.messageTargetCorridorXByFlow)) {
          p.messageTargetCorridorXByFlow[id] += shiftX;
        }
      }
    }

    for (const [, elem] of this.repr) {
      if (elem.node && elem.node.labelPos) {
        elem.node.labelPos.x += shiftX;
        elem.node.labelPos.y += shiftY;
      }
    }
    for (const sp of this.subprocesses) {
      for (const [, elem] of sp.repr) {
        if (elem.node && elem.node.labelPos) {
          elem.node.labelPos.x += shiftX;
          elem.node.labelPos.y += shiftY;
        }
      }
    }

    for (const [, edge] of this.edgesParams) {
      edge.waypoints = edge.waypoints.map(([x, y]) => [x + shiftX, y + shiftY]);
      edge.label = [edge.label[0] + shiftX, edge.label[1] + shiftY];
      if (edge.labelBox) {
        edge.labelBox.x += shiftX;
        edge.labelBox.y += shiftY;
      }
    }

    const gridW = (maxX - minX) + 2 * padding + laneLabelW;
    const gridH = (maxY - minY) + 2 * padding;

    // Высота пула может быть больше контента: bpmn.io переносит имя участника
    // по ВЫСОТЕ пула, поэтому длинное имя добавляет высоту, а не ширину шапки.
    // Имя берём у УЧАСТНИКА: `.пул "Отдел заявок"` задаёт именно его.
    const participant = this.model.collaboration
      && this.model.collaboration.participants
      && this.model.collaboration.participants.find(p => p.processRef === process.id);
    const poolName = (participant && participant.name) || process.name || process.id;
    const poolLines = splitPoolName(poolName, gridH);
    const poolH = poolNameHeight(poolLines, gridH);

    if (participant && poolLines.length > 1) {
      participant.name = poolLines.join('\n');
    }

    // Пул вырос под имя — контент ставится по центру СВОЕЙ дорожки, а не
    // липнет к верху с пустотой снизу. Дорожка вырастает на `extra / lanes`,
    // значит её содержимое едет на (i + 0.5) от этой доли: поля сверху и снизу
    // остаются равными. Это не переверстка — единый сдвиг блока, как и
    // нормализация `min → padding` выше; трассы пересчитываются из новых
    // координат, потому что у ребра между дорожками концы едут по-разному.
    const extra = poolH - gridH;
    if (extra > 0.5) {
      const lanesCount = Math.max(1, process.lanes.length);
      const laneDy = (laneNo) => (lanesCount === 1
        ? extra / 2
        : ((laneNo - 1) + 0.5) * extra / lanesCount);

      const dyById = new Map();
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined) continue;
        if (p.p) continue;                       // дети подпроцесса — вместе с рамкой
        const laneNo = (p.node && p.node.laneId && this.laneIndexById.get(p.node.laneId)) || 1;
        dyById.set(p.id, laneDy(laneNo));
      }

      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined) continue;
        let dy = dyById.get(p.id);
        if (dy === undefined) dy = dyById.get(p.p) || 0;
        dyById.set(p.id, dy);
        p.y += dy;
      }

      const shiftLabel = (elem) => {
        if (!elem.node || !elem.node.labelPos) return;
        elem.node.labelPos.y += dyById.get(elem.id) || 0;
      };
      for (const [, elem] of this.repr) shiftLabel(elem);
      for (const sp of this.subprocesses) {
        for (const [, elem] of sp.repr) shiftLabel(elem);
      }

      this.calcEdges(this.repr);
      for (const sp of this.subprocesses) this.calcEdges(sp.repr);
    }

    if (process.lanes.length) {
      const lanesCount = process.lanes.length;

      // Полоса дорожки считается по фактическим координатам её узлов. Сумма
      // рядов сетки для этого не годится: ряд — это клетка с резервом под
      // артефакты, её высота не равна полосе, где реально стоят фигуры. Раньше
      // высоты дорожек ещё и растягивались пропорционально `gridH / totalH`,
      // поэтому каждая следующая граница уезжала вниз и узлы последней дорожки
      // оказывались в полосе предыдущей.
      const spans = process.lanes.map(lane => {
        let top = null;
        let bottom = null;
        for (const p of this.elemParams.values()) {
          const node = p.node;
          if (!node || node.laneId !== lane.id) continue;
          if (p.y === undefined) continue;
          // Верх и низ полосы — по контенту дорожки: фигура, артефакт над ней и
          // рамка подписи. Объект данных и комментарий стоят над задачей, подпись
          // события — под кружком; всё это контент, иначе он оказывается в полосе
          // соседней дорожки или на линии-разделителе.
          const t = this.contentTop(p);
          const b = this.contentBottom(p);
          top = top === null ? t : Math.min(top, t);
          bottom = bottom === null ? b : Math.max(bottom, b);
        }
        // Обводная трасса идёт ниже фигур — это тоже контент дорожки (D23).
        if (bottom !== null) bottom = Math.max(bottom, this.laneBypassBottom(lane));
        return { top, bottom };
      });

      const marked = [];
      for (let i = 0; i < lanesCount; i++) {
        if (spans[i].top !== null) marked.push(i);
      }

      // bounds[i] — верх полосы дорожки i, bounds[lanesCount] — низ пула.
      // Граница двух соседних размеченных дорожек — середина зазора между
      // низом верхней и верхом нижней: так ни один узел не пересекает границу.
      const bounds = new Array(lanesCount + 1).fill(null);
      bounds[0] = 0;
      bounds[lanesCount] = poolH;

      for (let k = 0; k + 1 < marked.length; k++) {
        const upper = spans[marked[k]];
        const lower = spans[marked[k + 1]];
        // Разделитель — посередине промежутка: отступ сверху и снизу одинаков
        // (проверка №8 требует симметрии). Сам промежуток выравнивает
        // `padLaneRows` до `2*contentPadding`.
        const mid = (upper.bottom + lower.top) / 2;
        for (let i = marked[k] + 1; i <= marked[k + 1]; i++) bounds[i] = mid;
      }

      // Дорожки без узлов делят свободное место до/после размеченных поровну,
      // чтобы они не схлопывались в линию (в bpmn.io такая дорожка исчезает).
      if (marked.length) {
        const first = marked[0];
        const head = Math.max(0, spans[first].top);
        for (let i = 1; i < first; i++) bounds[i] = (head * i) / first;

        const last = marked[marked.length - 1];
        const tail = lanesCount - 1 - last;
        const from = spans[last].bottom;
        for (let k = 1; k <= tail; k++) {
          bounds[last + k] = from + ((poolH - from) * k) / (tail + 1);
        }
      }

      this.elemParams.set('laneSet', {
        id: 'laneSet',
        x: 0, y: 0,
        w: gridW, h: poolH,
        spec: 'laneSet',
      });

      let yAcc = 0;
      for (let i = 0; i < lanesCount; i++) {
        if (bounds[i] === null) bounds[i] = yAcc;
        const top = Math.max(bounds[i], yAcc);
        const next = bounds[i + 1] === null ? poolH : Math.max(bounds[i + 1], top);
        const lane = process.lanes[i];
        this.elemParams.set(lane.id, {
          id: lane.id,
          x: 0, y: top,
          w: gridW, h: next - top,
          spec: 'lane',
        });
        yAcc = next;
      }
    }

    // Имя процесса bpmn.io рисует повёрнутым в полосе 30 px и переносит по
    // ВЫСОТЕ пула. Значит место под длинное имя даётся высотой, а не шириной
    // шапки: расширение контура влево оставляло пустую полосу и «уводило»
    // стартовое событие вправо.
    process.bounds = {
      x: -LAYOUT.poolElemShift,
      y: 0,
      width: gridW + LAYOUT.poolElemShift,
      height: poolH,
    };
  }


  // Держит содержимое подпроцесса внутри его рамки.
  syncSubprocessContents() {
    for (const sp of this.subprocesses) {
      const parent = this.elemParams.get(sp.id);
      if (!parent) continue;

      const dx = parent.x - (sp.originX || 0);
      const dy = parent.y - (sp.originY || 0);

      if (dx || dy) {
        for (const id of sp.repr.keys()) {
          const p = this.elemParams.get(id);
          if (p && p.x !== undefined) { p.x += dx; p.y += dy; }

          const elem = sp.repr.get(id);
          if (elem && elem.node && elem.node.labelPos) {
            elem.node.labelPos.x += dx;
            elem.node.labelPos.y += dy;
          }
        }
        sp.originX = parent.x;
        sp.originY = parent.y;
      }

      this.attachBoundaryParams(sp.repr);
      this.calcEdges(sp.repr);

      this.fitSubprocessFrame(sp, parent);
    }
  }

  fitSubprocessFrame(sp, parent) {
    const content = [];
    for (const id of sp.repr.keys()) {
      const p = this.elemParams.get(id);
      if (p && p.x !== undefined) content.push(p);
    }
    if (!content.length) return;

    let right  = Math.max(...content.map(p => p.x + (p.w || 0)));
    // Подпись события шире кружка и свисает под ним: рамка обязана накрыть её с
    // тем же полем, что и фигуры. Иначе текст упирается в правый край рамки
    // («Поездка собрана» в кейсе 4: подпись доходит до 760 при крае 764 — 4 px
    // вместо `subProcessPaddingRight` 10). Коридор потока, выходящего из рамки,
    // после её роста держит `clearFrameColumns` — он же не даёт цели уехать под
    // правый край (`4.txt`: подпроцесс → «Согласовать командировку»).
    // D88: сжатая рамка (compactSubprocessColumns) уже поставлена по bbox фигур
    // детей; подписи событий шире кружка и в этот bbox не входят, иначе рамка
    // снова вырастет и поле справа перестанет быть `subProcessPaddingRight`.
    if (!sp.compactFrame) {
      for (const p of content) {
        const node = p.node;
        const label = node && node.labelPos;
        if (!label || !label.width) continue;
        right = Math.max(right, label.x + label.width);
        // Ширину подписи события задаёт НЕ наш `dc:Bounds`, а рендерер: bpmn.io
        // верстает её заново в коробке `eventLabelMaxWidth` (90 px) по центру кружка
        // и пересчитывает размеры при импорте (D35). Если у нас текст перенесён на
        // две строки, рендерер может уложить его в ОДНУ шириной до 90 px — тогда
        // рамка обязана держать эту коробку: у «Поездка собрана» (48 px в две
        // строки) на краю рамки оставалось 4 px, и подпись наезжала на контур.
        // Однострочной подписи резерв не нужен — её ширина и есть ширина текста.
        const wrapped = label.height > LAYOUT.labelLineHeight;
        if (wrapped && LABELED_EVENT_TAGS.has(node.tag)) {
          right = Math.max(right, p.x + (p.w || 0) / 2 + LAYOUT.eventLabelMaxWidth / 2);
        }
      }
    }
    const bottom = Math.max(...content.map(p => this.contentBottom(p)));

    const needW = right - parent.x + LAYOUT.subProcessPaddingRight;
    // Низ — тем же полем, что и у сетки рамки: полоса под маркер, если он есть.
    // Иначе рамка, выросшая по контенту, прижималась бы к низу картинки теснее,
    // чем рамка, посчитанная по сетке.
    const needH = bottom - parent.y + this.subProcessBottomPad(sp.node);

    if (needW > parent.w) parent.w = needW;

    const realH = parent.realH || parent.h;
    let newH = realH;
    if (needH > realH) {
      newH = needH;
    } else if (content.some(p => (p.artifactsBelow || 0) > 0.5) && needH < realH - 0.5) {
      // D94: рамка с нижним резервом (артефакт `.положение низ`) — derived по
      // низу: после снятия верхнего резерва ряды подтягиваются, и старая высота
      // рамки оставляла бы пустую полосу снизу.
      const tight = bottom - parent.y + LAYOUT.visualIndent + this.subProcessBottomPad(sp.node);
      if (tight < realH - 0.5) newH = tight;
    }
    if (Math.abs(newH - realH) > 0.5) {
      // D95: рамка — фигура своей полосы ряда: `calcElemsCoords` ставит её центр
      // на `rowCenter` вместе с соседями. Меняя высоту, верх сдвигаем так, чтобы
      // центр остался на месте, и увозим с ним содержимое (`sp.originY` — чтобы
      // `syncSubprocessContents` не сдвинул детей второй раз). Иначе поток из
      // рамки в соседа по ряду идёт зигзагом (КАСКО: `Flow_30` от «Согласовать
      // смету» к «Оценка достаточна?» после того, как рамка стала ниже).
      const shiftY = (realH - newH) / 2;
      parent.realH = newH;
      parent.h = newH + (parent.artifactsH || 0);
      if (Math.abs(shiftY) > 0.01) {
        parent.y += shiftY;
        for (const p of content) p.y += shiftY;
        for (const [, elem] of sp.repr) {
          if (elem && elem.node && elem.node.labelPos) elem.node.labelPos.y += shiftY;
        }
        sp.originY = parent.y;
      }
    }
  }

  applyToModel(process) {
    for (const node of process.flowNodes) this.applyNodeParams(node);
    for (const flow of process.sequenceFlows) this.applyFlowParams(flow);
    for (const lane of process.lanes) {
      const p = this.elemParams.get(lane.id);
      if (p) lane.bounds = { x: p.x, y: p.y, width: p.w, height: p.h };
    }
  }

  applyToSubprocess(sp) {
    for (const node of sp.flowNodes) this.applyNodeParams(node);
    for (const flow of sp.sequenceFlows) this.applyFlowParams(flow);
    this.applyNodeParams(sp.node);
  }

  applyNodeParams(node) {
    const p = this.elemParams.get(node.id);
    if (!p) return;
    const realH = p.realH || p.h;
    node.bounds = { x: p.x, y: p.y, width: p.w, height: realH };
    if (p.messageCorridorX !== undefined) {
      node.messageCorridorX = p.messageCorridorX;
      node.messageCorridorSide = p.messageCorridorSide || null;
      if (p.messageCorridorMode) node.messageCorridorMode = p.messageCorridorMode;
    }
    if (p.messageTargetCorridorX !== undefined) {
      node.messageTargetCorridorX = p.messageTargetCorridorX;
      node.messageTargetCorridorSide = p.messageTargetCorridorSide || null;
      if (p.messageTargetCorridorMode) node.messageTargetCorridorMode = p.messageTargetCorridorMode;
    }
    if (p.messageTargetCorridorXByFlow) {
      node.messageTargetCorridorXByFlow = { ...p.messageTargetCorridorXByFlow };
    }
  }

  applyFlowParams(flow) {
    const e = this.edgesParams.get(flow.id);
    if (e) {
      flow.waypoints = e.waypoints;
      if (e.labelBox) {
        flow.labelPos = { ...e.labelBox };
      }
    }
  }
}