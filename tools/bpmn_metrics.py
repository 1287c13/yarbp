# -*- coding: utf-8 -*-
"""Метрики автораскладки BPMN: число, которым сравнивается «до/после фазы».

Источник геометрии — тот же, что у `bpmn_invariants.py`: сохранённый XML
эталонов (`notes/cases/bpmn-golden/*.txt`) или свежий вывод конвертера
(`--fresh`). Метрика на кейс:

* `poolArea` — суммарная площадь пулов (`participant`), px²;
* `waypoints` — число точек всех DI-рёбер;
* `minFigureGap` — минимальный зазор между фигурами одного контейнера, px;
* `segmentFigurePairs` — число пар «сегмент × фигура» (пересечения, INV-17);
* `minLaneGap` / `maxLaneGap` — зазоры между контентом соседних дорожек;
* `width` / `height` — габарит всех пулов.

    python tools/bpmn_metrics.py                       JSON в stdout
    python tools/bpmn_metrics.py --out metrics.json    JSON в файл
    python tools/bpmn_metrics.py --cases 1,2,7
    python tools/bpmn_metrics.py --fresh
    python tools/bpmn_metrics.py --diff before.json after.json

`--diff` печатает только изменившиеся числовые метрики. Код возврата:
0 — различий нет, 1 — различия есть, 2 — сбой запуска/чтения.
"""

from __future__ import print_function

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bpmn_invariants as invariants

TOOL_VERSION = 1


def prepare_stdout():
    stream = getattr(sys, 'stdout', None)
    if stream is not None and hasattr(stream, 'reconfigure'):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except (ValueError, OSError):
            pass


def air_gap(first, second):
    """Зазор между прямоугольниками: 0 — пересекаются/касаются."""
    if invariants.rect_right(first) <= second['x']:
        dx = second['x'] - invariants.rect_right(first)
    elif invariants.rect_right(second) <= first['x']:
        dx = first['x'] - invariants.rect_right(second)
    else:
        dx = 0.0
    if invariants.rect_bottom(first) <= second['y']:
        dy = second['y'] - invariants.rect_bottom(first)
    elif invariants.rect_bottom(second) <= first['y']:
        dy = first['y'] - invariants.rect_bottom(second)
    else:
        dy = 0.0
    if dx <= 0.0 and dy <= 0.0:
        return 0.0
    return max(dx, dy)


def figure_gap(diagram):
    best = None
    for container in diagram.container_children:
        shapes = []
        for node in diagram.direct_children(container):
            if node['tag'] == 'boundaryEvent':
                continue
            shape = diagram.shape_of(node['id'])
            if not shape:
                continue
            # Рамка подпроцесса — контейнер: её содержимое живёт внутри неё,
            # и зазор «рамка × ребёнок» смысла не имеет.
            if node['tag'] in invariants.SUBPROCESS_TAGS and shape['is_expanded']:
                continue
            shapes.append((node['id'], shape['bounds']))
        for index in range(len(shapes)):
            first_id, first = shapes[index]
            for other_index in range(index + 1, len(shapes)):
                second_id, second = shapes[other_index]
                if diagram.boundary_owner(first_id) == second_id \
                        or diagram.boundary_owner(second_id) == first_id:
                    continue
                gap = air_gap(first, second)
                if best is None or gap < best:
                    best = gap
    return best


def lane_gaps(diagram):
    gaps = []
    for process_id, process in diagram.processes.items():
        lane_ids = process['lanes']
        if not lane_ids:
            continue
        ordered = sorted(
            (diagram.lane_by_id[lane_id] for lane_id in lane_ids),
            key=lambda record: diagram.bounds_of(record['id'])['y']
            if diagram.bounds_of(record['id']) else 0)
        for index in range(1, len(ordered)):
            upper = diagram.lane_span(ordered[index - 1]['id'])
            lower = diagram.lane_span(ordered[index]['id'])
            if upper is None or lower is None:
                continue
            gaps.append(lower['y'] - invariants.rect_bottom(upper))
    return gaps


def axis_gap_max(diagram, axis):
    """Максимальный зазор до ближайшей фигуры справа (X) или снизу (Y).

    Для каждой фигуры берётся ближайшая фигура с перекрытием по
    перпендикулярной оси; максимум по контейнерам. Рамки развёрнутых
    подпроцессов не участвуют: их содержимое живёт внутри.
    """
    best = None
    for container in diagram.container_children:
        shapes = []
        for node in diagram.direct_children(container):
            if node['tag'] == 'boundaryEvent':
                continue
            shape = diagram.shape_of(node['id'])
            if not shape:
                continue
            if node['tag'] in invariants.SUBPROCESS_TAGS and shape['is_expanded']:
                continue
            shapes.append(shape['bounds'])

        for own in shapes:
            nearest = None
            for other in shapes:
                if own is other:
                    continue
                if axis == 'x':
                    if other['x'] <= own['x'] + 0.5:
                        continue
                    overlap = min(
                        invariants.rect_bottom(own), invariants.rect_bottom(other)) \
                        - max(own['y'], other['y'])
                    if overlap <= 0.5:
                        continue
                    gap = other['x'] - invariants.rect_right(own)
                else:
                    if other['y'] <= own['y'] + 0.5:
                        continue
                    overlap = min(
                        invariants.rect_right(own), invariants.rect_right(other)) \
                        - max(own['x'], other['x'])
                    if overlap <= 0.5:
                        continue
                    gap = other['y'] - invariants.rect_bottom(own)
                if nearest is None or gap < nearest:
                    nearest = gap
            if nearest is not None and (best is None or nearest > best):
                best = nearest
    return best


def case_metrics(diagram):
    participants = sorted(
        (shape for shape in diagram.shapes.values()
         if shape['kind'] == 'participant'),
        key=lambda shape: shape['id'])
    pools = []
    pool_area = 0.0
    overall = invariants.union_rects([shape['bounds'] for shape in participants])
    for shape in participants:
        box = shape['bounds']
        area = box['width'] * box['height']
        pool_area += area
        pools.append({
            'id': shape['id'],
            'area': round(area, 2),
            'width': round(box['width'], 2),
            'height': round(box['height'], 2),
        })

    waypoints = sum(len(edge['waypoints']) for edge in diagram.edges.values())
    sequence_waypoints = sum(
        len(edge['waypoints']) for edge in diagram.edges.values()
        if edge['kind'] == 'sequenceFlow')
    message_waypoints = sum(
        len(edge['waypoints']) for edge in diagram.edges.values()
        if edge['kind'] == 'messageFlow')

    gaps = lane_gaps(diagram)
    hit_pairs = invariants.inv_17_segments_figures(diagram)
    gap = figure_gap(diagram)
    column_gap = axis_gap_max(diagram, 'x')
    row_gap = axis_gap_max(diagram, 'y')

    return {
        'figures': len(diagram.flow_node_shapes()),
        'edges': len(diagram.edges),
        'pools': pools,
        'poolArea': round(pool_area, 2),
        'width': round(overall['width'], 2) if overall else 0.0,
        'height': round(overall['height'], 2) if overall else 0.0,
        'waypoints': waypoints,
        'sequenceWaypoints': sequence_waypoints,
        'messageWaypoints': message_waypoints,
        'minFigureGap': round(gap, 2) if gap is not None else None,
        'segmentFigurePairs': len(hit_pairs),
        'laneGaps': [round(value, 2) for value in gaps],
        'minLaneGap': round(min(gaps), 2) if gaps else None,
        'maxLaneGap': round(max(gaps), 2) if gaps else None,
        'maxColumnGap': round(column_gap, 2) if column_gap is not None else None,
        'maxRowGap': round(row_gap, 2) if row_gap is not None else None,
    }


def collect(only=None, fresh=False):
    try:
        pairs = invariants.collect_fresh(only) if fresh \
            else invariants.collect_stored(only)
    except (RuntimeError, OSError) as error:
        raise RuntimeError('сбой запуска: %s' % error)
    if not pairs:
        raise RuntimeError('у выбранных кейсов нет XML'
                           ' (для свежего вывода используйте --fresh)')
    result = {}
    for name, xml in pairs:
        try:
            diagram = invariants.Diagram(xml, name)
        except Exception as error:  # noqa: BLE001
            raise RuntimeError('%s: %s: %s' % (name, type(error).__name__, error))
        result[name] = case_metrics(diagram)
    return result


def load_json(path):
    with open(path, 'rb') as handle:
        return json.loads(handle.read().decode('utf-8-sig'))


def flatten(prefix, value, output):
    if isinstance(value, dict):
        for key in sorted(value):
            flatten('%s.%s' % (prefix, key) if prefix else key, value[key], output)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            flatten('%s[%d]' % (prefix, index), item, output)
    else:
        output[prefix] = value


def diff_metrics(before, after):
    left = {}
    right = {}
    flatten('', before.get('cases', before), left)
    flatten('', after.get('cases', after), right)
    rows = []
    for key in sorted(set(left) | set(right)):
        if key not in left:
            rows.append((key, None, right[key]))
        elif key not in right:
            rows.append((key, left[key], None))
        elif isinstance(left[key], (int, float)) and isinstance(right[key], (int, float)):
            if abs(float(left[key]) - float(right[key])) > 1e-6:
                rows.append((key, left[key], right[key]))
        elif left[key] != right[key]:
            rows.append((key, left[key], right[key]))
    return rows


def write_json(path, payload):
    directory = os.path.dirname(os.path.abspath(path))
    if directory and not os.path.isdir(directory):
        os.makedirs(directory)
    with open(path, 'w', encoding='utf-8', newline='\r\n') as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write('\n')


def main(argv=None):
    prepare_stdout()
    parser = argparse.ArgumentParser(description='Метрики автораскладки BPMN')
    parser.add_argument('--fresh', action='store_true',
                        help='рендерить разметку конвертером (нужен Chrome/Edge)')
    parser.add_argument('--cases', default='',
                        help='номера кейсов через запятую: 7 или 1,2,7')
    parser.add_argument('--out', default='', help='записать JSON в файл')
    parser.add_argument('--diff', nargs=2, metavar=('BEFORE', 'AFTER'),
                        help='сравнить два JSON метрик')
    parser.add_argument('--json', action='store_true',
                        help='для --diff: машинный отчёт')
    args = parser.parse_args(argv)

    if args.diff:
        try:
            before = load_json(args.diff[0])
            after = load_json(args.diff[1])
        except (OSError, ValueError) as error:
            print('сбой чтения: %s' % error)
            return 2
        rows = diff_metrics(before, after)
        if args.json:
            json.dump({'differences': [
                {'metric': key, 'before': one, 'after': two}
                for key, one, two in rows]}, sys.stdout, ensure_ascii=False, indent=2)
            sys.stdout.write('\n')
        else:
            if not rows:
                print('метрики совпадают: 0 различий')
            for key, one, two in rows:
                print('%-52s %14s -> %14s' % (key, one, two))
            print('различий: %d' % len(rows))
        return 1 if rows else 0

    try:
        cases = collect(args.cases, args.fresh)
    except RuntimeError as error:
        print(error)
        return 2
    payload = {
        'version': TOOL_VERSION,
        'source': 'fresh' if args.fresh else 'stored',
        'cases': cases,
    }
    if args.out:
        write_json(args.out, payload)
        print('метрики записаны: %s (%d кейсов)' % (args.out, len(cases)))
    else:
        json.dump(payload, sys.stdout, ensure_ascii=False, indent=2, sort_keys=True)
        sys.stdout.write('\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())

