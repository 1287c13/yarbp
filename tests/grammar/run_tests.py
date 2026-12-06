# -*- coding: utf-8 -*-
"""Проверка PEG-грамматики на фактических примерах репозитория.

Грамматика лежит в `src/js/core/yarbp.peg` и работает поверх токенов:
вложенность и границы блоков уже закодированы лексером в SCOPE_IN/SCOPE_OUT.
Проверяются два корпуса:

1. все валидные golden-кейсы лексера (`tests/lexer/golden`);
2. все `.yarbp`-файлы репозитория (токены снимает та же страница, что и
   `tests/lexer`, поэтому проверяется настоящий лексер, а не пересказ).
"""

from __future__ import print_function

import glob
import io
import json
import os
import sys
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
TESTS = os.path.dirname(HERE)
ROOT = os.path.dirname(TESTS)                 # .../yarbp
REPO = os.path.dirname(ROOT)                 # каталог, содержащий yarbp
sys.path.insert(0, TESTS)

from _harness import (  # noqa: E402
    extract_pre, extract_title, find_browser, find_port, prepare_stdout,
    run_page, start_server, stop_server,
)
from peg import GrammarError, accepts, load_grammar  # noqa: E402

GRAMMAR = os.path.join(ROOT, 'src', 'js', 'core', 'yarbp.peg')
GOLDEN = os.path.join(ROOT, 'tests', 'lexer', 'golden')


def yarbp_files():
    result = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [name for name in dirnames
                       if name not in ('.git', 'node_modules', 'vendor')]
        for name in filenames:
            if name.endswith('.yarbp'):
                result.append(os.path.relpath(os.path.join(dirpath, name), ROOT)
                              .replace(os.sep, '/'))
    return sorted(result)


def golden_cases():
    result = []
    for path in sorted(glob.glob(os.path.join(GOLDEN, '*.json'))):
        with io.open(path, encoding='utf-8') as handle:
            data = json.load(handle)
        types = [item.get('type') for item in data.get('tokens', [])]
        if data.get('tokenizeError') or 'UNPARSED' in types:
            continue
        result.append((os.path.basename(path), types))
    return result


def tokens_from_browser(browser):
    files = yarbp_files()
    if not files:
        return {}
    server, port = start_server(find_port(8999))
    try:
        query = 'files=' + quote(','.join('yarbp/' + path for path in files), safe=',/')
        output = run_page(port, browser, 'yarbp/tests/grammar/tokens.html',
                          prefix='yarbp-grammar', virtual_time_budget=30000,
                          extra_query=[query])
    finally:
        stop_server(server)

    if extract_title(output) != 'GRAMMAR TOKENS':
        print('  FAIL страница токенов не выполнилась: %s' % extract_title(output))
        print(output[-800:])
        return None
    payload = extract_pre(output, 'tokens')
    if payload is None:
        print('  FAIL нет <pre id="tokens">')
        return None
    try:
        data = json.loads(payload)
    except ValueError as error:
        print('  FAIL не разобрал JSON токенов: %s' % error)
        return None
    return data


def main():
    prepare_stdout()
    try:
        rules = load_grammar(GRAMMAR)
    except (IOError, OSError, GrammarError) as error:
        print('FAIL грамматика: %s' % error)
        return 1

    failures = 0
    golden = golden_cases()
    for name, types in golden:
        if not accepts(rules, types):
            print('FAIL golden: %s' % name)
            failures += 1
    print('golden: %d/%d' % (len(golden) - failures, len(golden)))

    browser = find_browser()
    if not browser:
        print('FAIL не найден Chrome/Edge: укажите браузер вручную')
        return 1

    data = tokens_from_browser(browser)
    if data is None:
        return 1
    files = yarbp_files()
    checked = 0
    for path in files:
        item = data.get('yarbp/' + path) or data.get(path)
        if not item:
            print('FAIL нет токенов: %s' % path)
            failures += 1
            continue
        if item.get('error'):
            print('FAIL лексер: %s: %s' % (path, item['error']))
            failures += 1
            continue
        checked += 1
        if not accepts(rules, item.get('tokens', [])):
            print('FAIL yarbp: %s' % path)
            failures += 1
    print('yarbp: %d/%d' % (checked, len(files)))
    print('')
    if failures:
        print('ПРОВАЛОВ: %d' % failures)
        return 1
    print('ВСЁ ЗЕЛЕНО (golden + yarbp)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
