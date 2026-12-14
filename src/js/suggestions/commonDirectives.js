import { CONVERTER_DEFINITIONS } from '../converters/registry.js';

// Один English + один Russian алиас на конвертер. Реестр — единственный
// источник: подсказки не могут разойтись с `! как/as` и не показывают
// несколько написаний одного и того же флейвора.
function flavorVariants(language) {
  const variants = [];

  for (const converter of CONVERTER_DEFINITIONS) {
    const english = converter.names.find(name => /[A-Za-z]/.test(name) && !/[А-Яа-яЁё]/.test(name));
    const russian = converter.names.find(name => /[А-Яа-яЁё]/.test(name));
    const label = language === 'ru' ? (russian || english) : (english || russian);
    if (!label) continue;

    const aliases = converter.names.filter(name => name !== label);
    variants.push({
      label,
      insert: label + '\n',
      ...(aliases.length ? { aliases } : {}),
      // Если второго языка нет (OpenAPI), вариант валиден в обоих списках.
      language: russian && english ? language : 'both',
      doc: converter.description || converter.title,
    });
  }

  return variants;
}

export const COMMON_DIRECTIVES = {
  names: [
    { label: 'как', insert: 'как ', doc: 'Значение "как" — здесь вы можете выбрать конвертер' },
    { label: 'as',  insert: 'as ',  doc: 'Value "as" — here you choose the converter' },
    { label: 'импорт', insert: 'импорт ', doc: 'Импорт объекта из файла: импорт <объект> из <файл>' },
    { label: 'import', insert: 'import ', doc: 'Import an object from a file: import <object> from <file> or import <file>' },
    { label: 'разбор-сахара', insert: 'разбор-сахара($0) ', doc: 'Имена свойств и разделитель для сахара: разбор-сахара(<имя или путь>) имя / имя; имя — (поле), путь — (в.о), (в.), (); без скобок — общее правило' },
    { label: 'отключить идентификаторы', insert: 'отключить идентификаторы',
      doc: '`#id` в ключе остаётся частью ключа, а не полем id узла' },
    { label: 'disable ids', insert: 'disable ids',
      doc: 'Keep `#id` inside the key instead of the node id field' },
  ],
  values: {
    'как': {
      blockDoc: 'Здесь вы можете выбрать конвертер',
      variants: flavorVariants('ru'),
    },
    'as': {
      blockDoc: 'Here you choose the converter',
      variants: flavorVariants('en'),
    },
  },
};

// Что можно написать в самом начале документа (вне директивы).
export const DOCUMENT_DIRECTIVES = {
  blockDoc: 'С чего начать документ',
  variants: [
    { label: '! как', insert: '! как ', aliases: ['как'], doc: 'Выбрать конвертер: ! как форма' },
    { label: '! as',  insert: '! as ',  aliases: ['as'],  doc: 'Choose a converter: ! as ui' },
    { label: '! импорт', insert: '! импорт ', doc: 'Импортировать объект из другого файла' },
    { label: '! import', insert: '! import ', aliases: ['import'], doc: 'Import an object from another file' },
    { label: '! разбор-сахара', insert: '! разбор-сахара($0) ',
      doc: 'Имена свойств и разделитель для сахара: ! разбор-сахара(<имя или путь>) имя / имя; имя — (поле), путь — (в.о), (в.), (); без скобок — общее правило' },
    { label: '! отключить идентификаторы', insert: '! отключить идентификаторы',
      doc: '`#id` в ключе остаётся частью ключа, а не полем id узла' },
    { label: '! disable ids', insert: '! disable ids',
      doc: 'Keep `#id` inside the key instead of the node id field' },
  ],
};
