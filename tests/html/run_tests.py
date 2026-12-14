# -*- coding: utf-8 -*-
"""Тесты HTML-конвертера (`! as html` / `! как веб-страница`).

Проверяется поведение в браузере настоящими модулями редактора:
  - наследование XML-сериализации и отличия HTML (void-теги, сырые style/script);
  - двуязычный словарь: русские теги/свойства и значения переводятся в HTML;
  - оболочка страницы, `#id`, флаги, экранирование;
  - контекстные подсказки на двух языках;
  - встроенные примеры: форма входа (`slug: html-login`) и форма
    документа в оформлении 1С (`slug: 1c-form`);
  - ленивый рендерер: предпросмотр в iframe, кнопка «HTML» (исходник)
    и отдельная кнопка скачивания;
  - ресайзер панели не «залипает»: во время drag iframe не перехватывает мышь.

Запуск (из корня репозитория):
    python yarbp/tests/html/run_tests.py
"""

from __future__ import print_function

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from _harness import PROJECT_NAME, run_browser_suite


def main(argv):
    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return 0

    return run_browser_suite(
        PROJECT_NAME + '/tests/html/html.html',
        'HTML PASS',
        'HTML FAIL',
        '1. HTML-конвертер: XML-наследование, словарь, подсказки, пример',
        port_start=9051,
        prefix='yarbp-html',
        virtual_time_budget=45000,
    )


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
