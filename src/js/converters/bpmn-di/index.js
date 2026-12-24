import { defineConverter } from '../contract.js';
import { bpmnSuggestions } from './suggestions.js';

export const bpmnDiConverter = defineConverter({
  id: 'bpmn-di',
  names: ['bpmn-di', 'бпмн-ди'],
  title: 'BPMN (DI-раскладка)',
  description: 'AST → BPMN 2.0 XML и DI-раскладка портом bpmn-di-generator.',
  loadRenderer: () => import('./renderer.js').then(module => module.BPMNRenderer),
  suggestions: bpmnSuggestions,
});
