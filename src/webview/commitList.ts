// Virtualized commit list: only the rows in view are in the DOM, each positioned by index
// with a fixed row height. Keyboard: ArrowUp/ArrowDown/Home/End/PageUp/PageDown move the
// selection, Enter activates it. The list is DOM only; the index math lives in listModel.ts.
import { laneCount } from '../core/graphLayout';
import { DEFAULT_DISPLAY_OPTIONS } from '../core/displayOptions';
import { DEFAULT_VIEW_OPTIONS, visibleRefs } from '../core/logFilter';
import type { ColumnId, Commit, DisplayOptions, GraphRow, Ref, ViewOptions } from '../shared/types';
import type { Avatars } from './avatar';
import { relativeTimeFormatter } from './displayModel';
import { createGraphSvg, graphWidth, isHeadCommit } from './graphRenderer';
import {
  ROW_HEIGHT,
  clickSelection,
  indexOfHash,
  isListKey,
  nextIndex,
  refClassNames,
  visibleRange,
} from './listModel';

export interface CommitListCallbacks {
  /** The row "Working tree changes" was selected (click or keyboard). */
  onSelectWorkingTree(): void;
  /** The selection changed (click, Cmd/Ctrl-click or arrow keys). */
  onSelect(hashes: string[]): void;
  /** Enter on the selected commit. */
  onActivate(): void;
  /** Right click or the context menu key on a commit; `ref` if it was on one of its badges. */
  onContextMenu(hash: string, x: number, y: number, ref?: Ref): void;
  /** Right click or the context menu key on the row "Working tree changes". */
  onWorkingTreeContextMenu(x: number, y: number): void;
  /** The visible window changed; `lastVisibleIndex` is -1 for an empty list. */
  onWindowChanged(lastVisibleIndex: number): void;
}

const PAGE_ROWS = 10;

/** How often the relative dates are brought up to date. */
const DATE_UPDATE_MS = 60_000;

const relativeTime = relativeTimeFormatter();

/** Formats a Unix timestamp in seconds for the date column. */
export function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export class CommitList {
  private commits: readonly Commit[] = [];
  /** One graph row per commit; empty while the graph is hidden (search). */
  private graphRows: readonly GraphRow[] = [];
  /** Lane count over all loaded rows, the common width of the graph column. */
  private lanes = 0;
  /** Selected hashes; the last one is where the keyboard is. */
  private selected: readonly string[] = [];
  /** The row "Working tree changes" is the first row (SPEC F11); `workingSelected`: it is selected. */
  private workingTree = false;
  private workingSelected = false;
  /** Which ref badges are shown (SPEC F10.5). */
  private view: ViewOptions = DEFAULT_VIEW_OPTIONS;
  /** Which columns are shown, and how the dates look (SPEC F19). */
  private display: DisplayOptions = DEFAULT_DISPLAY_OPTIONS;
  /** Runs only while relative dates are shown. */
  private dateTimer: ReturnType<typeof setInterval> | undefined;
  private frameRequested = false;
  private readonly content: HTMLElement;
  private readonly onScroll = (): void => this.scheduleRender();
  private readonly onKeyDown = (event: KeyboardEvent): void => this.handleKey(event);
  private readonly onClick = (event: MouseEvent): void => this.handleClick(event);
  private readonly onContext = (event: MouseEvent): void => this.handleContextMenu(event);
  private readonly resizeObserver: ResizeObserver | undefined;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly avatars: Avatars,
    private readonly callbacks: CommitListCallbacks,
  ) {
    this.content = viewport.ownerDocument.createElement('div');
    this.content.className = 'commit-list-content';
    viewport.appendChild(this.content);
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'listbox');
    viewport.setAttribute('aria-label', 'Commits');
    viewport.addEventListener('scroll', this.onScroll);
    viewport.addEventListener('keydown', this.onKeyDown);
    viewport.addEventListener('click', this.onClick);
    viewport.addEventListener('contextmenu', this.onContext);
    viewport.setAttribute('aria-multiselectable', 'true');
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.scheduleRender());
      this.resizeObserver.observe(viewport);
    }
  }

  /**
   * Replaces the rows. `graphRows` belongs to `commits` index by index (empty = no graph).
   * `selected` are the hashes of the selected commits.
   */
  setCommits(
    commits: readonly Commit[],
    graphRows: readonly GraphRow[],
    selected: readonly string[] = [],
  ): void {
    this.commits = commits;
    this.graphRows = graphRows;
    this.lanes = laneCount(graphRows);
    this.selected = selected;
    this.content.style.height = `${this.rowCount() * ROW_HEIGHT}px`;
    this.render();
  }

  /** Shows or hides the first row "Working tree changes" and sets whether it is selected. */
  setWorkingTree(present: boolean, selected: boolean): void {
    this.workingTree = present;
    this.workingSelected = present && selected;
    this.content.style.height = `${this.rowCount() * ROW_HEIGHT}px`;
    this.render();
  }

  /** Rows of the list: the commits and, first, the working tree row. Positions count them. */
  private rowCount(): number {
    return this.commits.length + this.offset();
  }

  private offset(): number {
    return this.workingTree ? 1 : 0;
  }

  /** Sets the selection without emitting `onSelect` (e.g. after a refresh). */
  setSelection(selected: readonly string[]): void {
    this.selected = selected;
    this.render();
  }

  /** Hides the badges of the kinds in `view.hiddenLabels`; the commits stay. */
  setView(view: ViewOptions): void {
    if (view.hiddenLabels.join() !== this.view.hiddenLabels.join()) {
      this.view = view;
      this.render();
    }
  }

  /** Lanes of the graph column; 0 while there is no graph. */
  get laneCount(): number {
    return this.lanes;
  }

  /** Hidden columns, relative dates and avatars; the widths are up to the header. */
  setDisplay(display: DisplayOptions): void {
    const { hiddenColumns, relativeDates, gravatar } = this.display;
    const changed =
      display.hiddenColumns.join() !== hiddenColumns.join() ||
      display.relativeDates !== relativeDates ||
      display.gravatar !== gravatar;
    this.display = display;
    if (!changed) {
      return;
    }
    clearInterval(this.dateTimer);
    this.dateTimer =
      display.relativeDates && this.shows('date')
        ? setInterval(() => this.updateDates(), DATE_UPDATE_MS)
        : undefined;
    this.render();
  }

  private shows(column: ColumnId): boolean {
    return !this.display.hiddenColumns.includes(column);
  }

  /** Scrolls the row at this position (the working tree row counts) into view. */
  ensureVisible(index: number): void {
    const top = index * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < this.viewport.scrollTop) {
      this.viewport.scrollTop = top;
    } else if (bottom > this.viewport.scrollTop + this.viewport.clientHeight) {
      this.viewport.scrollTop = bottom - this.viewport.clientHeight;
    }
  }

  /**
   * Scrolls to the commit, centered if it is out of view; does nothing for a commit that is not
   * in the list. The working tree row, if shown, is position 0.
   */
  reveal(hash: string): void {
    const index = indexOfHash(this.commits, hash);
    if (index < 0) {
      return;
    }
    const top = (index + this.offset()) * ROW_HEIGHT;
    const { scrollTop, clientHeight } = this.viewport;
    if (top < scrollTop || top + ROW_HEIGHT > scrollTop + clientHeight) {
      this.viewport.scrollTop = Math.max(0, top - (clientHeight - ROW_HEIGHT) / 2);
    }
    this.render();
  }

  dispose(): void {
    clearInterval(this.dateTimer);
    this.viewport.removeEventListener('scroll', this.onScroll);
    this.viewport.removeEventListener('keydown', this.onKeyDown);
    this.viewport.removeEventListener('click', this.onClick);
    this.viewport.removeEventListener('contextmenu', this.onContext);
    this.resizeObserver?.disconnect();
  }

  private scheduleRender(): void {
    if (this.frameRequested) {
      return;
    }
    this.frameRequested = true;
    requestAnimationFrame(() => {
      this.frameRequested = false;
      this.render();
    });
  }

  private render(): void {
    const range = visibleRange({
      scrollTop: this.viewport.scrollTop,
      viewportHeight: this.viewport.clientHeight,
      count: this.rowCount(),
    });
    const rows: HTMLElement[] = [];
    for (let position = range.first; position < range.last; position++) {
      if (this.isWorkingRow(position)) {
        rows.push(this.createWorkingRow());
        continue;
      }
      const commit = this.commits[position - this.offset()];
      if (commit !== undefined) {
        rows.push(this.createRow(commit, position));
      }
    }
    this.content.replaceChildren(...rows);
    // The callback counts commits only.
    this.callbacks.onWindowChanged(range.last > range.first ? range.last - 1 - this.offset() : -1);
  }

  private isWorkingRow(position: number): boolean {
    return this.workingTree && position === 0;
  }

  private createWorkingRow(): HTMLElement {
    const doc = this.viewport.ownerDocument;
    const row = doc.createElement('div');
    row.className = 'commit-row working-row';
    row.dataset.index = '0';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(this.workingSelected));
    if (this.workingSelected) {
      row.classList.add('selected');
    }
    row.style.transform = 'translateY(0px)';
    row.style.height = `${ROW_HEIGHT}px`;
    if (this.showsGraph()) {
      row.appendChild(this.graphCell(doc));
    }
    row.appendChild(this.textCell(doc, 'cell cell-message', 'Working tree changes'));
    for (const column of ['author', 'date', 'hash'] as const) {
      if (this.shows(column)) {
        row.appendChild(this.textCell(doc, `cell cell-${column}`, ''));
      }
    }
    return row;
  }

  private createRow(commit: Commit, position: number): HTMLElement {
    const index = position - this.offset();
    const doc = this.viewport.ownerDocument;
    const row = doc.createElement('div');
    row.className = 'commit-row';
    row.dataset.index = String(position);
    row.dataset.hash = commit.hash;
    row.setAttribute('role', 'option');
    const selected = this.selected.includes(commit.hash);
    row.setAttribute('aria-selected', String(selected));
    if (selected) {
      row.classList.add('selected');
    }
    row.style.transform = `translateY(${position * ROW_HEIGHT}px)`;
    row.style.height = `${ROW_HEIGHT}px`;

    if (this.showsGraph()) {
      const graph = this.graphCell(doc);
      const graphRow = this.graphRows[index];
      if (graphRow !== undefined) {
        graph.appendChild(createGraphSvg(doc, graphRow, this.lanes, isHeadCommit(commit)));
      }
      row.appendChild(graph);
    }

    const message = doc.createElement('span');
    message.className = 'cell cell-message';
    const shown = new Set(visibleRefs(commit.refs, this.view));
    for (const [i, ref] of commit.refs.entries()) {
      // `data-ref` stays the index in `commit.refs`, which the context menu looks up.
      if (!shown.has(ref)) {
        continue;
      }
      const badge = doc.createElement('span');
      badge.dataset.ref = String(i);
      badge.className = refClassNames(ref);
      badge.textContent = ref.name;
      message.appendChild(badge);
    }
    message.appendChild(doc.createTextNode(commit.subject));
    row.appendChild(message);

    if (this.shows('author')) {
      const author = this.textCell(doc, 'cell cell-author', commit.author);
      if (this.avatars.enabled) {
        author.prepend(this.avatars.createSlot(commit.authorEmail));
      }
      row.appendChild(author);
    }
    if (this.shows('date')) {
      const { relativeDates } = this.display;
      const full = formatDate(commit.authorDate);
      const text = relativeDates ? relativeTime(commit.authorDate, Date.now()) : full;
      const date = this.textCell(doc, 'cell cell-date', text);
      if (relativeDates) {
        date.title = full;
      }
      row.appendChild(date);
    }
    if (this.shows('hash')) {
      row.appendChild(this.textCell(doc, 'cell cell-hash', commit.hash.slice(0, 7)));
    }
    return row;
  }

  /** Brings the relative dates up to date in place, so that nothing else of the rows changes. */
  private updateDates(): void {
    const now = Date.now();
    for (const row of this.content.children) {
      const position = row instanceof HTMLElement ? Number(row.dataset.index) : NaN;
      const commit = this.isWorkingRow(position)
        ? undefined
        : this.commits[position - this.offset()];
      const cell = row.querySelector('.cell-date');
      if (commit !== undefined && cell !== null) {
        const text = relativeTime(commit.authorDate, now);
        if (cell.textContent !== text) {
          cell.textContent = text;
        }
      }
    }
  }

  private showsGraph(): boolean {
    return this.lanes > 0 && this.shows('graph');
  }

  /** An empty graph cell; its automatic width counts until the user sets one (styles.css). */
  private graphCell(doc: Document): HTMLElement {
    const cell = this.textCell(doc, 'cell cell-graph', '');
    cell.style.width = `${graphWidth(this.lanes)}px`;
    return cell;
  }

  private textCell(doc: Document, className: string, text: string): HTMLElement {
    const cell = doc.createElement('span');
    cell.className = className;
    cell.textContent = text;
    return cell;
  }

  private rowIndex(event: Event): number | undefined {
    const target = event.target instanceof Element ? event.target.closest('.commit-row') : null;
    if (!(target instanceof HTMLElement)) {
      return undefined;
    }
    const index = Number(target.dataset.index);
    return Number.isInteger(index) ? index : undefined;
  }

  private handleClick(event: MouseEvent): void {
    const position = this.rowIndex(event);
    if (position !== undefined) {
      this.selectPosition(position, event.metaKey || event.ctrlKey);
    }
  }

  private handleContextMenu(event: MouseEvent): void {
    event.preventDefault();
    let position = this.rowIndex(event);
    let { clientX: x, clientY: y } = event;
    if (position === undefined && event.button !== 2) {
      // Context menu key: the event targets the list, not a row.
      position = this.cursor();
      if (position < 0) {
        return;
      }
      this.ensureVisible(position);
      const box = this.viewport.getBoundingClientRect();
      x = box.left + 40;
      y = box.top + (position + 1) * ROW_HEIGHT - this.viewport.scrollTop;
    }
    if (position !== undefined && this.isWorkingRow(position)) {
      this.callbacks.onWorkingTreeContextMenu(x, y);
      return;
    }
    const commit = position === undefined ? undefined : this.commits[position - this.offset()];
    if (commit !== undefined) {
      const badge = event.target instanceof Element ? event.target.closest('[data-ref]') : null;
      const ref = badge instanceof HTMLElement ? commit.refs[Number(badge.dataset.ref)] : undefined;
      this.callbacks.onContextMenu(commit.hash, x, y, ref);
    }
  }

  /** Position of the row the keyboard moves from, or -1. */
  private cursor(): number {
    if (this.workingSelected) {
      return 0;
    }
    const index = indexOfHash(this.commits, this.selected[this.selected.length - 1]);
    return index < 0 ? -1 : index + this.offset();
  }

  private handleKey(event: KeyboardEvent): void {
    if (!isListKey(event.key)) {
      return;
    }
    event.preventDefault();
    if (event.key === 'Enter') {
      if (this.cursor() >= 0) {
        this.callbacks.onActivate();
      }
      return;
    }
    const next = nextIndex(this.cursor(), event.key, this.rowCount(), PAGE_ROWS);
    if (next !== undefined) {
      this.selectPosition(next, false);
    }
  }

  private selectPosition(position: number, additive: boolean): void {
    if (this.isWorkingRow(position)) {
      this.selected = [];
      this.workingSelected = true;
      this.ensureVisible(position);
      this.render();
      this.callbacks.onSelectWorkingTree();
      return;
    }
    const commit = this.commits[position - this.offset()];
    if (commit === undefined) {
      return;
    }
    // Cmd/Ctrl-click cannot add a commit to the working tree row: it replaces it.
    this.selected = clickSelection(
      this.workingSelected ? [] : this.selected,
      commit.hash,
      additive,
    );
    this.workingSelected = false;
    this.ensureVisible(position);
    this.render();
    this.callbacks.onSelect([...this.selected]);
  }
}
