import { nodeTypes, valueTypes } from '../../core/YarbpParser.js';
const JSON5_INDENT = '  ';
const COMMENT_PREFIX_RE = /^(?:---|--\?|--!|--\/)\s?/;


export class YarbpJSONConverter {
  constructor(ast) {
    this.ast = ast;
    this.result = null;
  }

  convert() {
    if (!this.ast || this.ast.nodeType !== nodeTypes.ROOT) {
      throw new Error('Invalid AST: root node must be of type ROOT');
    }

    const rootChildren = this.ast.children || [];

    if (rootChildren.length === 1) {
      this.result = this._convertNode(rootChildren[0]);
    } else if (rootChildren.length > 1) {
      this.result = rootChildren.map(node => this._convertNode(node));
    } else {
      this.result = {};
    }

    return this.result;
  };

  _convertNode(node) {
    if (!node || node.nodeType !== nodeTypes.MEANING) return null;

    const key = node.key;
    const hasKey = key !== undefined && key !== null && key !== '';

    if (!hasKey) { return this._convertNodeValue(node); }

    const nodeValue = this._convertNodeValue(node);
    return { [key]: nodeValue };
  };

  _convertNodeValue(node) {
    const valueType = node.valueType;

    switch (valueType) {
      case valueTypes.OBJECT:
        return this._convertObject(node);

      case valueTypes.ARRAY:
        return this._convertArray(node);

      case valueTypes.STRING:
      case valueTypes.BOOL:
      case valueTypes.NUMBER:
      case valueTypes.NULL:
        return node.value;

      default:
        return node.value ?? null;
    }
  };

  _convertObject(node) {
    const result = {};
    const children = node.children || [];

    for (const child of children) {
      if (child.nodeType !== nodeTypes.MEANING) continue;

      const converted = this._convertNode(child);

      if (!child.key) { Object.assign(result, converted); }
      else { Object.assign(result, converted); }
    }

    return result;
  };

  _convertArray(node) {
    const result = [];
    const children = node.children || [];

    for (const child of children) {
      if (child.nodeType !== nodeTypes.MEANING) continue;

      const converted = this._convertNode(child);

      if (!child.key) { result.push(converted); }
      else { result.push(converted); }
    }

    return result;
  };


  /**
   * JSON5-представление того же значения. Если комментариев в AST нет,
   * результат совпадает с JSON.stringify(value, null, 2); при наличии
   * комментариев они выводятся строками `// ...`.
   */
  toJSON5() {
    if (!this.ast || this.ast.nodeType !== nodeTypes.ROOT) {
      throw new Error('Invalid AST: root node must be of type ROOT');
    }

    const children = this.ast.children || [];
    const lines = this._commentLines(this.ast.comments, 0);

    if (children.length === 1) {
      const child = children[0];
      lines.push(...this._commentLines(child.comments, 0));
      lines.push(child.key
        ? this._serializeKeyedObject(child, 0)
        : this._serializeNode(child, 0));
    } else if (children.length > 1) {
      lines.push(this._serializeArrayChildren(children, 0));
    } else {
      lines.push('{}');
    }

    return lines.join('\n');
  }

  _serializeNode(node, level) {
    if (!node || node.nodeType !== nodeTypes.MEANING) return 'null';

    switch (node.valueType) {
      case valueTypes.OBJECT:
        return this._serializeObject(node, level);

      case valueTypes.ARRAY:
        return this._serializeArray(node, level);

      default:
        return this._scalar(node.value);
    }
  }

  _serializeObject(node, level) {
    const { members, extras } = this._objectMembers(node, level + 1);
    if (!members.length && !extras.length) return '{}';

    const lines = [...extras];
    members.forEach((member, index) => {
      lines.push(...member.comments);
      lines.push(
        JSON5_INDENT.repeat(level + 1) +
        this._jsonKey(member.key) + ': ' + member.value +
        (index < members.length - 1 ? ',' : '')
      );
    });

    return '{\n' + lines.join('\n') + '\n' +
      JSON5_INDENT.repeat(level) + '}';
  }

  _objectMembers(node, level) {
    const members = [];
    const extras = [];

    const addMember = (key, value, comments) => {
      const existing = members.find(member => member.key === key);
      if (existing) {
        existing.value = value;
        existing.comments.push(...comments);
      } else {
        members.push({ key, value, comments });
      }
    };

    for (const child of node.children || []) {
      if (child.nodeType !== nodeTypes.MEANING) continue;

      const comments = this._commentLines(child.comments, level);
      if (child.key) {
        addMember(child.key, this._serializeNode(child, level), comments);
        continue;
      }

      if (child.valueType === valueTypes.OBJECT) {
        const nested = this._objectMembers(child, level);
        if (nested.members.length) {
          nested.members[0].comments = [
            ...comments,
            ...nested.members[0].comments,
          ];
        } else {
          extras.push(...comments);
        }
        extras.push(...nested.extras);
        nested.members.forEach(member =>
          addMember(member.key, member.value, member.comments));
        continue;
      }

      // Анонимный примитив в объект не попадает (как Object.assign),
      // но его комментарий не должен потеряться.
      extras.push(...comments);
    }

    return { members, extras };
  }


  _serializeArray(node, level) {
    return this._serializeArrayChildren(node.children || [], level);
  }

  _serializeArrayChildren(children, level) {
    const items = [];

    for (const child of children) {
      if (!child || child.nodeType !== nodeTypes.MEANING) continue;

      const comments = this._commentLines(child.comments, level + 1);
      const value = child.key
        ? this._serializeKeyedObject(child, level + 1)
        : this._serializeNode(child, level + 1);
      items.push({ comments, value });
    }

    if (!items.length) return '[]';

    const lines = [];
    items.forEach((item, index) => {
      lines.push(...item.comments);
      lines.push(
        JSON5_INDENT.repeat(level + 1) + item.value +
        (index < items.length - 1 ? ',' : '')
      );
    });

    return '[\n' + lines.join('\n') + '\n' +
      JSON5_INDENT.repeat(level) + ']';
  }

  _serializeKeyedObject(node, level) {
    const value = this._serializeNode(node, level + 1);
    return '{\n' +
      JSON5_INDENT.repeat(level + 1) +
      this._jsonKey(node.key) + ': ' + value + '\n' +
      JSON5_INDENT.repeat(level) + '}';
  }

  _commentLines(comments, level) {
    const lines = [];
    for (const comment of comments || []) {
      const text = String(comment?.value ?? '')
        .replace(COMMENT_PREFIX_RE, '')
        .trim();

      if (!text) {
        lines.push(JSON5_INDENT.repeat(level) + '//');
        continue;
      }

      for (const part of text.split(/\r?\n/)) {
        lines.push(JSON5_INDENT.repeat(level) + '//' +
          (part.trim() ? ' ' + part.trim() : ''));
      }
    }
    return lines;
  }

  _scalar(value) {
    if (value === undefined) return 'null';
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    return JSON.stringify(value);
  }

  _jsonKey(key) {
    return JSON.stringify(String(key));
  }

}