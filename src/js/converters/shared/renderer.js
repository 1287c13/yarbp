/**
 * Полоса действий панели результата (`#render-toolbar`).
 *
 * Кнопки выгрузки раньше висели абсолютом поверх предпросмотра: на узкой панели
 * они наезжали на схему BPMN и на рамку ТСД, а при прокрутке уезжали вместе с
 * содержимым. Теперь у панели результата своя строка — как у панели кода, — и
 * рендерер кладёт кнопки в неё: содержимое начинается ниже и ничего не
 * перекрывает.
 *
 * В полосе две группы: слева действия рендерера (`#render-actions`), справа
 * глобальные переключатели редактора (`#render-globals`: тема, раскладка,
 * ссылка на исходники, «Настройки»). Возвращается группа действий, потому что
 * `cleanupRenderer` при смене флейвора чистит только её — переключатели
 * остаются на месте.
 */
export function renderToolbar(renderTextarea) {
  const pane = renderTextarea && renderTextarea.closest
    ? renderTextarea.closest('#render-pane')
    : null;
  if (!pane) return null;

  let bar = pane.querySelector('#render-toolbar');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'pane-toolbar';
    bar.id = 'render-toolbar';
    pane.insertBefore(bar, pane.firstChild);
  }

  let actions = bar.querySelector('#render-actions');
  if (!actions) {
    // Страховка для разметки без групп (старая страница, стенд-фикстура):
    // группа действий создаётся на месте.
    actions = document.createElement('div');
    actions.className = 'pane-toolbar-actions';
    actions.id = 'render-actions';
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', 'Действия с результатом');
    bar.insertBefore(actions, bar.firstChild);
  }
  return actions;
}

/**
 * Кнопка полосы действий: один вид на все выгрузки (`.pane-btn`). Разметку
 * кнопки задаёт рендерер — здесь только общие атрибуты и класс стиля.
 */
export function paneButton({ className, label, title, ariaLabel, icon }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pane-btn ' + className;
  if (label) button.textContent = label;
  if (icon) button.innerHTML = icon;
  if (title) button.title = title;
  button.setAttribute('aria-label', ariaLabel || title || label || '');
  return button;
}

/** Иконка скачивания — общая для конвертеров, у которых есть выгрузка файла. */
export const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/></svg>';

/** Скачать текст как файл — общая выгрузка всех рендереров. */
export function saveFile(text, fileName, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export class YarbpBasicRenderer {
  constructor(lexer, parser, renderTextarea, renderHighlightDiv, syncRenderScroll) {
    this.lexer = lexer;
    this.parser = parser;
    this.renderTextarea = renderTextarea;
    this.renderHighlightDiv = renderHighlightDiv;
    this.syncRenderScroll = syncRenderScroll;
  };

  call() {
    this.render();
  }

  /** Куда класть кнопки выгрузки: строка действий над содержимым панели. */
  toolbar() {
    return renderToolbar(this.renderTextarea);
  }

  render() {
    this.renderTextarea.value = '';
    this.renderHighlightDiv.innerHTML = 'Basic renderer is not for real use, inherit it.';
    this.syncRenderScroll();
  };
}
