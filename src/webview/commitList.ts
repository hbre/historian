// Virtualized commit list: only the rows in view are in the DOM, each positioned by index
// with a fixed row height. Keyboard: ArrowUp/ArrowDown/Home/End/PageUp/PageDown move the
// selection, Enter activates it. The list is DOM only; the index math lives in listModel.ts.
import { laneCount } from '../core/graphLayout';
import { DEFAULT_VIEW_OPTIONS, visibleRefs } from '../core/logFilter';
import type { Commit, GraphRow, Ref, ViewOptions } from '../shared/types';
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
  /** The selection changed (click, Cmd/Ctrl-click or arrow keys). */
  onSelect(hashes: string[]): void;
  /** Enter on the selected commit. */
  onActivate(): void;
  /** Right click or the context menu key on a commit; `ref` if it was on one of its badges. */
  onContextMenu(hash: string, x: number, y: number, ref?: Ref): void;
  /** The visible window changed; `lastVisibleIndex` is -1 for an empty list. */
  onWindowChanged(lastVisibleIndex: number): void;
}

const PAGE_ROWS = 10;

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
  /** Which ref badges are shown (SPEC F10.5). */
  private view: ViewOptions = DEFAULT_VIEW_OPTIONS;
  private frameRequested = false;
  private readonly content: HTMLElement;
  private readonly onScroll = (): void => this.scheduleRender();
  private readonly onKeyDown = (event: KeyboardEvent): void => this.handleKey(event);
  private readonly onClick = (event: MouseEvent): void => this.handleClick(event);
  private readonly onContext = (event: MouseEvent): void => this.handleContextMenu(event);
  private readonly resizeObserver: ResizeObserver | undefined;

  constructor(
    private readonly viewport: HTMLElement,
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
    this.content.style.height = `${commits.length * ROW_HEIGHT}px`;
    this.render();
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

  /** Scrolls the row with this index into view. */
  ensureVisible(index: number): void {
    const top = index * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < this.viewport.scrollTop) {
      this.viewport.scrollTop = top;
    } else if (bottom > this.viewport.scrollTop + this.viewport.clientHeight) {
      this.viewport.scrollTop = bottom - this.viewport.clientHeight;
    }
  }

  dispose(): void {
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
      count: this.commits.length,
    });
    const rows: HTMLElement[] = [];
    for (let index = range.first; index < range.last; index++) {
      const commit = this.commits[index];
      if (commit !== undefined) {
        rows.push(this.createRow(commit, index));
      }
    }
    this.content.replaceChildren(...rows);
    this.callbacks.onWindowChanged(range.last > range.first ? range.last - 1 : -1);
  }

  private createRow(commit: Commit, index: number): HTMLElement {
    const doc = this.viewport.ownerDocument;
    const row = doc.createElement('div');
    row.className = 'commit-row';
    row.dataset.index = String(index);
    row.dataset.hash = commit.hash;
    row.setAttribute('role', 'option');
    const selected = this.selected.includes(commit.hash);
    row.setAttribute('aria-selected', String(selected));
    if (selected) {
      row.classList.add('selected');
    }
    row.style.transform = `translateY(${index * ROW_HEIGHT}px)`;
    row.style.height = `${ROW_HEIGHT}px`;

    if (this.lanes > 0) {
      const graph = doc.createElement('span');
      graph.className = 'cell cell-graph';
      graph.style.width = `${graphWidth(this.lanes)}px`;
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

    row.appendChild(this.textCell(doc, 'cell cell-author', commit.author));
    row.appendChild(this.textCell(doc, 'cell cell-date', formatDate(commit.authorDate)));
    row.appendChild(this.textCell(doc, 'cell cell-hash', commit.hash.slice(0, 7)));
    return row;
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
    const index = this.rowIndex(event);
    if (index !== undefined) {
      this.select(index, event.metaKey || event.ctrlKey);
    }
  }

  private handleContextMenu(event: MouseEvent): void {
    event.preventDefault();
    let index = this.rowIndex(event);
    let { clientX: x, clientY: y } = event;
    if (index === undefined && event.button !== 2) {
      // Context menu key: the event targets the list, not a row.
      index = this.cursor();
      if (index < 0) {
        return;
      }
      this.ensureVisible(index);
      const box = this.viewport.getBoundingClientRect();
      x = box.left + 40;
      y = box.top + (index + 1) * ROW_HEIGHT - this.viewport.scrollTop;
    }
    const commit = index === undefined ? undefined : this.commits[index];
    if (commit !== undefined) {
      const badge = event.target instanceof Element ? event.target.closest('[data-ref]') : null;
      const ref = badge instanceof HTMLElement ? commit.refs[Number(badge.dataset.ref)] : undefined;
      this.callbacks.onContextMenu(commit.hash, x, y, ref);
    }
  }

  /** Index of the commit the keyboard moves from, or -1. */
  private cursor(): number {
    return indexOfHash(this.commits, this.selected[this.selected.length - 1]);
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
    const next = nextIndex(this.cursor(), event.key, this.commits.length, PAGE_ROWS);
    if (next !== undefined) {
      this.select(next, false);
    }
  }

  private select(index: number, additive: boolean): void {
    const commit = this.commits[index];
    if (commit === undefined) {
      return;
    }
    this.selected = clickSelection(this.selected, commit.hash, additive);
    this.ensureVisible(index);
    this.render();
    this.callbacks.onSelect([...this.selected]);
  }
}
