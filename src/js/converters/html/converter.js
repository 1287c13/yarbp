import { YarbpXMLConverter } from '../shared/xmlConverter.js';
import {
  canonicalTag,
  isBooleanAttribute,
  resolveAttribute,
  resolveTag,
  translateAttributeValue,
  NO_VALUES,
  RAW_TEXT_TAGS,
  VOID_TAGS,
  YES_VALUES,
} from './dictionary.js';

const TAG_RE = /^[^\s<>"'/=]+$/u;
const ATTR_RE = /^[^\s"'<>/=]+$/u;

const DEFAULT_PAGE = Object.freeze({
  lang: 'ru',
  charset: 'utf-8',
  viewport: 'width=device-width, initial-scale=1',
  title: 'ЯРБП: веб-страница',
});

/**
 * AST → HTML-страница.
 *
 * Наследует XML-сериализацию (`shared/xmlConverter.js`) и меняет ровно то,
 * чем HTML отличается от XML:
 *
 * - имена тегов и атрибутов переводятся из словаря (`блок` ↔ `div`);
 * - `#id` в ключе становится атрибутом `id`;
 * - пустые элементы (`input`, `img`, `br`) пишутся без закрывающей пары;
 * - содержимое `style`/`script` не экранируется — это сырой текст;
 * - фрагмент оборачивается в полноценный документ, если в разметке нет
 *   собственных `<html>`/`<head>`/`<body>`.
 *
 * DOM конвертер не трогает, AST не мутирует. Диагностика — в `warnings`.
 */
export class YarbpHTMLConverter extends YarbpXMLConverter {
  constructor(ast, pretty = true) {
    super(ast, pretty);
    this.warnings = [];
  }

  /** HTML-страница целиком: doctype, оболочка и содержимое. */
  convert() {
    this.warnings = [];
    const fragment = super.convert();
    return this._wrap(fragment);
  }

  /** Только разметка из XML-конвертера (без doctype и обёртки). */
  markup() {
    this.warnings = [];
    return super.convert();
  }

  /**
   * Фрагмент → страница. Если пользователь сам написал `html`/`head`/`body`,
   * уважаем его структуру; иначе оборачиваем в минимальный документ.
   */
  _wrap(fragment) {
    const roots = (this.ast.children || [])
      .filter(node => node.nodeType === 'MEANING' && node.key);
    const tags = roots.map(node => canonicalTag(node.key));

    if (tags.includes('html')) {
      return '<!DOCTYPE html>\n' + fragment;
    }

    if (tags.includes('head') || tags.includes('body')) {
      return '<!DOCTYPE html>\n<html lang="' + DEFAULT_PAGE.lang + '">\n' +
        fragment + '\n</html>';
    }

    return [
      '<!DOCTYPE html>',
      '<html lang="' + DEFAULT_PAGE.lang + '">',
      '<head>',
      '  <meta charset="' + DEFAULT_PAGE.charset + '">',
      '  <meta name="viewport" content="' + DEFAULT_PAGE.viewport + '">',
      '  <title>' + DEFAULT_PAGE.title + '</title>',
      '</head>',
      '<body>',
      fragment,
      '</body>',
      '</html>',
    ].join('\n');
  }

  // ---- имена тегов и атрибутов --------------------------------------------

  _tagName(key) {
    const element = resolveTag(key);
    const tag = element ? element.tag : String(key ?? '');
    if (!tag || !TAG_RE.test(tag)) {
      this.warnings.push({
        message: 'тег «' + String(key ?? '') + '» не похож на HTML-имя: заменён на div',
      });
      return 'div';
    }
    return tag;
  }

  _attrName(key) {
    const attribute = resolveAttribute(key);
    if (attribute) return attribute.name;

    const name = String(key ?? '');
    if (!name || !ATTR_RE.test(name)) {
      this.warnings.push({
        message: 'атрибут «' + name + '» не похож на HTML-имя: пропущен',
      });
      return '';
    }
    return name;
  }

  _implicitAttrs(node) {
    // `input#title` — ид в ключе; в HTML он и есть id.
    return node.id ? { id: node.id } : {};
  }

  _attrRawValue(key, child) {
    const attribute = resolveAttribute(key);
    const value = child.value;

    if (attribute && isBooleanAttribute(attribute.name)) {
      if (value === false) return null;
      if (value === true || value === undefined || value === null) return true;

      const text = this._plainValue(value).trim();
      if (text === '') return true;
      if (NO_VALUES.has(text.toLowerCase())) return null;
      if (YES_VALUES.has(text.toLowerCase())) return true;
      // `hidden=until-found` и подобные: флаг со значением.
      return this._plainValue(value);
    }

    const text = this._plainValue(value);
    return attribute ? translateAttributeValue(attribute.name, text) : text;
  }

  _plainValue(value) {
    if (value === true) return 'true';
    if (value === false) return 'false';
    if (value === undefined || value === null) return '';
    return this._containerValueText(String(value));
  }

  _formatAttribute(name, raw) {
    if (raw === null || raw === undefined) return '';
    if (raw === true) return ' ' + name;
    return ` ${name}="${this._escapeAttrValue(raw)}"`;
  }

  // ---- содержимое ---------------------------------------------------------

  _escapeContent(tagName, str) {
    if (RAW_TEXT_TAGS.has(String(tagName).toLowerCase())) {
      return str === undefined || str === null ? '' : String(str);
    }
    return this._escapeXmlContent(str);
  }

  _isVoidTag(tagName) {
    return VOID_TAGS.has(String(tagName).toLowerCase());
  }
}
