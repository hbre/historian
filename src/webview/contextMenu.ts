// A context menu inside the webview (SPEC F3.2, F3.3). One menu at a time; it closes on a click
// elsewhere, Escape, scrolling or when the window loses the focus.

export interface MenuItem {
  label: string;
  disabled?: boolean;
  /** A check box entry (View menu); shown with a check mark when `true`. */
  checked?: boolean;
  /** Starts a new group: a line above the entry. */
  separated?: boolean;
  run(): void;
}

let closeOpenMenu: (() => void) | undefined;

export function showContextMenu(doc: Document, x: number, y: number, items: MenuItem[]): void {
  closeOpenMenu?.();
  const view = doc.defaultView;
  if (view === null) {
    return;
  }
  const previous = doc.activeElement;
  const menu = doc.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');

  const buttons = items.map((item) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.checked !== undefined) {
      button.setAttribute('aria-checked', String(item.checked));
      button.classList.add('checkable');
    }
    if (item.separated === true) {
      button.classList.add('separated');
    }
    button.textContent = item.label;
    button.disabled = item.disabled === true;
    button.addEventListener('click', () => {
      close();
      item.run();
    });
    button.addEventListener('mousemove', () => button.focus());
    menu.appendChild(button);
    return button;
  });
  const enabled = buttons.filter((button) => !button.disabled);

  const onPointerDown = (event: Event): void => {
    if (!(event.target instanceof Node) || !menu.contains(event.target)) {
      close();
    }
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const at = enabled.indexOf(doc.activeElement as HTMLButtonElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      close();
    } else if (event.key === 'ArrowDown') {
      enabled[(at + 1) % enabled.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      enabled[(at <= 0 ? enabled.length : at) - 1]?.focus();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  function close(): void {
    if (closeOpenMenu !== close) {
      return;
    }
    closeOpenMenu = undefined;
    menu.remove();
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('wheel', onPointerDown, true);
    view?.removeEventListener('blur', close);
    view?.removeEventListener('resize', close);
    if (previous instanceof HTMLElement) {
      previous.focus();
    }
  }

  doc.body.appendChild(menu);
  menu.addEventListener('keydown', onKeyDown);
  menu.addEventListener('contextmenu', (event) => event.preventDefault());
  // Keep the menu inside the window.
  menu.style.left = `${Math.max(0, Math.min(x, view.innerWidth - menu.offsetWidth))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, view.innerHeight - menu.offsetHeight))}px`;
  closeOpenMenu = close;
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('wheel', onPointerDown, true);
  view.addEventListener('blur', close);
  view.addEventListener('resize', close);
  enabled[0]?.focus();
}
