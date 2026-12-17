import { nodeTypes } from '../../core/YarbpParser.js';
import { buildModel } from '../shared/bpmnModel/buildModel.js';
import { serializeBpmn } from './serializeBpmn.js';
import { recalculateDi, getLayoutStats, resetLayoutStats, clearLayoutCache } from './BpmnDiGenerator.js';
import {
  readLayoutDirective, DEFAULT_LAYOUT_ALGORITHM, LAYOUT_ALGORITHM_VALUES,
  readEndEventsDirective,
} from './layout/index.js';

export { getLayoutStats, resetLayoutStats, clearLayoutCache };

/** Номер строки (1-based) по смещению в исходнике — как в предупреждениях buildModel. */
function lineAt(source, offset) {
  if (!source || !Number.isFinite(offset)) return 0;
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

export class YarbpBPMNConverter {
  constructor(ast, options = {}) {
    if (!ast || ast.nodeType !== nodeTypes.ROOT) {
      throw new Error('Invalid AST: root node must be of type ROOT');
    }
    this.ast = ast;
    this.options = options;
    this.warnings = [];
  }

  convert() {
    const source = this.options.source || '';
    const layoutDirective = readLayoutDirective(this.ast);
    const endEventsDirective = readEndEventsDirective(this.ast);

    const model = buildModel(this.ast, { source });
    this.warnings = [ ...(model.warnings || []) ];

    if (layoutDirective.unknown !== null) {
      const position = layoutDirective.directive && layoutDirective.directive.position;
      this.warnings.push({
        line: position ? lineAt(source, position.start) : 0,
        message: 'неизвестный алгоритм автораскладки «' + layoutDirective.unknown +
          '»: допустимо ' + LAYOUT_ALGORITHM_VALUES.join(', ') +
          ' — раскладка ЯРБП по умолчанию',
      });
    }

    if (endEventsDirective.unknown !== null) {
      const position = endEventsDirective.directive && endEventsDirective.directive.position;
      this.warnings.push({
        line: position ? lineAt(source, position.start) : 0,
        message: 'директива «не-сдвигать-события-конца»: неизвестное значение «' +
          endEventsDirective.unknown + '» — конечные события не выравниваются по правому краю',
      });
    }

    recalculateDi(model, {
      algorithm: layoutDirective.algorithm || DEFAULT_LAYOUT_ALGORITHM,
      alignEndEvents: endEventsDirective.alignEndEvents,
    });
    return serializeBpmn(model);
  }
}