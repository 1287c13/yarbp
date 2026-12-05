#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Локальный сервер редактора ЯРБП — точка входа десктопного запуска.

Приложение статическое: сборки нет, зависимостей нет. Но открыть
`index.html` двойным щелчком нельзя — редактор целиком на ES-модулях, а с
`file://` браузер их не загружает. Скрипт поднимает `http.server` на
127.0.0.1, раздаёт каталог, в котором лежит сам (то есть `src/`), и сразу
открывает редактор в браузере.

Запуск:
    python src/serve.py
    python src/serve.py --port 8080
    python src/serve.py --no-open
    python src/serve.py --host 0.0.0.0 --verbose

Останов — Ctrl+C.

Почему не `python -m http.server --directory src`: тот берёт MIME-типы из
реестра Windows и на части машин отдаёт `.js` как `text/plain` — Chrome
такой модуль не исполняет, и редактор остаётся пустым. Здесь типы заданы
явно, отключён кэш (правка файла видна после F5) и нет листинга каталогов.
"""

from __future__ import print_function

import argparse
import os
import posixpath
import sys
import threading
import webbrowser

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit


DEFAULT_HOST = '127.0.0.1'
DEFAULT_PORT = 8000
PORT_ATTEMPTS = 20
INDEX_FILE = 'index.html'

# Каталог приложения — тот, где лежит этот файл. Не зависит от cwd: скрипт
# можно запускать из любого места и любым питоном в PATH.
DOCROOT = os.path.dirname(os.path.abspath(__file__))

# MIME-типы заданы явно, а не через mimetypes: на Windows он читает реестр,
# где `.js` нередко объявлен как `text/plain`, и модули не грузятся.
CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js':   'text/javascript; charset=utf-8',
    '.mjs':  'text/javascript; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map':  'application/json; charset=utf-8',
    '.svg':  'image/svg+xml',
    '.png':  'image/png',
    '.jpg':  'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif':  'image/gif',
    '.webp': 'image/webp',
    '.ico':  'image/x-icon',
    '.woff':  'font/woff',
    '.woff2': 'font/woff2',
    '.ttf':   'font/ttf',
    '.otf':   'font/otf',
    '.wasm': 'application/wasm',
    '.xml':  'application/xml; charset=utf-8',
    '.bpmn': 'application/xml; charset=utf-8',
    '.txt':  'text/plain; charset=utf-8',
    '.md':   'text/markdown; charset=utf-8',
}
DEFAULT_CONTENT_TYPE = 'application/octet-stream'


def prepare_stdout():
    """Консоль: UTF-8 вместо cp1251 и заглушка, если консоли нет вовсе.

    Второй случай не экзотика: при двойном клике по `.py` Windows может
    запустить `pythonw.exe`, где `sys.stdout is None`. Любой `print` тогда
    падает с AttributeError, окно мигает и закрывается — редактор «не
    запускается». Поэтому потоки подменяются заглушкой, а не проверяются в
    каждом выводе.
    """
    for name in ('stdout', 'stderr'):
        stream = getattr(sys, name)
        if stream is None:
            setattr(sys, name, _NullStream())
            continue
        if hasattr(stream, 'reconfigure'):
            try:
                stream.reconfigure(encoding='utf-8', errors='replace')
            except (ValueError, OSError):
                pass


class _NullStream(object):
    """Приёмник вывода, когда консоли нет (pythonw, запуск из проводника)."""

    def write(self, text):
        return 0

    def flush(self):
        return None

    def isatty(self):
        return False


class EditorHandler(BaseHTTPRequestHandler):
    """Отдаёт файлы из DOCROOT. Без листинга каталогов и без кэша."""

    server_version = 'yarbp-serve'
    protocol_version = 'HTTP/1.1'

    def do_GET(self):
        self.respond(send_body=True)

    def do_HEAD(self):
        self.respond(send_body=False)

    def respond(self, send_body):
        split = urlsplit(self.path)
        target = unquote(split.path or '/', errors='replace')
        if '\x00' in target:
            self.send_text(404, 'Некорректный путь', send_body)
            return

        if target in ('', '/'):
            target = '/' + INDEX_FILE

        path = self.resolve(target)
        if path is None:
            self.send_text(404, 'Файл не найден: %s' % target, send_body)
            return

        # Каталог без завершающего слэша: браузер должен получить 301, иначе
        # относительные ссылки внутри страницы посчитаются от другого уровня.
        if os.path.isdir(path):
            if not target.endswith('/'):
                self.send_response(301)
                self.send_header('Location', target + '/')
                self.send_header('Content-Length', '0')
                self.end_headers()
                self.log_line(301, target)
                return
            path = os.path.join(path, INDEX_FILE)
            if not os.path.isfile(path):
                self.send_text(404, 'В каталоге нет %s' % INDEX_FILE, send_body)
                return

        self.send_file(path, send_body)

    def resolve(self, target):
        """Путь в DOCROOT или None, если запрос выходит за его пределы."""
        normal = posixpath.normpath('/' + target)
        relative = normal.lstrip('/')
        candidate = os.path.join(DOCROOT, *relative.split('/')) if relative else DOCROOT

        real_candidate = os.path.realpath(candidate)
        real_root = os.path.realpath(DOCROOT)
        try:
            if os.path.commonpath([real_candidate, real_root]) != real_root:
                return None
        except ValueError:
            return None
        return real_candidate

    def send_file(self, path, send_body):
        try:
            with open(path, 'rb') as handle:
                body = handle.read()
        except OSError:
            self.send_text(404, 'Файл не читается')
            return

        extension = os.path.splitext(path)[1].lower()
        content_type = CONTENT_TYPES.get(extension, DEFAULT_CONTENT_TYPE)

        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        # Правка файла должна быть видна по F5: кэш разработке только мешает.
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        self.end_headers()
        if send_body:
            self.write_body(body)
        self.log_line(200, self.path)

    def send_text(self, status, message, send_body=True):
        body = ('<!DOCTYPE html><html lang="ru"><meta charset="utf-8">'
                '<title>%d</title><body style="font:16px/1.5 system-ui,sans-serif;'
                'padding:2em"><h1>%d</h1><p>%s</p>'
                '<p><a href="/">Открыть редактор</a></p></body></html>'
                % (status, status, message)).encode('utf-8')

        self.send_response(status)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if send_body:
            self.write_body(body)
        self.log_line(status, self.path)

    def write_body(self, body):
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # Браузер отменил запрос (перезагрузка, переход) — это норма.
            pass

    def log_line(self, status, path):
        # Ошибки видны всегда: 404 модуля — это пустой редактор и вопрос
        # «почему не работает». Успешные запросы — только с --verbose.
        if status >= 400 or getattr(self.server, 'verbose', False):
            sys.stdout.write('  %d  %s\n' % (status, path))
            sys.stdout.flush()

    def log_message(self, fmt, *args):
        """Глушим стандартный лог: у нас свой, компактный."""


def build_server(host, port, verbose):
    """Поднять сервер; если порт занят — взять следующий свободный."""
    last_error = None
    for candidate in range(port, port + PORT_ATTEMPTS):
        try:
            server = ThreadingHTTPServer((host, candidate), EditorHandler)
        except OSError as error:
            last_error = error
            continue
        server.daemon_threads = True
        server.verbose = verbose
        return server, candidate
    raise SystemExit('не удалось занять порт %d..%d: %s'
                     % (port, port + PORT_ATTEMPTS - 1, last_error))


def open_browser(url):
    """Открыть редактор: YARBP_BROWSER (как в тестах) либо браузер по умолчанию."""
    browser = os.environ.get('YARBP_BROWSER')
    if browser and os.path.isfile(browser):
        try:
            import subprocess
            subprocess.Popen([browser, url])
            return
        except OSError:
            pass

    # На Windows os.startfile — самый предсказуемый путь: он отдаёт URL
    # оболочке, и та открывает браузер по умолчанию. `webbrowser` иногда
    # молча возвращает False (нет ассоциации), и окно редактора не появляется.
    if os.name == 'nt':
        try:
            os.startfile(url)
            return
        except (OSError, AttributeError):
            pass

    try:
        if not webbrowser.open(url):
            print('  браузер не открылся сам — откройте адрес вручную')
    except Exception:
        print('  браузер не открылся сам — откройте адрес вручную')


def main(argv):
    prepare_stdout()

    parser = argparse.ArgumentParser(
        description='Локальный сервер редактора ЯРБП: раздаёт src/ и открывает браузер.')
    parser.add_argument('--port', type=int, default=DEFAULT_PORT,
                        help='порт (по умолчанию %d; занятый — берётся следующий)'
                             % DEFAULT_PORT)
    parser.add_argument('--host', default=DEFAULT_HOST,
                        help='адрес прослушивания (по умолчанию %s)' % DEFAULT_HOST)
    parser.add_argument('--no-open', action='store_true',
                        help='не открывать браузер автоматически')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='печатать все запросы, а не только ошибки')
    options = parser.parse_args(argv)

    if not os.path.isfile(os.path.join(DOCROOT, INDEX_FILE)):
        print('FAIL рядом со скриптом нет %s: ожидался каталог src/' % INDEX_FILE)
        return 1

    server, port = build_server(options.host, options.port, options.verbose)
    if port != options.port:
        print('  порт %d занят, взял %d' % (options.port, port))

    shown_host = '127.0.0.1' if options.host in ('0.0.0.0', '') else options.host
    url = 'http://%s:%d/' % (shown_host, port)

    print('')
    print('ЯРБП:      %s' % url)
    print('Раздаётся: %s' % DOCROOT)
    print('Останов:   Ctrl+C')
    print('')

    if not options.no_open:
        # Сокет уже слушает (ThreadingHTTPServer биндится в конструкторе),
        # поэтому открывать можно сразу — гонки «страница раньше сервера» нет.
        threading.Thread(target=open_browser, args=(url,), daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('')
        print('остановлен')
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    prepare_stdout()
    try:
        code = main(sys.argv[1:])
    except SystemExit:
        raise
    except Exception:
        # Двойной клик: без трассировки причина «окно мигнуло и закрылось»
        # остаётся невидимой. Печатаем стек и держим окно, если попросили.
        import traceback
        traceback.print_exc()
        code = 1
        if os.environ.get('YARBP_SERVE_PAUSE') == '1':
            try:
                input('Enter — закрыть окно')
            except Exception:
                pass
    sys.exit(code)
