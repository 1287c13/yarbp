import { defineConverter } from '../contract.js';
import { htmlPageSuggestions } from './suggestions.js';

export const htmlConverter = defineConverter({
  id: 'html',
  names: ['html', 'веб-страница'],
  title: 'Веб-страница',
  description: 'AST → HTML-страница: разметка ЯРБП как облегчённый HTML.',
  loadRenderer: () => import('./renderer.js').then(module => module.HTMLPageRenderer),
  suggestions: htmlPageSuggestions,
});
