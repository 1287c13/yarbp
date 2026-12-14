import { dedentMultilineString } from '../../utils/utils.js';

/**
 * AST → XML-документ.
 *
 * Живёт в `shared/`, потому что сериализацию используют два конвертера:
 * `xml` (как есть) и `html` (наследует её и меняет только имена тегов,
 * атрибутов и правила содержимого). Контракт `converters/README.md`
 * требует именно такого переезда при появлении второго потребителя.
 *
 * Точки расширения намеренно узкие — наследник переопределяет только то,
 * что у него другое:
 *
 * - `_tagName(key)` — имя тега из ключа узла;
 * - `_attrName(key)` — имя атрибута из ключа свойства (`.`-префикс);
 * - `_attrRawValue(key, child)` — значение атрибута до экранирования
 *   (`null` — атрибут не выводится);
 * - `_formatAttribute(name, raw)` — склейка ` name="value"`;
 * - `_implicitAttrs(node, tagName)` — атрибуты, которых нет в детях
 *   (например, HTML `id` из `#id` в ключе);
 * - `_contentXML(tagName, value, isContainer)` — содержимое тега;
 * - `_isVoidTag(tagName)` — тег без закрывающей пары (`<br>`, `<input>`).
 *
 * Поведение по умолчанию побайтово совпадает с прежним XML-конвертером:
 * golden-снимки и `tests/features` не должны меняться.
 */
export class YarbpXMLConverter {
  constructor(ast, pretty = true) {
    this.ast = ast;
    this.pretty = pretty;
    this.indentLevel = 0;
    this.indentString = '  ';
  }

  convert() {
    if (!this.ast || this.ast.nodeType !== 'ROOT') {
      throw new Error('Invalid AST: root must be ROOT');
    }
    const rootChildren = this.ast.children || [];
    this.indentLevel = 0;
    return rootChildren.map(child => this._nodeToXML(child)).join('\n');
  }

  _indent() {
    return this.pretty ? this.indentString.repeat(this.indentLevel) : '';
  }

  _nodeToXML(node) {
    if (!node || (node.nodeType !== 'MEANING' && node.nodeType !== 'COMMENT')) return '';

    if (node.nodeType === 'COMMENT') {
      return this._indent() + `<!-- ${node.value} -->`;
    }

    const key = node.key;
    const hasKey = key !== undefined && key !== null && key !== '';
    const valueType = node.valueType;
    const children = node.children || [];

    if (!hasKey) {
      if (valueType && valueType !== 'OBJECT' && valueType !== 'ARRAY') {
        const tagName = this._typeToTagName(valueType);
        return this._indent() + this._wrapPrimitive(tagName, node.value);
      }
      // У анонимного контейнера нет тега: он не создаёт ещё один уровень
      // отступа, иначе дети получают 4 пробела вместо 2.
      const inner = children.map(ch => this._nodeToXML(ch)).join('\n');
      return inner;
    }

    const tagName = this._tagName(key);
    const attrs = this._implicitAttrs(node, tagName) || {};
    const childNodes = [];
    const isContainer = valueType === 'OBJECT' || valueType === 'ARRAY';

    for (const child of children) {
      if (child.nodeType !== 'MEANING') continue;
      const childKey = child.key;
      const childPrefix = child.prefix;
      if (childKey && childPrefix === '.') {
        const name = this._attrName(childKey);
        // Пропущенное имя (невалидный атрибут) не должно давать ` =""`.
        if (name) attrs[name] = this._attrRawValue(childKey, child);
      } else {
        childNodes.push(child);
      }
    }

    let attrString = '';
    for (const [name, val] of Object.entries(attrs)) {
      attrString += this._formatAttribute(name, val);
    }

    let innerXML = '';
    if (isContainer) {
      // У непримитивного узла (`ключ = значение`) значение — это содержимое
      // тега, а не отдельный ребёнок: сахар живёт в `value` до разворачивания.
      innerXML = this._contentXML(tagName, node.value, true);
    } else if (node.value !== undefined && node.value !== null) {
      innerXML = this._contentXML(tagName, node.value, false);
    }

    if (childNodes.length > 0) {
      this.indentLevel++;
      const childrenXML = childNodes.map(ch => this._nodeToXML(ch)).join('\n');
      this.indentLevel--;
      innerXML = innerXML ? `${innerXML}\n${childrenXML}` : childrenXML;
    }

    // Пустой тег без пары (`<br>`, `<input …>`): содержимого у него быть не
    // может, дети и текст отбрасываются (наследник решает, предупредить ли).
    if (this._isVoidTag(tagName)) {
      return this._indent() + `<${tagName}${attrString}>`;
    }

    if (innerXML === '' && Object.keys(attrs).length === 0 && childNodes.length === 0 && !node.value) {
      return this._indent() + `<${tagName}${attrString}></${tagName}>`;
    }

    const hasChildren = childNodes.length > 0;
    // Переводы строк внутри значения — часть содержимого тега: открывающий тег
    // остаётся на одной строке с первой строкой значения, как в `<a>текст</a>`.
    const multiline = this.pretty && (hasChildren || (!isContainer && innerXML.includes('\n')));

    if (multiline) {
      return this._indent() + `<${tagName}${attrString}>\n${innerXML}\n${this._indent()}</${tagName}>`;
    } else {
      return this._indent() + `<${tagName}${attrString}>${innerXML}</${tagName}>`;
    }
  }

  // ---- точки расширения (по умолчанию — прежний XML) ----------------------

  _tagName(key) {
    return this._escapeXml(key);
  }

  _attrName(key) {
    return this._escapeXml(key);
  }

  _attrRawValue(key, child) {
    return child.value;
  }

  _formatAttribute(name, raw) {
    return ` ${name}="${this._escapeAttrValue(raw)}"`;
  }

  _implicitAttrs(node, tagName) {
    return {};
  }

  _contentXML(tagName, value, isContainer) {
    const text = isContainer ? this._containerValueText(value) : value;
    return this._escapeContent(tagName, text);
  }

  _escapeContent(tagName, str) {
    return this._escapeXmlContent(str);
  }

  _isVoidTag(tagName) {
    return false;
  }

  // ---- значение непримитивного узла ---------------------------------------

  _containerValueText(value) {
    if (value === undefined || value === null) return '';

    // `=` в значение уже снят парсером; повторно снимаем для узлов, собранных
    // макросами/импортом (как это делает UI-конвертер в `textOf`).
    let text = String(value).replace(/^=\s*/, '');

    // Парсер хранит сахар сырым: у `ключ = "значение"` кавычки остаются в
    // `value`. Снимаем их только когда весь текст — один литерал, иначе
    // `"a" / "b"` потерял бы кавычки частей.
    const open = text[0];
    const close = open === '"' ? '"' : open === "'" ? "'" : null;
    if (close && text.length >= 2 && text[text.length - 1] === close &&
        this._isSingleQuoted(text, open, close)) {
      text = dedentMultilineString(text.slice(1, -1));
    }

    return text;
  }

  _isSingleQuoted(text, open, close) {
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (!quoted && char === open) {
        quoted = true;
      } else if (quoted && char === close) {
        quoted = false;
        // Закрывающая кавычка не последняя — это уже составное значение.
        if (i !== text.length - 1) return false;
      }
    }
    return !quoted;
  }

  // ---- примитивы без ключа и экранирование --------------------------------

  _typeToTagName(type) {
    const map = {
      STRING: 'string',
      NUMBER: 'number',
      BOOL: 'bool',
      NULL: 'null',
      OBJECT: 'object',
      ARRAY: 'array',
    };
    return map[type] || 'value';
  }

  _wrapPrimitive(tagName, value) {
    if (value === null || value === undefined) {
      return `<${tagName}></${tagName}>`;
    }
    return `<${tagName}>${this._escapeXmlContent(value)}</${tagName}>`;
  }

  _escapeXml(str) {
    if (str === undefined || str === null) return '';
    return String(str).replace(/[<>&"']/g, (m) => {
      switch (m) {
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '&': return '&amp;';
        case '"': return '&quot;';
        case "'": return '&apos;';
        default: return m;
      }
    });
  }

  _escapeAttrValue(str) {
    return this._escapeXml(str);
  }

  _escapeXmlContent(str) {
    return this._escapeXml(str);
  }
}
