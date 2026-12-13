// Virtualized commit list: only the rows in view are in the DOM, each positioned by index
// with a fixed row height. Keyboard: ArrowUp/ArrowDown/Home/End/PageUp/PageDown move the
// selection, Enter activates it. The list is DOM only; the index math lives in listModel.ts.
import { laneCount } from '../core/graphLayout';
import type { Commit, GraphRow } from '../shared/types';
import { createGraphSvg, graphWidth, isHeadCommit } from './graphRenderer';
import {
  ROW_HEIGHT,
  indexOfHash,
  isListKey,
  nextIndex,
  refClassNames,
  visibleRange,
} from './listModel';

export interface CommitListCallbacks {
  /** The selection moved to this commit (click or arrow keys). */
  onSelect(hash: string): void;
  /** Enter on the selected commit. */
  onActivate(hash: string): void;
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
  private selectedIndex = -1;
  private frameRequested = false;
  private readonly content: HTMLElement;
  private readonly onScroll = (): void => this.scheduleRender();
  private readonly onKeyDown = (event: KeyboardEvent): void => this.handleKey(event);
  private readonly onClick = (event: MouseEvent): void => this.handleClick(event);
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
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.scheduleRender());
      this.resizeObserver.observe(viewport);
    }
  }

  /**
   * Replaces the rows. `graphRows` belongs to `commits` index by index (empty = no graph).
   * `selectedHash` is selected if it is in the list.
   */
  setCommits(
    commits: readonly Commit[],
    graphRows: readonly GraphRow[],
    selectedHash?: string,
  ): void {
    this.commits = commits;
    this.graphRows = graphRows;
    this.lanes = laneCount(graphRows);
    this.selectedIndex = indexOfHash(commits, selectedHash);
    this.content.style.height = `${commits.length * ROW_HEIGHT}px`;
    this.render();
  }

  /** Sets the selection without emitting `onSelect` (e.g. after a refresh). */
  setSelectedHash(hash: string | undefined): void {
    this.selectedIndex = indexOfHash(this.commits, hash);
    this.render();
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
    row.setAttribute('aria-selected', String(index === this.selectedIndex));
    if (index === this.selectedIndex) {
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
    for (const ref of commit.refs) {
      const badge = doc.createElement('span');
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

  private handleClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target.closest('.commit-row') : null;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const index = Number(target.dataset.index);
    if (Number.isInteger(index)) {
      this.select(index);
    }
  }

  private handleKey(event: KeyboardEvent): void {
    if (!isListKey(event.key)) {
      return;
    }
    event.preventDefault();
    if (event.key === 'Enter') {
      const commit = this.commits[this.selectedIndex];
      if (commit !== undefined) {
        this.callbacks.onActivate(commit.hash);
      }
      return;
    }
    const next = nextIndex(this.selectedIndex, event.key, this.commits.length, PAGE_ROWS);
    if (next !== undefined) {
      this.select(next);
    }
  }

  private select(index: number): void {
    const commit = this.commits[index];
    if (commit === undefined) {
      return;
    }
    this.selectedIndex = index;
    this.ensureVisible(index);
    this.render();
    this.callbacks.onSelect(commit.hash);
  }
}
