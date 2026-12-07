#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Штамп версии и манифест статики для кнопки «Обновить приложение».

Сборки в проекте нет: имена файлов не хэшируются, поэтому браузер не может
отличить новую версию приложения от старой и держит модули в кэше до
истечения `max-age`. Кнопка в меню «Настройки» (`src/js/modules/AppUpdate.js`)
обходит это двумя файлами в `src/`:

    version.json   {"stamp": "...", "commit": "...", "built": "..."}
    manifest.json  {"files": ["css/editor.css", "js/app.js", ...]}

`version.json` читается мимо кэша и говорит, что на сервере уже другая
версия (меню подписывает это строкой статуса). `manifest.json` — полный
список файлов приложения: по нему кнопка перекачивает статику с
`cache: 'reload'`, то есть заменяет записи в HTTP-кэше браузера, включая
модули, которые страница ещё не грузила (конвертеры подгружаются по
требованию).

Запускать перед публикацией — тогда `version.json` меняется на каждой
выкладке:

    python tools/stamp_version.py

Проверка в деплое, без перезаписи файлов (`0` — всё сходится):

    python tools/stamp_version.py --check
"""

from __future__ import print_function

import argparse
import json
import os
import subprocess
import sys

from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = os.path.join(ROOT, 'src')

VERSION_PATH = os.path.join(SRC, 'version.json')
MANIFEST_PATH = os.path.join(SRC, 'manifest.json')

# Только то, что браузер реально грузит. `README.md` рядом с конвертерами и
# `.py`-утилиты в манифест не попадают: их перекачка ничего не даёт.
SERVED_EXTENSIONS = (
    '.js', '.mjs', '.css', '.html', '.json', '.svg', '.png', '.ico',
    '.woff', '.woff2', '.jpg', '.jpeg', '.webp', '.gif', '.map',
)

# Эти два файла описывают сами себя: манифест, перечисляющий манифест, меняет
# собственное содержимое от записи к записи, и сравнить версии уже нельзя.
SELF_NAMES = ('version.json', 'manifest.json')


def collect_files():
    """Список файлов приложения как пути от `src/` — отсортированный."""
    files = []
    for dirpath, dirnames, filenames in os.walk(SRC):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith('.'))
        for filename in filenames:
            if filename in SELF_NAMES:
                continue
            if os.path.splitext(filename)[1].lower() not in SERVED_EXTENSIONS:
                continue
            path = os.path.join(dirpath, filename)
            files.append(os.path.relpath(path, SRC).replace('\\', '/'))
    return sorted(files)


def git(*args):
    """Вывод git-команды или пустая строка, если git недоступен.

    Архив без `.git` и машина без git — не ошибка: штамп тогда собирается без
    коммита, кнопке этого достаточно (важна смена строки, а не её состав).
    """
    try:
        result = subprocess.run(
            ['git', '-C', ROOT] + list(args),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False)
    except OSError:
        return ''
    if result.returncode != 0:
        return ''
    return result.stdout.decode('utf-8', 'replace').strip()



def build_version(files):
    """Содержимое `version.json`: штамп, коммит, время сборки.

    Штамп начинается с UTC-времени, поэтому сортировка строк совпадает с
    порядком выкладок; коммит и признак `-dirty` — чтобы по значению было
    видно, что именно опубликовано.
    """
    built = datetime.now(timezone.utc).replace(microsecond=0)
    commit = git('rev-parse', '--short', 'HEAD') or 'nogit'
    dirty = bool(git('status', '--porcelain', '--', SRC))
    stamp = '%s-%s%s' % (built.strftime('%Y%m%dT%H%M%SZ'), commit,
                         '-dirty' if dirty else '')
    return {
        'stamp': stamp,
        'commit': commit,
        'dirty': dirty,
        'built': built.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'files': len(files),
    }


def build_manifest(files):
    return {'files': files}


def write_json(path, data):
    with open(path, 'w', encoding='utf-8', newline='\n') as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.write('\n')


def read_json(path):
    try:
        with open(path, encoding='utf-8') as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def check(files):
    """Сверка выложенных файлов с текущим состоянием `src/`.

    Возвращает код возврата: `0` — штамп актуален, `1` — нет.
    """
    problems = []
    warnings = []

    manifest = read_json(MANIFEST_PATH)
    listed = manifest.get('files') if isinstance(manifest, dict) else None
    if listed is None:
        problems.append('нет manifest.json — кнопке нечего перекачивать '
                        '(сработает резервный путь по загруженным ресурсам)')
    elif listed != files:
        missing = [name for name in files if name not in listed]
        extra = [name for name in listed if name not in files]
        detail = []
        if missing:
            detail.append('не перечислены: ' + ', '.join(missing[:5]))
        if extra:
            detail.append('лишние: ' + ', '.join(extra[:5]))
        problems.append('manifest.json расходится с src/ (' +
                        '; '.join(detail) + ')')

    version = read_json(VERSION_PATH)
    if not isinstance(version, dict) or not version.get('stamp'):
        problems.append('нет version.json — кнопка не увидит новую версию')
    else:
        if version.get('files') is not None and version['files'] != len(files):
            problems.append('version.json знает %s файлов, в src/ их %d'
                            % (version.get('files'), len(files)))
        # Коммит в штампе — от того состояния, в котором инструмент запускали,
        # то есть от предыдущего коммита: файл не может содержать хэш коммита,
        # в который сам входит. Поэтому это подсказка, а не провал.
        commit = git('rev-parse', '--short', 'HEAD')
        if commit and version.get('commit') != commit:
            warnings.append('version.json собран на коммите %s, сейчас %s — '
                            'перед публикацией штамп стоит обновить'
                            % (version.get('commit'), commit))

    for warning in warnings:
        print('warn ' + warning)

    if problems:
        for problem in problems:
            print('FAIL ' + problem)
        print('')
        print('обновите штамп: python tools/stamp_version.py')
        return 1

    print('ok   штамп %s (%d файлов)' % (version['stamp'], len(files)))
    return 0


def main(argv):
    parser = argparse.ArgumentParser(
        description='Штамп версии и манифест статики для кнопки «Обновить приложение».')
    parser.add_argument('--check', action='store_true',
                        help='сверить выложенные файлы с src/, ничего не писать')
    options = parser.parse_args(argv)

    if not os.path.isdir(SRC):
        print('FAIL нет каталога src/: ожидался %s' % SRC)
        return 1

    files = collect_files()
    if not files:
        print('FAIL в src/ не нашлось файлов приложения')
        return 1

    if options.check:
        return check(files)

    version = build_version(files)
    write_json(VERSION_PATH, version)
    write_json(MANIFEST_PATH, build_manifest(files))

    print('stamp:    %s' % version['stamp'])
    print('commit:   %s%s' % (version['commit'],
                              ' (есть незакоммиченные правки)' if version['dirty'] else ''))
    print('files:    %d' % len(files))
    print('записано: src/version.json, src/manifest.json')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
