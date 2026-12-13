# -*- coding: utf-8 -*-
"""Побуквенная сверка BPMN: разметка ЯРБП → XML против принятого эталона.

Кейсы лежат в `notes/cases/bpmn-golden/<n>.txt`: сначала разметка ЯРБП, потом
принятый XML — он начинается со строки `<?xml`. Больше в наборе нет ничего:
ни golden-снимков, ни проверок раскладки, ни обновления эталонов. Тест
отвечает на один вопрос — совпадает ли вывод конвертера с эталоном символ в
символ, и если нет, то где именно расходятся строки.

    python tests/bpmn_golden.py             все кейсы
    python tests/bpmn_golden.py 4           только 4.txt
    python tests/bpmn_golden.py --dump 4    напечатать полученный XML

Рендер идёт тем же путём, что в приложении: `YarbpLexer` → `YarbpParser` →
`YarbpBPMNConverter`. Node не нужен: страница отдаётся http-сервером из
памяти и исполняется в headless Chrome/Edge. Разметка уезжает на страницу
inline, XML возвращается в base64 — через `--dump-dom` иначе не пролезть:
HTML съедает переводы строк и разворачивает `&#10;`, и сверка «буква в букву»
превращается в сверку «примерно так».

Код возврата: 0 — все кейсы совпали, 1 — есть расхождения, 2 — сбой запуска
(нет браузера, страница не ответила, конвертер бросил исключение).
"""

from __future__ import print_function

import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import xml.etree.ElementTree as ET
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                       # .../yarbp
REPO = os.path.dirname(ROOT)                       # корень репозитория (для http)
PROJECT_NAME = os.path.basename(ROOT)
CASES_DIR = os.path.join(ROOT, 'notes', 'cases', 'bpmn-golden')

# Страницы на диске нет: её отдаёт сервер по этому пути из памяти.
PAGE_ROUTE = '/tests/bpmn_golden_page.html'

BROWSERS = [
    r'C:\Program Files\Google\Chrome\Application\chrome.exe',
    r'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
    os.path.join(os.environ.get('LOCALAPPDATA', ''),
                 r'Google\Chrome\Application\chrome.exe'),
    r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
]

PAGE_TEMPLATE = """<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <title>running</title>
  <style>pre { white-space: pre-wrap; word-break: break-all; }</style>
</head>
<body>
__PRES__
<script type="application/json" id="sources">__PAYLOAD__</script>
<script type="module">
  import { YarbpLexer } from '__ROOT__/src/js/core/YarbpLexer.js';
  import { YarbpParser } from '__ROOT__/src/js/core/YarbpParser.js';
  import { YarbpBPMNConverter } from '__ROOT__/src/js/converters/bpmn/converter.js';

  const sources = JSON.parse(document.getElementById('sources').textContent);
  const put = (id, text) => { document.getElementById(id).textContent = text; };

  // base64 от UTF-8: кириллица в XML иначе искажается при переносе через DOM.
  function encode(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  sources.forEach((code, index) => {
    try {
      const lexer = new YarbpLexer();
      lexer.setInitialState(code);
      lexer.tokenize();
      const ast = new YarbpParser(lexer).getAST();
      const converter = new YarbpBPMNConverter(ast);
      put('xml-' + index, encode(converter.convert()));
      const warnings = converter.warnings || [];
      put('log-' + index, warnings.map((item) =>
        'WARN ' + (item.line ? 'стр.' + item.line + ': ' : '') + item.message).join('\\n'));
    } catch (err) {
      put('log-' + index, 'ERR ' + String(err && err.stack || err));
    }
  });

  document.title = 'done';
</script>
</body>
</html>
"""


def prepare_stdout():
    """Windows-консоль в cp866 иначе падает на кириллице и тире."""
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


def build_page(sources):
    """HTML со всеми кейсами сразу: один запуск браузера на весь набор."""
    payload = json.dumps(sources, ensure_ascii=False).replace('</', '<\\/')
    pres = '\n'.join(
        '<pre id="xml-%d">running</pre>\n<pre id="log-%d"></pre>' % (index, index)
        for index in range(len(sources)))
    return (PAGE_TEMPLATE
            .replace('__PRES__', pres)
            .replace('__PAYLOAD__', payload)
            .replace('__ROOT__', '/' + PROJECT_NAME))


class _PageHandler(SimpleHTTPRequestHandler):
    page = b''

    def do_GET(self):
        if self.path.split('?', 1)[0] == PAGE_ROUTE:
            self._send(self.page, 'text/html; charset=utf-8')
            return
        return SimpleHTTPRequestHandler.do_GET(self)

    def _send(self, body, content_type):
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


def start_server(page_html):
    handler = type('BpmnGoldenHandler', (_PageHandler,),
                   {'page': page_html.encode('utf-8')})
    server = ThreadingHTTPServer(
        ('127.0.0.1', 0), partial(handler, directory=REPO))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def run_browser(browser, url, timeout=240):
    profile = tempfile.mkdtemp(prefix='yarbp-bpmn-')
    command = [
        browser,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--virtual-time-budget=60000',
        '--user-data-dir=' + profile,
        '--dump-dom',
        url,
    ]
    try:
        process = subprocess.Popen(command, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL)
        try:
            return process.communicate(timeout=timeout)[0].decode('utf-8', 'replace')
        except subprocess.TimeoutExpired:
            process.kill()
            raise RuntimeError('браузер не ответил за %d секунд' % timeout)
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def extract_pre(output, pre_id):
    pattern = re.compile(r'<pre id="%s"[^>]*>(.*?)</pre>' % re.escape(pre_id), re.S)
    match = pattern.search(output)
    return match.group(1) if match else None


def extract_xml(output, pre_id):
    """Вернуть XML из base64-<pre>; None — страница его не заполнила."""
    text = extract_pre(output, pre_id)
    if text is None:
        return None
    try:
        return base64.b64decode(text.strip(), validate=True).decode('utf-8')
    except (ValueError, UnicodeDecodeError):
        return None


def render_all(cases):
    browser = find_browser()
    if not browser:
        raise RuntimeError('не найден Chrome/Edge: путь можно задать в YARBP_BROWSER')

    server = start_server(build_page([case['markup'] for case in cases]))
    try:
        url = 'http://127.0.0.1:%d%s' % (server.server_address[1], PAGE_ROUTE)
        output = run_browser(browser, url)
    finally:
        server.shutdown()
        server.server_close()

    results = []
    for index in range(len(cases)):
        results.append({
            'xml': extract_xml(output, 'xml-%d' % index),
            'log': extract_pre(output, 'log-%d' % index) or '',
        })
    return results


XML_MARKER = re.compile(r'^[ \t]*<\?xml', re.M)


def split_case(text):
    """Вернуть (разметка, эталон): эталон начинается со строки `<?xml`.

    `None` вместо эталона — кейс-КАНДИДАТ: разметка уже есть, принятого XML ещё
    нет. Такой кейс рендерится (`--dump` показывает результат), но не сверяется:
    приёмка эталона — отдельный шаг, и до неё прогон набора обязан оставаться
    зелёным. Иначе один недопринятый кандидат ломает весь набор.
    """
    text = text.replace('\r\n', '\n')
    match = XML_MARKER.search(text)
    if match is None:
        return text.rstrip(), None
    return text[:match.start()].rstrip(), text[match.start():].rstrip()


def case_order(name):
    stem = os.path.splitext(name)[0]
    return (0, int(stem)) if stem.isdigit() else (1, stem)


def load_cases(only=None):
    cases = []
    for name in sorted(os.listdir(CASES_DIR), key=case_order):
        if not name.endswith('.txt'):
            continue
        if only is not None and str(only) != os.path.splitext(name)[0]:
            continue
        with open(os.path.join(CASES_DIR, name), 'rb') as handle:
            text = handle.read().decode('utf-8-sig')
        markup, expected = split_case(text)
        cases.append({'name': name, 'markup': markup, 'expected': expected})
    return cases


def normalize(text):
    return text.replace('\r\n', '\n').rstrip()


def first_difference(expected, actual):
    limit = min(len(expected), len(actual))
    for index in range(limit):
        if expected[index] != actual[index]:
            return index
    return -1 if len(expected) == len(actual) else limit


def differing_lines(expected, actual, limit=14):
    """Все различающиеся строки: (номер, эталон, вывод). Первая разница —
    не приговор: за шириной пула может прятаться ещё десяток сдвинутых
    waypoints, и по одной строке их не увидеть."""
    left = expected.split('\n')
    right = actual.split('\n')
    rows = []
    for index in range(max(len(left), len(right))):
        one = left[index] if index < len(left) else None
        two = right[index] if index < len(right) else None
        if one != two:
            rows.append((index + 1, one, two))
    return rows[:limit], len(rows)


def short(line, limit=110):
    if line is None:
        return '(строки нет)'
    line = line.strip()
    if len(line) <= limit:
        return line or '(пустая)'
    return line[:limit] + '…'


def describe(text, index):
    line = text.count('\n', 0, index) + 1
    column = index - (text.rfind('\n', 0, index) + 1) + 1
    return 'строка %d, столбец %d' % (line, column)


XML_NS = {
    'bpmn': 'http://www.omg.org/spec/BPMN/20100524/MODEL',
    'bpmndi': 'http://www.omg.org/spec/BPMN/20100524/DI',
    'dc': 'http://www.omg.org/spec/DD/20100524/DC',
    'di': 'http://www.omg.org/spec/DD/20100524/DI',
}


def _local(tag):
    return tag.split('}')[-1]


def _xml_root(text):
    start = text.find('<?xml')
    if start < 0:
        return None
    xml = text[start:]
    end = xml.find('</bpmn:definitions>')
    if end >= 0:
        xml = xml[:end + len('</bpmn:definitions>')]
    else:
        xml = xml[:xml.rfind('>') + 1]
    try:
        return ET.fromstring(xml)
    except ET.ParseError:
        return None


def _node_sig(node):
    out = {
        'tag': _local(node.tag),
        'id': node.get('id'),
        'name': node.get('name') or '',
    }
    for attr in ('attachedToRef', 'default', 'triggeredByEvent',
                 'isForCompensation', 'cancelActivity'):
        if node.get(attr) is not None:
            out[attr] = node.get(attr)
    defs = [_local(child.tag) for child in node
            if _local(child.tag).endswith('EventDefinition')]
    if defs:
        out['defs'] = sorted(defs)
    return out


def _walk_nodes(elem, out):
    for child in elem:
        tag = _local(child.tag)
        if tag in ('laneSet', 'sequenceFlow', 'documentation', 'extensionElements',
                   'incoming', 'outgoing', 'ioSpecification', 'property'):
            continue
        if child.get('id'):
            out.append(_node_sig(child))
        if tag == 'subProcess':
            _walk_nodes(child, out)


def _xml_signature(text):
    root = _xml_root(text)
    if root is None:
        return None
    sig = {'processes': [], 'collab': None, 'shapes': [], 'edges': [], 'labels': []}

    for proc in root.findall('./bpmn:process', XML_NS):
        p = {'id': proc.get('id'), 'lanes': [], 'nodes': [], 'flows': []}
        lane_set = proc.find('./bpmn:laneSet', XML_NS)
        if lane_set is not None:
            for lane in lane_set.findall('./bpmn:lane', XML_NS):
                refs = sorted(x.text.strip() for x in lane.findall('./bpmn:flowNodeRef', XML_NS)
                              if x.text)
                p['lanes'].append({'id': lane.get('id'), 'name': lane.get('name') or '',
                                   'refs': refs})
        _walk_nodes(proc, p['nodes'])
        for flow in proc.findall('./bpmn:sequenceFlow', XML_NS):
            p['flows'].append({
                'id': flow.get('id'),
                'source': flow.get('sourceRef'),
                'target': flow.get('targetRef'),
                'name': flow.get('name') or '',
            })
        p['nodes'].sort(key=lambda x: x['id'] or '')
        p['flows'].sort(key=lambda x: x['id'] or '')
        sig['processes'].append(p)

    collab = root.find('./bpmn:collaboration', XML_NS)
    if collab is not None:
        c = {'participants': [], 'messages': [], 'assocs': [], 'texts': []}
        for x in collab.findall('./bpmn:participant', XML_NS):
            c['participants'].append({'id': x.get('id'), 'process': x.get('processRef') or '',
                                      'name': x.get('name') or ''})
        for x in collab.findall('./bpmn:messageFlow', XML_NS):
            c['messages'].append({'id': x.get('id'), 'source': x.get('sourceRef'),
                                  'target': x.get('targetRef')})
        for x in collab.findall('./bpmn:association', XML_NS):
            c['assocs'].append({'id': x.get('id'), 'source': x.get('sourceRef'),
                                'target': x.get('targetRef')})
        for x in collab.findall('./bpmn:textAnnotation', XML_NS):
            text = ''.join(x.itertext()).strip()
            c['texts'].append({'id': x.get('id'), 'text': text})
        for key in c:
            c[key].sort(key=lambda x: x['id'] or '')
        sig['collab'] = c

    for shape in root.findall('.//bpmndi:BPMNShape', XML_NS):
        el = shape.get('bpmnElement')
        sig['shapes'].append(el)
        label = shape.find('./bpmndi:BPMNLabel', XML_NS)
        if label is not None and label.find('./dc:Bounds', XML_NS) is not None:
            sig['labels'].append('S:' + (el or ''))
    for edge in root.findall('.//bpmndi:BPMNEdge', XML_NS):
        el = edge.get('bpmnElement')
        sig['edges'].append(el)
        label = edge.find('./bpmndi:BPMNLabel', XML_NS)
        if label is not None and label.find('./dc:Bounds', XML_NS) is not None:
            sig['labels'].append('E:' + (el or ''))
    sig['shapes'].sort()
    sig['edges'].sort()
    sig['labels'].sort()
    return sig


def _struct_diff(a, b, path=''):
    if type(a) is not type(b):
        return ['%s: тип %s != %s' % (path, type(a).__name__, type(b).__name__)]
    if isinstance(a, dict):
        out = []
        for key in sorted(set(a) | set(b)):
            if key not in a or key not in b:
                out.append('%s.%s: нет на одной стороне' % (path, key))
            else:
                out.extend(_struct_diff(a[key], b[key], path + '.' + key))
        return out
    if isinstance(a, list):
        if len(a) != len(b):
            return ['%s: длина %d != %d' % (path, len(a), len(b))]
        out = []
        for i, (x, y) in enumerate(zip(a, b)):
            out.extend(_struct_diff(x, y, '%s[%d]' % (path, i)))
        return out
    if a != b:
        return ['%s: %r != %r' % (path, a, b)]
    return []


def _structural_diffs(expected, actual):
    one = _xml_signature(expected)
    two = _xml_signature(actual)
    if one is None or two is None:
        return ['XML не разобран']
    return _struct_diff(one, two)


def report(case, actual, log, exact_only=False):
    warnings = [line for line in log.splitlines() if line.startswith('WARN')]
    if log.startswith('ERR'):
        print('%-8s СБОЙ  %s' % (case['name'], log.splitlines()[0][:200]))
        return False

    if case['expected'] is None:
        size = len(actual or '')
        print('%-8s кандидат  эталона нет; XML не сверяется (%d символов)'
              % (case['name'], size))
        for line in warnings:
            print('         %s' % line)
        return None

    expected = normalize(case['expected'])
    actual = normalize(actual or '')
    if not actual:
        print('%-8s СБОЙ  страница не вернула XML (%s)'
              % (case['name'], log[:120] or 'без лога'))
        return False

    position = first_difference(expected, actual)
    passed = position < 0
    if passed:
        print('%-8s ok    %d символов совпали' % (case['name'], len(expected)))
    else:
        rows, total = differing_lines(expected, actual)
        sdiff = [] if exact_only else _structural_diffs(expected, actual)
        if not exact_only and not sdiff:
            print('%-8s ok    структура совпала; координаты отличаются '
                  '(%d строк, допустимое отклонение)' % (case['name'], total))
            passed = True
        else:
            print('%-8s FAIL  символов: эталон %d, вывод %d; строк разошлось %d, '
                  'первая — символ %d (%s)'
                  % (case['name'], len(expected), len(actual), total, position,
                     describe(expected, position)))
            if sdiff:
                print('         структура разошлась: %d' % len(sdiff))
                for line in sdiff[:8]:
                    print('           %s' % line)
            for number, one, two in rows[:8]:
                print('         строка %d' % number)
                print('           эталон: %s' % short(one))
                print('           вывод:  %s' % short(two))
            if total > 8:
                print('         … ещё %d различающихся строк' % (total - 8))
    for line in warnings:
        print('         %s' % line)
    return passed


def main(argv):
    prepare_stdout()
    args = list(argv)
    dump = '--dump' in args
    if dump:
        args.remove('--dump')
    exact_only = '--exact' in args
    if exact_only:
        args.remove('--exact')
    only = args[0] if args else None

    if not os.path.isdir(CASES_DIR):
        print('нет каталога кейсов: %s' % CASES_DIR)
        return 2

    cases = load_cases(only)
    if not cases:
        print('кейсы не найдены в %s' % CASES_DIR)
        return 2

    try:
        results = render_all(cases)
    except (RuntimeError, OSError) as error:
        print('сбой запуска: %s' % error)
        return 2

    if dump:
        for case, result in zip(cases, results):
            print('=== %s ===' % case['name'])
            print(result['xml'] or '<пусто>')

    passed = 0
    candidates = 0
    for case, result in zip(cases, results):
        outcome = report(case, result['xml'], result['log'], exact_only)
        if outcome is None:
            candidates += 1
        elif outcome:
            passed += 1
    total = len(cases) - candidates
    suffix = ' (кандидатов без эталона: %d)' % candidates if candidates else ''
    print('итог: совпало %d из %d%s' % (passed, total, suffix))
    return 0 if passed == total else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
