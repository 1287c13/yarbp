// Точка входа раскладки конвертера `bpmn-di`: порт `bpmn-di-generator.py`
// целиком — шаги 1–9, сборка DI-словаря (`build_di_layer`) и запись геометрии
// в модель.
//
// Контракт модуля раскладки (как в `bpmn/layout/index.js` проекта yarbp):
//
//     new BpmnDiLayoutGenerator(model, options).generate()
//
// `generate()` заполняет ГЕОМЕТРИЮ модели (`bounds`, `waypoints`, `labelPos`),
// не меняя семантику: id, теги, состав, потоки остаются прежними.

import { buildDiLayer, schemeBlocks } from './assemble.js';
import { buildDiagram } from './diagram.js';
import { layoutStructure } from './structure.js';

/** Все узлы модели (рекурсивно по подпроцессам) в порядке объявления. */
function collectNodes(nodes, out = []) {
  for (const node of nodes || []) {
    out.push(node);
    if (node.children && node.children.length) collectNodes(node.children, out);
  }
  return out;
}

/**
 * Указатели модели по id: узлы, потоки и связи, артефакты, группы, дорожки,
 * участники — геометрия из `shapes`/`edges` пишется прямо в эти объекты.
 */
function indexModel(model) {
  const nodes = new Map();
  const flows = new Map();
  const artifacts = new Map();
  const groups = new Map();
  const lanes = new Map();
  const participants = new Map();

  for (const process of model.processes || []) {
    for (const node of collectNodes(process.flowNodes)) {
      nodes.set(node.id, node);
      for (const flow of node.sequenceFlows || []) flows.set(flow.id, flow);
      for (const assoc of node.dataInputAssocs || []) flows.set(assoc.id, assoc);
      for (const assoc of node.dataOutputAssocs || []) flows.set(assoc.id, assoc);
    }
    for (const flow of process.sequenceFlows || []) flows.set(flow.id, flow);
    for (const assoc of process.associations || []) flows.set(assoc.id, assoc);
    for (const ref of process.dataObjectRefs || []) artifacts.set(ref.id, ref);
    for (const ref of process.dataStores || []) artifacts.set(ref.id, ref);
    for (const group of process.groups || []) groups.set(group.id, group);
    for (const lane of process.lanes || []) lanes.set(lane.id, lane);
  }
  const collab = model.collaboration;
  if (collab) {
    for (const participant of collab.participants || []) participants.set(participant.id, participant);
    for (const flow of collab.messageFlows || []) flows.set(flow.id, flow);
    for (const assoc of collab.associations || []) flows.set(assoc.id, assoc);
    for (const ta of collab.textAnnotations || []) artifacts.set(ta.id, ta);
  }
  return { nodes, flows, artifacts, groups, lanes, participants };
}

const rect = (s) => ({ x: s.x, y: s.y, width: s.w, height: s.h });
const label = (s) => (s && s.label
  ? { x: s.label.x, y: s.label.y, width: s.label.w, height: s.label.h }
  : null);

/** Перенести `shapes`/`edges` в геометрию модели. */
function applyDi(index, shapes, edges) {
  for (const [ id, shape ] of shapes) {
    const node = index.nodes.get(id);
    if (node) {
      node.bounds = rect(shape);
      node.labelPos = label(shape);
      continue;
    }
    const artifact = index.artifacts.get(id);
    if (artifact) {
      artifact.bounds = rect(shape);
      artifact.labelPos = label(shape);
      continue;
    }
    const group = index.groups.get(id);
    if (group) {
      group.bounds = rect(shape);
      group.labelPos = label(shape);
      continue;
    }
    const lane = index.lanes.get(id);
    if (lane) {
      lane.bounds = rect(shape);
      continue;
    }
    const participant = index.participants.get(id);
    if (participant) participant.bounds = rect(shape);
  }

  for (const [ id, edge ] of edges) {
    const flow = index.flows.get(id);
    if (!flow) continue;
    flow.waypoints = edge.waypoints.map(p => [ p[0], p[1] ]);
    if (edge.label) flow.labelPos = label(edge);
  }
}

export class BpmnDiLayoutGenerator {
  constructor(model, options = {}) {
    this.model = model;
    this.options = options || {};
  }

  /**
   * Разложить схему портом `bpmn-di-generator`: блоки схемы (процессы со
   * своими раскладками, пулы, дорожки, «чёрные ящики»), DI-словарь
   * (`build_di_layer`) и запись геометрии в модель.
   */
  generate() {
    const model = this.model;
    const diagram = buildDiagram(model);

    // `options.processes` — подмножество процессов документа (по контракту
    // модуля раскладки); без опции — все процессы модели.
    const subset = this.options && this.options.processes;
    if (subset && subset.length) {
      const ids = new Set(subset.map(p => (typeof p === 'string' ? p : p.id)));
      diagram.processes = diagram.processes.filter(id => ids.has(id));
    }
    if (!diagram.processes.length) return;

    const blocks = schemeBlocks(diagram, layoutStructure);
    const { shapes, edges } = buildDiLayer(diagram, blocks);
    applyDi(indexModel(model), shapes, edges);
  }
}
