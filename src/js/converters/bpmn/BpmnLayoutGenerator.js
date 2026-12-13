// Порт BpmnLayoutGenerator с Python.

import { LAYOUT } from './layoutConfig.js';
import { sizeFor, isTaskTag, isSubProcessTag, LABEL_CHAR_WIDTH } from '../shared/bpmnModel/definitions.js';
import {
  findAssocOwner, annotationSize,
  edgeLabelSize, gatewayLabelSize, eventLabelSize, simplifyWaypoints,
  taskLabelHeight, poolNameHeight, splitPoolName, LABELED_EVENT_TAGS,
} from './layoutUtils.js';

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
  constructor(model) {
    this.model = model;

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
    // Контейнер, который сейчас сжимает `optimizeLayout`: null — корень,
    // иначе id подпроцесса. `compressOrigin*` — абсолютное начало его субгрида.
    this.compressContainer  = null;
    this.compressRepr       = null;
    this.compressOriginX    = 0;
    this.compressOriginY    = 0;
  }

  generate() {
    this.collectMessageCorridors();
    for (const process of this.model.processes) {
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
   * коридор попадает в интервалы X-сжатия (`compressAxis('x')`).
   */
  collectMessageCorridors() {
    this.messageCorridors = new Map();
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

    for (const flow of collab.messageFlows) {
      const from = processOf.get(flow.sourceRef);
      const to = processOf.get(flow.targetRef);
      if (!from || !to || from === to) continue;
      const dir = (indexOf.get(to) || 0) > (indexOf.get(from) || 0) ? 'down' : 'up';
      this.messageCorridors.set(flow.sourceRef, { dir, targetRef: flow.targetRef });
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
    return {
      nodeId,
      dir: item.dir,
      x: p.x + (p.w || 0) / 2,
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
   * Раскладка процесса. D67: один проход — клетка (col, branch) гарантирует
   * каждому узлу свою полосу, поэтому обратные связи по трассам и повторные
   * раскладки не нужны.
   */
  generateForProcess(process) {
    // D67: один проход. Клетка (col, branch) даёт каждой ветке свою полосу,
    // поэтому reserveCrossedBands и повторные раскладки не нужны.
    this.layoutProcess(process);
  }

  layoutProcess(process) {
    this.branchCounter = 1;
    this.subprocesses = [];
    this.nodesById = new Map();
    this.laneIndexById = new Map();
    this.elemParams = new Map();
    this.edgesParams = new Map();
    this.grid = { cols: [], rows: [] };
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
    // Сначала концы — на общую правую границу контейнера: это правый фронт,
    // от которого потом считаются границы колонок.
    this.alignEndEventRight(null, this.repr);
    // Подписи фигур ставятся ДО раздвижки дорожек: рамка подписи — часть контента,
    // а дорожки раздвигаются по контенту. После сдвига рядов подписи переставляются.
    this.attachNodeLabels(this.repr);
    // Граничное событие висит на нижней границе своей задачи, то есть съедает
    // половину зазора до соседней дорожки. Значит, его координаты нужны ДО
    // раздвижки дорожек и пересчитываются в каждом проходе: без этого замер
    // дорожки выходил «сверху 18, снизу 9», а кружок торчал в дорожку соседа
    // (`bpmn_travel_booking`).
    this.attachBoundaryParams(this.repr);
    // D67: зазор между дорожками держит сетка (`buildAxes`: 2*contentPadding
    // на первой строке новой дорожки), поэтому padLaneRows не нужен.
    for (const sp of this.subprocesses) {
      this.calcElemsCoords(sp.repr, sp.grid, sp.id);
      this.alignEndEventRight(sp.id, sp.repr);
      const parent = this.elemParams.get(sp.id);
      sp.originX = parent ? parent.x : 0;
      sp.originY = parent ? parent.y : 0;
    }

    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);

    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) this.calcEdges(sp.repr);

    // Python-компрессор X: липкий сдвиг суффикса по подорожечным фронтам.
    // В core он был удалён в D67; возвращаем, чтобы проверить «лесенку».
    this.optimizeLayout();

    // D67: X задаёт клетка (col, branch) и компрессор `compress('x')`;
    // optimizeLayout/realignByLogicalColumns/resolveColumnOverlaps больше не
    // нужны — они компенсировали `c = col`.

    // Подпись потока должна влезать в промежуток между фигурами: ширина канала
    // уже резервирует плашку (`buildAxes`), а пасс — страховка для
    // нестандартных пролётов.
    this.spreadForFlowLabels(this.repr, null);
    for (const sp of this.subprocesses) this.spreadForFlowLabels(sp.repr, sp.id);

    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);

    this.attachNodeLabels(this.repr);
    for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);

    // D63: spreadForEventLabels снят — подпись события входит в footprint/ширину
    // колонки, отдельный сдвиг столбца не нужен.

    // D67: один X-компрессор ниже (`compressAxis('x')`); Y-зазор дорожек —
    // `compressLaneGaps`, ряды внутри дорожки задаёт сетка.

    // D24 (сведение ветвей) больше не нужен отдельным пассом: клетка теперь —
    // логическая колонка (см. `calcElementGridParams`), и ветки стоят в одном
    // столбце с самого начала. Позднее выравнивание только мешало: оно тянуло
    // ветку назад к общей колонке, съедая промежуток, который
    // `spreadForFlowLabels` держит под подпись потока.

    // D67: колонки держит `compressAxis('x')`, фигуры — свои клетки (col, branch).

    // D67: pullNodesLeft удалён — у узла своя клетка, подтягивать некуда.

    // D31: подпись события — по центру под кружком, даже если рядом прошла
    // вертикаль возвратного потока (см. `spreadEventLabelsFromStrokes`).
    // Трассы пересчитываются ДО проверки: коридор возврата выбирается по
    // фактическим координатам, и на устаревшей трассе проверка «свободно»
    // ничего не значит.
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

    // D67: alignEndEventRight удалён. Конец живёт в своей клетке, а не
    // выравнивается пост-сдвигом.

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

    this.compressAxis('x');

    // D69: Y-компрессор — мёртвые полосы по Y с откатом по форме трасс
    // (`pullRowsUp` + `routeShape`), затем зазор дорожек 36.
    this.pullRowsUp(process);
    this.compressLaneGaps(process);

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

    // D67: packLaneRows удалён — ряд задаёт клетка, а не перенос после сетки.

    // После сжатия подписи и boundary-события снова привязаны к фигурам:
    // compressAxis('x')/compressLaneGaps двигают только фигуры, а labelPos —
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

    // ФИНАЛЬНАЯ X-компрессия — после всех пассов, двигающих X. Раньше её
    // откатывали `clearFrameColumns`/`compressAxis`/`spreadEventLabelsFromStrokes`.
    // Дальше только подписи/трассы/пул, X уже не меняется.
    // Кружки boundary перепривязываются ДО и ПОСЛЕ: иначе их подписи остаются
    // на старом x и `contentRightOf` раздувает фронт дорожки (3.txt: е5 не ехал).
    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
    this.packColumnsByY();
    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
    this.packLanesX(process);
    this.clearFrameOverlaps();
    this.keepMessageCorridorsX();
    this.clearBoundaryPinIndent(this.repr);
    for (const sp of this.subprocesses) this.clearBoundaryPinIndent(sp.repr);
    this.growSubprocessFrames();
    this.alignEndEventRight(null, this.repr);
    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
    this.attachNodeLabels(this.repr);
    for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) this.calcEdges(sp.repr);

    // Доводка подписей ПОСЛЕ сжатия: packing двигает фигуры, и подписи событий
    // нужно вернуть на ось, а подписи boundary — развести с соседями.
    for (let pass = 0; pass < 4; pass++) {
      const before = this.labelsSignature();
      this.attachNodeLabels(this.repr);
      for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
      this.calcEdges(this.repr);
      for (const sp of this.subprocesses) this.calcEdges(sp.repr);
      if (this.spreadEventLabelsFromStrokes(this.repr, null)) continue;
      let sub = false;
      for (const sp of this.subprocesses) {
        if (this.spreadEventLabelsFromStrokes(sp.repr, sp.id)) sub = true;
      }
      if (sub) continue;
      if (this.labelsSignature() === before) break;
    }
    this.clearBoundaryLabelColumns(this.repr);
    for (const sp of this.subprocesses) this.clearBoundaryLabelColumns(sp.repr);
    // Штырёк ветки boundary — после всех сдвигов подписей.
    this.clearBoundaryPinIndent(this.repr);
    for (const sp of this.subprocesses) this.clearBoundaryPinIndent(sp.repr);
    this.growSubprocessFrames();
    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
    this.attachNodeLabels(this.repr);
    for (const sp of this.subprocesses) this.attachNodeLabels(sp.repr);
    this.calcEdges(this.repr);
    for (const sp of this.subprocesses) this.calcEdges(sp.repr);

    // D63: рамка подпроцесса — derived-контейнер, подпись граничного события —
    // правый вынос footprint'а владельца. Отдельные пассы для этих двух правил
    // удалены: сосед не может сесть на рамку/подпись по построению.

    // Цикл выше заканчивается ПОСЛЕ `calcEdges`: последняя трасса могла пройти
    // мимо подписи граничного события, которую выбрали по предыдущей
    // геометрии (подпись на трассу не влияет — только наоборот). Отдельный
    // проход ставит подписи граничных событий по финальным вертикалям.
    this.attachBoundaryLabels(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryLabels(sp.repr);

    this.updatePool(process);

    // D69: страховка роутера после компакции — ПОСЛЕ `updatePool`, иначе его
    // пересчёт трасс вернёт старую форму. Порты входа и выхода не меняются.
    this.avoidFigureCrossings(this.repr, null);
    for (const sp of this.subprocesses) this.avoidFigureCrossings(sp.repr, sp.id);

    this.applyToModel(process);
    for (const sp of this.subprocesses) this.applyToSubprocess(sp);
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

  // Узлы, с которых начинается сетка.
  getEntryNodesIds(repr) {
    const starts = this.getStartEventsIds(repr);
    if (starts.length) return starts;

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

    // D67: полосы глубины и монотонность колонок задаёт клетка (col, branch);
    // applyBranchSlots/enforceColumnOrder/правило «конец → maxCol+1» удалены.
    // Конец живёт в своей клетке, а не в общем правом столбце.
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
    const labelsBelow = this.eventLabelReserve(elem);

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
      // D67: клетка — (логическая колонка, ветка), как в Python-прототипе.
      //
      // D24/D25 отменяли резерв клетки (`c = col`), и ветки одной колонки
      // делили подколонку. Вернули инвариант «своя клетка»: вторая ветка шлюза
      // стоит правее первой на ширину СВОЕЙ подколонки. «Лесенку» снимает
      // `compress('x')`: пустая подколонка ветки сжимается в 0, а не отменяет
      // резерв для всех.
      c: ((elem.col || 1) - 1) * (this.numOfBrunches || 1) + (elem.branch || 1),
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
      h: realH + artifactsH + labelsBelow + artifactsBelow,
      realH,
      artifactsH,
      artifactsBelow,
      artifactsLeft: sideLeft,
      artifactsRight: sideRight,
      labelsH: 0,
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
  eventLabelReserve(elem) {
    if (!elem.name) return 0;
    if (!LABELED_EVENT_TAGS.has(elem.tag)) return 0;
    return eventLabelSize(elem.name).height + LAYOUT.eventLabelGap;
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
        p.h = (p.realH || 0) + (p.artifactsH || 0) + (p.labelsBelow || 0) +
          (p.artifactsBelow || 0) + labelsH;
      }
    }

    const B = this.numOfBrunches || 1;
    const logicalCol = (c) => Math.floor(((c || 1) - 1) / B) + 1;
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
      const col = logicalCol(source.c);
      channelNeed.set(col, Math.max(channelNeed.get(col) || 0, need));
    }

    // Последняя непустая подколонка каждой логической колонки. Канал нужен
    // только между ЛОГИЧЕСКИМИ колонками: подколонки ветвей разделяет сама
    // ширина контента, а их ряды не пересекаются. Это и есть X-компакция:
    // «лесенка» перестаёт платить по каналу за каждую ветку.
    const lastC = new Map();
    for (const p of paramsList) {
      const col = logicalCol(p.c);
      lastC.set(col, Math.max(lastC.get(col) || 0, p.c));
    }

    grid.cols = new Array(maxC).fill(0);
    grid.contentCols = new Array(maxC).fill(0);
    grid.rows = new Array(maxR).fill(0);

    let x = 0;
    for (let i = 0; i < maxC; i++) {
      const inCol = paramsList.filter(y => y.c === i + 1);
      if (!inCol.length) continue;
      const width = Math.max(...inCol.map(x => this.xFootprint(x).width));
      const col = logicalCol(i + 1);
      const isLast = lastC.get(col) === i + 1;
      const channel = isLast
        ? Math.max(LAYOUT.columnGap, channelNeed.get(col) || 0)
        : 0;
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
    // D67: зазор держит сетка. Внутри дорожки — `visualIndent`, на первой
    // непустой строке следующей дорожки — `2*contentPadding`. padLaneRows и
    // compactLaneGaps больше не нужны.
    let previousLane = null;
    for (let i = 0; i < grid.rows.length; i++) {
      const inRow = paramsList.filter(y => y.r === i + 1);
      if (!inRow.length) {
        grid.rows[i] = 0;
        continue;
      }
      const lane = Math.floor(i / B) + 1;
      const rowPad = (previousLane !== null && lane !== previousLane)
        ? 2 * LAYOUT.contentPadding
        : LAYOUT.visualIndent;
      previousLane = lane;
      grid.rows[i] = Math.max(...inRow.map(x => x.h)) + rowPad;
    }
  }

  getElemLaneNumber(elemId) {
    const node = this.nodesById.get(elemId);
    if (!node || !node.laneId) return 1;
    return this.laneIndexById.get(node.laneId) || 1;
  }

  /**
   * D62/D66: единственный ответ «сколько занимает узел».
   *
   * `footprint` собирает всё, что участвует в измерении: фигуру, поставленную
   * подпись, кандидатов подписи по геометрии, резервы артефактов и (в фазе 4)
   * кружок граничного события. Потребители берут готовые ВИДЫ одного объекта,
   * а не собирают прямоугольники каждый по-своему:
   *
   * - `top`/`bottom` — вертикальный габарит контента (дорожки, Y-компрессор);
   * - `occupied` — препятствия для роутера и подписей;
   * - `window` — X-окно для interval packing рядов;
   * - `intervalsX` — интервалы X-сжатия: фигура с боковыми выносами, текст
   *   подписи, поставленная подпись;
   * - `poolRect` — габарит узла для пула (низ — с резервом `labelsBelow`);
   * - `bounds` — bbox всего контента (основа клетки в фазе 2);
   * - `labelBands` — кандидаты подписи по геометрии (бывший `labelBandsOf`).
   *
   * `labelPos` пока остаётся входом для `labels`: фаза 1 не меняет геометрию.
   * Фазы 3/5 переведут потребителей на `labelBands`/`occupied`, и `labelPos`
   * станет только выходом.
   */
  footprint(params) {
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
    let top = figure.y - artifacts.aboveTop;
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

    // Интервалы X-сжатия — ровно те, что X-компрессор собирал вручную до D67:
    // фигура с боковыми выносами, текст подписи по центру и поставленная
    // подпись. Ленивые, как `labelBands`: footprint зовут и в O(n²)-циклах.
    const textWidth = () => (p.node ? layout.labelWidth(p.node) : 0);
    const intervalsX = () => {
      const intervals = [[
        figure.x - artifacts.left,
        figure.x + figure.width + artifacts.right,
      ]];
      const textW = textWidth();
      if (textW > 0) {
        const center = figure.x + figure.width / 2;
        intervals.push([center - textW / 2, center + textW / 2]);
      }
      for (const item of labels) {
        intervals.push([item.x, item.x + item.width]);
      }
      return intervals;
    };

    // Габарит для пула: низ — с резервом `labelsBelow` (так считал `updatePool`).
    const poolRect = {
      x: figure.x - artifacts.left,
      y: figure.y - artifacts.aboveTop,
      width: figure.width + artifacts.left + artifacts.right,
      height: figure.height + (p.labelsBelow || 0) + artifacts.below
        + artifacts.aboveTop,
    };

    // Bbox всего контента — основа клетки в фазе 2. Пока никем не используется.
    let boundsLeft = figure.x - artifacts.left;
    let boundsRight = figure.x + figure.width + artifacts.right;
    for (const item of labels) {
      boundsLeft = Math.min(boundsLeft, item.x);
      boundsRight = Math.max(boundsRight, item.x + item.width);
    }
    const bounds = {
      x: boundsLeft,
      y: top,
      width: boundsRight - boundsLeft,
      height: bottom - top,
    };

    return {
      figure,
      labels,
      // Кандидаты подписи по геометрии (`labelBandsOf`), ленивые.
      get labelBands() {
        return layout.labelBandsOf(p);
      },
      // Кружок граничного события — отдельный параметр; в клетку владельца
      // он войдёт в фазе 4 вместе со стеком артефактов.
      pin: null,
      artifacts,
      labelsBelow: p.labelsBelow || 0,
      top,
      bottom,
      occupied,
      get intervalsX() {
        return intervalsX();
      },
      poolRect,
      bounds,
      // X-окно фигуры: фигура + артефакты сбоку + текст подписи (`windowOf`).
      get window() {
        let left = figure.x - artifacts.left;
        let right = figure.x + figure.width + artifacts.right;
        const textW = textWidth();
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
        const cur = this.artifactsAboveTask.get(ownerId) || 0;
        this.artifactsAboveTask.set(ownerId, cur + need);
        continue;
      }

      // Кружок на НИЖНЕЙ грани РАМКИ (развёрнутый подпроцесс) свисает за её низ.
      // Низ контента фигуры — `y + realH + artifactsBelow`, и без резерва дорожка
      // считает низом контента саму рамку: полоса границы дорожек встаёт по низу
      // рамки, кружок уходит за неё, а полоса под ним оказывается «мёртвой» —
      // следующий проход сжатия поднимает туда блок следующей дорожки. В «Закупке по заявке»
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
   * Нужен циклу «сходимость подпись ↔ трасса»: он повторяет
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
      const busy = [];
      for (const [otherId] of repr) {
        if (otherId === id) continue;
        const other = this.elemParams.get(otherId);
        if (other) busy.push(...this.footprint(other).labels);
      }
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
      bands.push({ x: p.x + (p.w || 0) / 2 - size.width / 2,
        y: p.y + (p.realH || p.h || 0) + LAYOUT.eventLabelGap,
        width: size.width, height: size.height });
    }
    return bands;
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
    const labelY = p.y + (p.realH || p.h) + LAYOUT.eventLabelGap;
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
    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;
      if (elem.tag === 'boundaryEvent') continue;
      const rowParams = this.elemParams.get(id);
      if (!rowParams) continue;
      if ((rowParams.p || null) !== (processId || null)) continue;
      const realH = rowParams.realH || rowParams.h;
      rowRealH.set(rowParams.r, Math.max(rowRealH.get(rowParams.r) || 0, realH));
    }

    for (const [id, elem] of repr) {
      if (elem.tag === 'sequenceFlow' || elem.tag === 'laneSet') continue;
      if (elem.tag === 'incoming' || elem.tag === 'outgoing') continue;

      const params = this.elemParams.get(id);
      if (!params) continue;

      const cellHeight = grid.rows[params.r - 1] || 0;

      const accumulatedWidth  = grid.cols.slice(0, params.c - 1).reduce((a, b) => a + b, 0);
      const accumulatedHeight = grid.rows.slice(0, params.r - 1).reduce((a, b) => a + b, 0);

      const taskH = params.realH || params.h;
      const rowH  = Math.max(rowRealH.get(params.r) || 0, taskH);

      // центр полосы ряда: фигура прижата к низу клетки и отстоит от него на
      // `visualIndent`, сверху остаётся резерв под артефакты и подписи ряда.
      // Резерв под подписью события (`labelsBelow`) фигуру НЕ поднимает: подпись
      // висит под ней и остаётся контентом, а поднятая фигура оставляла под
      // собой пустую полосу — зазор между дорожками вырастал на её высоту.
      const rowCenter = accumulatedHeight + cellHeight - LAYOUT.visualIndent - rowH / 2;

      // D67: фигура стоит на оси content-полосы (`footprint.left`). Остаток
      // ширины — это `channel` под трассы и плашки, а не свободное место,
      // которое надо делить пополам.
      const footprint = this.xFootprint(params);

      params.x = accumulatedWidth + footprint.left + subprocessShiftLeft;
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
          const targetCenter = targetParams.x + (targetParams.w || 0) / 2;
          const sourceCenter = sourceParams.x + (sourceParams.w || 0) / 2;
          const targetCenterY = targetParams.y + (targetParams.realH || targetParams.h || 0) / 2;
          if (targetCenter > sourceCenter + 0.5 && targetParams.x < firstWaypoint[0] - 0.5
              && targetCenterY < firstWaypoint[1] - 0.5) {
            // Цель перекрывает кружок по X: левая грань развернула бы поток
            // назад. Входим в центр правой грани после вертикали вверх.
            this.setEdgeParams(id, [
              firstWaypoint,
              [firstWaypoint[0], targetCenterY],
              [targetParams.x + (targetParams.w || 0), targetCenterY],
            ], elem);
            continue;
          }
          this.setEdgeParams(id, this.boundaryUpRoute(firstWaypoint, targetParams), elem);
          continue;
        }

        const firstWaypoint = this.getNodeHandleCoords(sourceParams.id, 'b');
        const boundaryTargetCenter = targetParams.x + (targetParams.w || 0) / 2;
        const boundarySourceCenter = sourceParams.x + (sourceParams.w || 0) / 2;
        const boundaryTargetCenterY = targetParams.y
          + (targetParams.realH || targetParams.h || 0) / 2;
        if (boundaryTargetCenter > boundarySourceCenter + 0.5
            && targetParams.x < firstWaypoint[0] - 0.5
            && boundaryTargetCenterY > firstWaypoint[1] + 0.5) {
          // Цель перекрывает кружок по X: входим в центр правой грани.
          this.setEdgeParams(id, [
            firstWaypoint,
            [firstWaypoint[0], boundaryTargetCenterY],
            [targetParams.x + (targetParams.w || 0), boundaryTargetCenterY],
          ], elem);
          continue;
        }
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

      // Направление — по фактическим центрам: после сжатия `c/r` могут
      // разойтись с геометрией.
      const scx = sourceParams.x + (sourceParams.w || 0) / 2;
      const tcx = targetParams.x + (targetParams.w || 0) / 2;
      const scy = sourceParams.y + (sourceParams.realH || sourceParams.h || 0) / 2;
      const tcy = targetParams.y + (targetParams.realH || targetParams.h || 0) / 2;
      const isRightShift = scx < tcx - 0.5;
      const isDownShift  = scy < tcy - 0.5;
      const isUpShift    = scy > tcy + 0.5;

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
        // Вертикаль от грани источника, затем горизонталь в грань цели.
        waypoints = this.twoSegmentRoute(firstWaypoint, lastWaypoint, false, routeOwner, routeSkip);
      } else if (arrowType === 'tl') {
        // Ветка шлюза вверх — всегда уголок «вверх → вправо», без обхода
        // подписей (`gatewayUpRoute`).
        waypoints = this.gatewayUpRoute(firstWaypoint, lastWaypoint);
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

      // INV-22: если цель правее источника, трасса не может закончиться левее
      // старта. После сжатия старый тип маршрута может развернуть поток — тогда
      // входим в верхнюю/нижнюю грань цели, а не в левую.
      const tail = waypoints[waypoints.length - 1];
      if (tcx > scx + 0.5 && tail[0] < firstWaypoint[0] - 0.5) {
        const face = tcy >= scy ? 't' : 'b';
        const entry = this.getNodeHandleCoords(targetParams.id, face);
        waypoints = this.faceEntryRoute(firstWaypoint, entry, targetParams,
          routeOwner, routeSkip);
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
   * Ветка шлюза, ушедшая ВВЕРХ (в дорожку другой роли): уголок «вверх → вправо».
   *
   * Форма зафиксирована правилом: стрелка выходит из ВЕРХНЕГО стыка ромба
   * перпендикулярно грани, идёт вверх и входит в левую грань цели. Обход
   * подписей здесь запрещён: `corridorRoute` ставил вертикаль в свободный
   * коридор за подписью события-соседа, и трасса получала две ступеньки по
   * `columnGap`/2 у самого ромба — «вправо → вверх → вправо». Стрелка читалась
   * как выходящая вбок, а не из верхней грани (`bpmn_travel_booking`: «нет» от
   * «Согласовано?»).
   *
   * Перечёркивание подписи, из-за которого включался обход, — задача размещения
   * подписей (`placeEventLabel`/`spreadEventLabelsFromStrokes`), а не трассы:
   * точки входа и выхода в фигуры не двигаются.
   */
  gatewayUpRoute(firstWaypoint, lastWaypoint) {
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

    // Прямая занята подписью — меняем ФОРМУ трассы, но не анкер: вход остаётся
    // в центр той же грани. Уход в левую грань разворачивал поток назад
    // (7.txt: Flow_6, цель ниже и правее источника).
    return this.corridorRoute(firstWaypoint, lastWaypoint, owner, skipIds);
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

        for (const label of this.footprint(p).labels) {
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

      for (const box of this.footprint(p).occupied) {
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

      // Фигура с резервом сверху и поставленная подпись — один `occupied`.
      for (const box of this.footprint(p).occupied) {
        const crosses = x > box.x + 0.5 && x < box.x + box.width - 0.5
          && top < box.y + box.height - 0.5 && bottom > box.y + 0.5;
        if (crosses) return true;
      }
    }

    return false;
  }


  /**
   * Трасса потока и плашка его подписи.
   *
   * `label` — точка для DI, `labelBox` — полная рамка: bpmn.io рисует подпись
   * строго по ней.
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
   * D69: страховка роутера после компакции.
   *
   * Старый `calcEdges` выбирает форму по `arrowType` и не проверяет все
   * сегменты на фигуры. После Y-слияния рядов вертикаль/горизонталь может
   * пройти сквозь фигуру. Для такого потока перебираются свободные
   * вертикальные и горизонтальные коридоры; берётся первый чистый. Порты
   * входа и выхода не меняются.
   */
  avoidFigureCrossings(repr, owner) {
    for (const [id, elem] of repr) {
      if (elem.tag !== 'sequenceFlow') continue;
      const edge = this.edgesParams.get(id);
      if (!edge || !edge.waypoints || edge.waypoints.length < 2) continue;
      const skip = new Set([elem.sourceRef, elem.targetRef]);
      if (this.routeClear(edge.waypoints, owner, skip)) continue;

      const first = edge.waypoints[0];
      const last = edge.waypoints[edge.waypoints.length - 1];
      const candidates = [this.corridorRoute(first, last, owner, skip)];

      const source = this.elemParams.get(elem.sourceRef);
      const target = this.elemParams.get(elem.targetRef);
      const xSeeds = new Set();
      if (source) {
        xSeeds.add(source.x + (source.w || 0) + LAYOUT.columnGap);
        xSeeds.add(source.x - LAYOUT.columnGap);
      }
      if (target) {
        xSeeds.add(target.x - LAYOUT.columnGap);
        xSeeds.add(target.x + (target.w || 0) + LAYOUT.columnGap);
      }
      xSeeds.add((first[0] + last[0]) / 2);
      for (const x of this.freeCorridorsByGeometry(first, last, owner, skip)) {
        xSeeds.add(x);
      }
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined || p.y === undefined) continue;
        const box = this.footprint(p).bounds;
        xSeeds.add(box.x - LAYOUT.columnGap);
        xSeeds.add(box.x + box.width + LAYOUT.columnGap);
      }
      for (const x of xSeeds) {
        candidates.push([first, [x, first[1]], [x, last[1]], last]);
      }

      const ySeeds = new Set();
      if (source) {
        ySeeds.add(source.y + (source.realH || source.h || 0)
          + LAYOUT.visualIndent);
        ySeeds.add(source.y - LAYOUT.visualIndent);
      }
      if (target) {
        ySeeds.add(target.y - LAYOUT.visualIndent);
        ySeeds.add(target.y + (target.realH || target.h || 0)
          + LAYOUT.visualIndent);
      }
      ySeeds.add((first[1] + last[1]) / 2);
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined || p.y === undefined) continue;
        const box = this.footprint(p).bounds;
        ySeeds.add(box.y - LAYOUT.visualIndent);
        ySeeds.add(box.y + box.height + LAYOUT.visualIndent);
      }
      for (const y of ySeeds) {
        candidates.push([first, [first[0], y], [last[0], y], last]);
      }

      const clear = candidates.find(route => this.routeClear(route, owner, skip));
      if (clear) this.setEdgeParams(id, clear, elem);
    }
  }


  /** Чиста ли трасса: ни один сегмент не режет фигуру своего контейнера. */
  routeClear(waypoints, owner, skipIds) {
    const points = simplifyWaypoints(waypoints);
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.x === undefined || p.y === undefined) continue;
        // Поток видит ВСЁ содержимое процесса, включая вложенные подпроцессы
        // (B-21): подпись шлюза внутри рамки — такое же препятствие, как
        // фигура своего ряда.
        if (skipIds && skipIds.has(p.id)) {
          // Своя фигура — не препятствие (трасса начинается на её грани), но
          // её подпись — препятствие: исходящая вниз вертикаль шлюза иначе
          // перечёркивает его же подпись.
          for (const label of this.footprint(p).labels) {
            if (this.segmentHitsBox(a, b, label)) return false;
          }
          continue;
        }
        // Весь footprint: фигура, подписи, боковые артефакты. Иначе обход
        // спасает фигуру, но кладёт трассу на подпись шлюза.
        if (this.segmentHitsBox(a, b, this.footprint(p).bounds)) return false;
      }
    }
    return true;
  }


  /** Пересекает ли осевой отрезок внутренность прямоугольника. */
  segmentHitsBox(a, b, box, margin = 0.5) {
    const left = box.x + margin;
    const right = box.x + box.width - margin;
    const top = box.y + margin;
    const bottom = box.y + box.height - margin;
    if (right <= left || bottom <= top) return false;
    const [x1, y1] = a;
    const [x2, y2] = b;
    if (Math.abs(x1 - x2) < 0.5) {
      return x1 > left && x1 < right
        && Math.min(y1, y2) < bottom && Math.max(y1, y2) > top;
    }
    if (Math.abs(y1 - y2) < 0.5) {
      return y1 > top && y1 < bottom
        && Math.min(x1, x2) < right && Math.max(x1, x2) > left;
    }
    return false;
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
      // D62/D66: фигура, резерв артефактов над ней и поставленная подпись —
      // одним ответом `footprint`, без отдельных чтений `artifactsH`/`labelPos`.
      result.push(...this.footprint(p).occupied);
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
        y: p.y + (p.realH || p.h) + LAYOUT.eventLabelGap,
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
   * фигуры уже стоят, и границы сетки могли разойтись с геометрией. Полоса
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
   * шире (`contentRight`), но поздние проходы до D67 (`compactDeadColumns`,
   * `alignVisualColumns`) тянули соседнюю колонку к фигуре и снова клали её на
   * текст. Здесь правый сосед отодвигается ровно на ширину подписи: блок задачи
   * фактически становится шире, а трассы пересчитываются после сдвига.
   */
  clearBoundaryLabelColumns(repr) {
    // Кружок обязан стоять на грани владельца. К этому проходу фигуры уже
    // двигали `pullNodesLeft`, `compactDeadColumns` и `alignVisualColumns`
    // (удалены/переименованы в D67), а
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
   * D67: единственный X-компрессор.
   *
   * Пустая полоса → 0, непустая — не меньше `columnGap`; сдвигается суффикс.
   * Интервалы узлов — из `footprint.intervalsX`, плашки потоков и коридоры
   * связей — из `edgesParams`/`messageCorridorsFor`.
   */
  compressAxis(axis) {
    if (axis !== 'x') return;
    const threshold = LAYOUT.columnGap;
    const params = [...this.elemParams.values()].filter(
      p => p.id && !p.p && p.x !== undefined && p.w !== undefined);

    const intervals = [];
    for (const p of params) {
      // Всё, что занимает узел по X, — один ответ `footprint`: фигура с
      // боковыми выносами, текст подписи и поставленная подпись. Сжатие не
      // должно съесть ни место артефакта, ни полосу подписи.
      intervals.push(...this.footprint(p).intervalsX);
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


  /**
   * Python-компрессор X: липкий сдвиг суффикса по подорожечным фронтам.
   *
   * Это НЕ `compressAxis` (глобальные пустые промежутки). Для каждой колонки
   * справа налево собирается суффикс — все элементы с `x >= левой границы
   * колонки`. Для каждой полосы ряда считается зазор между самым правым
   * статичным и самым левым сдвигаемым элементом; суффикс едет влево на
   * минимум этих зазоров. Поэтому «лесенка» схлопывается даже там, где
   * глобального пустого промежутка нет: фигура в другой полосе тоже входит
   * в суффикс и едет вместе с ним.
   */
  /**
   * Все концы контейнера — на общей правой границе.
   *
   * Берётся самый правый из концов; остальные встают по нему. Это задаёт
   * правый фронт, от которого потом считается сжатие колонок. Один конец
   * ничего не меняет: его правый край и так граница.
   */
  alignEndEventRight(processId, repr) {
    const owner = processId || null;
    const ends = [];
    for (const [id, elem] of repr) {
      if (elem.tag !== 'endEvent') continue;
      const p = this.elemParams.get(id);
      if (!p || p.x === undefined || p.spec) continue;
      if ((p.p || null) !== owner) continue;
      ends.push(p);
    }
    if (ends.length < 2) return;
    let right = -Infinity;
    for (const p of ends) right = Math.max(right, p.x + (p.w || 0));
    for (const p of ends) p.x = right - (p.w || 0);
  }

  /**
   * Фактический правый край содержимого фигуры: фигура, её подпись и подписи
   * прикреплённых boundary-событий. В отличие от `contentRight`, это не резерв
   * «на будущее», а уже занятое место — по нему и меряем фронт дорожки.
   */
  contentRightOf(p) {
    let right = p.x + (p.w || 0) + (p.artifactsRight || 0);
    const node = p.node;
    const labelW = node ? this.labelWidth(node) : 0;
    if (labelW > 0) {
      // Подпись события/шлюза центрируется по фигуре — её ширина тоже контент.
      const center = p.x + (p.w || 0) / 2;
      right = Math.max(right, center + labelW / 2);
    }
    if (node && node.labelPos) {
      right = Math.max(right, node.labelPos.x + node.labelPos.width);
    }
    for (const [, elem] of this.repr) {
      if (elem.tag !== 'boundaryEvent') continue;
      if (!elem.node || elem.node.attachedToRef !== p.id) continue;
      const label = elem.node.labelPos;
      if (label) right = Math.max(right, label.x + label.width);
    }
    return right;
  }

  /**
   * Правый предел для клетки: если в её дорожке и по её Y стоит развёрнутая
   * рамка подпроцесса, клетка не имеет права встать левее рамки.
   */
  frameRightLimit(p) {
    let limit = -Infinity;
    const top = p.y;
    const bottom = p.y + (p.realH || p.h || 0);
    const laneId = p.node && p.node.laneId;
    for (const frame of this.elemParams.values()) {
      if (!frame.id || frame.p || frame.spec || frame === p) continue;
      if (!this.isExpandedFrame(frame)) continue;
      if (!frame.node || frame.node.laneId !== laneId) continue;
      const frameBottom = frame.y + (frame.realH || frame.h || 0);
      if (bottom <= frame.y + 0.5 || top >= frameBottom - 0.5) continue;
      limit = Math.max(limit, frame.x + (frame.w || 0) + LAYOUT.columnGap);
    }
    return limit;
  }

  /**
   * Выравнивание левого края логической колонки.
   *
   * Клетки одной логической колонки, чьи Y-окна не пересекаются, встают на
   * общий левый край; перекрывающиеся по Y — в следующую полосу. Ширина
   * полосы — max footprint; следующая полоса — через `columnGap`. Двигаем
   * только влево: убираем пустой зазор, но не раздвигаем схему.
   */
  packColumnsByY() {
    const B = this.numOfBrunches || 1;
    const groups = new Map();
    for (const p of this.elemParams.values()) {
      if (!p.id || p.p || p.spec || p.x === undefined) continue;
      if (p.node && p.node.tag === 'boundaryEvent') continue;
      const col = Math.floor(((p.c || 1) - 1) / B) + 1;
      if (!groups.has(col)) groups.set(col, []);
      groups.get(col).push(p);
    }

    const laneFront = new Map();
    for (const col of [...groups.keys()].sort((a, b) => a - b)) {
      const cells = groups.get(col);
      if (cells.length < 2) continue;

      const infos = cells.map((p) => {
        const fp = this.footprint(p);
        return {
          p,
          left: fp.bounds.x,
          top: fp.top,
          bottom: fp.bottom,
          width: fp.bounds.width,
          leftOff: p.x - fp.bounds.x,
        };
      });
      infos.sort((a, b) => a.left - b.left);

      const base = Math.min(...infos.map(i => i.left));
      const bands = [];
      for (const info of infos) {
        let band = bands.find(b => info.bottom <= b.top - LAYOUT.visualIndent
          || info.top >= b.bottom + LAYOUT.visualIndent);
        if (!band) {
          band = { top: info.top, bottom: info.bottom, width: 0, items: [] };
          bands.push(band);
        }
        band.top = Math.min(band.top, info.top);
        band.bottom = Math.max(band.bottom, info.bottom);
        band.width = Math.max(band.width, info.width);
        band.items.push(info);
      }

      let x = base;
      for (const band of bands) {
        for (const info of band.items) {
          const laneId = info.p.node && info.p.node.laneId;
          const laneMin = laneFront.get(laneId) || -Infinity;
          const target = Math.min(info.p.x,
            Math.max(x + info.leftOff, laneMin, this.frameRightLimit(info.p)));
          const dx = target - info.p.x;
          if (dx < -0.5) this.shiftParamX(info.p, dx);
          // Порядок внутри дорожки: следующая фигура не может встать левее.
          const right = this.contentRightOf(info.p) + LAYOUT.columnGap;
          laneFront.set(laneId, Math.max(laneFront.get(laneId) || -Infinity, right));
        }
        x += band.width + LAYOUT.columnGap;
      }
      // Рамка/кружок boundary переезжают вместе с владельцем: иначе подпись
      // остаётся на старом x и раздувает фронт следующей колонки.
      this.attachBoundaryParams(this.repr);
      for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
    }
  }

  /**
   * Per-lane X-упаковка: каждая дорожка сжимает свои фигуры независимо.
   * Двигаем только влево; коридоры message flow — препятствие.
   */
  packLanesX(process) {
    if (!process || !process.lanes.length) return;
    const corridors = this.messageCorridorsFor(null);
    for (const lane of process.lanes) {
      const items = [...this.elemParams.values()].filter(p => p.id
        && !p.p && !p.spec && p.x !== undefined
        && p.node && p.node.laneId === lane.id
        && p.node.tag !== 'boundaryEvent');
      items.sort((a, b) => a.x - b.x);

      let front = null;
      for (let i = 0; i < items.length; i++) {
        const p = items[i];
        const w = p.w || 0;
        let target = p.x;
        if (front !== null && p.x > front + 0.5) target = front;
        target = Math.min(p.x, Math.max(target, this.frameRightLimit(p)));

        for (const c of corridors) {
          if (p.id === c.nodeId) continue;
          const top = p.y;
          const bottom = p.y + (p.realH || p.h || 0);
          const onPath = (c.dir === 'down' && bottom > c.from + 0.5)
            || (c.dir === 'up' && top < c.from - 0.5);
          if (!onPath) continue;
          if (target > c.x || target + w < c.x) continue;
          const left = c.x - LAYOUT.visualIndent / 2 - w;
          if (front === null || left >= front) target = Math.min(target, left);
        }

        if (target < p.x - 0.5) {
          const dx = p.x - target;
          for (let j = i; j < items.length; j++) this.shiftParamX(items[j], -dx);
        }
        const right = this.contentRightOf(p) + LAYOUT.columnGap;
        front = front === null ? right : Math.max(front, right);
      }
    }
  }

  /**
   * Фигура, реально пересекающая развёрнутую рамку подпроцесса по X и Y
   * в своей дорожке, отодвигается за правый край рамки вместе с суффиксом.
   */
  clearFrameOverlaps() {
    const frames = [...this.elemParams.values()].filter(p => p.id && !p.p && !p.spec
      && this.isExpandedFrame(p));
    for (const frame of frames) {
      const laneId = frame.node && frame.node.laneId;
      if (!laneId) continue;
      const frameRight = frame.x + (frame.w || 0);
      const frameBottom = frame.y + (frame.realH || frame.h || 0);
      const laneItems = [...this.elemParams.values()].filter(p => p.id && !p.p && !p.spec
        && p.node && p.node.laneId === laneId && p.node.tag !== 'boundaryEvent')
        .sort((a, b) => a.x - b.x);

      for (const p of laneItems) {
        if (p === frame) continue;
        if (p.y >= frameBottom - 0.5 || p.y + (p.realH || p.h || 0) <= frame.y + 0.5) continue;
        if (p.x >= frameRight - 0.5 || p.x + (p.w || 0) <= frame.x + 0.5) continue;
        const need = frameRight + LAYOUT.columnGap - p.x;
        if (need <= 0.5) continue;
        for (const q of laneItems) {
          if (q.x >= p.x - 0.5) this.shiftParamX(q, need);
        }
      }
    }
  }

  /**
   * Коридор message flow свободен: фигура, накрывающая его ось, уезжает вправо
   * вместе с суффиксом своей дорожки. Один сдвиг на дорожку и коридор.
   */
  keepMessageCorridorsX() {
    const corridors = this.messageCorridorsFor(null);
    if (!corridors.length) return;
    for (const c of corridors) {
      const lanes = new Set([...this.elemParams.values()]
        .filter(p => p.id && !p.p && !p.spec && p.node && p.node.laneId)
        .map(p => p.node.laneId));
      for (const laneId of lanes) {
        const items = [...this.elemParams.values()].filter(p => p.id && !p.p && !p.spec
          && p.node && p.node.laneId === laneId && p.node.tag !== 'boundaryEvent'
          && p.id !== c.nodeId && !this.isExpandedFrame(p))
          .sort((a, b) => a.x - b.x);
        for (let i = 0; i < items.length; i++) {
          const p = items[i];
          const top = p.y;
          const bottom = p.y + (p.realH || p.h || 0);
          const onPath = (c.dir === 'down' && bottom > c.from + 0.5)
            || (c.dir === 'up' && top < c.from - 0.5);
          if (!onPath) continue;
          if (p.x > c.x + 0.5 || p.x + (p.w || 0) < c.x - 0.5) continue;
          const need = (c.x + LAYOUT.visualIndent / 2) - p.x;
          if (need <= 0.5) continue;
          for (let j = i; j < items.length; j++) {
            if (items[j].x >= p.x - 0.5) this.shiftParamX(items[j], need);
          }
          break;
        }
      }
    }
  }

  optimizeLayout() {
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
    const restEls = [...this.filterElements(idx, axis, 'begin')];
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
      if (dim === 'x') shiftingProj -= (borderShifting.artifactsLeft || 0);
      // Статичный фронт — ПРАВЫЙ край фигуры/подписи, а не левый `x`:
      // иначе суффикс сдвигается внутрь широкой фигуры (INV-1) и разворачивает
      // поток (INV-22). Для waypoint размер нулевой.
      const staticSize = dim === 'x'
        ? (borderStatic.w || borderStatic.width || 0)
        : (borderStatic.realH || borderStatic.h || borderStatic.height || 0);
      let staticProj = borderStatic[dim] + staticSize;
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
    const origin = axis === 'cols' ? this.compressOriginX : this.compressOriginY;
    const rel = dot - origin;
    let acc = 0;
    for (let i = 0; i < this.grid[axis].length; i++) {
      acc += this.grid[axis][i];
      if (rel < acc) return i;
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
      if (this.compressRepr && !this.compressRepr.has(flowId)) continue;
      const waypoints = edge.waypoints;
      for (let i = 0; i < waypoints.length; i++) {
        const wp = waypoints[i];
        result.push({
          x: wp[0], y: wp[1], idx: i, is_label: false,
          parent: flowId, is_virtual: false, is_intermediate: false, add_gap: false,
        });
      }
      // Подпись потока — контент только когда она есть. У трассы без имени
      // `label` — служебная точка у старта, и как ограничитель она запрещала
      // бы сдвигать правую часть ближе `columnGap` к началу своей трассы.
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
   * Виртуальные точки трасс — по одной на каждую полосу сетки, которую
   * отрезок пересекает поперёк оси сжатия.
   *
   * Без них сжатие «проезжает» сквозь трассу: вертикаль длинного потока не
   * держит ни один ряд, и правая часть схемы уезжает влево, пока не упрётся
   * в первое препятствие, которое оказалось в её ряду. Полоса берётся по
   * ДРУГОЙ оси (для `cols` — `rows`), диапазон — по координатам отрезка на
   * этой же оси.
   */
  getVirtualWaypoints(axis) {
    const axisIdx = axis === 'cols' ? 0 : 1;
    const otherIdx = 1 - axisIdx;
    const axisXY = axis === 'cols' ? 'x' : 'y';
    const otherXY = axis === 'cols' ? 'y' : 'x';
    const otherOrigin = axis === 'cols' ? this.compressOriginY : this.compressOriginX;

    const filteredData = new Map();
    for (const [key, val] of this.edgesParams) {
      if (this.compressRepr && !this.compressRepr.has(key)) continue;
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
      const end = Math.max(...coords);
      const constComp = waypoints[0][axisIdx];

      let acc = 0;
      for (const bar of this.grid[otherIdx === 0 ? 'cols' : 'rows']) {
        const lower = acc;
        acc += bar;
        if (bar <= 0) continue;
        if (Math.max(start, lower) >= Math.min(end, acc)) continue;
        result.push({
          is_label: false, parent: key, idx: null, add_gap: false,
          is_virtual: true, [axisXY]: constComp,
          [otherXY]: otherOrigin + lower + bar / 2,
        });
      }
    }

    // Коридоры сообщений — такие же виртуальные точки: держат вертикаль
    // свободной при сжатии по X (D28).
    if (axis === 'cols') {
      for (const corridor of this.messageCorridorsFor(null)) {
        result.push({
          is_label: false, parent: null, idx: null, add_gap: true,
          is_virtual: true, x: corridor.x, y: corridor.from,
        });
      }
    }

    return result;
  }

  filterElements(idx, axis, direction, elsToFilter) {
    if (!this.grid[axis] || !this.grid[axis][idx - 1]) return [];
    const axisXY = axis === 'cols' ? 'x' : 'y';
    const origin = axis === 'cols' ? this.compressOriginX : this.compressOriginY;
    const lower = origin + this.grid[axis].slice(0, idx - 1).reduce((a, b) => a + b, 0);
    const upper = lower + this.grid[axis][idx - 1];

    const match = (x) => {
      const v = x[axisXY];
      if (direction === 'begin') return v < lower;
      if (direction === 'end') return v >= lower;
      return lower <= v && v < upper;
    };

    if (!elsToFilter) {
      const converted = this.getConvertedWaypoints();
      const virtual = this.getVirtualWaypoints(axis);
      const inContainer = (p) => (this.compressContainer
        ? p.p === this.compressContainer
        : !p.p);
      return [
        ...[...this.elemParams.values()].filter(inContainer).filter(match),
        ...converted.filter(match),
        ...virtual.filter(match),
      ];
    }
    return elsToFilter.filter(match);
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
   * `footprint.top`/`footprint.bottom` узлов каждой дорожки. Линии бассейна строятся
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

    const wallTop = wall ? this.footprint(wall).top : null;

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
        const top = this.footprint(p).top;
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
        && this.footprint(p).bottom > gap.from + 1e-6
        && this.footprint(p).top < gap.bottom - 1e-6);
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
              rest = Math.max(rest, this.footprint(p).bottom);
            }
            continue;
          }
          const otherLane = (p.node && p.node.laneId
            && this.laneIndexById.get(p.node.laneId)) || 1;
          if (otherLane > laneNo) lowerTop = Math.min(lowerTop, this.footprint(p).top);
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
    if (leadingShift) this.compressLaneGaps(process);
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
    // сама: у фигуры с подписью снизу (`footprint.bottom` включает её резерв) до
    // следующего ряда выходит 25 px, и снятие такого зазора до `visualIndent`
    // сдвигало готовые блоки на 7–15 px, ломая принятые эталоны (`bpmn_ide_example`,
    // `bpmn_branches_artifacts`), хотя пустых полос там нет.
    const limit = 2 * LAYOUT.visualIndent;

    let minX = Infinity, maxX = -Infinity;
    for (const p of region) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x + (p.w || 0));
    }

    const intervals = region.map((p) => {
      const fp = this.footprint(p);
      return [fp.top, fp.bottom];
    });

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
   * D67: единственный Y-компрессор дорожек.
   *
   * Между контентом соседних дорожек — ровно `2*contentPadding` (36). Меряем
   * фактический footprint (фигуры, артефакты, подписи, кружки boundary), а не
   * `grid.rows`: после посадки только фактическая геометрия имеет смысл.
   * Сдвигается нижняя дорожка и все, что ниже; верхние зазоры уже выставлены.
   */
  compressLaneGaps(process) {
    const lanes = process && process.lanes ? process.lanes : [];
    if (lanes.length < 2) return;

    const index = new Map();
    lanes.forEach((lane, i) => index.set(lane.id, i));

    const spans = lanes.map(() => ({ top: null, bottom: null }));
    const measure = () => {
      for (const span of spans) { span.top = null; span.bottom = null; }
      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.y === undefined) continue;
        const node = p.node;
        if (!node || !node.laneId || !index.has(node.laneId)) continue;
        const i = index.get(node.laneId);
        const fp = this.footprint(p);
        spans[i].top = spans[i].top === null ? fp.top : Math.min(spans[i].top, fp.top);
        spans[i].bottom = spans[i].bottom === null ? fp.bottom
          : Math.max(spans[i].bottom, fp.bottom);
      }
      lanes.forEach((lane, i) => {
        if (spans[i].bottom === null) return;
        spans[i].bottom = Math.max(spans[i].bottom, this.laneBypassBottom(lane));
      });
    };
    measure();

    const target = 2 * LAYOUT.contentPadding;
    let previous = null;
    for (let i = 0; i < lanes.length; i++) {
      const lower = spans[i];
      if (lower.top === null) continue;
      if (previous === null) {
        previous = i;
        continue;
      }
      const upper = spans[previous];
      const delta = target - (lower.top - upper.bottom);
      previous = i;
      if (Math.abs(delta) <= 0.5) continue;

      for (const p of this.elemParams.values()) {
        if (!p.id || p.spec || p.p || p.y === undefined) continue;
        const node = p.node;
        if (!node || !node.laneId || !index.has(node.laneId)) continue;
        if (index.get(node.laneId) < i) continue;
        if (node.tag === 'boundaryEvent') continue;   // едет за владельцем
        this.shiftParamY(p, delta);
      }
      for (let k = i; k < spans.length; k++) {
        if (spans[k].top !== null) spans[k].top += delta;
        if (spans[k].bottom !== null) spans[k].bottom += delta;
      }
    }

    this.attachBoundaryParams(this.repr);
    for (const sp of this.subprocesses) this.attachBoundaryParams(sp.repr);
  }


  /**
   * Сдвиг фигуры по вертикали вместе с её подписью.
   *
   * Подпись — отдельное поле (`labelPos`), и без этого сдвига `footprint.top` и
   * `footprint.bottom` возвращали бы её старую рамку: следующий раунд считал бы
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
   * транзакции уехала на 412 px влево на X-компрессоре, содержимое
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
      // обрезал комментарий и объект данных сверху.
      const above = p.p ? 0 : (p.artifactsH || 0);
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
          const fp = this.footprint(p);
          const t = fp.top;
          const b = fp.bottom;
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
        // `compressLaneGaps` до `2*contentPadding`.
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


  /**
   * Подтягивает рамки подпроцессов под фактический контент ПОСЛЕ финального
   * packing. Только рост, дети не двигаются: `syncSubprocessContents` сдвигал
   * их по устаревшему origin и ломал 3.txt.
   */
  growSubprocessFrames() {
    for (const sp of this.subprocesses) {
      const parent = this.elemParams.get(sp.id);
      if (parent) this.fitSubprocessFrame(sp, parent);
    }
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
    const bottom = Math.max(...content.map(p => p.y + (p.realH || p.h || 0)));

    const needW = right - parent.x + LAYOUT.subProcessPaddingRight;
    // Низ — тем же полем, что и у сетки рамки: полоса под маркер, если он есть.
    // Иначе рамка, выросшая по контенту, прижималась бы к низу картинки теснее,
    // чем рамка, посчитанная по сетке.
    const needH = bottom - parent.y + this.subProcessBottomPad(sp.node);

    if (needW > parent.w) parent.w = needW;

    const realH = parent.realH || parent.h;
    if (needH > realH) {
      parent.realH = needH;
      parent.h = needH + (parent.artifactsH || 0);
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
