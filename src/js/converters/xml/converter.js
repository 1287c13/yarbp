import { nodeTypes, valueTypes } from '../../core/YarbpParser.js';
import { dedentMultilineString } from '../../utils/utils.js';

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
      if (valueType && valueType !== valueTypes.OBJECT && valueType !== valueTypes.ARRAY) {
        const tagName = this._typeToTagName(valueType);
        return this._indent() + this._wrapPrimitive(tagName, node.value);
      }
      // У анонимного контейнера нет тега: он не создаёт ещё один уровень
      // отступа, иначе дети получают 4 пробела вместо 2.
      const inner = children.map(ch => this._nodeToXML(ch)).join('\n');
      return inner;
    }

    const tagName = this._escapeXml(key);
    const attrs = {};
    const childNodes = [];
    const isContainer = valueType === valueTypes.OBJECT || valueType === valueTypes.ARRAY;

    for (const child of children) {
      if (child.nodeType !== 'MEANING') continue;
      const childKey = child.key;
      const childPrefix = child.prefix;
      if (childKey && childPrefix === '.') {
        attrs[this._escapeXml(childKey)] = this._escapeAttrValue(child.value);
      } else {
        childNodes.push(child);
      }
    }

    let attrString = '';
    for (const [name, val] of Object.entries(attrs)) {
      attrString += ` ${name}="${val}"`;
    }

    let innerXML = '';
    let valueXML = '';
    if (isContainer) {
      // У непримитивного узла (`ключ = значение`) значение — это содержимое
      // тега, а не отдельный ребёнок: сахар живёт в `value` до разворачивания.
      valueXML = this._escapeXmlContent(this._containerValueText(node.value));
    } else if (node.value !== undefined && node.value !== null) {
      valueXML = this._escapeXmlContent(node.value);
    }

    if (childNodes.length > 0) {
      this.indentLevel++;
      const childrenXML = childNodes.map(ch => this._nodeToXML(ch)).join('\n');
      this.indentLevel--;
      innerXML = valueXML ? `${valueXML}\n${childrenXML}` : childrenXML;
    } else {
      innerXML = valueXML;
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

  _typeToTagName(type) {
    const map = {
      [valueTypes.STRING]: 'string',
      [valueTypes.NUMBER]: 'number',
      [valueTypes.BOOL]: 'bool',
      [valueTypes.NULL]: 'null',
      [valueTypes.OBJECT]: 'object',
      [valueTypes.ARRAY]: 'array',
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