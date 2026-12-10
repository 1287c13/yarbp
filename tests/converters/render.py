# -*- coding: utf-8 -*-
"""Живой рендер BPMN-кейса: разметка → конвертер → bpmn-js (importXML).

Golden-снимки и проверки раскладки в run_tests.py работают с XML и DI, но
bpmn-js при этом не спрашивают: документ, который валиден для XML-парсера, для
bpmn-js может оказаться невалидным (пустая схема, битая ссылка на элемент,
дубль id). Эта запускалка открывает render.html в headless Chrome/Edge и
печатает то, что видит браузер: предупреждения конвертера, результат
importXML, состав модели и границы холста.

    python yarbp/tests/converters/render.py bpmn_returns
    python yarbp/tests/converters/render.py bpmn_returns --png render.png
    python yarbp/tests/converters/render.py --src tests/converters/cases/bpmn_returns.yarbp
    python yarbp/tests/converters/render.py bpmn_returns --page _dbg.html

`--page _dbg.html` — не рендер, а внутренности раскладки (столбцы, координаты,
пересечения линий): та же страница отлажена отдельно и печатает свой дамп.

Код возврата: 0 — RENDER OK, 1 — RENDER FAIL/WARN, 2 — сбой запуска.
Рендер без предупреждений — единственный итог, на который можно опираться:
«красиво/некрасиво» глазами проверяет человек, а страница отвечает на вопрос
«bpmn-js это вообще нарисовал».
"""

from __future__ import print_function

import io
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from html import unescape as html_unescape

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import run_tests as rt  # noqa: E402  (переиспользуем поиск браузера и сервер)


def run_browser(browser, url, screenshot=None):
    """Открыть url в headless-браузере; вернуть DOM (или None при скриншоте)."""
    profile = tempfile.mkdtemp(prefix='yarbp-render-')
    command = [
        browser,
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--virtual-time-budget=30000',
        '--user-data-dir=' + profile,
    ]
    if screenshot:
        command += ['--window-size=1480,1100',
                    '--screenshot=' + screenshot]
    else:
        command += ['--dump-dom']
    command.append(url)

    try:
        process = subprocess.Popen(command, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL)
        try:
            output = process.communicate(timeout=240)[0]
        except subprocess.TimeoutExpired:
            process.kill()
            raise RuntimeError('браузер не ответил за 240 секунд')
    finally:
        shutil.rmtree(profile, ignore_errors=True)

    if screenshot:
        return None
    return output.decode('utf-8', 'replace')


def page_url(port, page, case_name, src, keep=False):
    params = ['t=%d' % (int(time.time() * 1000))]
    if case_name:
        params.append('case=' + case_name)
    if src:
        params.append('src=' + src)
    if keep:
        params.append('keep=1')
    return 'http://127.0.0.1:%d/%s/tests/converters/%s?%s' % (
        port, os.path.basename(rt.ROOT), page, '&'.join(params))


def page_relative(path):
    """Путь разметки в вид, который поймёт `fetch` со страницы теста.

    Принимается и «от корня репозитория» (`yarbp/tests/converters/cases/x.yarbp`),
    и от корня рабочей копии (`tests/converters/cases/x.yarbp`), и абсолютный
    путь, и уже относительный к `tests/converters` (`cases/x.yarbp`).

    Путь отдаётся странице `render.html`, а она лежит в `tests/converters/`:
    лишний префикс превращается в `/tests/converters/tests/converters/...`, сервер
    отдаёт 404, и страница рисует пустую схему — «RENDER FAIL» не по адресу.
    """
    path = path.replace('\\', '/')
    if os.path.isabs(path):
        return os.path.relpath(path, HERE).replace('\\', '/')
    for prefix in ('%s/tests/converters/' % os.path.basename(rt.ROOT),
                   'tests/converters/',
                   './'):
        if path.startswith(prefix):
            return path[len(prefix):]
    return path


def main(argv):
    rt.prepare_stdout()

    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return 0

    page = 'render.html'
    screenshot = None
    src = None
    case_name = None

    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == '--png' and index + 1 < len(argv):
            screenshot = os.path.abspath(argv[index + 1])
            index += 2
            continue
        if arg == '--page' and index + 1 < len(argv):
            page = argv[index + 1]
            index += 2
            continue
        if arg == '--src' and index + 1 < len(argv):
            src = page_relative(argv[index + 1])
            index += 2
            continue
        if arg.startswith('-'):
            print('Неизвестный аргумент: %s' % arg)
            print(__doc__)
            return 2
        case_name = arg
        index += 1

    if not case_name and not src:
        case_name = 'bpmn_returns'

    browser = rt.find_browser()
    if not browser:
        print('FAIL не найден Chrome/Edge: укажите браузер в YARBP_BROWSER')
        return 2

    server, port = rt.start_server()
    try:
        url = page_url(port, page, case_name, src)
        print('открываю %s' % url)
        output = run_browser(browser, url)
        if screenshot:
            run_browser(browser, page_url(port, page, case_name, src, keep=True), screenshot)
    finally:
        rt.stop_server(server)

    text = rt.extract_pre(output, 'result')
    if text is None:
        print('FAIL страница не отдала <pre id="result">')
        print(output[-800:])
        return 2

    for line in text.splitlines():
        print('  ' + line)

    if screenshot:
        print('')
        print('скриншот: %s' % screenshot)

    title = re.search(r'<title>(.*?)</title>', output, re.S)
    title = html_unescape(title.group(1)).strip() if title else ''

    if page == 'render.html':
        print('')
        if title == 'RENDER OK':
            print('РЕНДЕР ЧИСТЫЙ')
            return 0
        print('РЕНДЕР С ЗАМЕЧАНИЯМИ: %s' % (title or 'нет итогового title'))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
