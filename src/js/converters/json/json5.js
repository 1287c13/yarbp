import { nodeTypes, valueTypes } from '../../core/YarbpParser.js';

const INDENT = '  ';
const COMMENT_PREFIX_RE = /^(?:---|--\?|--!|--\/)\s?/;

const indent = level => INDENT.repeat(Math.max(0, level));
const makeLine = text => ({ text, comments: [] });

function scalar(value) {
  if (value === undefined) return 'null';
  if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
  return JSON.stringify(value);
}

function commentTexts(comments) {
  return (comments || []).map(comment => String(comment?.value ?? '')
    .replace(COMMENT_PREFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim());
}

function appendComments(line, comments) {
  if (!line || !comments.length) return;
  line.comments.push(...comments);
}

function appendComma(line) {
  if (line) line.text += ',';
}

function lastLine(lines) {
  return lines[lines.length - 1];
}

class JSON5Serializer {
  constructor(ast) {
    this.ast = ast;
  }

  serialize() {
    if (!this.ast || this.ast.nodeType !== nodeTypes.ROOT) {
      throw new Error('Invalid AST: root node must be of type ROOT');
    }

    const children = this.ast.children || [];
    let lines;

    if (children.length === 1) {
      const child = children[0];
      lines = child.key
        ? this._serializeKeyedObject(child, 0)
        : this._serializeNode(child, 0);
      appendComments(lastLine(lines), commentTexts(child.comments));
    } else if (children.length > 1) {
      lines = this._serializeArrayChildren(children, 0);
    } else {
      lines = [makeLine('{}')];
    }

    appendComments(lastLine(lines), commentTexts(this.ast.comments));
    return this._render(lines);
  }

  _serializeNode(node, level) {
    if (!node || node.nodeType !== nodeTypes.MEANING) {
      return [makeLine(indent(level) + 'null')];
    }

    switch (node.valueType) {
      case valueTypes.OBJECT:
        return this._serializeObject(node, level);

      case valueTypes.ARRAY:
        return this._serializeArray(node, level);

      default:
        return [makeLine(indent(level) + scalar(node.value))];
    }
  }

  _serializeObject(node, level) {
    const { members, extras } = this._objectMembers(node, level + 1);
    if (!members.length && !extras.length) {
      return [makeLine(indent(level) + '{}')];
    }

    const lines = [makeLine(indent(level) + '{')];

    members.forEach((member, index) => {
      const memberLines = this._memberLines(member, level + 1);
      if (index < members.length - 1) appendComma(lastLine(memberLines));
      appendComments(lastLine(memberLines), member.comments);
      lines.push(...memberLines);
    });

    const closing = makeLine(indent(level) + '}');
    appendComments(closing, extras);
    lines.push(closing);
    return lines;
  }

  _memberLines(member, level) {
    const valueLines = member.valueLines;
    const first = valueLines[0];
    const firstText = first.text.slice(indent(level).length);
    const property = makeLine(
      indent(level) + JSON.stringify(member.key) + ': ' + firstText);
    property.comments.push(...first.comments);
    return [property, ...valueLines.slice(1)];
  }

  _objectMembers(node, level) {
    const members = [];
    const extras = [];

    const addMember = (key, valueLines, comments) => {
      const existing = members.find(member => member.key === key);
      if (existing) {
        existing.valueLines = valueLines;
        existing.comments.push(...comments);
      } else {
        members.push({ key, valueLines, comments });
      }
    };

    for (const child of node.children || []) {
      if (child.nodeType !== nodeTypes.MEANING) continue;

      const comments = commentTexts(child.comments);
      if (child.key) {
        addMember(child.key, this._serializeNode(child, level), comments);
        continue;
      }

      if (child.valueType === valueTypes.OBJECT) {
        const nested = this._objectMembers(child, level);
        if (nested.members.length) {
          const last = nested.members[nested.members.length - 1];
          last.comments.push(...comments);
        } else {
          extras.push(...comments);
        }
        extras.push(...nested.extras);
        nested.members.forEach(member =>
          addMember(member.key, member.valueLines, member.comments));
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

      const valueLines = child.key
        ? this._serializeKeyedObject(child, level + 1)
        : this._serializeNode(child, level + 1);
      items.push({
        valueLines,
        comments: commentTexts(child.comments),
      });
    }

    if (!items.length) return [makeLine(indent(level) + '[]')];

    const lines = [makeLine(indent(level) + '[')];
    items.forEach((item, index) => {
      if (index < items.length - 1) appendComma(lastLine(item.valueLines));
      appendComments(lastLine(item.valueLines), item.comments);
      lines.push(...item.valueLines);
    });
    lines.push(makeLine(indent(level) + ']'));
    return lines;
  }

  _serializeKeyedObject(node, level) {
    const valueLines = this._serializeNode(node, level + 1);
    const firstText = valueLines[0].text.slice(indent(level + 1).length);
    const property = makeLine(
      indent(level + 1) + JSON.stringify(node.key) + ': ' + firstText);
    property.comments.push(...valueLines[0].comments);

    return [
      makeLine(indent(level) + '{'),
      property,
      ...valueLines.slice(1),
      makeLine(indent(level) + '}'),
    ];
  }

  _render(lines) {
    const column = lines.reduce(
      (max, line) => Math.max(max, line.text.length), 0) + 2;

    return lines.map(line => {
      if (!line.comments.length) return line.text;
      const comment = line.comments.join('; ');
      const padding = ' '.repeat(Math.max(2, column - line.text.length));
      return line.text + padding + '//' + (comment ? ' ' + comment : '');
    }).join('\n');
  }
}

export function serializeJSON5(ast) {
  return new JSON5Serializer(ast).serialize();
}
