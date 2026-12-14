// Подсказки флейвора «веб-страница» (`! as html` / `! как веб-страница`).
//
// Словарь строится из `dictionary.js`: теги, атрибуты и значения живут в
// одном месте с конвертером, поэтому подсказка и результат не расходятся.
// Язык выбирает директива: `! as` — английские имена, `! как` — русские
// переводы. Сам конвертер понимает оба написания всегда.

import {
  attributesForTag,
  childrenForTag,
  HTML_ELEMENTS,
  DOCUMENT_TAGS,
  valuesForAttribute,
  VOID_TAGS,
} from './dictionary.js';

const ELEMENT_BY_TAG = new Map(HTML_ELEMENTS.map(element => [element.tag, element]));

function elementOf(tag) {
  return ELEMENT_BY_TAG.get(tag) || { tag, ru: tag, doc: '', docRu: '' };
}

/** Варианты имён тегов на одном языке; повторные имена убираются. */
function tagVariants(tags, language, { child = false } = {}) {
  const seen = new Set();
  const variants = [];

  for (const tag of tags) {
    const element = elementOf(tag);
    const label = language === 'ru' ? element.ru : element.tag;
    if (seen.has(label)) continue;
    seen.add(label);

    variants.push({
      label,
      insert: label,
      doc: language === 'ru' ? element.docRu : element.doc,
      language,
      ...(child ? { child: true } : {}),
    });
  }

  return variants;
}

function attributeVariants(attributes, language) {
  return attributes.map(attribute => ({
    label: '.' + (language === 'ru' ? attribute.ru : attribute.name),
    insert: '.' + (language === 'ru' ? attribute.ru : attribute.name) + ' ',
    doc: language === 'ru' ? attribute.docRu : attribute.doc,
    language,
  }));
}

function flagValues() {
  return [
    { label: 'да', insert: 'да', doc: 'Включено', language: 'ru' },
    { label: 'нет', insert: 'нет', doc: 'Выключено', language: 'ru' },
    { label: 'yes', insert: 'yes', doc: 'On', language: 'en' },
    { label: 'no', insert: 'no', doc: 'Off', language: 'en' },
  ];
}

function enumeratedValues(values) {
  const variants = [];

  for (const item of values) {
    if (item.ru) {
      variants.push({
        label: item.ru, insert: item.ru, doc: item.value, language: 'ru',
      });
    }
    variants.push({
      label: item.value, insert: item.value, doc: item.value,
      language: item.ru ? 'en' : 'both',
    });
  }

  return variants;
}

// Содержимое узла: вложенные теги + свойства. Вложенные теги помечены
// `child: true` — на строке имени (`.`) они не подставляются.
function nodeEntry(tag) {
  const attributes = attributesForTag(tag);
  const children = childrenForTag(tag);

  return {
    blockDoc: '',
    variants: [
      ...attributeVariants(attributes, 'en'),
      ...attributeVariants(attributes, 'ru'),
      ...tagVariants(children, 'en', { child: true }),
      ...tagVariants(children, 'ru', { child: true }),
    ],
  };
}

const nodes = {};
const containers = {};

for (const element of HTML_ELEMENTS) {
  const entry = nodeEntry(element.tag);
  nodes[element.tag] = entry;
  nodes[element.ru] = entry;
  containers[element.tag] = entry;
  containers[element.ru] = entry;
}

// Значения атрибутов — общие для всех тегов: ключ словаря — имя свойства
// вместе с префиксом (`.type` / `.тип`).
const values = {};

for (const element of HTML_ELEMENTS) {
  for (const attribute of attributesForTag(element.tag)) {
    if (values['.' + attribute.name]) continue;

    if (attribute.boolean) {
      values['.' + attribute.name] = { blockDoc: '', variants: flagValues() };
      values['.' + attribute.ru] = values['.' + attribute.name];
      continue;
    }

    const enumerated = valuesForAttribute(attribute.name);
    if (!enumerated) continue;

    const entry = { blockDoc: '', variants: enumeratedValues(enumerated) };
    values['.' + attribute.name] = entry;
    values['.' + attribute.ru] = entry;
  }
}

export const htmlPageSuggestions = {
  // `div = Заголовок .` — по Alt свойства доступны на строке имени.
  afterNameKeys: true,

  root: {
    blockDoc: '',
    variants: [
      ...tagVariants(DOCUMENT_TAGS, 'en'),
      ...tagVariants(DOCUMENT_TAGS, 'ru'),
    ],
  },

  nodes,
  containers,
  values,
};

// Пустые элементы не имеют содержимого: подсказок детей у них нет, но
// словарь всё равно содержит запись (одни атрибуты).
export const HTML_VOID_TAGS = VOID_TAGS;
