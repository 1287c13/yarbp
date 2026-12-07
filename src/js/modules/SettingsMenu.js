// Меню «Настройки» — попап из шестерёнки в полосе действий результата.
//
// Кнопка и разметка попапа лежат в `index.html`, как и остальные контролы;
// модуль отвечает только за поведение: открыть/закрыть, поставить попап у
// кнопки, закрыть по Escape и по клику мимо. Содержимое (сейчас — блок
// «Обновление приложения») живёт своей жизнью: `onOpen` — единственный повод
// для него что-то проверить, потому что меню открывают по делу, а не по
// таймеру (см. modules/AppUpdate.js).
//
// Почему `fixed`: `#render-pane` обрезает наезжающие элементы (`overflow:
// hidden`), а попап шире полосы кнопок. Вниз он раскрывается, когда под
// кнопкой есть место; в вертикальной раскладке полоса контролов стоит у
// нижнего края окна, и попап идёт вверх — иначе он ушёл бы за край.

export class SettingsMenu {
  constructor({ button = null, popup = null, onOpen = null } = {}) {
    this.button = button;
    this.popup = popup;
    this.onOpen = onOpen;
    // Обёртка `.settings` вокруг кнопки и попапа: клик внутри неё меню не
    // закрывает — иначе кнопка закрывала бы то, что сама же открыла.
    this.root = button && button.closest ? button.closest('.settings') : null;
    this.isOpen = false;
  }

  start() {
    if (!this.button || !this.popup) return;

    this.button.addEventListener('click', () => this.toggle());

    this.popup.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      this.close();
      this.button.focus();
    });

    document.addEventListener('click', (event) => {
      if (!this.isOpen) return;
      if (this.root && this.root.contains(event.target)) return;
      this.close();
    });

    // Раскладка привязана к кнопке: при изменении окна попап пересчитывается,
    // а не остаётся висеть над старым местом.
    window.addEventListener('resize', () => {
      if (this.isOpen) this.place();
    });
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    this.isOpen = true;
    this.popup.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.place();

    if (typeof this.onOpen !== 'function') return;
    try {
      this.onOpen();
    } catch (error) {
      console.error('[settings] open hook failed:', error);
    }
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.popup.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  /** Поставить попап у кнопки: от её правого края влево, но в окно обязан влезть. */
  place() {
    const rect = this.button.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const width = this.popup.offsetWidth;
    const height = this.popup.offsetHeight;

    const left = Math.round(Math.max(margin,
      Math.min(rect.right - width, window.innerWidth - width - margin)));

    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    // Вниз — привычно; вверх — когда снизу не помещается.
    const openUp = height > below && above > below;
    const top = openUp
      ? Math.round(Math.max(margin, rect.top - gap - height))
      : Math.round(rect.bottom + gap);

    this.popup.style.top = top + 'px';
    this.popup.style.left = left + 'px';
    // Высота ограничена не только окном, но и свободным местом с той стороны,
    // куда попап раскрылся: иначе он прокручивался бы целиком.
    this.popup.style.maxHeight = Math.max(160, openUp ? above : below) + 'px';
  }
}
