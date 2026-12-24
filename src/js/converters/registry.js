// Реестр конвертеров ЯРБП.

import { lexerConverter } from './lexer/index.js';
import { astConverter } from './ast/index.js';
import { jsonConverter } from './json/index.js';
import { xmlConverter } from './xml/index.js';
import { htmlConverter } from './html/index.js';
import { protobufConverter } from './protobuf/index.js';
import { uiConverter } from './ui/index.js';
import { xpmConverter } from './xpm/index.js';
import { bpmnDiConverter } from './bpmn-di/index.js';
import { openapiConverter } from './openapi/index.js';
import { jsonSchemaConverter } from './json-schema/index.js';
import { mermaidConverter } from './mermaid/index.js';
import { flexFormsConverter } from './flexforms/index.js';

export const CONVERTER_DEFINITIONS = Object.freeze([
  lexerConverter,
  astConverter,
  jsonConverter,
  xmlConverter,
  htmlConverter,
  protobufConverter,
  uiConverter,
  xpmConverter,
  bpmnDiConverter,
  openapiConverter,
  jsonSchemaConverter,
  mermaidConverter,
  flexFormsConverter,
]);

function converterKey(name) {
  return String(name ?? '').replaceAll(/[\s\-_()]/g, '').toLowerCase();
}

const FlavorMap = new Map(
  CONVERTER_DEFINITIONS.flatMap(converter =>
    converter.names.map(name => [converterKey(name), converter])
  )
);

// Старые имена BPMN-конвертера: разметка и примеры писали `! как БПМН` /
// `! as bpmn`. После замены конвертера `bpmn` на `bpmn-di` (порт
// bpmn-di-generator) имена остаются рабочими и ведут к новому конвертеру.
const LEGACY_FLAVOR_ALIASES = Object.freeze({
  'бпмн': 'bpmn-di',
  'bpmn': 'bpmn-di',
});

for (const [ alias, id ] of Object.entries(LEGACY_FLAVOR_ALIASES)) {
  const converter = CONVERTER_DEFINITIONS.find(item => item.id === id);
  if (converter && !FlavorMap.has(converterKey(alias))) {
    FlavorMap.set(converterKey(alias), converter);
  }
}

export function getConverterById(id) {
  return CONVERTER_DEFINITIONS.find(converter => converter.id === id) || null;
}

export function findConverter(name) {
  return FlavorMap.get(converterKey(name)) || null;
}

// Один import() на конвертер: выбранный рендерер и фоновый prefetch делят результат, поэтому модуль не запрашивается…
const RendererPromises = new WeakMap();

function loadFlavorRenderer(flavorData) {
  if (!flavorData) return Promise.resolve(null);
  if (flavorData.renderer) return Promise.resolve(flavorData.renderer);
  if (typeof flavorData.loadRenderer !== 'function') return Promise.resolve(null);

  let pending = RendererPromises.get(flavorData);
  if (!pending) {
    pending = flavorData.loadRenderer().catch(error => {
      RendererPromises.delete(flavorData);
      throw error;
    });
    RendererPromises.set(flavorData, pending);
  }
  return pending;
}

// Фоновая догрузка остальных конвертеров: параллельно, после первого рендера.
//
// Параллельно, а не по одному: рендерер тянет свои подмодули цепочкой
// (`renderer.js` → `page.js` → `runtime.js` — три уровня), и последовательный
// обход складывал задержки звеньев. При задержке 250 мс до сервера «Форма ТСД»
// (последняя в списке, ~300 КБ) приезжала только через десять секунд после
// старта — то есть клик по ней почти всегда обгонял предзагрузку. Параллельные
// импорты дают всем конвертерам один и тот же старт: их цепочки едут
// одновременно, и весь фон укладывается в три задержки независимо от числа
// флейворов. Модули вычисляются по мере прихода; каждый — отдельная задача
// (десятки миллисекунд), ввод не блокируется.
//
// `exclude` — id уже показанного конвертера; его рендерер не загружаем повторно.
export async function prefetchFlavors(options = {}) {
  const exclude = options && options.exclude ? String(options.exclude) : '';
  const pending = CONVERTER_DEFINITIONS
    .filter(converter => typeof converter.loadRenderer === 'function' &&
      converter.id !== exclude)
    .map(converter => loadFlavorRenderer(converter));

  const settled = await Promise.allSettled(pending);
  return settled.map(result => result.status === 'fulfilled'
    ? { status: 'fulfilled', value: result.value }
    : { status: 'rejected', reason: result.reason });
}

export class YarbpFlavor {
  constructor(flavorDirective) {
    this.flavorName = this.normalizeFlavorName(flavorDirective);
    this.flavorData = FlavorMap.get(this.flavorName);
  }

  /**
   * Класс рендерера: статический для лёгких конвертеров, динамический импорт —
   * для тяжёлых. Выбранный конвертер загружается первым; остальные догружаются
   * в фоне (см. `prefetchFlavors`).
   */
  async loadRenderer() {
    return loadFlavorRenderer(this.flavorData);
  }

  // Директива выбора конвертера: `! как …` / `! as …`.
  static isFlavorDirective(value) {
    return /^\s*(?:as|как)(?=[\s\-_]|$)/i.test(String(value ?? ''));
  }

  // Директива → «сплющенное» имя конвертера: `! как Форма-ТСД` → `форматсд`.
  normalizeFlavorName(directive) {
    const match = String(directive ?? '').match(
      /^\s*(?:as|как)(?=[\s\-_]|$)\s*(.+)$/i);
    if (!match) return undefined;

    const name = match[1].replaceAll(/[\s\-_()]/g, '').toLowerCase();
    return name || undefined;
  }
}
