# -*- coding: utf-8 -*-
"""Тесты линтера и автоформаттера ЯРБП.

Запуск (из корня репозитория):
    python yarbp/tests/lint/run_tests.py

Проверяется:
  - правила на синтетических примерах (lint.html), включая пустые строки
    между объектами (`style/object-gap`) и отступы по вложенности AST
    (`style/indent`);
  - весь корпус notes/cases, tests/converters/cases, notes/examples:
    ни одной ошибки, формат безопасен и идемпотентен;
  - CLI (позже в этом файле).
"""

from __future__ import print_function

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))      # .../yarbp
sys.path.insert(0, os.path.dirname(HERE))

from _harness import (  # noqa: E402
    PROJECT_NAME, extract_pre, find_browser, find_port, prepare_stdout,
    run_browser_suite, run_page, start_server, stop_server,
)

EXCLUDED_CASES = {
    # Эти кейсы специально содержат синтаксические ошибки.
    '17_invalid_dot_space',
    '19_unclosed_quote',
    '22_invalid_chars',
}


def read_text(path):
    with io.open(path, 'r', encoding='utf-8-sig', newline='') as handle:
        return handle.read().replace('\r\n', '\n').replace('\r', '\n')


def split_case(raw):
    """Кейс notes/cases: разметка до строки render или таблицы."""
    lines = raw.split('\n')
    separator = next(
        (index for index, line in enumerate(lines)
         if line.strip().lower() in ('render', 'render:') or
         (line.strip().startswith('+') and line.strip().endswith('+') and
          set(line.strip()) <= set('+-') and len(line.strip()) > 3)),
        len(lines),
    )
    result = lines[:separator]
    while result and result[-1].strip() == '':
        result.pop()
    return '\n'.join(result)


def corpus_files(temp_dir):
    """Список (относительный путь, имя, текст) для корпуса."""
    files = []

    manifest_path = os.path.join(ROOT, 'tests', 'lexer', 'cases.json')
    with io.open(manifest_path, encoding='utf-8-sig') as handle:
        manifest = json.load(handle)

    for name in manifest.get('files', []):
        case_id = os.path.splitext(name)[0]
        if case_id in EXCLUDED_CASES:
            continue
        path = os.path.join(ROOT, 'notes', 'cases', name)
        if os.path.isfile(path):
            files.append((case_id + '.yarbp', split_case(read_text(path))))

    for folder, suffix in (
            (os.path.join(ROOT, 'tests', 'converters', 'cases'), '.yarbp'),
            (os.path.join(ROOT, 'notes', 'examples'), '.yarbp')):
        if not os.path.isdir(folder):
            continue
        for name in sorted(os.listdir(folder)):
            if not name.endswith(suffix):
                continue
            path = os.path.join(folder, name)
            files.append(('example_' + name, read_text(path)))

    result = []
    for index, (name, text) in enumerate(files):
        safe = 'case_%03d_%s' % (index, os.path.basename(name))
        path = os.path.join(temp_dir, safe)
        with io.open(path, 'w', encoding='utf-8', newline='\n') as handle:
            handle.write(text)
        relative = os.path.relpath(path, os.path.dirname(ROOT)).replace(os.sep, '/')
        result.append((relative, name, text))
    return result


def check_corpus():
    browser = find_browser()
    if not browser:
        print('  FAIL не найден Chrome/Edge')
        return 1

    temp_dir = tempfile.mkdtemp(prefix='.tmp-', dir=HERE)
    server = None
    failed = 0
    checked = 0

    try:
        entries = corpus_files(temp_dir)
        server, port = start_server(find_port(9042))
        files = ','.join(rel for rel, _, _ in entries)
        output = run_page(
            port, browser, PROJECT_NAME + '/tests/lint/lint.html',
            prefix='yarbp-lint-corpus',
            extra_query=['files=' + quote(files, safe=''), 'format=1'],
        )
        data_text = extract_pre(output, 'result')
        if data_text is None:
            print('  FAIL страница не отдала результат корпуса')
            return 1
        try:
            data = json.loads(data_text)
        except Exception as error:
            print('  FAIL JSON корпуса: %s' % error)
            return 1

        by_file = {item.get('file'): item for item in data}
        for relative, name, _ in entries:
            item = by_file.get(relative)
            checked += 1
            if not item:
                print('  FAIL %s — нет результата' % name)
                failed += 1
                continue

            report = item.get('report') or {}
            errors = (report.get('summary') or {}).get('error', 0)
            if errors:
                print('  FAIL %s — ошибок: %d' % (name, errors))
                for diagnostic in report.get('diagnostics', []):
                    if diagnostic.get('severity') == 'error':
                        print('       %s:%s %s: %s' % (
                            diagnostic.get('line'), diagnostic.get('column'),
                            diagnostic.get('ruleId'), diagnostic.get('message')))
                failed += 1
                continue

            fmt = item.get('format') or {}
            if not fmt.get('verified'):
                print('  FAIL %s — форматтер не подтвердил безопасность' % name)
                failed += 1
                continue
            if not fmt.get('idempotent'):
                print('  FAIL %s — форматтер неидемпотентен' % name)
                failed += 1

        print('  корпус: %d файлов, %d проверок, провалов %d'
              % (len(entries), checked, failed))
    finally:
        if server:
            stop_server(server)
        shutil.rmtree(temp_dir, ignore_errors=True)

    return 0 if failed == 0 else 1


def check_cli():
    tool = os.path.join(ROOT, 'tools', 'yarbp_lint.py')
    temp_dir = tempfile.mkdtemp(prefix='yarbp-lint-cli-')
    failed = 0
    checked = 0

    def run(args, stdin=None):
        return subprocess.run(
            [sys.executable, '-B', tool] + args,
            input=stdin, capture_output=True, text=True, encoding='utf-8',
            errors='replace', timeout=180,
        )

    def check(name, ok, detail=''):
        nonlocal failed, checked
        checked += 1
        print(('  ok   ' if ok else '  FAIL ') + name +
              ('' if ok or not detail else ' — ' + detail))
        if not ok:
            failed += 1

    try:
        rules = run(['--list-rules'])
        check('CLI: --list-rules', rules.returncode == 0 and 'core/duplicate-key' in rules.stdout,
              (rules.stdout + rules.stderr)[-300:])

        bad_path = os.path.join(temp_dir, 'bad.yarbp')
        write_path = os.path.join(temp_dir, 'messy.yarbp')
        invalid_path = os.path.join(temp_dir, 'invalid.yarbp')

        with io.open(bad_path, 'w', encoding='utf-8', newline='') as handle:
            handle.write('! as json\n:\n  .a 1   ')
        with io.open(write_path, 'w', encoding='utf-8', newline='') as handle:
            handle.write('! as json\n :\n   .a 1   \n')
        with io.open(invalid_path, 'w', encoding='utf-8', newline='') as handle:
            handle.write('! as json\n.\n')

        lint = run([bad_path, '--json'])
        try:
            payload = json.loads(lint.stdout)
        except Exception:
            payload = []
        summary = (payload[0].get('summary') if payload else {}) or {}
        check('CLI: JSON и предупреждения', lint.returncode == 1 and summary.get('warning', 0) >= 2,
              'code=%d out=%s err=%s' % (lint.returncode, lint.stdout[-200:], lint.stderr[-200:]))

        invalid = run([invalid_path, '--json'])
        try:
            invalid_payload = json.loads(invalid.stdout)
        except Exception:
            invalid_payload = []
        invalid_summary = (invalid_payload[0].get('summary') if invalid_payload else {}) or {}
        check('CLI: ошибка даёт код 2', invalid.returncode == 2 and invalid_summary.get('error', 0) > 0,
              'code=%d out=%s' % (invalid.returncode, invalid.stdout[-200:]))

        dry = run([write_path, '--fix-dry-run'])
        check('CLI: --fix-dry-run показывает diff и не меняет файл',
              dry.returncode == 1 and '--- ' in dry.stdout and 'formatted' in dry.stdout and
              read_text(write_path).startswith('! as json\n :\n'),
              'code=%d out=%s' % (dry.returncode, dry.stdout[-300:]))

        fixed = run([write_path, '--fix'])
        fixed_text = read_text(write_path)
        check('CLI: --fix записывает формат и файл становится чище',
              fixed.returncode == 0 and fixed_text == '! as json\n:\n  .a 1\n',
              'code=%d text=%r err=%s' % (fixed.returncode, fixed_text, fixed.stderr[-200:]))

        print('  CLI: %d проверок, провалов %d' % (checked, failed))
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

    return 0 if failed == 0 else 1


def main(argv):
    prepare_stdout()

    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return 0

    code = run_browser_suite(
        PROJECT_NAME + '/tests/lint/lint.html',
        'LINT PASS',
        'LINT FAIL',
        '1. линтер: правила и форматтер',
        port_start=9041,
        prefix='yarbp-lint',
    )
    print('')
    print('2. корпус примеров')
    corpus_code = check_corpus()
    print('')
    print('3. CLI')
    cli_code = check_cli()
    print('')
    editor_code = run_browser_suite(
        PROJECT_NAME + '/tests/lint/editor.html',
        'EDITOR LINT PASS',
        'EDITOR LINT FAIL',
        '4. редактор: панель проблем, кнопка «Формат» и Shift+Alt+F',
        port_start=9043,
        prefix='yarbp-lint-editor',
    )
    return 0 if (code == 0 and corpus_code == 0 and cli_code == 0 and
                 editor_code == 0) else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
