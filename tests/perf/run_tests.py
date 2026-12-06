# -*- coding: utf-8 -*-
"""Замеры производительности редактора и сравнение с базовой версией.

perf.html загружает настоящий src/index.html в iframe и снимает:
  - startup: navigation timing и ресурсы первого экрана;
  - pipeline: лексер → AST → подсветка → вставка в DOM для документа ~1000
    строк — синхронно, 10 прогонов, минимум/медиана/p95 и разбивка по этапам.

Сравнивается минимум большого документа (`paths`) с tests/perf/baseline.json
(числа, снятые тем же стендом на базовом коммите): рост больше 20 % (и не
меньше 5 мс) — провал.
Минимум, а не медиана: медиана на общей машине гуляет на ±20 %. Обновлять
baseline осознанно:

    python yarbp/tests/perf/run_tests.py --update-baseline --ref <commit>

Запуск (из корня репозитория):
    python yarbp/tests/perf/run_tests.py
"""

from __future__ import print_function

import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from html import unescape as html_unescape

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))      # .../yarbp
REPO = os.path.dirname(ROOT)                      # корень репозитория
PROJECT_NAME = os.path.basename(ROOT)
PAGE_PATH = '%s/tests/perf/perf.html' % PROJECT_NAME
PIPELINE_PATH = '%s/tests/perf/pipeline.html' % PROJECT_NAME

REGRESSION_FACTOR = 1.2
NOISE_FLOOR_MS = 5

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


def find_port(start=8977):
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


def run_page(port, browser, page_path, virtual_time=False):
    profile = tempfile.mkdtemp(prefix='yarbp-security-')
    url = 'http://127.0.0.1:%d/%s?t=%d' % (port, page_path, int(time.time() * 1000))

    command = [
        browser,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
    ]
    # Виртуальное время нужно страницам с await (startup ждёт iframe), но оно
    # замораживает performance.now() на время синхронной работы — поэтому замер
    # пайплайна идёт без него, отдельной страницей.
    if virtual_time:
        command.append('--virtual-time-budget=60000')
    command.extend([
        '--user-data-dir=' + profile,
        '--dump-dom',
        url,
    ])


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


def result_json(output):
    """Разобранный JSON замеров из `<pre id="result">` (None, если не JSON)."""
    match = re.search(r'<pre id="result"[^>]*>(.*?)</pre>', output, re.S)
    if match is None:
        return None
    text = html_unescape(match.group(1))
    try:
        return json.loads(text)
    except ValueError:
        return None


def parse_args(argv):
    args = {'update_baseline': False, 'ref': None}
    index = 0
    while index < len(argv):
        item = argv[index]
        if item == '--update-baseline':
            args['update_baseline'] = True
        elif item == '--ref' and index + 1 < len(argv):
            index += 1
            args['ref'] = argv[index]
        index += 1
    return args


def compare_baseline(measured_ms, path):
    """Сравнить минимум большого документа с базовым: рост >20 % — регрессия."""
    if not os.path.isfile(path):
        return {'verdict': 'missing', 'detail': 'нет tests/perf/baseline.json'}

    try:
        with io.open(path, encoding='utf-8-sig') as handle:
            baseline = json.load(handle)
    except (IOError, ValueError) as error:
        return {'verdict': 'broken', 'detail': 'baseline.json не читается: %s' % error}

    expected = (baseline.get('documents') or {}).get('paths') or {}
    expected_ms = expected.get('totalMinMs') or expected.get('totalMedianMs')
    if not expected_ms:
        return {'verdict': 'no-document',
                'detail': 'в baseline.json нет замера документа paths'}

    limit = max(expected_ms * REGRESSION_FACTOR, expected_ms + NOISE_FLOOR_MS)
    detail = 'минимум %s мс против %s мс (ref %s, порог %s мс)' % (
        measured_ms, expected_ms, baseline.get('ref') or '?', round(limit, 1))
    return {
        'verdict': 'regression' if measured_ms > limit else 'ok',
        'detail': detail,
    }


def write_baseline(data, ref, path):
    documents = {}
    for name, metrics in (data.get('input') or {}).items():
        documents[name] = {
            'lines': metrics.get('lines'),
            'rounds': metrics.get('rounds'),
            'totalMinMs': metrics.get('totalMinMs'),
            'totalMedianMs': metrics.get('totalMedianMs'),
            'totalP95Ms': metrics.get('totalP95Ms'),
        }

    payload = {
        'generatedAt': time.strftime('%Y-%m-%d'),
        'ref': ref or 'HEAD',
        'comment': ('Числа сняты tests/perf/pipeline.html на указанном коммите. '
                    'Сравнивается минимум из 10 прогонов; обновлять baseline '
                    'только осознанно: рост больше 20 % считается регрессией.'),
        'documents': documents,
    }
    with io.open(path, 'w', encoding='utf-8', newline='\n') as handle:
        handle.write(json.dumps(payload, ensure_ascii=False, indent=2) + '\n')
    return payload


def main(argv):
    prepare_stdout()
    options = parse_args(argv)

    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return 0

    browser = find_browser()
    if not browser:
        print('FAIL не найден Chrome/Edge: укажите браузер вручную')
        return 1

    print('1. замеры пайплайна и startup')

    server, port = start_server()
    try:
        pipeline_output = run_page(
            port, browser, PIPELINE_PATH, virtual_time=False)
        startup_output = run_page(
            port, browser, PAGE_PATH, virtual_time=True)
    finally:
        stop_server(server)

    pipeline = result_json(pipeline_output)
    if pipeline is None:
        print('  FAIL pipeline.html не отдал JSON')
        lines = result_lines(pipeline_output)
        for line in (lines or [])[:20]:
            print('    ' + line)
        return 1

    startup_data = result_json(startup_output) or {}
    startup = startup_data.get('startup') or {}
    print('  startup: load %s мс, ресурсов %s, первый экран %s КБ, фон %s КБ' % (
        startup.get('loadMs'), startup.get('resources'),
        round((startup.get('decodedBytes') or 0) / 1024.0, 1),
        round((startup.get('backgroundDecodedBytes') or 0) / 1024.0, 1)))
    top = startup.get('top') or []
    if top:
        print('    самое тяжёлое на первом экране: %s' % ', '.join(
            '%s %s КБ' % (item.get('name'), round((item.get('bytes') or 0) / 1024.0, 1))
            for item in top[:5]))

    for name, metrics in pipeline.items():
        print('  %s: %s строк, минимум %s мс, медиана %s мс, p95 %s мс '
              '(лексер %s, AST %s, подсветка %s)' % (
                  name, metrics.get('lines'), metrics.get('totalMinMs'),
                  metrics.get('totalMedianMs'), metrics.get('totalP95Ms'),
                  metrics.get('lexMedianMs'), metrics.get('astMedianMs'),
                  metrics.get('highlightMedianMs')))
        stages = [metrics.get('lexMinMs'), metrics.get('astMinMs'),
                  metrics.get('highlightMinMs')]
        if all(stage is not None for stage in stages):
            total_min = metrics.get('totalMinMs') or 0
            print('    по этапам (минимум): лексер %s, AST %s, подсветка %s; '
                  'подсветка — %s %% итога' % (
                      stages[0], stages[1], stages[2],
                      round(100.0 * stages[2] / total_min, 1) if total_min else 0))

    baseline_path = os.path.join(HERE, 'baseline.json')
    if options['update_baseline']:
        payload = write_baseline({'input': pipeline}, options['ref'], baseline_path)
        print('  baseline обновлён: %s (ref %s, минимум paths %s мс)' % (
            os.path.relpath(baseline_path, REPO), payload['ref'],
            (payload['documents'].get('paths') or {}).get('totalMinMs')))
        return 0

    measured = (pipeline.get('paths') or {}).get('totalMinMs')
    if measured is None:
        print('  FAIL стенд не снял документ paths')
        return 1

    if '<title>PERF PASS</title>' not in startup_output:
        if '<title>PERF FAIL</title>' not in startup_output:
            print('  FAIL startup-страница не выполнилась (нет итогового title)')
            print(startup_output[-800:])
            return 1
        print('  FAIL startup не снят')
        return 1

    verdict = compare_baseline(measured, baseline_path)
    print('  baseline: %s — %s' % (verdict['verdict'], verdict['detail']))
    if verdict['verdict'] == 'regression':
        print('  FAIL регрессия производительности: %s' % verdict['detail'])
        return 1
    if verdict['verdict'] != 'ok':
        print('  WARN baseline не применён: %s' % verdict['detail'])

    print('')
    print('ВСЁ ЗЕЛЁНОЕ (замеров: %d)' % (len(pipeline) + 1))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
