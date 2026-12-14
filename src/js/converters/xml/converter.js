// XML-конвертер остаётся точкой входа для `! as xml` и для тестов, которые
// импортируют класс по этому пути. Сама сериализация переехала в `shared/`:
// её же наследует HTML-конвертер (`converters/html/`).
export { YarbpXMLConverter } from '../shared/xmlConverter.js';
