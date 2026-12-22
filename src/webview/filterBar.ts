// Filter bar and View menu of the toolbar (SPEC F9, F10): the DOM part. The decisions are in
// filterModel.ts; this file reads and writes the controls only.
import { DEFAULT_FILTER, swapRefs } from '../core/logFilter';
import type { LogFilter, SearchField, ViewOptions } from '../shared/types';
import { showContextMenu, type MenuItem } from './contextMenu';
import {
  canClear,
  fieldsOf,
  fieldsShow,
  filterOf,
  rangeOptions,
  refsLabel,
  twoRefs,
  viewMenuEntries,
  withRange,
  withScope,
  type FilterFields,
  type RangeOption,
} from './filterModel';

/** Debounce for the search field in milliseconds. */
const SEARCH_DEBOUNCE_MS = 250;

export interface FilterBarElements {
  scope: HTMLSelectElement;
  range: HTMLSelectElement;
  swap: HTMLButtonElement;
  since: HTMLInputElement;
  until: HTMLInputElement;
  searchField: HTMLSelectElement;
  search: HTMLInputElement;
  regex: HTMLButtonElement;
  matchCase: HTMLButtonElement;
  clear: HTMLButtonElement;
  view: HTMLButtonElement;
}

export interface FilterBarCallbacks {
  /** The current filter and view options (from the state of the webview). */
  current(): { filter: LogFilter; view: ViewOptions; path?: string };
  /** The user changed the filter. */
  onFilter(filter: LogFilter): void;
  /** "Select…" of the branch filter. */
  onPickRefs(): void;
  /** An entry of the View menu was toggled. */
  onView(view: ViewOptions): void;
  /** The entries for columns, dates and avatars, which follow those of the view options. */
  displayItems(): MenuItem[];
}

function pressed(button: HTMLButtonElement): boolean {
  return button.getAttribute('aria-pressed') === 'true';
}

function setPressed(button: HTMLButtonElement, on: boolean): void {
  button.setAttribute('aria-pressed', String(on));
}

export class FilterBar {
  private searchTimer: number | undefined;

  constructor(
    private readonly el: FilterBarElements,
    private readonly callbacks: FilterBarCallbacks,
  ) {
    el.scope.addEventListener('change', () => this.scopeChanged());
    el.range.addEventListener('change', () => {
      const { filter } = callbacks.current();
      callbacks.onFilter(withRange(filter, el.range.value as RangeOption['value']));
    });
    el.swap.addEventListener('click', () =>
      callbacks.onFilter(swapRefs(callbacks.current().filter)),
    );
    for (const input of [el.since, el.until]) {
      input.addEventListener('change', () => this.fieldsChanged());
    }
    el.search.addEventListener('input', () => {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => this.fieldsChanged(), SEARCH_DEBOUNCE_MS);
    });
    el.searchField.addEventListener('change', () => this.fieldsChanged());
    for (const toggle of [el.regex, el.matchCase]) {
      toggle.addEventListener('click', () => {
        setPressed(toggle, !pressed(toggle));
        this.fieldsChanged();
      });
    }
    el.clear.addEventListener('click', () => {
      window.clearTimeout(this.searchTimer);
      this.writeFields(fieldsOf(DEFAULT_FILTER));
      callbacks.onFilter(DEFAULT_FILTER);
    });
    el.view.addEventListener('click', () => this.showViewMenu());
  }

  /** Shows filter and view options; fields that already mean the filter keep their text. */
  render(filter: LogFilter): void {
    const { el } = this;
    const scope = filter.scope;
    const refsOption = el.scope.querySelector<HTMLOptionElement>('option[value="refs"]');
    if (refsOption !== null) {
      refsOption.hidden = scope.kind !== 'refs';
      refsOption.textContent = scope.kind === 'refs' ? refsLabel(scope.refs) : '';
      refsOption.title = scope.kind === 'refs' ? scope.refs.join('\n') : '';
    }
    el.scope.value = scope.kind;

    const pair = twoRefs(scope);
    el.range.hidden = pair === undefined;
    el.swap.hidden = pair === undefined;
    if (pair !== undefined && scope.kind === 'refs') {
      const options = rangeOptions(...pair);
      const key = options.map((o) => o.label).join('\n');
      if (el.range.dataset.key !== key) {
        el.range.dataset.key = key;
        el.range.replaceChildren(
          ...options.map((option) => {
            const element = el.range.ownerDocument.createElement('option');
            element.value = option.value;
            element.textContent = option.label;
            element.title = option.title;
            return element;
          }),
        );
      }
      el.range.value = scope.range ?? 'both';
    }

    const fields = this.readFields();
    const focused = el.search.ownerDocument.activeElement;
    const typing = focused === el.search || focused === el.since || focused === el.until;
    if (!fieldsShow(fields, filter) && !typing) {
      this.writeFields(fieldsOf(filter));
    }
    el.clear.disabled = !canClear(filter);
  }

  private readFields(): FilterFields {
    const { el } = this;
    return {
      since: el.since.value,
      until: el.until.value,
      text: el.search.value,
      field: el.searchField.value as SearchField,
      regex: pressed(el.regex),
      matchCase: pressed(el.matchCase),
    };
  }

  private writeFields(fields: FilterFields): void {
    const { el } = this;
    el.since.value = fields.since;
    el.until.value = fields.until;
    el.search.value = fields.text;
    el.searchField.value = fields.field;
    setPressed(el.regex, fields.regex);
    setPressed(el.matchCase, fields.matchCase);
    this.markDates(undefined);
  }

  private markDates(error: string | undefined): void {
    for (const input of [this.el.since, this.el.until]) {
      input.classList.toggle('invalid', error !== undefined);
      input.title = error ?? '';
    }
  }

  private fieldsChanged(): void {
    window.clearTimeout(this.searchTimer);
    const { filter } = this.callbacks.current();
    let next: LogFilter;
    try {
      next = filterOf(filter, this.readFields());
    } catch (error) {
      // Malformed day or "To" before "From": not sent until it is fixed.
      this.markDates(error instanceof Error ? error.message : String(error));
      return;
    }
    this.markDates(undefined);
    if (!fieldsShow(this.readFields(), filter)) {
      this.callbacks.onFilter(next);
    }
  }

  private scopeChanged(): void {
    const value = this.el.scope.value;
    const { filter } = this.callbacks.current();
    if (value === 'all' || value === 'current') {
      this.callbacks.onFilter(withScope(filter, value));
    } else if (value === 'pick') {
      // Until the host answers, the select shows the current scope again.
      this.el.scope.value = filter.scope.kind;
      this.callbacks.onPickRefs();
    }
  }

  private showViewMenu(): void {
    const { view, path } = this.callbacks.current();
    const box = this.el.view.getBoundingClientRect();
    const items = viewMenuEntries(view, path).map((entry) => ({
      label: entry.label,
      checked: entry.checked,
      disabled: entry.disabled,
      separated: entry.separated,
      run: () => this.callbacks.onView(entry.toggle(this.callbacks.current().view)),
    }));
    showContextMenu(this.el.view.ownerDocument, box.left, box.bottom, [
      ...items,
      ...this.callbacks.displayItems(),
    ]);
  }
}
