# -*- coding: utf-8 -*-
"""Линтер и автоформаттер ЯРБП.

Ядро — те же ES-модули, что в редакторе (`src/js/lint`). Чтобы не тащить
Node в проект, CLI запускает их в headless Chrome через уже существующий
`tests/_harness.py` и локальный http.server.

Примеры:
    python tools/yarbp_lint.py file.yarbp
    python tools/yarbp_lint.py notes/cases/*.txt --json
    python tools/yarbp_lint.py file.yarbp --fix-dry-run
    python tools/yarbp_lint.py file.yarbp --fix
    python tools/yarbp_lint.py --stdin < file.yarbp
    python tools/yarbp_lint.py --list-rules
"""

from __future__ import print_function

import argparse
import difflib
import glob
import io
import json
import os
import shutil
import sys
import tempfile
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                       # .../yarbp
REPO = os.path.dirname(ROOT)                       # корень репозитория
TESTS = os.path.join(ROOT, 'tests')
sys.path.insert(0, TESTS)

from _harness import (  # noqa: E402
    PROJECT_NAME, extract_pre, extract_title, find_browser, find_port, prepare_stdout,
    run_page, start_server, stop_server,
)

PAGE = PROJECT_NAME + '/tests/lint/lint.html'


def read_text(path):
    with io.open(path, 'r', encoding='utf-8-sig', newline='') as handle:
        return handle.read().replace('\r\n', '\n').replace('\r', '\n')


def write_text(path, text):
    with io.open(path, 'w', encoding='utf-8', newline='') as handle:
        handle.write(text)


def inside_repo(path):
    try:
        return os.path.commonpath([os.path.abspath(path), REPO]) == REPO
    except ValueError:
        return False


def expand_paths(paths):
    result = []
    for pattern in paths:
        matches = glob.glob(pattern) if any(char in pattern for char in '*?[') else [pattern]
        for match in matches:
            if os.path.isfile(match):
                result.append(match)
    return result


def prepare_inputs(paths, temp_dir):
    """[(relative_path, original_path, text)]."""
    entries = []
    used = set()

    for path in paths:
        absolute = os.path.abspath(path)
        text = read_text(absolute)
        if inside_repo(absolute):
            relative = os.path.relpath(absolute, REPO).replace(os.sep, '/')
        else:
            name = 'external-%d-%s' % (len(entries) + 1, os.path.basename(absolute))
            relative = os.path.relpath(os.path.join(temp_dir, name), REPO).replace(os.sep, '/')
            write_text(os.path.join(temp_dir, name), text)

        base = relative
        counter = 1
        while relative in used:
            counter += 1
            root, ext = os.path.splitext(base)
            relative = '%s-%d%s' % (root, counter, ext)
            if not inside_repo(absolute):
                write_text(os.path.join(REPO, relative.replace('/', os.sep)), text)
        used.add(relative)
        entries.append((relative, absolute, text))

    return entries


def prepare_stdin(temp_dir):
    text = sys.stdin.read()
    name = 'stdin.yarbp'
    relative = os.path.relpath(os.path.join(temp_dir, name), REPO).replace(os.sep, '/')
    write_text(os.path.join(temp_dir, name), text)
    return [(relative, None, text)]


def run_bridge(relative_files, with_format=False, rules=False, known_flavors=None):
    browser = find_browser()
    if not browser:
        raise RuntimeError('не найден Chrome/Edge: укажите YARBP_BROWSER')

    server = None
    try:
        server, port = start_server(find_port(9050))
        query = []
        if rules:
            query = ['rules=1']
        else:
            query = ['files=' + quote(','.join(relative_files), safe='')]
            if with_format:
                query.append('format=1')
            if known_flavors:
                query.append('knownFlavors=' + quote(','.join(known_flavors), safe=''))
        output = run_page(
            port, browser, PAGE, prefix='yarbp-lint-cli',
            virtual_time_budget=60000, extra_query=query, timeout=180,
        )
    finally:
        if server:
            stop_server(server)

    if '<title>LINT RULES</title>' in output:
        title = 'rules'
    elif '<title>LINT DATA</title>' in output:
        title = 'data'
    else:
        page_title = extract_title(output)
        page_text = extract_pre(output, 'result') or ''
        raise RuntimeError(
            'страница линтера не выполнилась (title=%r): %s'
            % (page_title, page_text[:500] or output[-500:]))

    text = extract_pre(output, 'result')
    if text is None:
        raise RuntimeError('страница линтера не отдала результат')
    return title, json.loads(text)


def list_rules():
    _, data = run_bridge([], rules=True)
    for rule_id in sorted(data):
        meta = data[rule_id]
        fixable = 'fixable' if meta.get('fixable') else ''
        print('%-28s %-8s %s %s' % (
            rule_id, meta.get('severity', ''), fixable, meta.get('title', '')))
    return 0


def collect_exit_code(reports):
    errors = sum((report.get('summary') or {}).get('error', 0) for report in reports)
    warnings = sum((report.get('summary') or {}).get('warning', 0) for report in reports)
    if errors:
        return 2
    if warnings:
        return 1
    return 0


def print_report(name, report, quiet=False):
    diagnostics = report.get('diagnostics') or []
    if not diagnostics:
        if not quiet:
            print('ok   %s' % name)
        return
    for item in diagnostics:
        line = item.get('line')
        column = item.get('column')
        position = ('%s:%s' % (line, column)) if line is not None else '-'
        print('%s:%s: %s %s — %s' % (
            name, position, item.get('severity', 'warning'),
            item.get('ruleId', 'rule'), item.get('message', '')))


def print_diff(name, before, after):
    diff = difflib.unified_diff(
        before.splitlines(keepends=True), after.splitlines(keepends=True),
        fromfile=name, tofile=name + ' (formatted)')
    sys.stdout.writelines(diff)


def main(argv=None):
    prepare_stdout()
    parser = argparse.ArgumentParser(
        prog='yarbp-lint',
        description='Линтер и автоформаттер ЯРБП (без Node).')
    parser.add_argument('files', nargs='*', help='файлы или glob-шаблоны')
    parser.add_argument('--json', action='store_true', help='отчёт в JSON')
    parser.add_argument('--fix', action='store_true', help='записать исправления')
    parser.add_argument('--fix-dry-run', action='store_true',
                        help='показать diff, не меняя файлы')
    parser.add_argument('--stdin', action='store_true', help='читать один документ из stdin')
    parser.add_argument('--list-rules', action='store_true', help='список правил и выйти')
    parser.add_argument('--known-flavors', default='',
                        help='известные флейворы через запятую для core/unknown-flavor')

    args = parser.parse_args(argv)

    if args.list_rules:
        try:
            return list_rules()
        except Exception as error:
            print('FAIL: %s' % error)
            return 2

    if not args.files and not args.stdin:
        parser.print_help()
        return 2

    if args.fix and args.fix_dry_run:
        print('FAIL: --fix и --fix-dry-run взаимоисключающие')
        return 2

    paths = expand_paths(args.files)
    if not paths and not args.stdin:
        print('FAIL: файлы не найдены')
        return 2

    temp_dir = tempfile.mkdtemp(prefix='.tmp-cli-', dir=os.path.join(ROOT, 'tests', 'lint'))
    try:
        entries = prepare_inputs(paths, temp_dir) if paths else prepare_stdin(temp_dir)
        with_format = bool(args.fix or args.fix_dry_run)
        known_flavors = [item.strip() for item in args.known_flavors.split(',')
                         if item.strip()]
        _, data = run_bridge([entry[0] for entry in entries],
                             with_format=with_format, known_flavors=known_flavors)
        by_file = {item.get('file'): item for item in data}

        reports = []
        changed = False
        failed_format = False

        for relative, original, text in entries:
            item = by_file.get(relative)
            if not item:
                print('FAIL: нет результата для %s' % (original or 'stdin'))
                failed_format = True
                continue

            report = item.get('report') or {}
            name = original or 'stdin'
            reports.append(report)

            if args.fix or args.fix_dry_run:
                fmt = item.get('format') or {}
                if not fmt.get('verified'):
                    print('FAIL: %s — форматтер не смог безопасно отформатировать' % name)
                    failed_format = True
                    continue

                formatted = fmt.get('text') or ''
                if fmt.get('changed'):
                    changed = True
                    if args.fix_dry_run:
                        print_diff(name, text, formatted)
                    elif args.stdin:
                        sys.stdout.write(formatted)
                    else:
                        write_text(original, formatted)
                        print('fixed %s' % name)
                elif not args.fix_dry_run and not args.stdin:
                    print('ok   %s' % name)

                if fmt.get('report'):
                    reports[-1] = fmt['report']

            if args.json and not (args.stdin and args.fix):
                continue
            if not args.fix_dry_run:
                print_report(name, report)

        if args.json and not (args.stdin and args.fix):
            payload = []
            for entry, report in zip(entries, reports):
                payload.append({
                    'file': entry[1] or 'stdin',
                    'flavor': report.get('flavor'),
                    'summary': report.get('summary'),
                    'diagnostics': report.get('diagnostics'),
                })
            print(json.dumps(payload, ensure_ascii=False, indent=2))

        if failed_format:
            return 2
        code = collect_exit_code(reports)
        if args.fix_dry_run and changed:
            return 1 if code == 0 else code
        return code
    except Exception as error:
        print('FAIL: %s' % error)
        return 2
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
