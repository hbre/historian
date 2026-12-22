// A question with a list and a filter, like the QuickPick of VS Code. The dialog is modal; Escape
// and a click beside it cancel.
import './quickPick.css';
import { t } from '../../shared/l10n';
import { MAX_TYPED, type QuickPickAnswer, type QuickPickRequest } from '../messages';
import { nextRow, TYPED, visibleRows, type Row } from './quickPickModel';

let closeOpen: (() => void) | undefined;

function create<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function showQuickPick(
  request: QuickPickRequest,
  answer: (message: QuickPickAnswer) => void,
): void {
  closeOpen?.();
  const { id, items, many = false } = request;
  const checked = new Set(items.flatMap((item, at) => (item.picked === true ? [at] : [])));

  const dialog = create('dialog', 'quick-pick');
  dialog.setAttribute('aria-label', request.title);
  const input = create('input', 'quick-pick-input');
  input.type = 'text';
  input.placeholder = request.placeholder;
  input.maxLength = MAX_TYPED;
  input.spellcheck = false;
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'quick-pick-list');
  input.setAttribute('aria-label', request.placeholder);
  const list = create('div', 'quick-pick-list');
  list.id = 'quick-pick-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-multiselectable', String(many));
  const note = create('div', 'quick-pick-note');
  const count = create('span', 'quick-pick-count');
  count.setAttribute('aria-live', 'polite');
  const cancel = create('button', 'quick-pick-button', t('quickPick.cancel'));
  const accept = create('button', 'quick-pick-button primary', t('quickPick.ok'));
  for (const button of [cancel, accept]) {
    button.type = 'button';
  }
  const footer = create('div', 'quick-pick-footer');
  footer.append(count, cancel, accept);
  footer.hidden = !many;
  dialog.append(create('div', 'quick-pick-title', request.title), input, list, note, footer);

  let rows: Row[] = [];
  let active = -1;
  /** The user went into the list with the arrow keys, so Space is for the entry. */
  let navigated = false;

  function setActive(next: number): void {
    list.children[active]?.classList.remove('active');
    active = next;
    const element = list.children[active];
    element?.classList.add('active');
    element?.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', element?.id ?? '');
  }

  function renderChecks(): void {
    rows.forEach(({ index, separator }, at) => {
      if (separator !== true) {
        const on = many ? checked.has(index) : at === active;
        list.children[at]?.setAttribute('aria-selected', String(on));
      }
    });
    count.textContent = t('quickPick.selected', { count: checked.size });
    accept.disabled = checked.size === 0;
  }

  function render(): void {
    const visible = visibleRows(items, input.value, request.typed);
    rows = visible.rows;
    list.replaceChildren(
      ...rows.map((row, at) => {
        const heading = row.separator === true;
        const element = create('div', heading ? 'quick-pick-heading' : 'quick-pick-row');
        element.id = `quick-pick-${at}`;
        element.setAttribute('role', heading ? 'presentation' : 'option');
        element.append(create('span', 'quick-pick-label', row.label));
        if (row.description !== undefined) {
          element.append(create('span', 'quick-pick-description', row.description));
        }
        return element;
      }),
    );
    note.textContent =
      visible.hidden > 0
        ? t('quickPick.more', { count: visible.hidden })
        : rows.length === 0
          ? t('quickPick.none')
          : '';
    note.hidden = note.textContent === '';
    list.scrollTop = 0;
    navigated = false;
    setActive(nextRow(rows, -1, 1));
    renderChecks();
  }

  function close(): void {
    closeOpen = undefined;
    dialog.close();
    dialog.remove();
  }

  function finish(result: Pick<QuickPickAnswer, 'chosen' | 'typed'>): void {
    // A late event of the closed dialog must not answer again.
    if (closeOpen === close) {
      close();
      answer({ type: 'quickPickAnswer', id, ...result });
    }
  }

  /** A click or Space on an entry: toggles it, or takes it if only one can be chosen. */
  function choose(at: number): void {
    const row = rows[at];
    if (row === undefined || row.separator === true) {
      return;
    }
    if (!many) {
      finish(row.index === TYPED ? { typed: row.label } : { chosen: [row.index] });
      return;
    }
    if (!checked.delete(row.index)) {
      checked.add(row.index);
    }
    setActive(at);
    renderChecks();
  }

  function acceptAll(): void {
    if (!many) {
      choose(active);
    } else if (checked.size > 0) {
      finish({ chosen: [...checked] });
    }
  }

  function move(step: 1 | -1): void {
    navigated = true;
    setActive(nextRow(rows, active, step));
    renderChecks();
  }

  dialog.addEventListener('keydown', (event) => {
    // Nothing for the log view behind the dialog.
    event.stopPropagation();
    if (event.isComposing) {
      return;
    }
    const inInput = event.target === input;
    if (event.key === 'Escape') {
      finish({});
    } else if (event.key === 'Enter' && inInput) {
      acceptAll();
    } else if (event.key === 'ArrowDown' && inInput) {
      move(1);
    } else if (event.key === 'ArrowUp' && inInput) {
      move(-1);
    } else if (event.key === ' ' && inInput && many && navigated) {
      choose(active);
    } else {
      return;
    }
    event.preventDefault();
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish({});
  });
  dialog.addEventListener('pointerdown', (event) => {
    // The backdrop and the gaps between the elements both report the dialog itself.
    const box = dialog.getBoundingClientRect();
    const inside =
      event.clientX >= box.left &&
      event.clientX < box.right &&
      event.clientY >= box.top &&
      event.clientY < box.bottom;
    if (event.target === dialog && !inside) {
      finish({});
    }
  });
  dialog.addEventListener('contextmenu', (event) => event.preventDefault());
  // Keeps the focus in the filter.
  list.addEventListener('mousedown', (event) => event.preventDefault());
  list.addEventListener('click', (event) => {
    const element = (event.target as Element).closest('.quick-pick-row');
    if (element !== null) {
      choose([...list.children].indexOf(element));
    }
  });
  input.addEventListener('input', render);
  cancel.addEventListener('click', () => finish({}));
  accept.addEventListener('click', acceptAll);

  closeOpen = close;
  document.body.append(dialog);
  render();
  dialog.showModal();
  input.focus();
}
