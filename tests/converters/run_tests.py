# -*- coding: utf-8 -*-
"""Smoke-тесты конвертеров: разметка → AST → артефакт.

Проверки лежат в converters.html и выполняются настоящими модулями редактора в
headless Chrome/Edge — как tests/lexer, tests/security и tests/files. Node не
нужен.

Покрывается по одному smoke-тесту на конвертер: JSON, XML, Protobuf,
UI-макет, BPMN, форма-ТСД. Проверяется контракт, а не побайтовое совпадение:
конвертер не падает, отдаёт непустой результат ожидаемого вида, сохраняет
значения из разметки; XML и BPMN дополнительно разбираются XML-парсером.

Отдельно — golden-снимки BPMN XML по документам из `cases/`: они фиксируют
текущее поведение конвертера и раскладки. Пересъёмка:

    python yarbp/tests/converters/run_tests.py --update

`--update` дописывает только НОВЫЕ снимки. Если вывод по существующему кейсу
изменился, прогон печатает список таких кейсов и завершается с кодом 2: снимок
молча не перезаписывается, иначе `--update` после регрессии «замораживал» бы
сломанный вывод и прогон оставался бы зелёным. Осознанная перезапись:

    python yarbp/tests/converters/run_tests.py --update --force-update

Запуск (из корня репозитория):
    python yarbp/tests/converters/run_tests.py
"""

from __future__ import print_function

import io
import glob
import json
import math
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from html import unescape as html_unescape

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))      # .../yarbp
REPO = os.path.dirname(ROOT)                      # корень репозитория
PROJECT_NAME = os.path.basename(ROOT)
PAGE_PATH = '%s/tests/converters/converters.html' % PROJECT_NAME
GOLDEN_DIR = os.path.join(HERE, 'golden')

DI_NS = '{http://www.omg.org/spec/BPMN/20100524/DI}'
DC_NS = '{http://www.omg.org/spec/DD/20100524/DC}'
MODEL_NS = '{http://www.omg.org/spec/BPMN/20100524/MODEL}'
# Точки трассы лежат в namespace DD/DI (`<di:waypoint>`), а не в BPMN/DI:
# пока здесь стоял DI_NS, `edge_problems` не находил ни одной точки и проверка
# ортогональности молчала.
DDDI_NS = '{http://www.omg.org/spec/DD/20100524/DI}'

# Не проверяем на наложения: граничное событие по стандарту стоит на рамке
# задачи, дорожки лежат поверх узлов по своему смыслу.
LAYOUT_SKIP_TAGS = ('boundaryEvent',
                    'lane', 'laneSet', 'participant',
                    'association', 'group')

BROWSERS = [
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
    os.path.join(os.environ.get('LOCALAPPDATA', ''),
                 r'Google\Chrome\Application\chrome.exe'),
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
]


def prepare_stdout():
    """Windows-консоль в cp1251 иначе падает на кириллице и тире."""
    stream = getattr(sys, 'stdout', None)
    if stream is not None and hasattr(stream, 'reconfigure'):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except (ValueError, OSError):
            pass


def find_browser():
    env_browser = os.environ.get('YARBP_BROWSER')
    if env_browser and os.path.isfile(env_browser):
        return env_browser

    for name in ('google-chrome', 'google-chrome-stable', 'chromium',
                 'chromium-browser', 'chrome', 'msedge'):
        path = shutil.which(name)
        if path:
            return path

    for path in BROWSERS:
        if path and os.path.isfile(path):
            return path
    return None


def find_port(start=8939):
    for port in range(start, start + 30):
        sock = socket.socket()
        try:
            sock.bind(('127.0.0.1', port))
            return port
        except OSError:
            continue
        finally:
            sock.close()
    return start


def wait_for_port(port, timeout=15.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        sock = socket.socket()
        sock.settimeout(0.5)
        try:
            sock.connect(('127.0.0.1', port))
            return True
        except OSError:
            time.sleep(0.2)
        finally:
            sock.close()
    return False


def start_server():
    port = find_port()
    server = subprocess.Popen(
        [sys.executable, '-m', 'http.server', str(port), '--bind', '127.0.0.1'],
        cwd=REPO, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    if not wait_for_port(port):
        stop_server(server)
        raise RuntimeError('http.server не поднялся на порту %d' % port)

    return server, port


def stop_server(server):
    try:
        server.terminate()
    except OSError:
        return

    try:
        server.wait(timeout=10)
    except subprocess.TimeoutExpired:
        server.kill()


def run_page(port, browser, update=False):
    profile = tempfile.mkdtemp(prefix='yarbp-converters-')
    params = ['t=%d' % int(time.time() * 1000)]
    if update:
        params.append('update=1')
    url = 'http://127.0.0.1:%d/%s?%s' % (port, PAGE_PATH, '&'.join(params))

    command = [
        browser,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--virtual-time-budget=30000',
        '--user-data-dir=' + profile,
        '--dump-dom',
        url,
    ]

    try:
        process = subprocess.Popen(command, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL)
        try:
            return process.communicate(timeout=240)[0].decode('utf-8', 'replace')
        except subprocess.TimeoutExpired:
            process.kill()
            raise RuntimeError('браузер не ответил за 240 секунд')
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def result_lines(output):
    match = re.search(r'<pre id="result"[^>]*>(.*?)</pre>', output, re.S)
    if match is None:
        return None
    text = html_unescape(match.group(1))
    return [line for line in text.splitlines() if line.strip()]


def extract_pre(output, pre_id):
    pattern = re.compile(r'<pre id="%s"[^>]*>(.*?)</pre>' % re.escape(pre_id), re.S)
    match = pattern.search(output)
    return html_unescape(match.group(1)) if match else None


def normalize_snapshot(text):
    """Снимок без различий в переводе строк и хвостовых пробелах."""
    return text.replace('\r\n', '\n').rstrip() + '\n'


def write_snapshots(output, force=False):
    """Пересъёмка golden-снимков BPMN (запуск с --update).

    Существующие снимки по умолчанию НЕ перезаписываются: `--update` пишет
    только недостающие. Иначе `--update` после регрессии раскладки молча
    «замораживает» сломанный вывод, и прогон остаётся зелёным — проверка
    перестаёт отличать «так и было задумано» от «поведение изменилось».
    Осознанная перезапись — отдельный флаг `--force-update`.
    """
    text = extract_pre(output, 'golden')
    if text is None:
        print('  FAIL браузер не отдал <pre id="golden">')
        print(output[-800:])
        return 1

    try:
        snapshots = json.loads(text)
    except Exception as error:
        print('  FAIL не удалось разобрать снимки: %s' % error)
        return 1

    if not isinstance(snapshots, dict) or not snapshots:
        print('  FAIL снимков нет: пустой список кейсов?')
        return 1

    if not os.path.isdir(GOLDEN_DIR):
        os.makedirs(GOLDEN_DIR)

    written = 0
    changed = []
    for name in sorted(snapshots):
        payload = snapshots[name]
        path = os.path.join(GOLDEN_DIR, name + '.json')
        data = json.dumps(payload, ensure_ascii=False, indent=2) + '\n'
        # EOL берём у существующего файла: иначе `--update` переписывает ВСЕ
        # снимки (LF против CRLF в репозитории) и диф выглядит как правка
        # двадцати кейсов там, где изменился один.
        eol = '\n'
        if os.path.exists(path):
            with io.open(path, 'rb') as probe:
                if b'\r\n' in probe.read():
                    eol = '\r\n'
            with io.open(path, encoding='utf-8', newline='') as probe:
                old = probe.read()
            if normalize_snapshot(old) != normalize_snapshot(data):
                changed.append(name)
                if not force:
                    continue
        with io.open(path, 'w', encoding='utf-8', newline=eol) as handle:
            handle.write(data)
        written += 1
        print('  записан golden/%s.json (%d символов XML)' % (name, len(payload.get('xml', ''))))

    print('')
    print('СНИМКИ: записано файлов %d' % written)
    if changed and not force:
        print('  ИЗМЕНИЛСЯ ВЫВОД (снимки не перезаписаны): %s' % ', '.join(sorted(changed)))
        print('  Это регрессия или осознанная правка? Для осознанной — '
              'python yarbp/tests/converters/run_tests.py --update --force-update')
        return 2
    if changed:
        print('  перезаписаны существующие снимки: %s' % ', '.join(sorted(changed)))
    return 0


def model_elements(root):
    """{id: (тег, имя)} по элементам модели BPMN."""
    elements = {}
    for elem in root.iter():
        if not elem.tag.startswith(MODEL_NS):
            continue
        element_id = elem.get('id')
        if not element_id:
            continue
        elements[element_id] = (elem.tag[len(MODEL_NS):], elem.get('name') or '')
    return elements


def di_rects(root):
    """{bpmnElement: (x, y, w, h)} по bpmndi:BPMNShape."""
    rects = {}
    for shape in root.iter(DI_NS + 'BPMNShape'):
        element_id = shape.get('bpmnElement')
        bounds = shape.find(DC_NS + 'Bounds')
        if not element_id or bounds is None:
            continue
        rects[element_id] = (float(bounds.get('x', 0) or 0),
                             float(bounds.get('y', 0) or 0),
                             float(bounds.get('width', 0) or 0),
                             float(bounds.get('height', 0) or 0))
    return rects


# Допуск сравнения рамок: координаты в DI округлены до десятых пикселя.
OVERLAP_EPS = 0.5


def container_of(element_id, rect, rects, elements):
    """Ближайшая рамка-контейнер, внутри которой лежит узел ('' — уровень процесса).

    Контейнеры — не только `subProcess`: транзакция и ad-hoc подпроцесс тоже
    рамки (`CONTAINER_TAGS`). Пока здесь стоял один тег, содержимое транзакции
    считалось узлами уровня процесса и «наложением» на собственную рамку —
    проверка №2 ругалась на корректную схему.
    """
    x, y, width, height = rect
    cx, cy = x + width / 2.0, y + height / 2.0

    best = None
    for other_id, other in rects.items():
        if other_id == element_id:
            continue
        if (elements.get(other_id) or ('', ''))[0] not in CONTAINER_TAGS:
            continue
        ox, oy, ow, oh = other
        # Контейнер не может лежать ВНУТРИ узла: у рамки подпроцесса с вложенным
        # подпроцессом центр попадает во вложенную рамку, и рамка приписывалась
        # бы группе чужого содержимого — «наложение» рамки со своими же детьми.
        # Узел группируется по ближайшему ВНЕШНЕМУ подпроцессу.
        if (ox >= x - OVERLAP_EPS and oy >= y - OVERLAP_EPS
                and ox + ow <= x + width + OVERLAP_EPS
                and oy + oh <= y + height + OVERLAP_EPS):
            continue
        if ox < cx < ox + ow and oy < cy < oy + oh:
            if best is None or ow * oh < best[1]:
                best = (other_id, ow * oh)
    return best[0] if best else ''


def overlap_area(first, second):
    """Площадь пересечения двух прямоугольников (0 — только касание)."""
    ax, ay, aw, ah = first
    bx, by, bw, bh = second
    dx = min(ax + aw, bx + bw) - max(ax, bx)
    dy = min(ay + ah, by + bh) - max(ay, by)
    if dx <= 0.5 or dy <= 0.5:
        return 0.0
    return dx * dy


def rect_contains(outer, inner):
    """`inner` целиком лежит в `outer` (допуск — как у наложений)."""
    ox, oy, ow, oh = outer
    ix, iy, iw, ih = inner
    return (ix >= ox - OVERLAP_EPS and iy >= oy - OVERLAP_EPS
            and ix + iw <= ox + ow + OVERLAP_EPS
            and iy + ih <= oy + oh + OVERLAP_EPS)


# Теги, у которых подпись рисуется внутри фигуры: у событий — под кружком,
# у шлюзов — над ромбом, поэтому их ширины не зависят от текста.
LABEL_TAGS = ('task', 'manualTask', 'userTask', 'serviceTask', 'scriptTask',
              'sendTask', 'receiveTask', 'businessRuleTask', 'callActivity')

# Артефакты: объекты данных и комментарии живут внутри пула рядом с задачей,
# база данных — намеренно под пулом (`dataStoreBelow`), её в проверку рамки не
# берём. Межпуловые message flow по стандарту рисуются прямой линией.
ARTIFACT_TAGS = ('textAnnotation', 'dataObjectReference', 'dataStoreReference')
FRAME_TAGS = ('participant', 'lane')

# Рамки-контейнеры: их ширина накрывает фигуры внутри, поэтому в проверке
# визуальных столбцов они не участвуют (см. `visual_column_problems`).
CONTAINER_TAGS = ('subProcess', 'adHocSubProcess', 'transaction')

# Артефакты, которые обязаны лежать внутри пула своего процесса: база данных
# стоит намеренно под пулом (`dataStoreBelow`), поэтому её здесь нет.
ARTIFACTS_IN_POOL = ('textAnnotation', 'dataObjectReference')

# Оценка ширины символа и перенос внутри фигуры: те же числа, что в
# definitions.js (LABEL_CHAR_WIDTH) и layoutConfig.js (labelLineHeight).
LABEL_CHAR_WIDTH = 6.8
LABEL_MIN_MARGIN = 8
LABEL_LINE_HEIGHT = 15

# D21: допустимый зазор между содержимым колонок — 2 * contentPadding.
# В layoutConfig.js contentPadding = 18; сжатие обязано оставлять ровно его.
DEAD_BAND_LIMIT = 2 * 18.0

# Отступ контента от рамки пула и от линии-разделителя дорожки — одна
# константа (layoutConfig.js `contentPadding`). Полоса имени пула
# (`poolElemShift`) — часть рамки, а не отступ: слева контент отстоит на
# `CONTENT_PADDING` от полосы имени.
CONTENT_PADDING = 18
POOL_HEADER_WIDTH = 30
PADDING_TOLERANCE = 2.0

# Допуск на совпадение точки трассы с центром грани: координаты в DI — дробные,
# а трасса округляется до десятых.
ANCHOR_TOLERANCE = 0.51

# Допуск на «кружок висит ровно на грани задачи»: центр кружка равен грани,
# координаты в DI округлены до десятых.
BOUNDARY_FACE_TOLERANCE = 0.6

# Подпись события стоит под кружком и является контентом ряда. Граничные события
# сюда не входят: их подпись ставится сбоку от рамки задачи (`placeArtifactLabel`).
EVENT_TAGS = ('startEvent', 'endEvent', 'intermediateCatchEvent',
              'intermediateThrowEvent')

# Подпись события стоит по центру под кружком. Раскладка вправе подвинуть её на
# единицы пикселей, если рядом в том же ряду стоит фигура (`placeEventLabel`
# держит `visualIndent` до соседа), но не больше: дефект «событие уехало от
# своей подписи» — это десятки пикселей, а не пиксели.
EVENT_LABEL_CENTER_TOLERANCE = 5.0

# Подпись граничного события стоит справа от кружка; слева она допустима лишь
# на единицы пикселей (зажим), а не на десятки (`bpmn_travel_booking`).
BOUNDARY_LABEL_LEFT_TOLERANCE = 5.0

# Плашка подписи потока должна стоять у СВОЕЙ линии. 20 px — больше зазоров
# `edgeLabelGap` (6) и `edgeLabelGapX` (10); дефект «нет» на 89 px ниже шлюза
# ловится с запасом.
EDGE_LABEL_PROXIMITY_TOLERANCE = 20.0

# Резерв под артефакт сбоку: ширина объекта данных (36) + `visualIndent` (18).
# Резерв — часть клетки, а не столбца, поэтому фигуры одной колонки расходятся
# максимум на него. Больше — это уже два разных столбца: в
# `bpmn_artifacts_placement` «Согласовать заказ» и «Собрать заказ» стоят
# лесенкой через 74 px, и выравнивать их нечем и не нужно.
SIDE_ARTIFACT_RESERVE = 36.0 + 18.0

# Допуск на общий центр фигур одного столбца: координаты в DI дробные.
COLUMN_CENTER_TOLERANCE = 1.0

# Коридор между правой гранью развёрнутого подпроцесса и вертикалью потока,
# вышедшего из этой грани: такой же, как между колонками (layoutConfig.js
# `columnGap` = 24). Меньше — линия сливается с краем рамки и читается второй
# границей контейнера (`bpmn_travel_booking`, Flow_12: штырёк 4 px на высоте
# 310 px). У обычной фигуры этот зазор не проверяется: 12 px от грани задачи
# читаются коридором.
FRAME_CORRIDOR_MIN = 24.0
FRAME_CORRIDOR_EPS = 0.5

# Поля и границы ширины комментария (`annotationSize` в layoutUtils.js): 10 px
# по горизонтали, рамка не уже 100 и не шире 240 px (layoutConfig.js).
ANNOTATION_PAD_X = 10.0
ANNOTATION_MIN_WIDTH = 100.0
ANNOTATION_MAX_WIDTH = 240.0


def collapsed_subprocesses(root, elements):
    """id свёрнутых подпроцессов: фигура задачи, подпись внутри рамки.

    bpmn-js пишет `isExpanded="true"` только у развёрнутого подпроцесса, у
    свёрнутого атрибута нет. Такой подпроцесс рисуется фигурой задачи 100×80,
    поэтому его подпись обязана влезать в рамку наравне с задачей.
    """
    collapsed = set()
    for shape in root.iter(DI_NS + 'BPMNShape'):
        element_id = shape.get('bpmnElement')
        if not element_id:
            continue
        if (elements.get(element_id) or ('', ''))[0] not in CONTAINER_TAGS:
            continue
        if shape.get('isExpanded') != 'true':
            collapsed.add(element_id)
    return collapsed


def label_problems(xml):
    """Подписи, которые не влезают в свою фигуру даже с переносом.

    Ширина задачи — стандартная (100 px, как в bpmn.io): длинная подпись
    переносится внутри фигуры, а не растягивает её. Поэтому проверяем не
    «сколько нужно по ширине», а «сколько строк получится и влезают ли они
    по высоте».

    Свёрнутый подпроцесс проверяется наравне с задачей: он рисуется той же
    фигурой 100×80 и подпись тоже внутри рамки. Пока его здесь не было,
    «подпроцесс … .свернутый да» с длинным названием оставался 80 px и текст
    вылезал за рамку — ни одна проверка этого не видела.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    collapsed = collapsed_subprocesses(root, elements)

    problems = []
    for element_id, rect in rects.items():
        tag, name = elements.get(element_id) or ('', '')
        if not name:
            continue
        if tag not in LABEL_TAGS and element_id not in collapsed:
            continue
        per_line = max(1, int((rect[2] - 2 * LABEL_MIN_MARGIN) / LABEL_CHAR_WIDTH))
        lines = -(-len(name) // per_line)
        needed = lines * LABEL_LINE_HEIGHT + LABEL_MIN_MARGIN
        if needed > rect[3]:
            problems.append((element_id, name, rect[3], needed))
    return problems


def describe(element_id, elements):
    tag, name = elements.get(element_id) or ('?', '')
    return '%s %s%s' % (tag, element_id, ' «%s»' % name if name else '')


def duplicate_boundary_problems(xml):
    """Два граничных события одной задачи нарисованы в одной точке.

    `boundaryEvent` исключён из проверки наложений (`LAYOUT_SKIP_TAGS`): по
    стандарту он стоит на рамке своей задачи и с ней пересекается. Из-за этого
    дубль — второе событие с тем же `attachedToRef` и теми же координатами —
    проходил молча: на картинке виден один кружок, а из задачи выходят два
    потока. Так выглядел `событие … .расположение конец` внутри задачи: конец
    ветки открывал второй boundary вместо того, чтобы её закрыть.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)

    by_owner = {}
    for event in root.iter(MODEL_NS + 'boundaryEvent'):
        by_owner.setdefault(event.get('attachedToRef') or '', []).append(event.get('id'))

    problems = []
    for ids in by_owner.values():
        for i in range(len(ids)):
            for j in range(i + 1, len(ids)):
                first = rects.get(ids[i])
                second = rects.get(ids[j])
                if not first or not second:
                    continue
                if overlap_area(first, second) > 0:
                    problems.append((describe(ids[i], elements),
                                     describe(ids[j], elements)))
    return problems


def layout_problems(xml):
    """Наложения узлов одного контейнера: [(описание, описание)]."""
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)

    groups = {}
    for element_id, rect in rects.items():
        tag = (elements.get(element_id) or ('', ''))[0]
        if not tag or tag in LAYOUT_SKIP_TAGS:
            continue
        container = container_of(element_id, rect, rects, elements)
        groups.setdefault(container, []).append((element_id, rect))

    problems = []
    for items in groups.values():
        for i in range(len(items)):
            for j in range(i + 1, len(items)):
                if overlap_area(items[i][1], items[j][1]) > 0:
                    problems.append((describe(items[i][0], elements),
                                     describe(items[j][0], elements)))
    return problems, sum(len(items) for items in groups.values())


def check_layout():
    """Раскладка golden-снимков: узлы одного контейнера не должны накладываться.

    Внешние просмотрщики такие схемы открывают молча (наложения не их забота),
    поэтому проверка живёт здесь: именно так выглядел баг с содержимым
    подпроцесса — обе задачи стояли в одной точке, и на картинке была видна
    только одна.
    """
    print('')
    print('2. раскладка BPMN: узлы в DI не наложены')

    paths = sorted(glob.glob(os.path.join(GOLDEN_DIR, '*.json')))
    if not paths:
        print('  FAIL нет golden-снимков: сначала запустите с --update')
        return 1

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems, nodes = layout_problems(xml)
            doubles = duplicate_boundary_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems or doubles:
            failed += 1
            print('  FAIL %s: наложены узлы (%d):' % (name, len(problems) + len(doubles)))
            for first, second in problems[:5]:
                print('        %s ↔ %s' % (first, second))
            for first, second in doubles[:5]:
                print('        два граничных события в одной точке: %s ↔ %s' % (first, second))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: узлов %d, наложений нет' % (name, nodes))

    if failed:
        print('  FAIL есть схемы с наложениями')
        return 1

    failed = check_labels(paths)
    if failed:
        return failed
    failed = check_edges(paths)
    if failed:
        return failed
    failed = check_artifacts(paths)
    if failed:
        return failed
    failed = check_edge_labels(paths)
    if failed:
        return failed
    failed = check_pools(paths)
    if failed:
        return failed
    failed = check_padding(paths)
    if failed:
        return failed
    failed = check_label_crossings(paths)
    if failed:
        return failed
    failed = check_flow_anchors(paths)
    if failed:
        return failed
    failed = check_dead_bands(paths)
    if failed:
        return failed
    failed = check_visual_columns(paths)
    if failed:
        return failed
    failed = check_event_label_centering(paths)
    if failed:
        return failed
    failed = check_gateway_joints(paths)
    if failed:
        return failed
    failed = check_boundary_faces(paths)
    if failed:
        return failed
    failed = check_boundary_normals(paths)
    if failed:
        return failed
    failed = check_flow_figures(paths)
    if failed:
        return failed
    failed = check_side_artifact_columns(paths)
    if failed:
        return failed
    failed = check_frame_corridors(paths)
    if failed:
        return failed
    return check_annotation_widths(paths)


def check_labels(paths):
    """Подписи задач должны влезать в свои фигуры.

    Перенос по словам может «сломать» слово («Ждать подтверждени я») — глазами
    это видно, счётчиками нет. Оценка ширины та же, что в definitions.js,
    поэтому проверка ловит регрессию раскладки.
    """
    print('')
    print('3. подписи BPMN влезают в задачи')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = label_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: подписи не влезают (%d):' % (name, len(problems)))
            for element_id, text, height, needed in problems[:5]:
                print('        %s «%s»: высота %.0f, нужно %.0f' %
                      (element_id, text, height, needed))
        else:
            print('  ok   %s: подписи влезают' % name)

    if failed:
        print('  FAIL есть задачи с обрезанными подписями')
        return 1
    return 0


def edge_problems(xml):
    """Наклонные сегменты потоков: [(id ребра, точка, точка)].

    Стрелка в автораскладке строится из середин сторон, и если фигуры в ряду
    выровнены по низу (а высоты разные), прямой отрезок выходит наклонным. Для
    sequence flow это дефект раскладки: bpmn.io рисует такой отрезок как есть.
    Межпуловые message flow исключены — там прямая линия уместна.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    message_flows = set(elem.get('id') for elem in root.iter(MODEL_NS + 'messageFlow'))

    problems = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        edge_id = edge.get('bpmnElement')
        if not edge_id or edge_id in message_flows:
            continue
        points = [(float(point.get('x', 0) or 0), float(point.get('y', 0) or 0))
                  for point in edge.iter(DDDI_NS + 'waypoint')]
        for index in range(len(points) - 1):
            (x1, y1), (x2, y2) = points[index], points[index + 1]
            if abs(x1 - x2) > 0.5 and abs(y1 - y2) > 0.5:
                problems.append((edge_id, (x1, y1), (x2, y2)))
                break
    return problems


def artifact_problems(xml):
    """Артефакты вне своей рамки и поверх фигур: [(описание, причина)].

    Комментарий и объект данных стоят над задачей, то есть в резерве ряда: если
    резерв не учтён в рамке пула (или в полосе дорожки), артефакт оказывается
    поверх соседней дорожки и границы пула — так выглядел комментарий с
    `y = -26` над пулом.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)

    # владелец артефакта — узел на другом конце ассоциации
    owners = {}
    for assoc in root.iter(MODEL_NS + 'association'):
        for owner_ref, artifact_ref in ((assoc.get('sourceRef'), assoc.get('targetRef')),
                                        (assoc.get('targetRef'), assoc.get('sourceRef'))):
            if not owner_ref or not artifact_ref:
                continue
            if (elements.get(artifact_ref) or ('', ''))[0] not in ARTIFACT_TAGS:
                continue
            owners[artifact_ref] = owner_ref

    frames = [(element_id, rect) for element_id, rect in rects.items()
              if (elements.get(element_id) or ('', ''))[0] == 'participant']

    nodes = []
    for element_id, rect in rects.items():
        tag = (elements.get(element_id) or ('', ''))[0]
        if not tag or tag in FRAME_TAGS or tag in ARTIFACT_TAGS:
            continue
        if tag in LAYOUT_SKIP_TAGS:
            continue
        nodes.append((element_id, rect))

    artifacts = [(element_id, rect) for element_id, rect in rects.items()
                 if (elements.get(element_id) or ('', ''))[0] in ARTIFACT_TAGS]

    problems = []
    for element_id, rect in artifacts:
        tag = (elements.get(element_id) or ('', ''))[0]
        x, y, width, height = rect

        if tag != 'dataStoreReference':
            owner_rect = rects.get(owners.get(element_id) or '')
            if owner_rect:
                cx = owner_rect[0] + owner_rect[2] / 2.0
                cy = owner_rect[1] + owner_rect[3] / 2.0
                for _, frame in frames:
                    fx, fy, fw, fh = frame
                    if not (fx <= cx <= fx + fw and fy <= cy <= fy + fh):
                        continue
                    if (x < fx - 0.5 or y < fy - 0.5 or
                            x + width > fx + fw + 0.5 or y + height > fy + fh + 0.5):
                        problems.append((describe(element_id, elements),
                                         'вне пула (%.0f,%.0f %.0fx%.0f)' %
                                         (x, y, width, height)))
                    break

        for node_id, node_rect in nodes:
            if overlap_area(rect, node_rect) <= 0:
                continue
            # Рамка-контейнер, внутри которой артефакт и стоит, препятствием не
            # является: объект данных задачи внутри транзакции лежит в её рамке
            # по построению. Артефакт, заехавший в ЧУЖУЮ рамку, ловится дальше —
            # он пересекается и с фигурами внутри неё.
            if (elements.get(node_id) or ('', ''))[0] in CONTAINER_TAGS \
                    and rect_contains(node_rect, rect):
                continue
            problems.append((describe(element_id, elements),
                             'накладывается на %s' % describe(node_id, elements)))

        for other_id, other_rect in artifacts:
            if other_id <= element_id:
                continue
            if overlap_area(rect, other_rect) > 0:
                problems.append((describe(element_id, elements),
                                 'накладывается на %s' % describe(other_id, elements)))
    return problems


def check_edges(paths):
    """Сегменты потоков должны быть ортогональны: без наклонных стрелок."""
    print('')
    print('4. стрелки BPMN ортогональны (нет наклонных сегментов)')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = edge_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: наклонные сегменты (%d):' % (name, len(problems)))
            for edge_id, first, second in problems[:5]:
                print('        %s: %.1f,%.1f → %.1f,%.1f' %
                      ((edge_id,) + first + second))
        else:
            print('  ok   %s: стрелки ортогональны' % name)

    if failed:
        print('  FAIL есть наклонные стрелки')
        return 1
    return 0


def check_artifacts(paths):
    """Артефакты должны стоять в своей рамке и не перекрывать фигуры."""
    print('')
    print('5. артефакты BPMN в своей рамке и не поверх фигур')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = artifact_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: артефакты не на месте (%d):' % (name, len(problems)))
            for artifact, reason in problems[:5]:
                print('        %s — %s' % (artifact, reason))
        else:
            print('  ok   %s: артефакты на месте' % name)

    if failed:
        print('  FAIL есть артефакты вне рамки или поверх фигур')
        return 1
    return 0


def inside(rect, outer, tolerance=1.0):
    """Прямоугольник целиком внутри другого (с допуском на округление)."""
    x, y, width, height = rect
    ox, oy, ow, oh = outer
    return (x >= ox - tolerance and y >= oy - tolerance
            and x + width <= ox + ow + tolerance
            and y + height <= oy + oh + tolerance)


def participant_rects(root, rects):
    """{id процесса: рамка его пула}."""
    result = {}
    for participant in root.iter(MODEL_NS + 'participant'):
        process_id = participant.get('processRef')
        rect = rects.get(participant.get('id'))
        if process_id and rect:
            result[process_id] = rect
    return result


def node_owners(root):
    """{id фигуры: id процесса}, чтобы понять, чей это sequence flow."""
    result = {}
    for process in root.iter(MODEL_NS + 'process'):
        for child in process.iter():
            if child.get('id'):
                result[child.get('id')] = process.get('id')
    return result


def flow_ends(root):
    """{id потока: (sourceRef, targetRef)}."""
    result = {}
    for flow in root.iter(MODEL_NS + 'sequenceFlow'):
        result[flow.get('id')] = (flow.get('sourceRef'), flow.get('targetRef'))
    return result


def rect_segment_distance(rect, start, end):
    """Расстояние от рамки подписи до отрезка трассы (трассы ортогональны)."""
    x, y, width, height = rect
    right = x + width
    bottom = y + height
    if abs(start[1] - end[1]) <= 0.5:                 # горизонталь
        left, right_seg = min(start[0], end[0]), max(start[0], end[0])
        dx = max(0.0, left - right, x - right_seg)
        dy = max(0.0, start[1] - bottom, y - start[1])
        return (dx * dx + dy * dy) ** 0.5
    if abs(start[0] - end[0]) <= 0.5:                 # вертикаль
        top, bottom_seg = min(start[1], end[1]), max(start[1], end[1])
        dx = max(0.0, start[0] - right, x - start[0])
        dy = max(0.0, top - bottom, y - bottom_seg)
        return (dx * dx + dy * dy) ** 0.5
    best = float('inf')
    for px, py in (start, end):
        dx = max(0.0, px - right, x - px)
        dy = max(0.0, py - bottom, y - py)
        best = min(best, (dx * dx + dy * dy) ** 0.5)
    return best


def edge_label_problems(xml):
    """Плашки подписей потоков: [(id ребра, причина)].

    Четыре беды разом: подпись нулевого размера (bpmn.io ломает такой текст по
    буквам), подпись, налезающая на фигуру — «да» поверх задачи или поверх
    соседней подписи, подпись, выехавшая за рамку своего пула, и подпись,
    оторванная от СВОЕЙ линии (стоит в чужом столбце).
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)

    # Контейнер-подпроцесс — не препятствие: его внутренние фигуры проверяются
    # отдельно, а пустая часть рамки подписи не мешает. Транзакция и ad-hoc —
    # такие же рамки (CONTAINER_TAGS).
    obstacles = FRAME_TAGS + CONTAINER_TAGS
    nodes = [(element_id, rect) for element_id, rect in rects.items()
             if (elements.get(element_id) or ('', ''))[0]
             and (elements.get(element_id) or ('', ''))[0] not in obstacles]

    pools = participant_rects(root, rects)
    owners = node_owners(root)
    ends = flow_ends(root)

    problems = []
    labels = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        edge_id = edge.get('bpmnElement') or '?'
        label = None
        for label_tag in edge.iter(DI_NS + 'BPMNLabel'):
            bounds = label_tag.find(DC_NS + 'Bounds')
            if bounds is not None:
                label = (float(bounds.get('x', 0) or 0), float(bounds.get('y', 0) or 0),
                         float(bounds.get('width', 0) or 0), float(bounds.get('height', 0) or 0))
        if label is None:
            continue
        if label[2] <= 0 or label[3] <= 0:
            problems.append((edge_id, 'подпись нулевого размера (%.0f×%.0f)' %
                             (label[2], label[3])))
            continue

        points = []
        for waypoint in edge.findall(DI_NS + 'waypoint'):
            points.append((float(waypoint.get('x', 0) or 0),
                           float(waypoint.get('y', 0) or 0)))
        if len(points) >= 2:
            distance = min(rect_segment_distance(label, points[index], points[index + 1])
                           for index in range(len(points) - 1))
            if distance > EDGE_LABEL_PROXIMITY_TOLERANCE:
                problems.append((edge_id, 'подпись в %.0f px от своей трассы' % distance))

        for node_id, node_rect in nodes:
            if overlap_area(label, node_rect) > 0:
                problems.append((edge_id, 'подпись накладывается на %s' %
                                 describe(node_id, elements)))

        source, target = ends.get(edge_id) or (None, None)
        owner = owners.get(source) if source else None
        if owner and owner == owners.get(target) and owner in pools:
            if not inside(label, pools[owner]):
                problems.append((edge_id, 'подпись выходит за пул %s' % owner))

        labels.append((edge_id, label))

    for index, (first_id, first_rect) in enumerate(labels):
        for second_id, second_rect in labels[index + 1:]:
            if first_id == second_id:
                continue
            if overlap_area(first_rect, second_rect) > 0:
                problems.append((first_id, 'подпись накладывается на подпись потока %s' %
                                 second_id))
    return problems


def check_edge_labels(paths):
    """Подписи потоков должны иметь размер и не налезать на фигуры."""
    print('')
    print('6. подписи потоков BPMN на своём месте')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = edge_label_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: подписи потоков не на месте (%d):' % (name, len(problems)))
            for edge_id, reason in problems[:5]:
                print('        %s — %s' % (edge_id, reason))
        else:
            print('  ok   %s: подписи потоков не пересекают фигуры' % name)

    if failed:
        print('  FAIL есть подписи потоков поверх фигур или нулевого размера')
        return 1
    return 0


# Узлы процесса: если они есть, у процесса должен быть пул (participant).
PROCESS_NODE_TAGS = ('startEvent', 'endEvent', 'intermediateThrowEvent',
                     'intermediateCatchEvent', 'boundaryEvent', 'task',
                     'manualTask', 'userTask', 'serviceTask', 'scriptTask',
                     'sendTask', 'receiveTask', 'businessRuleTask', 'callActivity',
                     'subProcess', 'exclusiveGateway', 'parallelGateway',
                     'inclusiveGateway', 'eventBasedGateway', 'complexGateway')


def pool_problems(xml):
    """Беды с пулами: [описание].

    Раньше collaboration создавался только при наличии дорожек, и схема без
    ролей рисовалась фигурами без рамки — «пул не отрисовался». Теперь пул
    обязан быть у каждого процесса с фигурами и накрывать их все.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    pools = participant_rects(root, rects)
    owners = node_owners(root)

    problems = []
    for process in root.iter(MODEL_NS + 'process'):
        process_id = process.get('id')
        nodes = [(child.get('id'), child.tag.replace(MODEL_NS, ''))
                 for child in process.iter()
                 if child.tag.replace(MODEL_NS, '') in PROCESS_NODE_TAGS
                 and child.get('id')]

        if not nodes:
            continue
        if process_id not in pools:
            problems.append('нет пула у процесса %s' % process_id)
            continue

        pool = pools[process_id]
        for node_id, node_tag in nodes:
            rect = rects.get(node_id)
            if rect and not inside(rect, pool, tolerance=0.5):
                problems.append('фигура %s %s выходит за пул %s' %
                                (node_tag, node_id, process_id))

        for element_id, rect in rects.items():
            tag = (elements.get(element_id) or ('', ''))[0]
            if tag not in ARTIFACTS_IN_POOL:
                continue
            if owners.get(element_id) != process_id:
                continue
            if not inside(rect, pool, tolerance=0.5):
                problems.append('%s %s выходит за пул %s' % (tag, element_id, process_id))
    return problems


def shape_labels(root):
    """{id фигуры: (x, y, w, h)} — рамки `BPMNLabel` фигур (подписи событий, шлюзов)."""
    result = {}
    for shape in root.iter(DI_NS + 'BPMNShape'):
        element_id = shape.get('bpmnElement')
        bounds = shape.find(DI_NS + 'BPMNLabel/' + DC_NS + 'Bounds')
        if not element_id or bounds is None:
            continue
        result[element_id] = (float(bounds.get('x', 0) or 0),
                              float(bounds.get('y', 0) or 0),
                              float(bounds.get('width', 0) or 0),
                              float(bounds.get('height', 0) or 0))
    return result


def edge_labels(root):
    """{id потока: (x, y, w, h)} — рамки `BPMNLabel` потоков."""
    result = {}
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        element_id = edge.get('bpmnElement')
        bounds = edge.find(DI_NS + 'BPMNLabel/' + DC_NS + 'Bounds')
        if not element_id or bounds is None:
            continue
        result[element_id] = (float(bounds.get('x', 0) or 0),
                              float(bounds.get('y', 0) or 0),
                              float(bounds.get('width', 0) or 0),
                              float(bounds.get('height', 0) or 0))
    return result


def flow_segments(root):
    """Отрезки трасс: [(id потока, (x1, y1), (x2, y2))]."""
    result = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        edge_id = edge.get('bpmnElement') or '?'
        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        for index in range(len(points) - 1):
            result.append((edge_id, points[index], points[index + 1]))
    return result


def lane_refs(root):
    """{id узла: id дорожки} по `flowNodeRef`."""
    result = {}
    for lane in root.iter(MODEL_NS + 'lane'):
        for ref in lane.findall(MODEL_NS + 'flowNodeRef'):
            if ref.text:
                result[ref.text] = lane.get('id')
    return result


def artifact_owners(root):
    """{id артефакта: id узла-владельца} — `association` и association данных."""
    result = {}
    for assoc in root.iter(MODEL_NS + 'association'):
        source, target = assoc.get('sourceRef'), assoc.get('targetRef')
        if source and target:
            result[target] = source
            result[source] = target

    for parent in root.iter():
        for assoc in list(parent):
            if assoc.tag == MODEL_NS + 'dataOutputAssociation':
                ref = assoc.findtext(MODEL_NS + 'targetRef')
            elif assoc.tag == MODEL_NS + 'dataInputAssociation':
                ref = assoc.findtext(MODEL_NS + 'sourceRef')
            else:
                continue
            if ref and parent.get('id'):
                result[ref] = parent.get('id')
    return result


def padding_problems(xml):
    """Отступы контента: [описание].

    Контент — фигуры, их подписи (`BPMNLabel` фигуры) и артефакты, привязанные к
    узлу: комментарий и объекты данных стоят НАД задачей, подпись события — ПОД
    кружком. Пока рамка подписи не считалась контентом, «Заявка отклонена»
    ложилась на линию-разделитель дорожки, а низ пула обрезал текст.

    Проверяется единый отступ (`layoutConfig.js: contentPadding`):
    * в дорожке — сверху и снизу ровно `CONTENT_PADDING`;
    * в пуле — со всех четырёх сторон не меньше `CONTENT_PADDING`;
    * подпись фигуры не выходит за свою дорожку.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    labels = shape_labels(root)
    flow_labels = edge_labels(root)
    owner_lane = lane_refs(root)
    owners = artifact_owners(root)

    problems = []

    lanes = dict((element_id, rect) for element_id, rect in rects.items()
                 if (elements.get(element_id) or ('', ''))[0] == 'lane')

    content = dict((lane_id, []) for lane_id in lanes)
    for element_id, rect in rects.items():
        tag = (elements.get(element_id) or ('', ''))[0]
        if tag in ('participant', 'lane', 'dataStoreReference', 'group'):
            continue
        lane_id = owner_lane.get(element_id)
        if lane_id is None and tag in ('textAnnotation', 'dataObjectReference'):
            lane_id = owner_lane.get(owners.get(element_id) or '')
        if lane_id not in content:
            continue
        content[lane_id].append(rect)

        label = labels.get(element_id)
        if label is None:
            continue
        content[lane_id].append(label)
        if not inside(label, lanes[lane_id], tolerance=0.5):
            problems.append('подпись %s выходит за дорожку %s' %
                            (describe(element_id, elements), lane_id))

    # Горизонтальные отрезки трасс — тоже контент дорожки (D23): обводная линия
    # идёт по низу своей дорожки, и от неё до разделителя обязан остаться
    # `contentPadding`. Вертикальные отрезки не берём: они соединяют контент
    # разных дорожек и по определению пересекают разделитель.
    for _edge_id, first, second in flow_segments(root):
        if abs(first[1] - second[1]) > 0.5:
            continue
        y = first[1]
        for lane_id, lane in lanes.items():
            if lane[1] - 0.5 <= y <= lane[1] + lane[3] + 0.5:
                content[lane_id].append((first[0], y, 0.0, 0.0))

    for lane_id, items in content.items():
        if not items:
            continue
        x, y, width, height = lanes[lane_id]
        top_gap = min(item[1] for item in items) - y
        bottom_gap = (y + height) - max(item[1] + item[3] for item in items)

        # Пул может быть выше контента: место под длинное имя участника
        # добавляется высотой, и контент центрируется в своей дорожке.
        # Поэтому требование — «не меньше contentPadding и симметрично», а не
        # «ровно contentPadding».
        for name, value in (('сверху', top_gap), ('снизу', bottom_gap)):
            if value < CONTENT_PADDING - PADDING_TOLERANCE:
                problems.append('дорожка %s: отступ %s %.1f меньше %.0f' %
                                (lane_id, name, value, CONTENT_PADDING))
        if abs(top_gap - bottom_gap) > 2 * PADDING_TOLERANCE:
            problems.append('дорожка %s: отступы несимметричны (сверху %.1f, снизу %.1f)' %
                            (lane_id, top_gap, bottom_gap))

    process_of = {}
    for process in root.iter(MODEL_NS + 'process'):
        for child in process.iter():
            if child.get('id'):
                process_of[child.get('id')] = process.get('id')

    per_process = {}
    for element_id, rect in rects.items():
        tag = (elements.get(element_id) or ('', ''))[0]
        if tag in ('participant', 'lane', 'dataStoreReference', 'group'):
            continue
        process_id = process_of.get(element_id)
        if process_id is None and tag in ('textAnnotation', 'dataObjectReference'):
            process_id = process_of.get(owners.get(element_id) or '')
        if process_id is None:
            continue
        per_process.setdefault(process_id, []).append(rect)
        if element_id in labels:
            per_process[process_id].append(labels[element_id])

    # Подписи потоков тоже контент: плашка, вылезшая за пул, растягивает рамку.
    for element_id, rect in flow_labels.items():
        process_id = process_of.get(element_id)
        if process_id is not None:
            per_process.setdefault(process_id, []).append(rect)

    for process_id, pool in participant_rects(root, rects).items():
        items = per_process.get(process_id) or []
        if not items:
            continue
        x, y, width, height = pool
        gaps = (('слева', min(item[0] for item in items) - (x + POOL_HEADER_WIDTH)),
                ('справа', (x + width) - max(item[0] + item[2] for item in items)),
                ('сверху', min(item[1] for item in items) - y),
                ('снизу', (y + height) - max(item[1] + item[3] for item in items)))
        for name, value in gaps:
            if value < CONTENT_PADDING - PADDING_TOLERANCE:
                problems.append('пул %s: отступ %s %.1f меньше %.0f' %
                                (process_id, name, value, CONTENT_PADDING))

    return problems


def check_padding(paths):
    """Отступы контента должны быть равны, а подписи — внутри своей дорожки."""
    print('')
    print('8. отступы контента BPMN равны (пул и дорожки)')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = padding_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: отступы не равны (%d):' % (name, len(problems)))
            for reason in problems[:5]:
                print('        %s' % reason)
        else:
            print('  ok   %s: отступы равны, подписи внутри дорожек' % name)

    if failed:
        print('  FAIL есть схемы с неравными отступами')
        return 1
    return 0


def crossed_label_problems(xml):
    """Подписи фигур, перечёркнутые линией потока: [(описание, id потока)].

    Подпись события стоит под кружком, подпись шлюза — над ромбом, и обе шире
    фигуры. Пока ширина подписи не входила в ширину клетки, «Заявка отклонена»
    свисала в соседний столбец прямо на вертикальный отрезок ветки «да»: текст
    читался перечёркнутым. Проверка ловит именно это — любой сегмент потока не
    должен проходить по рамке подписи.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    labels = shape_labels(root)

    # Проверяем только потоки управления (`sequenceFlow`). Ассоциации и
    # message flow между пулами пока рисуются простой трассой `simpleWaypoints`
    # (диагональ через всю схему) — своей раскладки у них нет, и перечёркивание
    # ими подписей лечится отдельной фичей маршрутизации message flow, а не
    # раскладкой дорожек.
    sequence_flows = {flow.get('id') for flow in root.iter(MODEL_NS + 'sequenceFlow')}

    segments = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        edge_id = edge.get('bpmnElement') or '?'
        if edge_id not in sequence_flows:
            continue
        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        for index in range(len(points) - 1):
            segments.append((edge_id, points[index], points[index + 1]))

    problems = []
    for element_id, label in labels.items():
        if label[2] <= 0 or label[3] <= 0:
            continue
        # Внутренность рамки подписи: касание края стрелкой дефектом не считаем
        # (линия потока идёт по границе фигуры и подписи вплотную), а проход
        # внутри рамки — считаем.
        inner = (label[0] + 1.0, label[1] + 1.0, label[2] - 2.0, label[3] - 2.0)
        if inner[2] <= 0 or inner[3] <= 0:
            continue
        for edge_id, (x1, y1), (x2, y2) in segments:
            # Сегмент — тонкий прямоугольник в 1 px: у вертикального отрезка
            # нулевая ширина, и без толщины пересечение не считается.
            thin = (min(x1, x2) - 0.5, min(y1, y2) - 0.5,
                    abs(x2 - x1) + 1.0, abs(y2 - y1) + 1.0)
            if overlap_area(inner, thin) > 0.5:
                problems.append((describe(element_id, elements), edge_id))
                break
    return problems


def check_label_crossings(paths):
    """Подписи фигур не должны быть перечёркнуты потоками."""
    print('')
    print('9. подписи фигур BPMN не перечёркнуты стрелками')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = crossed_label_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: подписи перечёркнуты (%d):' % (name, len(problems)))
            for reason, edge_id in problems[:5]:
                print('        %s — поток %s' % (reason, edge_id))
        else:
            print('  ok   %s: подписи не перечёркнуты' % name)

    if failed:
        print('  FAIL есть подписи, через которые проходит стрелка')
        return 1
    return 0


def check_pools(paths):
    """У каждого процесса с фигурами должен быть нарисован пул."""
    print('')
    print('7. пул BPMN нарисован у каждого процесса')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = pool_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: пул не на месте (%d):' % (name, len(problems)))
            for reason in problems[:5]:
                print('        %s' % reason)
        else:
            print('  ok   %s: пул на месте' % name)

    if failed:
        print('  FAIL есть процессы без пула или фигуры вне пула')
        return 1
    return 0


def face_centres(rect):
    """Центры четырёх граней фигуры: [('левую', (x, y)), …]."""
    x, y, width, height = rect
    return [('левую', (x, y + height / 2.0)),
            ('правую', (x + width, y + height / 2.0)),
            ('верхнюю', (x + width / 2.0, y)),
            ('нижнюю', (x + width / 2.0, y + height))]


def anchor_problems(xml):
    """Точки входа/выхода потоков, не совпадающие с центром грани фигуры.

    Обе точки трассы — центр грани: выход из источника и вход в цель. Раскладка
    обязана расставить клетки так, чтобы прямой маршрут приходил в центр;
    «поправить» стрелку сдвигом вдоль грани нельзя — сдвинутая стрелка читается
    как вход в угол блока («да» входила в 18 px от правого угла «Оформить заказ
    поставщику», D20). Приспосабливаться должна форма трассы (коридор между
    столбцами), а не анкер.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    ends = flow_ends(root)

    problems = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        flow_id = edge.get('bpmnElement') or '?'
        if flow_id not in ends:
            continue      # association / message flow: правило про грани не про них

        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        if not points:
            problems.append('%s: у трассы нет точек' % flow_id)
            continue

        checks = (('исход', points[0], (ends[flow_id] or ('', ''))[0]),
                  ('вход', points[-1], (ends[flow_id] or ('', ''))[1]))
        for kind, point, element_id in checks:
            rect = rects.get(element_id)
            if rect is None:
                continue
            if any(abs(point[0] - cx) <= ANCHOR_TOLERANCE
                   and abs(point[1] - cy) <= ANCHOR_TOLERANCE
                   for _, (cx, cy) in face_centres(rect)):
                continue
            problems.append('%s (%s) %s: %.1f,%.1f у %s' % (
                flow_id, kind,
                describe(element_id, elements),
                point[0], point[1],
                '%.1f,%.1f,%.1fx%.1f' % rect))
    return problems


def check_flow_anchors(paths):
    """Потоки начинаются и заканчиваются в центрах граней."""
    print('')
    print('10. точки потоков BPMN — центры граней фигур')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = anchor_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: потоков не по центру грани (%d):' % (name, len(problems)))
            for reason in problems[:5]:
                print('        %s' % reason)
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: все точки на центрах граней' % name)

    if failed:
        print('  FAIL есть потоки, входящие/выходящие мимо центра грани')
        return 1
    return 0


def _interval_gaps(intervals, limit):
    """Промежутки между объединёнными интервалами шире limit."""
    merged = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        last = merged[-1] if merged else None
        if last and start <= last[1] + 0.5:
            last[1] = max(last[1], end)
        else:
            merged.append([start, end])

    gaps = []
    for i in range(len(merged) - 1):
        width = merged[i + 1][0] - merged[i][1]
        if width > limit + 0.5:
            gaps.append((merged[i][1], merged[i + 1][0], width))
    return gaps


def dead_band_problems(xml):
    """Мёртвые вертикальные полосы внутри пула: [(пул, слева, справа, ширина)].

    Мёртвая полоса — промежуток между содержимым пула (фигуры, их подписи,
    артефакты, подписи потоков) шире `2 * contentPadding`. Именно так выглядит
    фантомный столбец перед закрывающим шлюзом (D21): узлы стоят, а между ними
    пустая полоса шириной в целую колонку.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)

    # Подписи фигур и подписи потоков — такой же контент, как и фигуры.
    shape_labels = {}
    for shape in root.iter(DI_NS + 'BPMNShape'):
        element_id = shape.get('bpmnElement')
        labels = []
        for label in shape.findall(DI_NS + 'BPMNLabel'):
            bounds = label.find(DC_NS + 'Bounds')
            if bounds is not None and float(bounds.get('width', 0) or 0) > 0:
                labels.append((float(bounds.get('x', 0) or 0),
                               float(bounds.get('y', 0) or 0),
                               float(bounds.get('width', 0) or 0),
                               float(bounds.get('height', 0) or 0)))
        if element_id and labels:
            shape_labels[element_id] = labels

    edge_labels = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        for label in edge.findall(DI_NS + 'BPMNLabel'):
            bounds = label.find(DC_NS + 'Bounds')
            if bounds is not None and float(bounds.get('width', 0) or 0) > 0:
                edge_labels.append((float(bounds.get('x', 0) or 0),
                                    float(bounds.get('y', 0) or 0),
                                    float(bounds.get('width', 0) or 0),
                                    float(bounds.get('height', 0) or 0)))

    problems = []
    for pool_id, pool in rects.items():
        tag = (elements.get(pool_id) or ('', ''))[0]
        if tag != 'participant':
            continue

        px, py, pw, ph = pool
        intervals = []

        def inside(rect):
            x, y, width, height = rect
            cx, cy = x + width / 2.0, y + height / 2.0
            return px - 0.5 <= cx <= px + pw + 0.5 and py - 0.5 <= cy <= py + ph + 0.5

        for element_id, rect in rects.items():
            element_tag = (elements.get(element_id) or ('', ''))[0]
            if not element_tag:
                continue
            # boundaryEvent: фигура исключена из проверки наложений, но её ПОДПИСЬ —
            # такой же контент, как подпись задачи; без неё полоса под подписью
            # считается мёртвой (`bpmn_travel_booking`, 61.5 px справа от задачи).
            if element_tag == 'boundaryEvent':
                for label in shape_labels.get(element_id, []):
                    if inside(label):
                        intervals.append((label[0], label[0] + label[2]))
                continue
            if element_tag in LAYOUT_SKIP_TAGS:
                continue
            if inside(rect):
                intervals.append((rect[0], rect[0] + rect[2]))
            for label in shape_labels.get(element_id, []):
                if inside(label):
                    intervals.append((label[0], label[0] + label[2]))

        for label in edge_labels:
            if inside(label):
                intervals.append((label[0], label[0] + label[2]))

        gaps = _interval_gaps(intervals, DEAD_BAND_LIMIT)
        if gaps:
            name = (elements.get(pool_id) or ('', ''))[1] or pool_id
            for left, right, width in gaps:
                problems.append((name, left, right, width))

    return problems


def check_dead_bands(paths):
    """Проверка №11: внутри пула нет пустых полос шире 2*contentPadding."""
    print('')
    print('11. мёртвые полосы BPMN (шире 2*contentPadding)')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = dead_band_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: мёртвых полос %d:' % (name, len(problems)))
            for pool, left, right, width in problems[:5]:
                print('        %s: %.1f..%.1f (ширина %.1f)'
                      % (pool, left, right, width))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: пустых полос нет' % name)

    if failed:
        print('  FAIL есть пустые полосы шире 2*contentPadding')
        return 1
    return 0


def visual_column_problems(xml):
    """Фигуры одного визуального столбца без общего центра: [(описание, …)].

    «Один столбец» — центр одной фигуры лежит внутри другой
    (`|Δцентров| < половины меньшей ширины`). Ветви одного шлюза по сетке стоят
    в разных подколонках, и горизонтальное сжатие сводит их вплотную; после
    `alignVisualColumns` (D22) такие пары обязаны иметь общий центр, иначе они
    дают «лесенку» на полширины фигуры (`bpmn_features`: 45 px, `bpmn_types`:
    46.75 px).

    Вложенные пары (рамка подпроцесса и фигура внутри неё) столбцом не считаются:
    совпадение центров у них — не выравнивание, а геометрия рамки. В
    `bpmn_ide_example` задача `t6` стоит рядом с рамкой `s1`, и «столбец» из них
    требовал бы сдвинуть задачу на центр рамки — прямо на шлюз `g4`.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    owners = node_owners(root)

    groups = {}
    for element_id, rect in rects.items():
        tag = (elements.get(element_id) or ('', ''))[0]
        if not tag or tag in LAYOUT_SKIP_TAGS or tag in ARTIFACT_TAGS:
            continue
        # Столбец существует внутри своего контейнера: подпроцесса и **процесса**.
        # Без процесса пулы стопкой дают ложные пары: фигуры разных пулов могут
        # стоять на одной вертикали, но раскладка их друг о друга не выравнивает.
        container = (owners.get(element_id, ''),
                     container_of(element_id, rect, rects, elements))
        groups.setdefault(container, []).append((element_id, rect))

    problems = []
    for items in groups.values():
        for i in range(len(items)):
            first_id, first = items[i]
            if (elements.get(first_id) or ('', ''))[0] in CONTAINER_TAGS:
                continue
            for j in range(i + 1, len(items)):
                second_id, second = items[j]
                # Рамка подпроцесса — контейнер, а не сосед по столбцу: её ширина
                # накрывает чужие центры, и «столбец» с ней требовал бы сдвинуть
                # задачу соседней дорожки на центр рамки (`bpmn_ide_example`:
                # `t6` и `s1` — задача встала бы прямо на шлюз `g4`).
                if (elements.get(second_id) or ('', ''))[0] in CONTAINER_TAGS:
                    continue
                limit = min(first[2], second[2]) / 2.0
                if limit <= 0.5:
                    continue
                first_center = first[0] + first[2] / 2.0
                second_center = second[0] + second[2] / 2.0
                delta = abs(first_center - second_center)
                if 0.5 < delta < limit - 0.5:
                    problems.append((describe(first_id, elements), first_center,
                                     describe(second_id, elements), second_center,
                                     delta))
    return problems


def check_visual_columns(paths):
    """Проверка №12: «съехавшиеся» подколонки выровнены по центру (D22)."""
    print('')
    print('12. визуальные столбцы BPMN: у слипшихся фигур общий центр')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = visual_column_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: столбцов без общего центра %d:' % (name, len(problems)))
            for first, first_center, second, second_center, delta in problems[:5]:
                print('        %s (центр %.1f) ↔ %s (центр %.1f): %.1f px'
                      % (first, first_center, second, second_center, delta))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: столбцы выровнены' % name)

    if failed:
        print('  FAIL есть фигуры одного столбца с разными центрами')
        return 1
    return 0


def event_label_problems(xml):
    """Подписи событий, съехавшие с центра кружка: [(id, текст, смещение)].

    Сравниваются центры рамки подписи и фигуры: у события подпись стоит под
    кружком и должна быть с ним на одной оси. Смещение до
    `EVENT_LABEL_CENTER_TOLERANCE` — это зажим по соседу в том же ряду
    (`placeEventLabel`), он допустим; больше — уже дефект раскладки.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    labels = shape_labels(root)

    problems = []
    for element_id, label in labels.items():
        tag, text = elements.get(element_id) or ('', '')
        if tag == 'boundaryEvent':
            # Подпись граничного события — справа от кружка; слева допустим
            # только зажим на единицы пикселей.
            rect = rects.get(element_id)
            if not text or rect is None or label[2] <= 0:
                continue
            delta = (label[0] + label[2] / 2.0) - (rect[0] + rect[2] / 2.0)
            if delta < -BOUNDARY_LABEL_LEFT_TOLERANCE:
                problems.append((element_id, text, delta))
            continue
        if tag not in EVENT_TAGS or not text:
            continue
        rect = rects.get(element_id)
        if rect is None or label[2] <= 0:
            continue

        delta = (label[0] + label[2] / 2.0) - (rect[0] + rect[2] / 2.0)
        if abs(delta) > EVENT_LABEL_CENTER_TOLERANCE:
            problems.append((element_id, text, delta))
    return problems


def check_event_label_centering(paths):
    """Проверка №13: подпись события — по центру под кружком.

    Кружок события (36 px) уже своей подписи, и по стандарту текст стоит ровно
    под ним. Пока подпись вытеснялась вертикалью возвратного потока, кружки
    «уезжали» от текста на 19–22 px (`bpmn_branch_deadend`), хотя координаты
    подписи были верны: читалось как сдвинутые события. Проверка ловит возврат
    этого дефекта.
    """
    print('')
    print('13. подписи событий BPMN по центру под кружком')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = event_label_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: подписи событий не по центру (%d):' % (name, len(problems)))
            for element_id, text, delta in problems[:5]:
                print('        %s «%s»: центр подписи на %+.1f px от центра кружка'
                      % (element_id, text, delta))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: подписи событий по центру' % name)

    if failed:
        print('  FAIL есть события, у которых подпись съехала с центра')
        return 1
    return 0


GATEWAY_TAGS = ('exclusiveGateway', 'parallelGateway', 'inclusiveGateway',
                'eventBasedGateway', 'complexGateway')

# Допуск на совпадение начала трассы со стыком ромба.
GATEWAY_JOINT_TOLERANCE = 0.6


def gateway_joint_problems(xml):
    """Ветки шлюза, вышедшие не из своего стыка: [(шлюз, поток, причина)].

    У ромба четыре стыка — центры граней. Правило (оно же в
    `BpmnLayoutGenerator.calcEdges`):

    1. ПЕРВАЯ ветка (первый `outgoing` в модели) выходит из ПРАВОГО стыка —
       продолжение процесса читается как одна линия;
    2. каждая следующая ветка выходит из стыка, обращённого к её цели: цель
       ниже — нижний стык, выше — верхний, в той же строке — правый (у слияния
       в другой шлюз той же строки — нижний: вертикаль из правого стыка прошла
       бы сквозь ромб);
    3. нескольким НЕ ПЕРВЫМ веткам РАЗРЕШЕНО выходить из одного стыка: две
       ветки вниз — это общий ствол от нижнего стыка, который потом расходится.
       Запрещать общий стык нельзя, иначе вторая ветка уезжает вбок и схема
       врёт про развилку.

    Проверка ловит исходный дефект «Согласовано?»: все ветки выходили из
    правого стыка, и `нет` (ушедшая вверх) читалась как продолжение `да`.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    rects = di_rects(root)
    ends = flow_ends(root)

    starts = {}
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        if points:
            starts[edge.get('bpmnElement')] = points[0]

    problems = []
    for gateway in root.iter():
        tag = gateway.tag.split('}')[-1]
        if tag not in GATEWAY_TAGS:
            continue
        gateway_id = gateway.get('id')
        rect = rects.get(gateway_id)
        if rect is None:
            continue

        out_ids = [(ref.text or '').strip()
                   for ref in gateway.findall(MODEL_NS + 'outgoing')]
        out_ids = [flow_id for flow_id in out_ids if flow_id]
        if len(out_ids) < 2:
            continue

        x, y, width, height = rect
        joints = {
            'r': (x + width, y + height / 2.0),
            't': (x + width / 2.0, y),
            'b': (x + width / 2.0, y + height),
            'l': (x, y + height / 2.0),
        }
        center_y = y + height / 2.0

        for index, flow_id in enumerate(out_ids):
            start = starts.get(flow_id)
            if start is None:
                continue
            face = None
            for name, point in joints.items():
                if (abs(start[0] - point[0]) <= GATEWAY_JOINT_TOLERANCE
                        and abs(start[1] - point[1]) <= GATEWAY_JOINT_TOLERANCE):
                    face = name
                    break
            if face is None:
                problems.append((gateway_id, flow_id,
                                 'вышла из (%.1f, %.1f) — не из стыка ромба'
                                 % start))
                continue

            if index == 0:
                if face != 'r':
                    problems.append((gateway_id, flow_id,
                                     'первая ветка вышла из стыка «%s», а не из правого'
                                     % face))
                continue

            target = (ends.get(flow_id) or ('', ''))[1]
            target_rect = rects.get(target)
            if target_rect is None:
                continue
            target_y = target_rect[1] + target_rect[3] / 2.0
            if target_y > center_y + 1:
                allowed = ('b',)
                where = 'ниже'
            elif target_y < center_y - 1:
                allowed = ('t',)
                where = 'выше'
            else:
                allowed = ('r', 'b')
                where = 'в той же строке'
            if face not in allowed:
                problems.append((gateway_id, flow_id,
                                 'цель %s %s, а ветка вышла из стыка «%s» (ждали «%s»)'
                                 % (target, where, face, '/'.join(allowed))))
    return problems


def check_gateway_joints(paths):
    """Проверка №14: ветки шлюза выходят из своих стыков ромба."""
    print('')
    print('14. ветки шлюза BPMN выходят из стыков ромба')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = gateway_joint_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: ветки вышли не из своих стыков (%d):'
                  % (name, len(problems)))
            for gateway_id, flow_id, reason in problems[:5]:
                print('        %s: %s — %s' % (gateway_id, flow_id, reason))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: стыки веток на месте' % name)

    if failed:
        print('  FAIL есть ветки, вышедшие не из своего стыка ромба')
        return 1
    return 0


def boundary_face_problems(xml):
    """Граничные события, висящие не на той грани задачи: [(событие, причина)].

    Правило (оно же в `BpmnLayoutGenerator.attachBoundaryParams`/`calcEdges`):
    грань задачи выбирается по направлению ветки события.

    1. цель ветки в дорожке ВЫШЕ задачи → кружок на ВЕРХНЕЙ грани, стрелка
       выходит из его верхнего стыка;
    2. иначе (цель ниже или в той же дорожке) → кружок на НИЖНЕЙ грани, как
       было всегда.

    Проверка ловит исходный дефект `bpmn_travel_booking`: эскалация уходила
    вверх («Напомнить руководителю» — дорожка Агента), а кружок висел внизу, и
    стрелка шла от нижнего стыка вертикально вверх — сквозь тело задачи.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    rects = di_rects(root)
    ends = flow_ends(root)

    starts = {}
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        if points:
            starts[edge.get('bpmnElement')] = points[0]

    problems = []
    for node in root.iter():
        if node.tag.split('}')[-1] != 'boundaryEvent':
            continue
        event_id = node.get('id')
        owner_id = node.get('attachedToRef')
        rect = rects.get(event_id)
        owner_rect = rects.get(owner_id)
        if rect is None or owner_rect is None:
            continue

        out_ids = [(ref.text or '').strip()
                   for ref in node.findall(MODEL_NS + 'outgoing')]
        out_ids = [flow_id for flow_id in out_ids if flow_id in ends]
        # Ветки нет — грани не выбирают: кружок висит там, где ему место.
        if not out_ids:
            continue

        owner_y, owner_h = owner_rect[1], owner_rect[3]
        owner_center_y = owner_y + owner_h / 2.0
        targets = [rects[ends[flow_id][1]] for flow_id in out_ids
                   if ends[flow_id][1] in rects]
        if not targets:
            continue

        upward = any(t[1] + t[3] / 2.0 < owner_center_y - 1 for t in targets)
        center_y = rect[1] + rect[3] / 2.0
        expected_y = owner_y if upward else owner_y + owner_h

        if abs(center_y - expected_y) > BOUNDARY_FACE_TOLERANCE:
            problems.append(('%s' % event_id,
                             'ветка уходит %s, а кружок висит на %s грани '
                             '(центр по y = %.1f, ждали %.1f)'
                             % ('вверх' if upward else 'вниз',
                                'нижней' if upward else 'верхней',
                                center_y, expected_y)))
            continue

        # Стык выхода стрелки — на той же грани, что и у кружка.
        start = starts.get(out_ids[0])
        if start is None:
            continue
        face_y = rect[1] if upward else rect[1] + rect[3]
        face_x = rect[0] + rect[2] / 2.0
        if (abs(start[0] - face_x) > ANCHOR_TOLERANCE
                or abs(start[1] - face_y) > ANCHOR_TOLERANCE):
            problems.append(('%s' % event_id,
                             'стрелка вышла из (%.1f, %.1f), а стык кружка — '
                             '(%.1f, %.1f)' % (start[0], start[1], face_x, face_y)))
    return problems


def check_boundary_faces(paths):
    """Проверка №15: граничное событие висит на грани, обращённой к цели ветки."""
    print('')
    print('15. граничное событие BPMN — на грани задачи по направлению ветки')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = boundary_face_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: граничных событий не на своей грани (%d):'
                  % (name, len(problems)))
            for event_id, reason in problems[:5]:
                print('        %s: %s' % (event_id, reason))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: граничные события на своих гранях' % name)

    if failed:
        print('  FAIL есть граничные события не на той грани задачи')
        return 1
    return 0


def boundary_normal_problems(xml):
    """Ветка граничного события уходит не по нормали к грани кружка.

    Кружок висит на верхней или нижней грани своей задачи (это проверка №15).
    Поток из него обязан выходить ПЕРПЕНДИКУЛЯРНО этой грани: первый отрезок
    вертикален и направлен наружу — вверх из верхнего стыка, вниз из нижнего.
    Пока маршрут начинался горизонтальным отрезком вбок от верхнего стыка,
    линия шла по касательной к окружности и читалась как «поток вышел из бока
    кружка»: так выглядела `Flow_11` в `bpmn_travel_booking` («Нет ответа двое
    суток» → «Напомнить руководителю»), а заодно резала соседние задачи.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    rects = di_rects(root)

    first_segments = {}
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        if len(points) > 1:
            first_segments[edge.get('bpmnElement')] = (points[0], points[1])

    problems = []
    for node in root.iter(MODEL_NS + 'boundaryEvent'):
        event_id = node.get('id')
        rect = rects.get(event_id)
        owner_rect = rects.get(node.get('attachedToRef'))
        if rect is None or owner_rect is None:
            continue

        # Грань определяем по геометрии, как в проверке №15: расхождение
        # координат — её дефект, здесь важно только направление выхода.
        center_y = rect[1] + rect[3] / 2.0
        if abs(center_y - owner_rect[1]) <= BOUNDARY_FACE_TOLERANCE:
            upward = True
        elif (abs(center_y - (owner_rect[1] + owner_rect[3]))
              <= BOUNDARY_FACE_TOLERANCE):
            upward = False
        else:
            continue

        out_ids = [(ref.text or '').strip()
                   for ref in node.findall(MODEL_NS + 'outgoing')]
        for flow_id in out_ids:
            segment = first_segments.get(flow_id)
            if segment is None:
                continue

            start, second = segment
            dx = second[0] - start[0]
            dy = second[1] - start[1]

            # Касательная: первый отрезок ушёл вбок от стыка кружка.
            if abs(dx) > ANCHOR_TOLERANCE:
                problems.append((
                    '%s' % event_id,
                    '%s: первый отрезок ушёл вбок на %.1f px от стыка '
                    '(%.1f, %.1f) вместо выхода по нормали к %s грани'
                    % (flow_id, dx, start[0], start[1],
                       'верхней' if upward else 'нижней')))
                continue

            # Нормаль есть, но направлена ВНУТРЬ задачи или вбок по высоте.
            outward = dy < 0 if upward else dy > 0
            if not outward:
                problems.append((
                    '%s' % event_id,
                    '%s: первый отрезок идёт %s (dy = %.1f), а %s грань '
                    'требует выхода %s'
                    % (flow_id, 'вниз' if dy > 0 else 'вбок', dy,
                       'верхняя' if upward else 'нижняя',
                       'вверх' if upward else 'вниз')))
    return problems


def check_boundary_normals(paths):
    """Проверка №16: поток из граничного события выходит по нормали к грани."""
    print('')
    print('16. граничное событие BPMN — выход по нормали к грани кружка')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = boundary_normal_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: ветки граничных событий вышли не по нормали (%d):'
                  % (name, len(problems)))
            for event_id, reason in problems[:5]:
                print('        %s: %s' % (event_id, reason))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: ветки граничных событий выходят по нормали'
                  % name)

    if failed:
        print('  FAIL есть ветки граничных событий, вышедшие не по нормали')
        return 1
    return 0


def flow_figure_problems(xml):
    """Стрелка прошла сквозь фигуру: [(id потока, описание фигуры)].

    Раскладка держит свободное место подсеткой: номер ветки задаёт ряд, номер
    глубины — колонку, и вертикаль трассы идёт по оси источника ВНУТРИ своей
    колонки. Значит, чужих фигур в этой колонке быть не должно: иначе стрелка
    перечёркивает рамку. Так выглядел дефект `bpmn_travel_booking` — вертикаль
    ветки «нет» шла по задаче «напомнить руководителю», стоявшей в той же
    колонке рядом по ряду. Разводит их по колонкам генератор
    (`reserveCrossedBands` + `applyBranchSlots`), а проверка стережёт инвариант,
    а не конкретную схему.

    Не в счёт:
      * дорожки и рамки-контейнеры (`FRAME_TAGS`, `CONTAINER_TAGS`) — дорожка
        лежит поверх содержимого по смыслу, а рамку подпроцесса поток обязан
        пересечь на входе и на выходе;
      * артефакты (`ARTIFACT_TAGS`) — ассоциация к комментарию пересекает его
        рамку по стандарту, и это не поток управления, а `sequenceFlow` такого
        не делает;
      * концы самого потока — стрелка выходит из своей фигуры и входит в свою.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)

    figures = []
    for element_id, rect in rects.items():
        tag = (elements.get(element_id) or ('', ''))[0]
        if not tag or tag in LAYOUT_SKIP_TAGS or tag in ARTIFACT_TAGS:
            continue
        if tag in FRAME_TAGS or tag in CONTAINER_TAGS:
            continue
        figures.append((element_id, rect))

    ends = {}
    for flow in root.iter(MODEL_NS + 'sequenceFlow'):
        flow_id = flow.get('id')
        if flow_id:
            ends[flow_id] = (flow.get('sourceRef') or '', flow.get('targetRef') or '')

    problems = []
    for edge_id, start, finish in flow_segments(root):
        if edge_id not in ends:
            continue        # ассоциация данных или межпуловый message flow
        source, target = ends[edge_id]
        thin = (min(start[0], finish[0]) - 0.5, min(start[1], finish[1]) - 0.5,
                abs(finish[0] - start[0]) + 1.0, abs(finish[1] - start[1]) + 1.0)
        for element_id, rect in figures:
            if element_id in (source, target):
                continue
            # Рамка на пиксель уже фигуры: стрелка по самому её краю — норма.
            inner = (rect[0] + 1.0, rect[1] + 1.0, rect[2] - 2.0, rect[3] - 2.0)
            if overlap_area(inner, thin) > 0.5:
                problems.append((edge_id, describe(element_id, elements)))
    return problems


def check_flow_figures(paths):
    """Проверка №17: ни один сегмент потока не проходит сквозь фигуру."""
    print('')
    print('17. стрелки BPMN не проходят сквозь фигуры')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = flow_figure_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: стрелки перечёркивают фигуры (%d):' % (name, len(problems)))
            for flow_id, figure in problems[:5]:
                print('        %s сквозь %s' % (flow_id, figure))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: стрелки фигуры не перечёркивают' % name)

    if failed:
        print('  FAIL есть стрелки, проходящие сквозь фигуры')
        return 1
    return 0


def side_artifact_problems(xml):
    """Владелец бокового артефакта съехал с линии своего столбца: [(описание)].

    Объект данных с `.положение лево/право` стоит СБОКУ от задачи, поэтому его
    клетка сетки шире на резерв: ширина артефакта (36) + отступ (`visualIndent`,
    18) = 54 px. Пока резерв попадал в выравнивание подколонки
    (`realignByLogicalColumns` сводил левые края клеток, а `contentLeft`
    резерв включает), фигура-владелец оставалась сдвинутой на пол-резерва
    вправо, а соседи по колонке уезжали к краю клетки: «Выписать билеты» с
    «Билетом» слева встала на 54 px правее «Напомнить руководителю» и
    «Вернуть заявку» (`bpmn_travel_booking`).

    `visual_column_problems` такой разъезд не ловит: он считает столбцом пару,
    у которой центр одной фигуры лежит внутри другой, а 54 px больше половины
    ширины задачи (50) — пара в проверку не попадает.

    Столбец здесь — фигура из **другой полосы** (ряды не пересекаются), чей
    интервал x накрывает владельца: у такой пары центры обязаны совпасть.
    Партнёров нет (одиночная цепочка) — сравнивать не с чем, проверка молчит.

    Пара берётся только внутри одного контейнера: содержимое подпроцесса живёт
    в координатах своей рамки, и его «столбец» с фигурой снаружи не связан. Без
    этого условия `bpmn_travel_booking_2` (комментарий слева от задачи) давал
    пару «Согласовать командировку» ↔ «Поездка собрана» с разбегом 52 px: конец
    подпроцесса стоит на x 718 правого края своей рамки, а задача снаружи
    начинается на 738 — интервалы x перекрываются, ряды нет.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    owners = artifact_owners(root)

    def overlaps_x(first, second):
        return (second[0] < first[0] + first[2] - 0.5 and
                first[0] < second[0] + second[2] - 0.5)

    def overlaps_y(first, second):
        return (second[1] < first[1] + first[3] - 0.5 and
                first[1] < second[1] + second[3] - 0.5)

    # артефакт сбоку: по вертикали он перекрывает владельца, по горизонтали нет;
    # артефакт над/под фигурой (комментарий над задачей) центрирование не трогает.
    beside = set()
    for artifact_id, owner_id in owners.items():
        artifact, owner = rects.get(artifact_id), rects.get(owner_id)
        if not artifact or not owner:
            continue
        if not overlaps_y(artifact, owner) or overlaps_x(artifact, owner):
            continue
        beside.add(owner_id)

    nodes = [(element_id, rect) for element_id, rect in rects.items()
             if (elements.get(element_id) or ('', ''))[0]
             and (elements.get(element_id) or ('', ''))[0] not in LAYOUT_SKIP_TAGS
             and (elements.get(element_id) or ('', ''))[0] not in ARTIFACT_TAGS
             and (elements.get(element_id) or ('', ''))[0] not in CONTAINER_TAGS]

    containers = dict((element_id, container_of(element_id, rect, rects, elements))
                      for element_id, rect in nodes)

    problems = []
    for element_id, rect in nodes:
        if element_id not in beside:
            continue
        center = rect[0] + rect[2] / 2.0
        for partner_id, partner in nodes:
            if partner_id == element_id:
                continue
            if containers.get(partner_id) != containers.get(element_id):
                continue
            if overlaps_y(rect, partner) or not overlaps_x(rect, partner):
                continue
            delta = abs(partner[0] + partner[2] / 2.0 - center)
            # Разбег в пределах резерва — это один столбец: фигуры стоят друг
            # на друге по x, но владелец артефакта съехал на пол-резерва.
            if delta > SIDE_ARTIFACT_RESERVE + 0.5:
                continue
            if delta > COLUMN_CENTER_TOLERANCE:
                problems.append((describe(element_id, elements),
                                 describe(partner_id, elements), delta))
    return problems


def check_side_artifact_columns(paths):
    """Проверка №18: боковой артефакт не сдвигает владельца с линии столбца."""
    print('')
    print('18. боковой артефакт BPMN не сдвигает фигуру-владельца со столбца')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = side_artifact_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: владелец артефакта не на линии столбца (%d):'
                  % (name, len(problems)))
            for owner, partner, delta in problems[:5]:
                print('        %s ↔ %s: центры разошлись на %.1f px'
                      % (owner, partner, delta))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: владельцы артефактов на линии столбца' % name)

    if failed:
        print('  FAIL есть фигуры, сдвинутые резервом под артефакт')
        return 1
    return 0


def frame_corridor_problems(xml):
    """Вертикаль потока идёт вдоль правой грани развёрнутого подпроцесса.

    Поток из правой грани (`rt`/`rb`) выводит вертикаль на ось верхней (нижней)
    грани цели, поэтому штырёк от рамки равен «ось цели − правая грань». Колонки
    раскладка держит через `columnGap`, но рамка растягивается по контенту
    (`fitSubprocessFrame`) уже после сжатия и может «доехать» до оси следующей
    колонки: у `bpmn_travel_booking` штырёк вырождался в 4 px, и вертикаль 310 px
    шла вдоль рамки вплотную — линия читалась второй границей контейнера, а не
    потоком.

    Правится это посадкой (`clearFrameColumns` двигает колонку цели), а не
    формой трассы: анкер — всегда центр грани, и сдвигать его вдоль грани
    запрещено (`anchor_problems`). Поэтому проверка требует коридор между гранью
    рамки и вертикалью — такой же, как между колонками.

    У обычной фигуры тот же зазор допустим: 12 px от грани задачи читаются
    коридором (`bpmn_branch_deadend`, `bpmn_travel_booking` Flow_13), поэтому
    проверяются только источники-подпроцессы.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    elements = model_elements(root)
    rects = di_rects(root)
    ends = flow_ends(root)
    collapsed = collapsed_subprocesses(root, elements)

    problems = []
    for edge in root.iter(DI_NS + 'BPMNEdge'):
        flow_id = edge.get('bpmnElement') or '?'
        points = [(float(p.get('x', 0) or 0), float(p.get('y', 0) or 0))
                  for p in edge.iter(DDDI_NS + 'waypoint')]
        if len(points) < 3:
            continue                        # уголка нет — вертикали вдоль грани тоже

        source_id = (ends.get(flow_id) or (None, None))[0]
        if not source_id or source_id in collapsed:
            continue
        tag, _ = elements.get(source_id) or ('', '')
        if tag not in CONTAINER_TAGS:
            continue
        rect = rects.get(source_id)
        if rect is None:
            continue

        frame_right = rect[0] + rect[2]
        if abs(points[0][0] - frame_right) > ANCHOR_TOLERANCE:
            continue                        # выходит не из правой грани
        vertical = points[1][0]
        if abs(vertical - points[2][0]) > ANCHOR_TOLERANCE:
            continue                        # второе звено не вертикально
        corridor = vertical - frame_right
        if 0 < corridor < FRAME_CORRIDOR_MIN - FRAME_CORRIDOR_EPS:
            problems.append('%s из %s: вертикаль в %.1f px от правой грани рамки '
                            '(%.1f,%.1f)' % (flow_id, describe(source_id, elements),
                                            corridor, rect[0], rect[1]))
    return problems


def check_frame_corridors(paths):
    """Проверка №19: вертикаль потока не идёт вдоль правой грани подпроцесса."""
    print('')
    print('19. поток из подпроцесса BPMN идёт в коридоре, а не вдоль рамки')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = frame_corridor_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: трассы вдоль рамки подпроцесса (%d):'
                  % (name, len(problems)))
            for reason in problems[:5]:
                print('        %s' % reason)
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: трассы в коридоре' % name)

    if failed:
        print('  FAIL есть потоки, идущие вертикалью вдоль рамки подпроцесса')
        return 1
    return 0


def wrap_annotation_lines(text, per_line):
    """Перенос текста комментария по словам — как `wrapLines` в layoutUtils.js.

    Слово длиннее строки рвётся по символам: иначе рамка, посчитанная по одной
    «строке», вылезает за свой предел.
    """
    limit = max(1, per_line)
    lines = []
    for paragraph in re.split(r'\r?\n', text or ''):
        words = [word for word in re.split(r'\s+', paragraph) if word]
        if not words:
            lines.append('')
            continue
        line = ''
        for word in words:
            pieces = ([word[start:start + limit]
                       for start in range(0, len(word), limit)]
                      if len(word) > limit else [word])
            for piece in pieces:
                if not line:
                    line = piece
                elif len(line) + 1 + len(piece) <= limit:
                    line = line + ' ' + piece
                else:
                    lines.append(line)
                    line = piece
        if line:
            lines.append(line)
    return lines


def annotation_width_problems(xml):
    """Рамка комментария шире, чем нужно его тексту при том же числе строк.

    `annotationSize` верстает комментарий «широко» — строк поменьше, зато
    перенос внутри выбранного числа строк обязан давать минимальную ширину.
    Перенос «по пределу `textAnnotationMaxWidth`» набивал первую строку под
    завязку и оставлял во второй одно слово: у `bpmn_travel_booking` рамка
    231 px при строках «Срок согласования — два рабочих» / «дня», и весь правый
    низ плашки был пустым. Проверка ищет минимальную ширину, при которой число
    строк не растёт, и сравнивает с рамкой в DI.

    Запас до одного символа — не дефект: это округление `ceil` и граница
    переноса (строка ровно по лимиту). Рамка, зажатая минимумом (100) или
    пределом (240), пропускается: её ширина не про текст.
    """
    root = ET.fromstring(xml.encode('utf-8'))
    rects = di_rects(root)

    problems = []
    for annotation in root.iter(MODEL_NS + 'textAnnotation'):
        annotation_id = annotation.get('id') or '?'
        text = annotation.findtext(MODEL_NS + 'text') or ''
        rect = rects.get(annotation_id)
        if rect is None or not text.strip():
            continue
        width = rect[2]
        if (width <= ANNOTATION_MIN_WIDTH + 0.5 or
                width >= ANNOTATION_MAX_WIDTH - 0.5):
            continue

        per_line_max = max(1,
            int((width - 2 * ANNOTATION_PAD_X) / LABEL_CHAR_WIDTH))
        lines_at_box = len(wrap_annotation_lines(text, per_line_max))

        needed = None
        for per_line in range(1, per_line_max + 1):
            wrapped = wrap_annotation_lines(text, per_line)
            if len(wrapped) != lines_at_box:
                continue
            longest = max([len(line) for line in wrapped] + [1])
            minimal = max(ANNOTATION_MIN_WIDTH,
                          math.ceil(longest * LABEL_CHAR_WIDTH) +
                          2 * ANNOTATION_PAD_X)
            if needed is None or minimal < needed:
                needed = minimal

        if needed is None:
            continue
        if width - needed > LABEL_CHAR_WIDTH + 1.0:
            problems.append((annotation_id, text, width, needed, lines_at_box))
    return problems


def check_annotation_widths(paths):
    """Проверка №20: рамка комментария подогнана под текст, без пустого запаса."""
    print('')
    print('20. рамка комментария BPMN подогнана под текст')

    failed = 0
    for path in paths:
        name = os.path.splitext(os.path.basename(path))[0]
        with io.open(path, encoding='utf-8') as handle:
            xml = (json.load(handle) or {}).get('xml') or ''

        try:
            problems = annotation_width_problems(xml)
        except ET.ParseError as error:
            failed += 1
            print('  FAIL %s: XML не разбирается (%s)' % (name, error))
            continue

        if problems:
            failed += 1
            print('  FAIL %s: рамка комментария шире текста (%d):'
                  % (name, len(problems)))
            for annotation_id, text, width, needed, lines in problems[:5]:
                print('        %s «%s»: ширина %.0f, при %d строк(ах) хватает %.0f'
                      % (annotation_id, text, width, lines, needed))
            if len(problems) > 5:
                print('        … и ещё %d' % (len(problems) - 5))
        else:
            print('  ok   %s: рамки комментариев по тексту' % name)

    if failed:
        print('  FAIL есть комментарии с пустым запасом справа')
        return 1
    return 0


def main(argv):
    prepare_stdout()

    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return 0

    unknown = [arg for arg in argv if arg not in ('--update', '--force-update')]
    if unknown:
        print('Неизвестные аргументы: %s' % ' '.join(unknown))
        print(__doc__)
        return 2

    force = '--force-update' in argv
    update = '--update' in argv or force

    browser = find_browser()
    if not browser:
        print('FAIL не найден Chrome/Edge: укажите браузер вручную')
        return 1

    print('1. конвертеры: json, xml, proto, ui, bpmn, flexforms'
          + (', golden BPMN (пересъёмка)' if update else ', golden BPMN'))

    server, port = start_server()
    try:
        output = run_page(port, browser, update)
    finally:
        stop_server(server)

    if update:
        lines = result_lines(output) or []
        for line in lines:
            print('  ' + line)
        if '<title>CONVERTERS UPDATE</title>' not in output:
            print('  FAIL страница не сняла снимки (нет итогового title)')
            print(output[-800:])
            return 1
        code = write_snapshots(output, force)
        if code:
            return code
        return check_layout()

    lines = result_lines(output)
    if lines is None:
        print('  FAIL браузер не отдал <pre id="result">')
        print(output[-800:])
        return 1

    for line in lines:
        print('  ' + line)

    if '<title>CONVERTERS PASS</title>' not in output:
        if '<title>CONVERTERS FAIL</title>' not in output:
            print('  FAIL страница не выполнилась (нет итогового title)')
            print(output[-800:])
        else:
            print('  FAIL есть проваленные проверки')
        return 1

    if any(line.startswith('FAIL') for line in lines):
        print('  FAIL есть проваленные проверки')
        return 1

    print('')
    print('ВСЁ ЗЕЛЁНОЕ (проверок: %d)' % len(lines))

    if check_layout():
        return 1

    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
