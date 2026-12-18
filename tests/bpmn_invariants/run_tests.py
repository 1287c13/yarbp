# -*- coding: utf-8 -*-
"""Инварианты автораскладки BPMN по сохранённым эталонам.

Запуск из корня репозитория:
    python tests/bpmn_invariants/run_tests.py
    python tests/run_all.py --suite bpmn-invariants

Проверяется не побайтовая геометрия эталонов (её сверяет `tests/bpmn_golden.py`),
а то, что `tools/bpmn_invariants.py` не видит НОВЫХ нарушений INV-1…22 на
`notes/cases/bpmn-golden/*.txt` и что реестр известных нарушений актуален:
каждая запись реестра обязана срабатывать, иначе она «мёртвое» исключение и её
пора убрать. Браузер не нужен — читается сохранённый XML эталонов.
"""

from __future__ import print_function

import io
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
TOOL = os.path.join(ROOT, 'tools', 'bpmn_invariants.py')
KNOWN = os.path.join(ROOT, 'notes', 'bpmn-autolayout', 'baseline',
                     'known_violations.json')

checks = []
failed = 0


def prepare_stdout():
    stream = getattr(sys, 'stdout', None)
    if stream is not None and hasattr(stream, 'reconfigure'):
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')
        except (ValueError, OSError):
            pass


def check(name, ok, detail=''):
    global failed
    if not ok:
        failed += 1
    line = ('ok   ' if ok else 'FAIL ') + name
    if detail and not ok:
        line += ' — ' + detail
    checks.append(line)


def run_tool(args):
    command = [sys.executable, TOOL] + args
    process = subprocess.Popen(command, cwd=ROOT, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT)
    output = process.communicate()[0]
    if isinstance(output, bytes):
        output = output.decode('utf-8', 'replace')
    return process.returncode, output


def report_of(args):
    """Прогнать инструмент с `--out` во временный файл и вернуть (код, отчёт)."""
    handle, path = tempfile.mkstemp(suffix='.json')
    os.close(handle)
    try:
        code, output = run_tool(args + ['--out', path])
        text = io.open(path, 'r', encoding='utf-8').read()
        return code, json.loads(text), output
    finally:
        if os.path.isfile(path):
            os.unlink(path)


def load_registry():
    if not os.path.isfile(KNOWN):
        return {}
    data = json.loads(io.open(KNOWN, 'r', encoding='utf-8-sig').read())
    if isinstance(data, dict) and isinstance(data.get('violations'), dict):
        return data['violations']
    return {}


def main(argv):
    prepare_stdout()
    print('')
    print('1. инварианты по сохранённым эталонам')

    code, report, output = report_of([])
    summary = report.get('summary') or {}
    check('код возврата 0', code == 0, 'код %d: %s' % (code, output.strip()[:200]))
    check('ошибок разбора нет', not report.get('errors'),
          str(report.get('errors'))[:200])
    check('новых нарушений нет', summary.get('new') == 0,
          'новых %s: %s' % (summary.get('new'), ', '.join(
              '%s %s %s' % (item['code'], item['case'], item['entity'])
              for item in report.get('violations', []) if not item.get('known'))[:300]))
    check('проверок INV-1…22 не меньше 20', len(report.get('checks') or []) >= 20,
          'проверок %d' % len(report.get('checks') or []))

    print('')
    print('2. реестр известных нарушений актуален')

    registry = load_registry()
    reported = dict((item['key'], item) for item in report.get('violations', []))
    known_seen = [key for key, item in reported.items() if item.get('known')]
    stale = sorted(set(registry) - set(known_seen))
    check('все записи реестра срабатывают', not stale,
          'лишние: %s' % ', '.join(item.split('|')[0] + ' ' + item.split('|')[1]
                                   for item in stale)[:300])
    check('каждое известное нарушение — из реестра',
          all(key in registry for key in known_seen),
          'без записи: %s' % ', '.join(sorted(set(known_seen) - set(registry)))[:300])
    check('у каждой записи есть дата и причина',
          all(item.get('date') and item.get('note') for item in registry.values()),
          'записи без даты/причины: %s' % ', '.join(
              key for key, item in registry.items()
              if not (item.get('date') and item.get('note')))[:300])

    print('')
    print('3. выборка кейсов')

    code, subset, output = report_of(['--cases', '1'])
    check('--cases 1 даёт только 1.txt', subset.get('cases') == ['1.txt'],
          str(subset.get('cases')))

    print('')
    print('известных нарушений: %d, всего: %d, новых: %d'
          % (summary.get('known', 0), summary.get('total', 0),
             summary.get('new', 0)))
    for item in report.get('violations', []):
        entry = item.get('known') or {}
        print('  %-6s %-7s %-30s %s (%s)'
              % (item['code'], item['case'], item['entity'], item['message'],
                 entry.get('date', '-')))

    print('')
    for line in checks:
        print('  ' + line)

    print('')
    if failed:
        print('ЕСТЬ ПРОВАЛЫ: %d из %d' % (failed, len(checks)))
        return 1
    print('ВСЁ ЗЕЛЁНОЕ (проверок: %d)' % len(checks))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
