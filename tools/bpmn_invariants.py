# -*- coding: utf-8 -*-
"""Инварианты автораскладки BPMN: проверки №1–22 из SKILL §4.5.

Источник геометрии — XML, который лежит в `notes/cases/bpmn-golden/*.txt`
(эталон начинается со строки, подходящей под `^\\s*<\\?xml`). По умолчанию
проверяется СОХРАНЁННЫЙ XML: браузер не нужен. Режим `--fresh` рендерит
разметку тем же путём, что приложение (через `tests/bpmn_golden.py`), и
проверяет свежий вывод конвертера.

    python tools/bpmn_invariants.py                  все кейсы, сохранённый XML
    python tools/bpmn_invariants.py --fresh          свежий вывод конвертера
    python tools/bpmn_invariants.py --cases 7        только 7.txt
    python tools/bpmn_invariants.py --only INV-8,INV-17
    python tools/bpmn_invariants.py --json           машинный отчёт
    python tools/bpmn_invariants.py --update-known baseline/known_violations.json

Каждая проверка — отдельная функция с кодом `INV-<n>`; у нарушения есть
устойчивый ключ `код|кейс|сущность|причина`. Известные нарушения перечислены
в JSON-файле (`--known`, по умолчанию
`notes/bpmn-autolayout/baseline/known_violations.json`) с датой и пояснением:
молча они не отключаются — печатаются как `known: <кейс> (<дата>)`.

Код возврата: 0 — новых нарушений нет (известные допускаются), 1 — есть
новые нарушения, 2 — сбой запуска (нет кейсов, XML не разобрался, браузер).
"""

from __future__ import print_function

import argparse
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CASES_DIR = os.path.join(ROOT, 'notes', 'cases', 'bpmn-golden')
DEFAULT_KNOWN = os.path.join(ROOT, 'notes', 'bpmn-autolayout', 'baseline',
                             'known_violations.json')

NS = {
    'bpmn': 'http://www.omg.org/spec/BPMN/20100524/MODEL',
    'bpmndi': 'http://www.omg.org/spec/BPMN/20100524/DI',
    'dc': 'http://www.omg.org/spec/DD/20100524/DC',
    'di': 'http://www.omg.org/spec/DD/20100524/DI',
}

# Допуски — те же, что в коде раскладки (SKILL §4.5).
PADDING_TOLERANCE = 2.0
ANCHOR_TOLERANCE = 0.51
COLUMN_CENTER_TOLERANCE = 1.0
EVENT_LABEL_CENTER_TOLERANCE = 5.0
LABEL_STROKE_TOUCH = 1.5
EPS = 0.51

CONTENT_PADDING = 18.0
LANE_GAP = 2 * CONTENT_PADDING
COLUMN_GAP = 24.0
LANE_LABEL_WIDTH = 30.0
BOUNDARY_SIZE = 36.0
# D63/D91: поля рамки подпроцесса — из `layoutConfig.js`: сверху рамка оставляет
# `visualIndent` (18) + `subProcessPaddingTop` (10) = 28; снизу — `subProcessBottomPad`
# (`subProcessPaddingTop` 10 без маркера, `subProcessPaddingBottom` 20 с маркером-
# иконкой) от низа контента (фигуры + свисающие подписи).
SUBPROCESS_PAD_TOP = 28.0
SUBPROCESS_PAD_BOTTOM = 10.0
SUBPROCESS_PAD_BOTTOM_MARKER = 20.0
EVENT_LABEL_MAX_WIDTH = 90.0
LABEL_CHAR_WIDTH = 6.8
LABEL_LINE_HEIGHT = 15.0
TASK_LABEL_PADDING = 8.0
EDGE_LABEL_MAX_DISTANCE = 20.0
# Соглашение проекта (SKILL §5.7 п.18): слово в подписи задачи — до ~13 символов.
MAX_TASK_WORD = 13

FLOW_NODE_TAGS = {
    'startEvent', 'endEvent', 'intermediateCatchEvent', 'intermediateThrowEvent',
    'boundaryEvent',
    'task', 'userTask', 'serviceTask', 'sendTask', 'receiveTask', 'manualTask',
    'scriptTask', 'businessRuleTask', 'callActivity',
    'subProcess', 'transaction', 'adHocSubProcess',
    'exclusiveGateway', 'parallelGateway', 'inclusiveGateway',
    'eventBasedGateway', 'complexGateway',
}
SUBPROCESS_TAGS = {'subProcess', 'transaction', 'adHocSubProcess'}
EVENT_TAGS = {'startEvent', 'endEvent', 'intermediateCatchEvent',
              'intermediateThrowEvent', 'boundaryEvent'}
GATEWAY_TAGS = {'exclusiveGateway', 'parallelGateway', 'inclusiveGateway',
                'eventBasedGateway', 'complexGateway'}
LABELED_EVENT_TAGS = {'startEvent', 'endEvent', 'intermediateCatchEvent',
                      'intermediateThrowEvent'}
TASK_LIKE_TAGS = {
    'task', 'userTask', 'serviceTask', 'sendTask', 'receiveTask', 'manualTask',
    'scriptTask', 'businessRuleTask', 'callActivity',
}
ARTIFACT_TAGS = {'dataObjectReference', 'dataStoreReference', 'textAnnotation'}

XML_MARKER = re.compile(r'^[ \t]*<\?xml', re.M)


def local(tag):
    """Локальное имя тега без namespace."""
    return tag.rsplit('}', 1)[-1]


def named(tag_name):
    return '{%s}%s' % (NS['bpmn'], tag_name)


def di_named(tag_name):
    return '{%s}%s' % (NS['bpmndi'], tag_name)


def dc_named(tag_name):
    return '{%s}%s' % (NS['dc'], tag_name)


def di_waypoint():
    return '{%s}waypoint' % NS['di']


def rect(x, y, width, height):
    return {'x': float(x), 'y': float(y),
            'width': float(width), 'height': float(height)}


def rect_right(box):
    return box['x'] + box['width']


def rect_bottom(box):
    return box['y'] + box['height']


def rect_center(box):
    return (box['x'] + box['width'] / 2.0, box['y'] + box['height'] / 2.0)


def overlap_amount(first, second):
    """Площадь пересечения прямоугольников (0 — не пересекаются)."""
    left = max(first['x'], second['x'])
    top = max(first['y'], second['y'])
    right = min(rect_right(first), rect_right(second))
    bottom = min(rect_bottom(first), rect_bottom(second))
    if right <= left or bottom <= top:
        return 0.0
    return (right - left) * (bottom - top)


def overlaps(first, second, pad=0.0):
    """Строгое пересечение внутренностей с отступом `pad`."""
    return (rect_right(first) - pad > second['x'] + pad
            and rect_right(second) - pad > first['x'] + pad
            and rect_bottom(first) - pad > second['y'] + pad
            and rect_bottom(second) - pad > first['y'] + pad)


def union_rects(rects):
    if not rects:
        return None
    left = min(item['x'] for item in rects)
    top = min(item['y'] for item in rects)
    right = max(rect_right(item) for item in rects)
    bottom = max(rect_bottom(item) for item in rects)
    return rect(left, top, right - left, bottom - top)


def contains_box(outer, inner, tolerance=0.0):
    return (inner['x'] >= outer['x'] - tolerance
            and inner['y'] >= outer['y'] - tolerance
            and rect_right(inner) <= rect_right(outer) + tolerance
            and rect_bottom(inner) <= rect_bottom(outer) + tolerance)


def point_in_box(point, box, tolerance=0.0):
    return (point[0] >= box['x'] - tolerance
            and point[0] <= rect_right(box) + tolerance
            and point[1] >= box['y'] - tolerance
            and point[1] <= rect_bottom(box) + tolerance)


def is_vertical(a, b):
    return abs(a[0] - b[0]) < EPS


def is_horizontal(a, b):
    return abs(a[1] - b[1]) < EPS


def segment_rect_hit(a, b, box, margin=0.0):
    """Задевает ли осевой отрезок внутренность прямоугольника.

    `margin` сжимает прямоугольник: касание края нарушением не считается.
    """
    left = box['x'] + margin
    top = box['y'] + margin
    right = rect_right(box) - margin
    bottom = rect_bottom(box) - margin
    if right <= left or bottom <= top:
        return False
    low_y, high_y = sorted((a[1], b[1]))
    low_x, high_x = sorted((a[0], b[0]))
    if is_vertical(a, b):
        return (left < a[0] < right
                and low_y < bottom - EPS and high_y > top + EPS)
    if is_horizontal(a, b):
        return (top < a[1] < bottom
                and low_x < right - EPS and high_x > left + EPS)
    # Неортонормальный отрезок проверяем по сэмплам: инвариант 4 всё равно
    # отметит его отдельно, но пересечение с фигурой тоже надо увидеть.
    steps = max(2, int(max(abs(b[0] - a[0]), abs(b[1] - a[1]))) + 1)
    for index in range(steps + 1):
        t = index / float(steps)
        x = a[0] + (b[0] - a[0]) * t
        y = a[1] + (b[1] - a[1]) * t
        if left + margin < x < right - margin and top + margin < y < bottom - margin:
            return True
    return False


def point_segment_distance(point, a, b):
    px, py = point
    ax, ay = a
    bx, by = b
    dx = bx - ax
    dy = by - ay
    length_sq = dx * dx + dy * dy
    if length_sq < 1e-9:
        return ((px - ax) ** 2 + (py - ay) ** 2) ** 0.5
    t = ((px - ax) * dx + (py - ay) * dy) / length_sq
    t = max(0.0, min(1.0, t))
    return ((px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2) ** 0.5


def segment_box_distance(a, b, box):
    """Расстояние от отрезка до прямоугольника (0 — пересекаются)."""
    points = [
        (box['x'], box['y']),
        (rect_right(box), box['y']),
        (box['x'], rect_bottom(box)),
        (rect_right(box), rect_bottom(box)),
    ]
    if point_in_box(a, box) or point_in_box(b, box):
        return 0.0
    if segment_rect_hit(a, b, box):
        return 0.0
    best = min(point_segment_distance(point, a, b) for point in points)
    for side in (
        ((box['x'], box['y']), (rect_right(box), box['y'])),
        ((box['x'], rect_bottom(box)), (rect_right(box), rect_bottom(box))),
        ((box['x'], box['y']), (box['x'], rect_bottom(box))),
        ((rect_right(box), box['y']), (rect_right(box), rect_bottom(box))),
    ):
        for point in (a, b):
            best = min(best, point_segment_distance(point, side[0], side[1]))
    return best


def wrap_lines(text, per_line):
    """Перенос по словам: та же логика, что в `layoutUtils.wrapLines`."""
    limit = max(1, int(per_line))
    lines = []
    for paragraph in str(text or '').split('\n'):
        words = [word for word in re.split(r'\s+', paragraph) if word]
        if not words:
            lines.append('')
            continue
        line = ''
        for word in words:
            pieces = [word[i:i + limit] for i in range(0, len(word), limit)] \
                if len(word) > limit else [word]
            for piece in pieces:
                if not line:
                    line = piece
                elif len(line) + 1 + len(piece) <= limit:
                    line += ' ' + piece
                else:
                    lines.append(line)
                    line = piece
        if line:
            lines.append(line)
    return lines


def text_width(text):
    return len(str(text or '')) * LABEL_CHAR_WIDTH


def nonempty(value):
    return value is not None and str(value).strip() != ''


class Diagram(object):
    """Разобранный BPMN: семантика (кто кому владелец) + DI (где нарисовано)."""

    def __init__(self, xml_text, case):
        self.case = case
        self.root = ET.fromstring(xml_text)
        self.nodes = {}             # id -> {id, tag, name, attrs, container, process, marker}
        self.processes = {}         # id -> {id, nodes: [], flows: [], lanes: []}
        self.container_children = {}  # container id -> [непосредственные дети]
        self.artifacts = {}         # id -> {id, tag, name, process, owner_ids: []}
        self.lanes = []
        self.lane_by_id = {}
        self.lane_refs = {}         # flowNodeRef -> lane id
        self.participants = {}      # id -> {id, name, process_ref}
        self.flows = {}             # id -> {id, kind, source, target, name, container, process}
        self.associations = []      # {id, source, target, owner}
        self.data_assocs = []       # {id, kind, artifact, owner}
        self.shapes = {}            # bpmnElement -> {id, kind, bounds, label, is_expanded}
        self.edges = {}             # bpmnElement -> {id, kind, waypoints, label}
        self._parse_semantics()
        self._parse_di()
        self._resolve()

    # ------------------------------------------------------------------ разбор

    def _parse_semantics(self):
        collaboration = self.root.find('bpmn:collaboration', NS)
        if collaboration is not None:
            for child in collaboration:
                tag = local(child.tag)
                if tag == 'participant':
                    pid = child.get('id')
                    self.participants[pid] = {
                        'id': pid,
                        'name': child.get('name') or '',
                        'process_ref': child.get('processRef'),
                    }
                elif tag == 'textAnnotation':
                    aid = child.get('id')
                    text = ''
                    for body in child:
                        if local(body.tag) == 'text':
                            text = body.text or ''
                    self.artifacts[aid] = {
                        'id': aid, 'tag': 'textAnnotation', 'name': text,
                        'process': None, 'owner_ids': [],
                    }
                elif tag == 'messageFlow':
                    self.flows[child.get('id')] = {
                        'id': child.get('id'), 'kind': 'messageFlow',
                        'source': child.get('sourceRef'),
                        'target': child.get('targetRef'),
                        'name': child.get('name') or '',
                        'container': None, 'process': None,
                    }
                elif tag == 'association':
                    self.associations.append({
                        'id': child.get('id'),
                        'source': child.get('sourceRef'),
                        'target': child.get('targetRef'),
                        'owner': None,
                    })

        for process in self.root.findall('bpmn:process', NS):
            pid = process.get('id')
            record = {'id': pid, 'nodes': [], 'flows': [], 'lanes': []}
            self.processes[pid] = record
            self.container_children.setdefault(pid, [])
            for child in process:
                tag = local(child.tag)
                if tag == 'laneSet':
                    self._walk_lane_set(child, pid, None)
                else:
                    self._walk_process_child(child, pid, pid)


    def _walk_lane_set(self, lane_set, process_id, parent_lane):
        for lane in lane_set:
            if local(lane.tag) != 'lane':
                continue
            lane_id = lane.get('id')
            record = {
                'id': lane_id,
                'name': lane.get('name') or '',
                'process': process_id,
                'index': len(self.lanes),
                'parent': parent_lane,
            }
            self.lanes.append(record)
            self.lane_by_id[lane_id] = record
            self.processes[process_id]['lanes'].append(lane_id)
            for ref in lane:
                if local(ref.tag) == 'flowNodeRef':
                    self.lane_refs[(ref.text or '').strip()] = lane_id
                elif local(ref.tag) == 'childLaneSet':
                    self._walk_lane_set(ref, process_id, lane_id)

    def _walk_process_child(self, element, process_id, container_id):
        tag = local(element.tag)
        if tag in FLOW_NODE_TAGS:
            node_id = element.get('id')
            if not node_id:
                return
            marker = tag == 'adHocSubProcess' \
                or element.get('isForCompensation') == 'true'
            for child in element:
                if local(child.tag) in (
                        'multiInstanceLoopCharacteristics',
                        'standardLoopCharacteristics'):
                    marker = True
            self.nodes[node_id] = {
                'id': node_id,
                'tag': tag,
                'name': element.get('name') or '',
                'attrs': dict(element.attrib),
                'container': container_id,
                'process': process_id,
                'marker': marker,
                'incoming': [(child.text or '').strip() for child in element
                             if local(child.tag) == 'incoming'],
                'outgoing': [(child.text or '').strip() for child in element
                             if local(child.tag) == 'outgoing'],
            }
            self.processes[process_id]['nodes'].append(node_id)
            self.container_children.setdefault(container_id, []).append(node_id)
            if tag in SUBPROCESS_TAGS:
                self.container_children.setdefault(node_id, [])
                for child in element:
                    self._walk_process_child(child, process_id, node_id)
            else:
                for child in element:
                    child_tag = local(child.tag)
                    if child_tag in ('dataInputAssociation', 'dataOutputAssociation'):
                        self._register_data_assoc(child, node_id)
            return

        if tag in ARTIFACT_TAGS:
            artifact_id = element.get('id')
            if not artifact_id:
                return
            self.artifacts[artifact_id] = {
                'id': artifact_id, 'tag': tag,
                'name': element.get('name') or '',
                'process': process_id, 'owner_ids': [],
            }
            return

        if tag == 'sequenceFlow':
            flow_id = element.get('id')
            if not flow_id:
                return
            self.flows[flow_id] = {
                'id': flow_id, 'kind': 'sequenceFlow',
                'source': element.get('sourceRef'),
                'target': element.get('targetRef'),
                'name': element.get('name') or '',
                'container': container_id, 'process': process_id,
            }
            self.processes[process_id]['flows'].append(flow_id)
            return

        if tag == 'association':
            self.associations.append({
                'id': element.get('id'),
                'source': element.get('sourceRef'),
                'target': element.get('targetRef'),
                'owner': container_id,
            })
            return

        if tag in ('dataInputAssociation', 'dataOutputAssociation'):
            self._register_data_assoc(element, container_id)

    def _register_data_assoc(self, element, owner_id):
        tag = local(element.tag)
        artifact_id = None
        for child in element:
            child_tag = local(child.tag)
            if tag == 'dataInputAssociation' and child_tag == 'sourceRef':
                artifact_id = (child.text or '').strip()
            elif tag == 'dataOutputAssociation' and child_tag == 'targetRef':
                artifact_id = (child.text or '').strip()
        if not artifact_id:
            return
        self.data_assocs.append({
            'id': element.get('id'),
            'kind': tag,
            'artifact': artifact_id,
            'owner': owner_id,
        })

    def _parse_di(self):
        for shape in self.root.iter(di_named('BPMNShape')):
            element_id = shape.get('bpmnElement')
            if not element_id:
                continue
            bounds = None
            label = None
            for child in shape:
                child_tag = local(child.tag)
                if child.tag == dc_named('Bounds'):
                    bounds = self._bounds(child)
                elif child_tag == 'BPMNLabel':
                    for item in child:
                        if item.tag == dc_named('Bounds'):
                            label = self._bounds(item)
            if bounds is None:
                continue
            self.shapes[element_id] = {
                'id': element_id,
                'kind': self._shape_kind(element_id),
                'bounds': bounds,
                'label': label,
                'is_expanded': shape.get('isExpanded') != 'false',
            }

        for edge in self.root.iter(di_named('BPMNEdge')):
            element_id = edge.get('bpmnElement')
            if not element_id:
                continue
            waypoints = []
            label = None
            for child in edge:
                child_tag = local(child.tag)
                if child.tag == di_waypoint():
                    waypoints.append((float(child.get('x')), float(child.get('y'))))
                elif child_tag == 'BPMNLabel':
                    for item in child:
                        if item.tag == dc_named('Bounds'):
                            label = self._bounds(item)
            if element_id in self.flows:
                kind = self.flows[element_id]['kind']
            elif any(item['id'] == element_id for item in self.associations):
                kind = 'association'
            elif any(item['id'] == element_id for item in self.data_assocs):
                kind = 'dataAssoc'
            else:
                kind = 'other'
            self.edges[element_id] = {
                'id': element_id, 'kind': kind,
                'waypoints': waypoints, 'label': label,
            }

    @staticmethod
    def _bounds(element):
        return rect(
            float(element.get('x') or 0), float(element.get('y') or 0),
            float(element.get('width') or 0), float(element.get('height') or 0))

    def _shape_kind(self, element_id):
        if element_id in self.participants:
            return 'participant'
        if element_id in self.lane_by_id:
            return 'lane'
        if element_id in self.nodes:
            return 'flowNode'
        if element_id in self.artifacts:
            return 'artifact'
        return 'other'

    def _resolve(self):
        # Дорожки — только из flowNodeRef (дети подпроцесса живут внутри рамки).
        for node_id, node in self.nodes.items():
            node['lane'] = self.lane_refs.get(node_id)
        for artifact_id, artifact in self.artifacts.items():
            for assoc in self.associations:
                if assoc['source'] == artifact_id and assoc['target'] in self.nodes:
                    artifact['owner_ids'].append(assoc['target'])
                elif assoc['target'] == artifact_id and assoc['source'] in self.nodes:
                    artifact['owner_ids'].append(assoc['source'])
            for assoc in self.data_assocs:
                if assoc['artifact'] == artifact_id and assoc['owner'] in self.nodes:
                    artifact['owner_ids'].append(assoc['owner'])
            artifact['owner_ids'] = sorted(set(artifact['owner_ids']))

    # ------------------------------------------------------------------ запросы

    def shape_of(self, element_id):
        return self.shapes.get(element_id)

    def bounds_of(self, element_id):
        shape = self.shapes.get(element_id)
        return shape['bounds'] if shape else None

    def label_of(self, element_id):
        shape = self.shapes.get(element_id)
        return shape['label'] if shape else None

    def flow_node_shapes(self):
        return [shape for shape in self.shapes.values()
                if shape['kind'] == 'flowNode']

    def direct_children(self, container_id):
        return [self.nodes[node_id]
                for node_id in self.container_children.get(container_id, [])
                if node_id in self.nodes]

    def descendant_nodes(self, subprocess_id):
        result = []
        for node_id in self.container_children.get(subprocess_id, []):
            node = self.nodes.get(node_id)
            if node is None:
                continue
            result.append(node)
            if node['tag'] in SUBPROCESS_TAGS:
                result.extend(self.descendant_nodes(node_id))
        return result

    def artifacts_of(self, node_id):
        return [artifact for artifact in self.artifacts.values()
                if node_id in artifact['owner_ids']]

    def node_content_rect(self, node_id, clip=None):
        """Фигура + её подпись + артефакты, которыми она владеет.

        `clip` — прямоугольник контейнера (дорожка, рамка, пул): артефакт,
        вынесенный ЗА контейнер (база данных под пулом, `.внутри-дорожки нет`),
        в габарит контейнера не входит.
        """
        shape = self.shapes.get(node_id)
        if not shape:
            return None
        parts = [shape['bounds']]
        if shape['label']:
            parts.append(shape['label'])
        for artifact in self.artifacts_of(node_id):
            artifact_shape = self.shapes.get(artifact['id'])
            if not artifact_shape:
                continue
            if clip is not None and not point_in_box(
                    rect_center(artifact_shape['bounds']), clip):
                continue
            parts.append(artifact_shape['bounds'])
            if artifact_shape['label']:
                parts.append(artifact_shape['label'])
        return union_rects(parts)

    def lane_of_artifact(self, artifact_id):
        artifact = self.artifacts.get(artifact_id)
        if not artifact:
            return None
        for owner_id in artifact['owner_ids']:
            node = self.nodes.get(owner_id)
            if node and node.get('lane'):
                return node['lane']
        return None

    def lane_index(self, lane_id):
        record = self.lane_by_id.get(lane_id)
        return record['index'] if record else None

    def participant_of(self, point):
        for participant in self.participants.values():
            shape = self.shapes.get(participant['id'])
            if shape and point_in_box(point, shape['bounds']):
                return participant
        return None

    def boundary_owner(self, boundary_id):
        node = self.nodes.get(boundary_id)
        if not node:
            return None
        return node['attrs'].get('attachedToRef')

    def boundary_side(self, boundary_id):
        """Сторона владельца, на которой висит кружок: t/b/l/r или None."""
        owner_id = self.boundary_owner(boundary_id)
        owner = self.bounds_of(owner_id) if owner_id else None
        circle = self.bounds_of(boundary_id)
        if not owner or not circle:
            return None
        cx, cy = rect_center(circle)
        if abs(cy - owner['y']) <= ANCHOR_TOLERANCE \
                and owner['x'] - EPS <= cx <= rect_right(owner) + EPS:
            return 't'
        if abs(cy - rect_bottom(owner)) <= ANCHOR_TOLERANCE \
                and owner['x'] - EPS <= cx <= rect_right(owner) + EPS:
            return 'b'
        if abs(cx - owner['x']) <= ANCHOR_TOLERANCE \
                and owner['y'] - EPS <= cy <= rect_bottom(owner) + EPS:
            return 'l'
        if abs(cx - rect_right(owner)) <= ANCHOR_TOLERANCE \
                and owner['y'] - EPS <= cy <= rect_bottom(owner) + EPS:
            return 'r'
        return None

    def lane_span(self, lane_id):
        """Полоса контента дорожки: её узлы + подписи + артефакты владельцев."""
        lane = self.bounds_of(lane_id)
        rects = []
        for node in self.nodes.values():
            if node.get('lane') != lane_id:
                continue
            content = self.node_content_rect(node['id'], clip=lane)
            if content:
                rects.append(content)
        for artifact in self.artifacts.values():
            if self.lane_of_artifact(artifact['id']) != lane_id:
                continue
            artifact_shape = self.shapes.get(artifact['id'])
            if not artifact_shape:
                continue
            if lane is not None and not point_in_box(
                    rect_center(artifact_shape['bounds']), lane):
                continue
            rects.append(artifact_shape['bounds'])
            if artifact_shape['label']:
                rects.append(artifact_shape['label'])
        return union_rects(rects)


# ---------------------------------------------------------------- проверки

CHECKS = []


def check(code, title):
    def register(function):
        CHECKS.append({'code': code, 'title': title, 'run': function})
        return function
    return register


def violation(diagram, code, entity, message, **details):
    return {
        'code': code,
        'case': diagram.case,
        'entity': entity,
        'message': message,
        'details': details,
        'key': '%s|%s|%s|%s' % (code, diagram.case, entity, message),
    }


def side_centers(box):
    return {
        'l': (box['x'], box['y'] + box['height'] / 2.0),
        'r': (rect_right(box), box['y'] + box['height'] / 2.0),
        't': (box['x'] + box['width'] / 2.0, box['y']),
        'b': (box['x'] + box['width'] / 2.0, rect_bottom(box)),
    }


def near_point(first, second, tolerance=ANCHOR_TOLERANCE):
    return abs(first[0] - second[0]) <= tolerance \
        and abs(first[1] - second[1]) <= tolerance


def point_side(point, box, tolerance=ANCHOR_TOLERANCE):
    for side, center in side_centers(box).items():
        if near_point(point, center, tolerance):
            return side
    return None


def flow_label_ok(edge):
    label = edge.get('label')
    return bool(label) and label['width'] > 0.5 and label['height'] > 0.5


def figure_obstacles(diagram):
    """Фигуры-препятствия: рамка развёрнутого подпроцесса — контейнер, не фигура."""
    result = []
    for shape in diagram.flow_node_shapes():
        node = diagram.nodes.get(shape['id'])
        if node and node['tag'] in SUBPROCESS_TAGS and shape['is_expanded']:
            continue
        result.append(shape)
    return result


@check('INV-1', 'Фигуры одного контейнера не накладываются')
def inv_1_no_figure_overlaps(diagram):
    result = []
    for container in diagram.container_children:
        children = diagram.direct_children(container)
        shapes = [(node['id'], diagram.bounds_of(node['id'])) for node in children]
        shapes = [(node_id, box) for node_id, box in shapes if box]
        for index in range(len(shapes)):
            first_id, first = shapes[index]
            for other_index in range(index + 1, len(shapes)):
                second_id, second = shapes[other_index]
                if diagram.boundary_owner(first_id) == second_id \
                        or diagram.boundary_owner(second_id) == first_id:
                    continue  # кружок висит на грани владельца — так и надо
                if overlaps(first, second, EPS):
                    result.append(violation(
                        diagram, 'INV-1', '%s/%s' % (first_id, second_id),
                        'фигуры пересекаются (площадь %.1f)'
                        % overlap_amount(first, second),
                        first=first_id, second=second_id))
    return result


@check('INV-2', 'У задачи не бывает двух граничных событий в одной точке')
def inv_2_boundary_points(diagram):
    result = []
    grouped = {}
    for node in diagram.nodes.values():
        if node['tag'] != 'boundaryEvent':
            continue
        owner = diagram.boundary_owner(node['id'])
        if owner:
            grouped.setdefault(owner, []).append(node['id'])
    for owner, ids in grouped.items():
        for index in range(len(ids)):
            first = diagram.bounds_of(ids[index])
            if not first:
                continue
            for other_index in range(index + 1, len(ids)):
                second = diagram.bounds_of(ids[other_index])
                if not second:
                    continue
                if abs(first['x'] - second['x']) <= ANCHOR_TOLERANCE \
                        and abs(first['y'] - second['y']) <= ANCHOR_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-2',
                        '%s/%s/%s' % (owner, ids[index], ids[other_index]),
                        'два граничных события в одной точке'))
    return result


@check('INV-3', 'Подпись влезает в фигуру и переносится по словам')
def inv_3_label_wrap(diagram):
    result = []
    for node in diagram.nodes.values():
        if not nonempty(node['name']):
            continue
        shape = diagram.shape_of(node['id'])
        if not shape:
            continue
        box = shape['bounds']
        tag = node['tag']
        expanded_subprocess = tag in SUBPROCESS_TAGS and shape['is_expanded']

        if tag in TASK_LIKE_TAGS or (tag in SUBPROCESS_TAGS and not expanded_subprocess):
            per_line = max(1, int((box['width'] - 2 * TASK_LABEL_PADDING)
                                 / LABEL_CHAR_WIDTH))
            words = [word for word in re.split(r'\s+', node['name']) if word]
            longest = max(len(word) for word in words)
            if longest > MAX_TASK_WORD:
                result.append(violation(
                    diagram, 'INV-3', node['id'],
                    'слово в подписи шире клетки (перенос по буквам): %d > %d'
                    % (longest, MAX_TASK_WORD)))
            lines = wrap_lines(node['name'], per_line)
            need = len(lines) * LABEL_LINE_HEIGHT + TASK_LABEL_PADDING
            if need > box['height'] + PADDING_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-3', node['id'],
                    'подпись не влезает по высоте: %.1f > %.1f'
                    % (need, box['height'])))
            continue

        if tag in GATEWAY_TAGS or tag in LABELED_EVENT_TAGS:
            label = shape.get('label')
            if not label or label['width'] <= 0.5 or label['height'] <= 0.5:
                result.append(violation(
                    diagram, 'INV-3', node['id'],
                    'у именованной фигуры нет ненулевой рамки подписи'))
                continue
            max_width = EVENT_LABEL_MAX_WIDTH if tag in LABELED_EVENT_TAGS else 120.0
            per_line = max(1, int(max_width / LABEL_CHAR_WIDTH))
            words = [word for word in re.split(r'\s+', node['name']) if word]
            longest = max(len(word) for word in words)
            if longest > per_line:
                result.append(violation(
                    diagram, 'INV-3', node['id'],
                    'слово в подписи шире переноса: %d > %d'
                    % (longest, per_line)))
            if label['width'] > max_width + PADDING_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-3', node['id'],
                    'подпись шире предела %.0f: %.1f'
                    % (max_width, label['width'])))
    return result


@check('INV-4', 'Потоки ортогональны; message flow — вертикальные коридоры и параллельные оси')
def inv_4_orthogonal_routes(diagram):
    result = []
    for flow_id, edge in diagram.edges.items():
        flow = diagram.flows.get(flow_id)
        if not flow:
            continue
        points = edge['waypoints']
        if len(points) < 2:
            result.append(violation(diagram, 'INV-4', flow_id,
                                    'у потока меньше двух точек'))
            continue
        for index in range(len(points) - 1):
            a, b = points[index], points[index + 1]
            if not is_vertical(a, b) and not is_horizontal(a, b):
                result.append(violation(
                    diagram, 'INV-4', flow_id,
                    'отрезок %d не ортогонален' % index))
        if flow['kind'] != 'messageFlow':
            continue
        if not is_vertical(points[0], points[1]):
            result.append(violation(diagram, 'INV-4', flow_id,
                                    'message flow начинается не вертикалью'))
        if not is_vertical(points[-2], points[-1]):
            result.append(violation(diagram, 'INV-4', flow_id,
                                    'message flow заканчивается не вертикалью'))
        horizontals = sum(1 for index in range(len(points) - 1)
                          if is_horizontal(points[index], points[index + 1]))
        # D98: канон D91 даёт одну горизонталь; обход перекрытой линии цели
        # (`corridorCanonicalRoute`) — две (штырёк → полка в коридор → вертикаль
        # по коридору → полка на линию цели → вертикаль в грань).
        if horizontals > 2:
            result.append(violation(diagram, 'INV-4', flow_id,
                                    'у message flow больше двух горизонталей: %d'
                                    % horizontals))

    targets = {}
    for flow_id, flow in diagram.flows.items():
        if flow['kind'] == 'messageFlow':
            targets.setdefault(flow['target'], []).append(flow_id)
    for target, flow_ids in targets.items():
        if len(flow_ids) < 2:
            continue
        axes = []
        for flow_id in flow_ids:
            edge = diagram.edges.get(flow_id)
            if not edge or len(edge['waypoints']) < 2:
                continue
            axes.append((edge['waypoints'][0][0], edge['waypoints'][-1][0], flow_id))
        # D98: связи в один узел не слипаются — у каждой свой анкер на грани.
        for index in range(len(axes) - 1):
            target_gap = abs(axes[index][1] - axes[index + 1][1])
            if target_gap <= ANCHOR_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-4', axes[index][2],
                    'анкеры приёмника %s совпадают: x=%.2f'
                    % (target, axes[index][1])))
        # D56: параллельные оси — расстояние между линиями на приёмнике равно
        # расстоянию на источниках. Общий сдвиг δ — следствие, а не требование:
        # у источников разные центры, δ у каждой связи свой.
        for index in range(len(axes) - 1):
            source_gap = abs(axes[index][0] - axes[index + 1][0])
            target_gap = abs(axes[index][1] - axes[index + 1][1])
            if source_gap <= ANCHOR_TOLERANCE:
                # D98: источники в одной колонке — анкеры раскладываются
                # симметрично их оси с шагом `2 * messageAxisInset` (или веером
                # по грани цели-события), поэтому зазор на концах не равен.
                continue
            if abs(source_gap - target_gap) > ANCHOR_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-4', axes[index][2],
                    'расстояние между осями на концах разное: %.2f против %.2f'
                    % (source_gap, target_gap)))
    return result


@check('INV-22', 'Поток вправо не заканчивается левым сегментом')
def inv_22_forward_flow_direction(diagram):
    """Правый поток не должен разворачиваться влево на последнем звене.

    Проверка появилась после регрессии: `Flow_10` в 7.txt и `Flow_12` в 4.txt
    начинались у источника левее цели, но последняя точка уходила левее первой.
    """
    result = []
    for flow_id, flow in diagram.flows.items():
        if flow['kind'] != 'sequenceFlow':
            continue
        source = diagram.shapes.get(flow['source'])
        target = diagram.shapes.get(flow['target'])
        edge = diagram.edges.get(flow_id)
        if not source or not target or not edge:
            continue
        source_center = source['bounds']['x'] + source['bounds']['width'] / 2
        target_center = target['bounds']['x'] + target['bounds']['width'] / 2
        if target_center <= source_center + EPS:
            continue
        points = edge['waypoints']
        if len(points) >= 2 and points[-1][0] < points[0][0] - EPS:
            result.append(violation(
                diagram, 'INV-22', flow_id,
                'последняя точка левее первой: %.1f < %.1f'
                % (points[-1][0], points[0][0])))
    return result


@check('INV-5', 'Артефакт внутри своего пула и не поверх фигур')
def inv_5_artifacts(diagram):
    result = []
    node_shapes = figure_obstacles(diagram)
    for artifact in diagram.artifacts.values():
        shape = diagram.shapes.get(artifact['id'])
        if not shape:
            continue
        box = shape['bounds']
        participant = diagram.participant_of(rect_center(box))
        # База данных по умолчанию рисуется ПОД пулом (`.внутри-дорожки нет`) —
        # это законное место; остальные артефакты обязаны быть внутри пула.
        if participant is None and artifact['tag'] != 'dataStoreReference':
            result.append(violation(
                diagram, 'INV-5', artifact['id'],
                'артефакт вне пула (%s)' % artifact['tag']))
        parts = [box]
        if shape['label']:
            parts.append(shape['label'])
        for node_shape in node_shapes:
            if any(overlaps(part, node_shape['bounds'], EPS) for part in parts):
                result.append(violation(
                    diagram, 'INV-5', '%s/%s' % (artifact['id'], node_shape['id']),
                    'артефакт лежит поверх фигуры'))
                break
    return result


@check('INV-6', 'Подпись потока/шлюза имеет размер и стоит рядом со своей трассой')
def inv_6_edge_labels(diagram):
    result = []
    node_shapes = figure_obstacles(diagram)
    for flow_id, flow in diagram.flows.items():
        if flow['kind'] != 'sequenceFlow' or not nonempty(flow['name']):
            continue
        edge = diagram.edges.get(flow_id)
        if not edge:
            continue
        if not flow_label_ok(edge):
            result.append(violation(diagram, 'INV-6', flow_id,
                                    'у именованного потока нет ненулевой плашки'))
            continue
        label = edge['label']
        for node_shape in node_shapes:
            if overlaps(label, node_shape['bounds'], LABEL_STROKE_TOUCH):
                result.append(violation(
                    diagram, 'INV-6', '%s/%s' % (flow_id, node_shape['id']),
                    'подпись потока пересекает фигуру'))
                break
        distance = min(segment_box_distance(edge['waypoints'][index],
                                            edge['waypoints'][index + 1], label)
                       for index in range(len(edge['waypoints']) - 1))
        if distance > EDGE_LABEL_MAX_DISTANCE + PADDING_TOLERANCE:
            result.append(violation(
                diagram, 'INV-6', flow_id,
                'подпись потока в %.1f px от трассы' % distance))

    for node in diagram.nodes.values():
        if node['tag'] not in GATEWAY_TAGS or not nonempty(node['name']):
            continue
        shape = diagram.shape_of(node['id'])
        if not shape:
            continue
        label = shape.get('label')
        if not label or label['width'] <= 0.5 or label['height'] <= 0.5:
            result.append(violation(diagram, 'INV-6', node['id'],
                                    'у именованного шлюза нет ненулевой подписи'))
            continue
        for node_shape in node_shapes:
            if node_shape['id'] == node['id']:
                continue
            if overlaps(label, node_shape['bounds'], LABEL_STROKE_TOUCH):
                result.append(violation(
                    diagram, 'INV-6', '%s/%s' % (node['id'], node_shape['id']),
                    'подпись шлюза пересекает фигуру'))
                break
    return result


@check('INV-7', 'Пул нарисован у каждого процесса')
def inv_7_pools(diagram):
    result = []
    for process_id, process in diagram.processes.items():
        if not process['nodes']:
            continue
        owners = [item for item in diagram.participants.values()
                  if item['process_ref'] == process_id]
        if not owners:
            result.append(violation(diagram, 'INV-7', process_id,
                                    'у процесса нет пула (participant)'))
            continue
        for participant in owners:
            if not diagram.bounds_of(participant['id']):
                result.append(violation(diagram, 'INV-7', participant['id'],
                                        'у пула нет DI-фигуры'))
    for participant in diagram.participants.values():
        if not diagram.bounds_of(participant['id']):
            result.append(violation(diagram, 'INV-7', participant['id'],
                                    'у пула нет DI-фигуры'))
        pool = diagram.bounds_of(participant['id'])
        if not pool or not participant['process_ref']:
            continue
        for lane_id in diagram.processes.get(participant['process_ref'], {}).get('lanes', []):
            lane = diagram.bounds_of(lane_id)
            if lane and not contains_box(pool, lane, ANCHOR_TOLERANCE):
                result.append(violation(
                    diagram, 'INV-7', '%s/%s' % (participant['id'], lane_id),
                    'дорожка выходит за пул'))
    return result


@check('INV-8', 'Отступы контента 18, между дорожками 36')
def inv_8_padding(diagram):
    result = []
    for process_id, process in diagram.processes.items():
        lane_ids = process['lanes']
        if lane_ids:
            for lane_id in lane_ids:
                lane = diagram.bounds_of(lane_id)
                span = diagram.lane_span(lane_id)
                if not lane or not span:
                    continue
                left = span['x'] - lane['x']
                right = rect_right(lane) - rect_right(span)
                top = span['y'] - lane['y']
                bottom = rect_bottom(lane) - rect_bottom(span)
                if left < LANE_LABEL_WIDTH + CONTENT_PADDING - PADDING_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-8', '%s/left' % lane_id,
                        'левый отступ контента %.1f < %.1f'
                        % (left, LANE_LABEL_WIDTH + CONTENT_PADDING)))
                if right < CONTENT_PADDING - PADDING_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-8', '%s/right' % lane_id,
                        'правый отступ контента %.1f < %.1f'
                        % (right, CONTENT_PADDING)))
                if top < CONTENT_PADDING - PADDING_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-8', '%s/top' % lane_id,
                        'верхний отступ контента %.1f < %.1f'
                        % (top, CONTENT_PADDING)))
                if bottom < CONTENT_PADDING - PADDING_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-8', '%s/bottom' % lane_id,
                        'нижний отступ контента %.1f < %.1f'
                        % (bottom, CONTENT_PADDING)))
            ordered = sorted(
                (diagram.lane_by_id[lane_id] for lane_id in lane_ids),
                key=lambda record: diagram.bounds_of(record['id'])['y']
                if diagram.bounds_of(record['id']) else 0)
            for index in range(1, len(ordered)):
                upper = ordered[index - 1]
                lower = ordered[index]
                upper_span = diagram.lane_span(upper['id'])
                lower_span = diagram.lane_span(lower['id'])
                if not upper_span or not lower_span:
                    continue
                gap = lower_span['y'] - rect_bottom(upper_span)
                if gap < LANE_GAP - PADDING_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-8', '%s/%s' % (upper['id'], lower['id']),
                        'зазор между контентом дорожек %.1f < %.1f'
                        % (gap, LANE_GAP)))
                elif gap > LANE_GAP + PADDING_TOLERANCE:
                    result.append(violation(
                        diagram, 'INV-8', '%s/%s' % (upper['id'], lower['id']),
                        'зазор между контентом дорожек %.1f > %.1f (мёртвая полоса)'
                        % (gap, LANE_GAP)))
            continue

        # Пул без дорожек: горизонтальные отступы считаются от полосы имени.
        for participant in diagram.participants.values():
            if participant['process_ref'] != process_id:
                continue
            pool = diagram.bounds_of(participant['id'])
            if not pool:
                continue
            rects = []
            for node in process['nodes']:
                content = diagram.node_content_rect(node)
                if content:
                    rects.append(content)
            span = union_rects(rects)
            if not span:
                continue
            left = span['x'] - pool['x']
            right = rect_right(pool) - rect_right(span)
            if left < LANE_LABEL_WIDTH + CONTENT_PADDING - PADDING_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-8', '%s/left' % participant['id'],
                    'левый отступ контента %.1f < %.1f'
                    % (left, LANE_LABEL_WIDTH + CONTENT_PADDING)))
            if right < CONTENT_PADDING - PADDING_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-8', '%s/right' % participant['id'],
                    'правый отступ контента %.1f < %.1f'
                    % (right, CONTENT_PADDING)))
    return result


@check('INV-9', 'Подписи фигур не перечёркнуты стрелками')
def inv_9_labels_vs_strokes(diagram):
    result = []
    labels = [(node['id'], diagram.label_of(node['id']))
              for node in diagram.nodes.values()]
    for edge_id, edge in diagram.edges.items():
        if edge['kind'] != 'sequenceFlow':
            continue
        points = edge['waypoints']
        hit = None
        for index in range(len(points) - 1):
            a, b = points[index], points[index + 1]
            for node_id, label in labels:
                if not label:
                    continue
                if segment_rect_hit(a, b, label, LABEL_STROKE_TOUCH):
                    hit = node_id
                    break
            if hit:
                break
        if hit:
            # Одна запись на пару «трасса × подпись»: излом может резать рамку
            # подписи сразу двумя звеньями.
            result.append(violation(
                diagram, 'INV-9', '%s/%s' % (edge_id, hit),
                'трасса перечёркивает подпись фигуры'))
    return result


@check('INV-10', 'Точки потоков — центры граней')
def inv_10_anchors(diagram):
    result = []
    for flow_id, flow in diagram.flows.items():
        if flow['kind'] != 'sequenceFlow':
            continue
        edge = diagram.edges.get(flow_id)
        if not edge or len(edge['waypoints']) < 2:
            continue
        source = diagram.bounds_of(flow['source'])
        target = diagram.bounds_of(flow['target'])
        if not source or not target:
            continue
        if point_side(edge['waypoints'][0], source) is None:
            result.append(violation(
                diagram, 'INV-10', flow_id,
                'начало потока не в центре грани источника'))
        if point_side(edge['waypoints'][-1], target) is None:
            result.append(violation(
                diagram, 'INV-10', flow_id,
                'конец потока не в центре грани приёмника'))
    return result


def content_intervals(diagram, node_ids, edge_labels=None, clip=None):
    intervals = []
    for node_id in node_ids:
        content = diagram.node_content_rect(node_id, clip=clip)
        if content:
            intervals.append((content['y'], rect_bottom(content)))
    for label in edge_labels or []:
        intervals.append((label['y'], rect_bottom(label)))
    intervals.sort()
    merged = []
    for top, bottom in intervals:
        if merged and top <= merged[-1][1] + EPS:
            merged[-1] = (merged[-1][0], max(merged[-1][1], bottom))
        else:
            merged.append((top, bottom))
    return merged


@check('INV-11', 'Мёртвые полосы внутри пула ≤ 2·contentPadding')
def inv_11_dead_bands(diagram):
    result = []
    edge_labels = [edge['label'] for edge in diagram.edges.values()
                   if edge.get('label') and edge['label']['height'] > 0.5]
    for process_id, process in diagram.processes.items():
        if process['lanes']:
            for lane_id in process['lanes']:
                lane = diagram.bounds_of(lane_id)
                if not lane:
                    continue
                node_ids = [node['id'] for node in diagram.nodes.values()
                            if node.get('lane') == lane_id]
                labels = [label for label in edge_labels
                          if label['y'] >= lane['y'] - EPS
                          and rect_bottom(label) <= rect_bottom(lane) + EPS]
                merged = content_intervals(diagram, node_ids, labels, clip=lane)
                for index in range(len(merged) - 1):
                    gap = merged[index + 1][0] - merged[index][1]
                    if gap > LANE_GAP + PADDING_TOLERANCE:
                        result.append(violation(
                            diagram, 'INV-11', lane_id,
                            'мёртвая полоса %.1f > %.1f'
                            % (gap, LANE_GAP)))
            continue
        node_ids = [node['id'] for node in process_nodes(diagram, process_id)]
        pool = process_bounds(diagram, process_id)
        labels = [label for label in edge_labels
                  if pool and label['y'] >= pool['y'] - EPS
                  and rect_bottom(label) <= rect_bottom(pool) + EPS]
        merged = content_intervals(diagram, node_ids, labels, clip=pool)
        for index in range(len(merged) - 1):
            gap = merged[index + 1][0] - merged[index][1]
            if gap > LANE_GAP + PADDING_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-11', process_id,
                    'мёртвая полоса %.1f > %.1f' % (gap, LANE_GAP)))
    return result


def process_nodes(diagram, process_id):
    return [node for node in diagram.nodes.values()
            if node['process'] == process_id and node['container'] == process_id]


def process_bounds(diagram, process_id):
    participant = next((item for item in diagram.participants.values()
                        if item['process_ref'] == process_id), None)
    return diagram.bounds_of(participant['id']) if participant else None


@check('INV-12', 'У «слипшихся» фигур общий центр')
def inv_12_column_centers(diagram):
    result = []
    for container in diagram.container_children:
        shapes = []
        for node in diagram.direct_children(container):
            if node['tag'] == 'boundaryEvent':
                continue
            shape = diagram.shape_of(node['id'])
            if not shape:
                continue
            # Рамка подпроцесса — контейнер: она растёт после выравнивания
            # (`fitSubprocessFrame`), и её центр уже не показатель столбца.
            if node['tag'] in SUBPROCESS_TAGS and shape['is_expanded']:
                continue
            shapes.append((node['id'], shape['bounds']))
        for index in range(len(shapes)):
            first_id, first = shapes[index]
            first_center = rect_center(first)[0]
            for other_index in range(index + 1, len(shapes)):
                second_id, second = shapes[other_index]
                second_center = rect_center(second)[0]
                limit = min(first['width'], second['width']) / 2.0
                if limit <= 0:
                    continue
                delta = abs(first_center - second_center)
                if not (COLUMN_CENTER_TOLERANCE < delta < limit - EPS):
                    continue
                # Какая фигура задаёт центр: широкая, при равенстве — левая.
                if first['width'] > second['width'] + 0.5 \
                        or (abs(first['width'] - second['width']) <= 0.5
                            and first['x'] < second['x']):
                    anchor, mover = first, second
                else:
                    anchor, mover = second, first
                target_x = rect_center(anchor)[0] - mover['width'] / 2.0
                if alignment_blocked(diagram, container, mover, target_x):
                    continue
                result.append(violation(
                    diagram, 'INV-12', '%s/%s' % (first_id, second_id),
                    'центры слипшихся фигур расходятся на %.1f px' % delta))
    return result


def alignment_blocked(diagram, container, mover, target_x):
    """Сдвиг к общему центру запрещён зазором `columnGap` с соседом ряда."""
    target_right = target_x + mover['width']
    for node in diagram.direct_children(container):
        other = diagram.bounds_of(node['id'])
        if not other:
            continue
        # Ряд приближаем вертикальным перекрытием: `r` в XML не сохраняется.
        if rect_bottom(other) <= mover['y'] + EPS \
                or other['y'] >= rect_bottom(mover) - EPS:
            continue
        if target_right <= other['x'] + EPS:
            gap = other['x'] - target_right
        elif rect_right(other) <= target_x + EPS:
            gap = target_x - rect_right(other)
        else:
            return True
        if gap < COLUMN_GAP - 0.5:
            return True
    return False


@check('INV-13', 'Подпись события — по центру под кружком')
def inv_13_event_label_center(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] not in LABELED_EVENT_TAGS or not nonempty(node['name']):
            continue
        shape = diagram.shape_of(node['id'])
        if not shape or not shape.get('label'):
            continue
        delta = rect_center(shape['label'])[0] - rect_center(shape['bounds'])[0]
        if abs(delta) > EVENT_LABEL_CENTER_TOLERANCE + EPS:
            result.append(violation(
                diagram, 'INV-13', node['id'],
                'подпись события сдвинута от центра на %.1f px' % delta))
    return result


@check('INV-14', 'Ветви шлюза выходят из стыков ромба')
def inv_14_gateway_joints(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] not in GATEWAY_TAGS:
            continue
        flow_ids = [flow_id for flow_id in node.get('outgoing', [])
                    if flow_id in diagram.flows]
        if len(flow_ids) < 2:
            continue
        gateway = diagram.bounds_of(node['id'])
        if not gateway:
            continue
        gateway_center = rect_center(gateway)
        for index, flow_id in enumerate(flow_ids):
            edge = diagram.edges.get(flow_id)
            if not edge or not edge['waypoints']:
                continue
            anchor = point_side(edge['waypoints'][0], gateway)
            if index == 0:
                if anchor != 'r':
                    result.append(violation(
                        diagram, 'INV-14', '%s/%s' % (node['id'], flow_id),
                        'первая ветка выходит не из правого стыка'))
                continue
            target = diagram.bounds_of(diagram.flows[flow_id]['target'])
            if not target:
                continue
            target_center = rect_center(target)
            if target_center[1] < gateway_center[1] - EPS:
                expected = 't'
            elif target_center[1] > gateway_center[1] + EPS:
                expected = 'b'
            else:
                expected = anchor  # ветка в тот же ряд: стык выбирает роутер
            if anchor != expected:
                result.append(violation(
                    diagram, 'INV-14', '%s/%s' % (node['id'], flow_id),
                    'ветка выходит из стыка %s, ожидался %s'
                    % (anchor, expected)))
    return result


@check('INV-15', 'Граничное событие на грани в сторону ветки; стрелка из той же грани')
def inv_15_boundary_edge(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] != 'boundaryEvent':
            continue
        owner_id = diagram.boundary_owner(node['id'])
        owner = diagram.nodes.get(owner_id)
        if not owner:
            continue
        outgoing = [flow_id for flow_id in node.get('outgoing', [])
                    if flow_id in diagram.flows]
        target_node = diagram.nodes.get(diagram.flows[outgoing[0]]['target']) \
            if outgoing else None
        expected = 'b'
        if target_node and owner.get('lane') and target_node.get('lane'):
            owner_lane = diagram.lane_index(owner['lane'])
            target_lane = diagram.lane_index(target_node['lane'])
            if owner_lane is not None and target_lane is not None \
                    and target_lane < owner_lane:
                expected = 't'
        side = diagram.boundary_side(node['id'])
        if side is None:
            result.append(violation(diagram, 'INV-15', node['id'],
                                    'кружок не стоит на грани владельца'))
            continue
        if side != expected:
            result.append(violation(
                diagram, 'INV-15', node['id'],
                'кружок на грани %s, ветка идёт в сторону %s' % (side, expected)))
        if not outgoing:
            continue
        edge = diagram.edges.get(outgoing[0])
        circle = diagram.bounds_of(node['id'])
        if not edge or not edge['waypoints'] or not circle:
            continue
        anchor = point_side(edge['waypoints'][0], circle)
        if anchor != side:
            result.append(violation(
                diagram, 'INV-15', node['id'],
                'стрелка выходит из грани %s, кружок на грани %s'
                % (anchor, side)))
    return result


@check('INV-16', 'Поток из граничного события выходит по нормали')
def inv_16_boundary_normal(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] != 'boundaryEvent':
            continue
        side = diagram.boundary_side(node['id'])
        if side is None:
            continue
        for flow_id in node.get('outgoing', []):
            edge = diagram.edges.get(flow_id)
            if not edge or len(edge['waypoints']) < 2:
                continue
            first, second = edge['waypoints'][0], edge['waypoints'][1]
            if side in ('t', 'b'):
                if not is_vertical(first, second):
                    result.append(violation(
                        diagram, 'INV-16', flow_id,
                        'первый отрезок ветки граничного события не вертикален'))
                    continue
                outward = second[1] < first[1] if side == 't' else second[1] > first[1]
            else:
                if not is_horizontal(first, second):
                    result.append(violation(
                        diagram, 'INV-16', flow_id,
                        'первый отрезок ветки граничного события не горизонтален'))
                    continue
                outward = second[0] < first[0] if side == 'l' else second[0] > first[0]
            if not outward:
                result.append(violation(
                    diagram, 'INV-16', flow_id,
                    'первый отрезок ветки граничного события идёт внутрь фигуры'))
    return result


@check('INV-17', 'Ни один сегмент потока не проходит сквозь фигуру')
def inv_17_segments_figures(diagram):
    result = []
    node_shapes = diagram.flow_node_shapes()
    for flow_id, edge in diagram.edges.items():
        flow = diagram.flows.get(flow_id)
        if not flow or flow['kind'] not in ('sequenceFlow', 'messageFlow'):
            continue
        points = edge['waypoints']
        obstacles = []
        for shape in node_shapes:
            node = diagram.nodes.get(shape['id'])
            if not node:
                continue
            # Рамка подпроцесса — контейнер, а не препятствие (SKILL §4.3).
            if node['tag'] in SUBPROCESS_TAGS and shape['is_expanded']:
                continue
            if flow['kind'] == 'sequenceFlow' and node['container'] != flow['container']:
                continue
            if shape['id'] in (flow['source'], flow['target']):
                continue
            obstacles.append(shape)
        for index in range(len(points) - 1):
            a, b = points[index], points[index + 1]
            for shape in obstacles:
                if segment_rect_hit(a, b, shape['bounds'], EPS):
                    result.append(violation(
                        diagram, 'INV-17', '%s/%s' % (flow_id, shape['id']),
                        'сегмент %d проходит сквозь фигуру' % index))
    return result


@check('INV-18', 'Владелец бокового артефакта стоит на линии своего столбца')
def inv_18_side_artifacts(diagram):
    result = []
    for artifact in diagram.artifacts.values():
        if len(artifact['owner_ids']) != 1:
            continue
        owner_id = artifact['owner_ids'][0]
        owner = diagram.bounds_of(owner_id)
        box = diagram.bounds_of(artifact['id'])
        if not owner or not box:
            continue
        # D93: артефакт, вынесенный ЗА пределы процесса (база данных по умолчанию
        # стоит под пулом), `alignOutsideArtifacts` ставит под стрелку ассоциации
        # у борта пула — на линии ряда владельца он не стоит и не должен.
        owner_node = diagram.nodes.get(owner_id)
        pool = process_bounds(diagram, owner_node['process']) if owner_node else None
        if pool is not None and not point_in_box(rect_center(box), pool):
            continue
        center_x, center_y = rect_center(box)
        side = None
        if center_x < owner['x'] - EPS:
            side = 'left'
        elif center_x > rect_right(owner) + EPS:
            side = 'right'
        if not side:
            continue
        owner_center_y = rect_center(owner)[1]
        if abs(center_y - owner_center_y) > PADDING_TOLERANCE:
            result.append(violation(
                diagram, 'INV-18', '%s/%s' % (artifact['id'], owner_id),
                'боковой артефакт (%s) не на линии ряда: Δy %.1f'
                % (side, center_y - owner_center_y)))
    return result


def subprocess_content_rect(diagram, subprocess_id):
    """Контент рамки: фигуры непосредственных детей + их артефакты.

    Подписи событий/шлюзов вниз не входят — `fitSubprocessFrame` считает низ по
    фигурам, а подпись события может свисать в поле рамки (так и в 7.txt).
    Кружок самого подпроцесса тоже не входит: он висит СНАРУЖИ рамки.
    Артефакт, вынесенный за рамку (база данных под пулом), в габарит не входит.
    """
    frame = diagram.bounds_of(subprocess_id)
    rects = []
    for node in diagram.direct_children(subprocess_id):
        if node['tag'] == 'boundaryEvent' \
                and diagram.boundary_owner(node['id']) == subprocess_id:
            continue
        shape = diagram.shape_of(node['id'])
        if shape:
            rects.append(shape['bounds'])
        for artifact in diagram.artifacts_of(node['id']):
            artifact_shape = diagram.shape_of(artifact['id'])
            if not artifact_shape:
                continue
            if frame is not None and not point_in_box(
                    rect_center(artifact_shape['bounds']), frame):
                continue
            rects.append(artifact_shape['bounds'])
            if artifact_shape['label']:
                rects.append(artifact_shape['label'])
    return union_rects(rects)


def subprocess_content_bottom(diagram, subprocess_id, content):
    """Низ контента рамки: фигуры/артефакты + подписи детей внутри рамки."""
    frame = diagram.bounds_of(subprocess_id)
    bottom = rect_bottom(content)
    for child in diagram.direct_children(subprocess_id):
        if child['tag'] == 'boundaryEvent' \
                and diagram.boundary_owner(child['id']) == subprocess_id:
            continue
        label = diagram.label_of(child['id'])
        if not label:
            continue
        if frame is not None and not point_in_box(rect_center(label), frame):
            continue
        bottom = max(bottom, rect_bottom(label))
    return bottom


@check('INV-19', 'Поля рамки подпроцесса: сверху 28, снизу — поле рамки под контентом')
def inv_19_subprocess_padding(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] not in SUBPROCESS_TAGS:
            continue
        shape = diagram.shape_of(node['id'])
        if not shape or not shape['is_expanded']:
            continue
        content = subprocess_content_rect(diagram, node['id'])
        if not content:
            continue
        frame = shape['bounds']
        top = content['y'] - frame['y']
        # D63/D91: низ рамки — не симметричное поле 28: под маркер-иконку нужна
        # полоса `subProcessPaddingBottom` (20), без неё — `subProcessPaddingTop`
        # (10). Рамка обязана накрыть весь контент: низ считается по фигурам И
        # подписям (подпись события свисает под кружком, она же в клетке ряда).
        bottom = rect_bottom(frame) - subprocess_content_bottom(
            diagram, node['id'], content)
        expected_bottom = SUBPROCESS_PAD_BOTTOM_MARKER if node['marker'] \
            else SUBPROCESS_PAD_BOTTOM
        if abs(top - SUBPROCESS_PAD_TOP) > PADDING_TOLERANCE:
            result.append(violation(
                diagram, 'INV-19', '%s/top' % node['id'],
                'верхнее поле рамки %.1f вместо %.0f'
                % (top, SUBPROCESS_PAD_TOP)))
        if bottom < expected_bottom - PADDING_TOLERANCE:
            result.append(violation(
                diagram, 'INV-19', '%s/bottom' % node['id'],
                'нижнее поле рамки %.1f < %.0f: контент/подпись у края рамки'
                % (bottom, expected_bottom)))
    return result


@check('INV-20', 'Подпись события в контуре; подпись граничного — справа от кружка')
def inv_20_event_labels_container(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] not in LABELED_EVENT_TAGS:
            continue
        shape = diagram.shape_of(node['id'])
        if not shape or not shape.get('label'):
            continue
        frame = None
        if node['container'] != node['process']:
            frame = diagram.bounds_of(node['container'])
        else:
            participant = next(
                (item for item in diagram.participants.values()
                 if item['process_ref'] == node['process']), None)
            if participant:
                frame = diagram.bounds_of(participant['id'])
        if frame and not contains_box(frame, shape['label'], ANCHOR_TOLERANCE):
            result.append(violation(
                diagram, 'INV-20', node['id'],
                'подпись события выходит за контур контейнера'))

    node_labels = [(node['id'], diagram.label_of(node['id']))
                   for node in diagram.nodes.values()]
    for node in diagram.nodes.values():
        if node['tag'] != 'boundaryEvent':
            continue
        shape = diagram.shape_of(node['id'])
        circle = diagram.bounds_of(node['id'])
        label = shape.get('label') if shape else None
        if not label or not circle:
            continue
        if label['x'] < rect_right(circle) - ANCHOR_TOLERANCE:
            result.append(violation(
                diagram, 'INV-20', node['id'],
                'подпись граничного события не справа от кружка'))
        owner_id = diagram.boundary_owner(node['id'])
        for other in figure_obstacles(diagram):
            if other['id'] in (node['id'], owner_id):
                continue
            if overlaps(label, other['bounds'], LABEL_STROKE_TOUCH):
                result.append(violation(
                    diagram, 'INV-20', '%s/%s' % (node['id'], other['id']),
                    'подпись граничного события наезжает на фигуру'))
                break
        for other_id, other_label in node_labels:
            if other_id == node['id'] or not other_label:
                continue
            if overlaps(label, other_label, LABEL_STROKE_TOUCH):
                result.append(violation(
                    diagram, 'INV-20', '%s/%s' % (node['id'], other_id),
                    'подпись граничного события наезжает на подпись соседа'))
                break
    return result


@check('INV-21', 'Штырёк ветки граничного события не короче columnGap')
def inv_21_boundary_pin(diagram):
    result = []
    for node in diagram.nodes.values():
        if node['tag'] != 'boundaryEvent':
            continue
        for flow_id in node.get('outgoing', []):
            edge = diagram.edges.get(flow_id)
            if not edge or len(edge['waypoints']) < 2:
                continue
            last, previous = edge['waypoints'][-1], edge['waypoints'][-2]
            if not is_horizontal(previous, last):
                result.append(violation(
                    diagram, 'INV-21', flow_id,
                    'последний отрезок ветки граничного события не горизонтален'))
                continue
            length = abs(last[0] - previous[0])
            if length < COLUMN_GAP - PADDING_TOLERANCE:
                result.append(violation(
                    diagram, 'INV-21', flow_id,
                    'штырёк %.1f < %.1f' % (length, COLUMN_GAP)))
            if length <= EPS:
                result.append(violation(
                    diagram, 'INV-21', flow_id,
                    'точка входа совпадает с поворотом трассы'))
    return result


# ------------------------------------------------------------------ запуск

TOOL_VERSION = 1


def prepare_stdout():
    stream = getattr(sys, 'stdout', None)
    if stream is not None and hasattr(stream, 'reconfigure'):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except (ValueError, OSError):
            pass


def case_order(name):
    stem = os.path.splitext(name)[0]
    return (0, int(stem)) if stem.isdigit() else (1, stem)


def case_names():
    return sorted((name for name in os.listdir(CASES_DIR)
                   if name.endswith('.txt')), key=case_order)


def read_case_xml(path):
    with open(path, 'rb') as handle:
        text = handle.read().decode('utf-8-sig')
    match = XML_MARKER.search(text)
    if match is None:
        return None
    return text[match.start():].rstrip()


def selected_names(only):
    names = case_names()
    if not only:
        return names
    wanted = set(part.strip() for part in str(only).split(',') if part.strip())
    return [name for name in names if os.path.splitext(name)[0] in wanted]


def collect_stored(only):
    result = []
    for name in selected_names(only):
        xml = read_case_xml(os.path.join(CASES_DIR, name))
        if xml is None:
            continue
        result.append((name, xml))
    return result


def collect_fresh(only):
    sys.path.insert(0, os.path.join(ROOT, 'tests'))
    import bpmn_golden

    wanted = set(selected_names(only))
    cases = [case for case in bpmn_golden.load_cases(None) if case['name'] in wanted]
    results = bpmn_golden.render_all(cases)
    output = []
    for case, result in zip(cases, results):
        if not result.get('xml'):
            raise RuntimeError('%s: конвертер не вернул XML (%s)'
                               % (case['name'], (result.get('log') or '')[:200]))
        if (result.get('log') or '').startswith('ERR'):
            raise RuntimeError('%s: %s'
                               % (case['name'], result['log'].splitlines()[0]))
        output.append((case['name'], result['xml']))
    return output


def load_known(path):
    if not path or not os.path.isfile(path):
        return {}
    with open(path, 'rb') as handle:
        data = json.loads(handle.read().decode('utf-8-sig'))
    if isinstance(data, dict) and isinstance(data.get('violations'), dict):
        return data['violations']
    if isinstance(data, dict):
        return data
    raise ValueError('реестр известных должен быть объектом JSON')


def save_known(path, entries):
    directory = os.path.dirname(os.path.abspath(path))
    if directory and not os.path.isdir(directory):
        os.makedirs(directory)
    payload = {
        'version': TOOL_VERSION,
        'note': 'Известные нарушения инвариантов: не отключаются молча — '
                'печатаются с датой и пояснением.',
        'violations': entries,
    }
    with open(path, 'w', encoding='utf-8', newline='\r\n') as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write('\n')


def write_report(path, payload):
    directory = os.path.dirname(os.path.abspath(path))
    if directory and not os.path.isdir(directory):
        os.makedirs(directory)
    with open(path, 'w', encoding='utf-8', newline='\r\n') as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write('\n')


def main(argv=None):
    prepare_stdout()
    parser = argparse.ArgumentParser(description='Инварианты автораскладки BPMN')
    parser.add_argument('--fresh', action='store_true',
                        help='рендерить разметку конвертером (нужен Chrome/Edge)')
    parser.add_argument('--cases', default='',
                        help='номера кейсов через запятую: 7 или 1,2,7')
    parser.add_argument('--only', default='',
                        help='коды проверок через запятую: INV-8,INV-17')
    parser.add_argument('--json', action='store_true', help='машинный отчёт')
    parser.add_argument('--out', default='', help='записать JSON-отчёт в файл')
    parser.add_argument('--known', default=DEFAULT_KNOWN,
                        help='JSON с известными нарушениями')
    parser.add_argument('--update-known', default='',
                        help='дописать текущие нарушения в JSON известных')
    parser.add_argument('--note', default='',
                        help='пояснение для новых записей --update-known')
    args = parser.parse_args(argv)

    if not os.path.isdir(CASES_DIR):
        print('нет каталога кейсов: %s' % CASES_DIR)
        return 2
    if not selected_names(args.cases):
        print('кейсы не найдены в %s' % CASES_DIR)
        return 2

    only_codes = set(part.strip() for part in args.only.split(',') if part.strip())
    known_codes = set(item['code'] for item in CHECKS)
    unknown_codes = only_codes - known_codes
    if unknown_codes:
        print('неизвестные проверки: %s' % ', '.join(sorted(unknown_codes)))
        return 2

    try:
        pairs = collect_fresh(args.cases) if args.fresh else collect_stored(args.cases)
    except (RuntimeError, OSError) as error:
        print('сбой запуска: %s' % error)
        return 2
    if not pairs:
        print('у выбранных кейсов нет сохранённого XML'
              ' (для свежего вывода используйте --fresh)')
        return 2

    violations = []
    errors = []
    for name, xml in pairs:
        try:
            diagram = Diagram(xml, name)
        except ET.ParseError as error:
            errors.append('%s: XML не разобрался: %s' % (name, error))
            continue
        for item in CHECKS:
            if only_codes and item['code'] not in only_codes:
                continue
            try:
                violations.extend(item['run'](diagram))
            except Exception as error:  # noqa: BLE001 — диагностика важнее падения
                errors.append('%s/%s: %s: %s'
                              % (name, item['code'], type(error).__name__, error))

    try:
        known = load_known(args.known)
    except (ValueError, OSError) as error:
        print('реестр известных не прочитан: %s' % error)
        return 2

    if args.update_known:
        import datetime
        entries = dict(known)
        for item in violations:
            if item['key'] not in entries:
                entries[item['key']] = {
                    'code': item['code'],
                    'case': item['case'],
                    'entity': item['entity'],
                    'message': item['message'],
                    'date': datetime.date.today().isoformat(),
                    'note': args.note,
                }
        save_known(args.update_known, entries)
        print('записано известных: %d -> %s' % (len(entries), args.update_known))

    for item in violations:
        item['known'] = known.get(item['key'])
    new_items = [item for item in violations if not item.get('known')]

    if args.json or args.out:
        payload = {
            'version': TOOL_VERSION,
            'source': 'fresh' if args.fresh else 'stored',
            'cases': [name for name, _ in pairs],
            'checks': [{'code': item['code'], 'title': item['title']}
                       for item in CHECKS
                       if not only_codes or item['code'] in only_codes],
            'violations': violations,
            'summary': {
                'total': len(violations),
                'known': len(violations) - len(new_items),
                'new': len(new_items),
            },
            'errors': errors,
        }
        if args.out:
            write_report(args.out, payload)
            print('отчёт записан: %s' % args.out)
        else:
            json.dump(payload, sys.stdout, ensure_ascii=False, indent=2)
            sys.stdout.write('\n')
    else:
        for name, _ in pairs:
            print('=== %s ===' % name)
            case_items = [item for item in violations if item['case'] == name]
            if not case_items:
                print('  нарушений нет')
                continue
            for item in case_items:
                entry = item.get('known')
                marker = ('  known: %s %s' % (item['case'], entry.get('date', ''))
                          if entry else '  NEW')
                print('  %-6s %-28s %s%s'
                      % (item['code'], item['entity'], item['message'], marker))
                if entry and entry.get('note'):
                    print('         причина: %s' % entry['note'])
        print('')
        print('нарушений: %d, известно: %d, новых: %d'
              % (len(violations), len(violations) - len(new_items), len(new_items)))
        by_code = {}
        for item in violations:
            by_code[item['code']] = by_code.get(item['code'], 0) + 1
        if by_code:
            print('по проверкам: ' + ', '.join(
                '%s=%d' % (code, by_code[code]) for code in sorted(by_code)))
        for error in errors:
            print('ОШИБКА %s' % error)

    if errors:
        return 2
    return 0 if not new_items else 1


if __name__ == '__main__':
    sys.exit(main())















