# -*- coding: utf-8 -*-
"""Минимальный PEG-интерпретатор для грамматики над потоком токенов.

Поддерживает только то, что используется в `src/js/core/yarbp.peg`:
альтернативу `/`, последовательность, `?`, `*`, `+`, ссылки на правила и
литералы в двойных кавычках. Имена, которых нет среди правил, считаются
литералами токенов (`START`, `SCOPE_IN`, `KEY` и т.п.).
"""

import io
import re


class GrammarError(Exception):
    pass


def parse_grammar(text):
    rules = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.split(';', 1)[0].strip()
        if not line:
            continue
        if '<-' not in line:
            raise GrammarError('строка %d: нет <-' % number)
        name, expression = line.split('<-', 1)
        alternatives = []
        for part in expression.split('/'):
            part = part.strip()
            if not part:
                raise GrammarError('строка %d: пустая альтернатива' % number)
            terms = []
            for token in part.split():
                suffix = ''
                if token[-1:] in ('?', '*', '+'):
                    suffix = token[-1]
                    token = token[:-1]
                if token.startswith('"') and token.endswith('"'):
                    terms.append(('lit', token[1:-1], suffix))
                elif re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', token):
                    terms.append(('ref', token, suffix))
                else:
                    raise GrammarError('строка %d: неизвестный терм %r' % (number, token))
            alternatives.append(terms)
        rules[name.strip()] = alternatives
    if 'document' not in rules:
        raise GrammarError('нет правила document')
    return rules


class Peg(object):
    def __init__(self, rules, tokens):
        self.rules = rules
        self.tokens = tokens
        self.memo = {}

    def match_rule(self, name, pos):
        key = (name, pos)
        if key in self.memo:
            return self.memo[key]

        if name not in self.rules:
            result = (pos + 1, True) if pos < len(self.tokens) and self.tokens[pos] == name else (pos, False)
        else:
            result = (pos, False)
            for sequence in self.rules[name]:
                end, ok = self.match_sequence(sequence, pos)
                if ok:
                    result = (end, True)
                    break

        self.memo[key] = result
        return result

    def match_sequence(self, sequence, pos):
        current = pos
        for kind, value, suffix in sequence:
            def one(position):
                if kind == 'lit':
                    if position < len(self.tokens) and self.tokens[position] == value:
                        return position + 1, True
                    return position, False
                return self.match_rule(value, position)

            if suffix == '':
                current, ok = one(current)
                if not ok:
                    return pos, False
            elif suffix == '?':
                after, ok = one(current)
                if ok:
                    current = after
            elif suffix == '*':
                while True:
                    after, ok = one(current)
                    if not ok or after == current:
                        break
                    current = after
            elif suffix == '+':
                current, ok = one(current)
                if not ok:
                    return pos, False
                while True:
                    after, ok = one(current)
                    if not ok or after == current:
                        break
                    current = after
        return current, True

    def accepts_document(self):
        end, ok = self.match_rule('document', 0)
        return ok and end == len(self.tokens)


def load_grammar(path):
    with io.open(path, encoding='utf-8') as handle:
        return parse_grammar(handle.read())


def accepts(rules, token_types):
    return Peg(rules, list(token_types)).accepts_document()
