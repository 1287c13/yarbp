// Контракт типового конвертера ЯРБП.

const ID_RE = /^[a-z][a-z0-9-]*$/;
const LATIN_RE = /[A-Za-z]/;
const CYRILLIC_RE = /[А-Яа-яЁё]/;

function nameKey(name) {
  return String(name ?? '').replaceAll(/[\s\-_()]/g, '').toLowerCase();
}

export function defineConverter(definition) {
  const source = definition || {};
  if (!source.id || !ID_RE.test(source.id)) {
    throw new Error('converter: id должен быть kebab-case строкой');
  }
  if (!Array.isArray(source.names) || !source.names.length) {
    throw new Error('converter "' + source.id + '": нужен непустой names[]');
  }

  // Один English-алиас и максимум один Russian. Это не косметика: из names
  // строятся подсказки `! как/as`, и второй синоним сразу раздваивает меню.
  const names = source.names.map(name => String(name ?? ''));
  const latin = names.filter(name => LATIN_RE.test(name) && !CYRILLIC_RE.test(name));
  const cyrillic = names.filter(name => CYRILLIC_RE.test(name));
  if (latin.length !== 1 || cyrillic.length > 1 ||
      names.length !== latin.length + cyrillic.length ||
      new Set(names.map(nameKey)).size !== names.length) {
    throw new Error('converter "' + source.id + '": names — один English и максимум один Russian алиас');
  }

  if (!source.renderer && typeof source.loadRenderer !== 'function') {
    throw new Error('converter "' + source.id + '": нужен renderer или loadRenderer');
  }

  return Object.freeze({
    id: source.id,
    names: Object.freeze(names),
    title: source.title || source.id,
    description: source.description || '',
    renderer: source.renderer || null,
    loadRenderer: typeof source.loadRenderer === 'function'
      ? source.loadRenderer
      : null,
    suggestions: source.suggestions || null,
  });
}
