// Detail area (SPEC F2.3, F3): commit info on the left, file list on the right. The file list is
// virtualized like the commit list, a commit can change many thousands of files.
import { WORKTREE } from '../core/gitArgs';
import type { Commit, FileChange } from '../shared/types';
import type { Avatars } from './avatar';
import { formatDate } from './commitList';
import { FILE_ROW_HEIGHT, fileLabel, shortRevision, statusName } from './detailModel';
import { isListKey, nextIndex, visibleRange } from './listModel';
import type { ContainedInState, Detail } from './state';

export interface DetailViewCallbacks {
  /** Double-click or Enter on a file. */
  onOpen(file: FileChange): void;
  /** Right click or the context menu key on a file. */
  onContextMenu(file: FileChange, x: number, y: number): void;
  /** A parent in the commit info was clicked (SPEC F13.1). */
  onParent(hash: string): void;
  /** "Show" of "Contained in" was clicked (SPEC F13.4). */
  onContainedIn(hash: string): void;
}

const PAGE_ROWS = 10;

export class DetailView {
  private files: readonly FileChange[] = [];
  private cursor = -1;
  /** The author field of the commit that is shown, for the avatar. */
  private author: { value: HTMLElement; email: string } | undefined;
  private readonly content: HTMLElement;
  private readonly header: HTMLElement;
  private readonly scroller: HTMLElement;

  constructor(
    private readonly info: HTMLElement,
    fileList: HTMLElement,
    private readonly avatars: Avatars,
    private readonly callbacks: DetailViewCallbacks,
  ) {
    const doc = info.ownerDocument;
    this.header = doc.createElement('div');
    this.header.className = 'file-header';
    this.scroller = doc.createElement('div');
    this.scroller.className = 'file-scroller';
    this.scroller.tabIndex = 0;
    this.scroller.setAttribute('role', 'listbox');
    this.scroller.setAttribute('aria-label', 'Changed files');
    this.content = doc.createElement('div');
    this.content.className = 'file-content';
    this.scroller.appendChild(this.content);
    fileList.append(this.header, this.scroller);

    this.scroller.addEventListener('scroll', () => this.render());
    this.scroller.addEventListener('keydown', (event) => this.handleKey(event));
    this.scroller.addEventListener('click', (event) => this.mark(this.rowIndex(event)));
    this.scroller.addEventListener('dblclick', (event) => {
      const file = this.files[this.rowIndex(event) ?? -1];
      if (file !== undefined) {
        this.callbacks.onOpen(file);
      }
    });
    this.scroller.addEventListener('contextmenu', (event) => this.handleContextMenu(event));
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this.render()).observe(this.scroller);
    }
  }

  /** Shows the detail of the selection; `commits` supplies the subjects of compared commits. */
  show(detail: Detail, commits: readonly Commit[], containedIn?: ContainedInState): void {
    const files = detail.status === 'ready' ? detail.files : [];
    if (files !== this.files) {
      this.files = files;
      this.cursor = -1;
      this.scroller.scrollTop = 0;
      this.content.style.height = `${files.length * FILE_ROW_HEIGHT}px`;
    }
    this.header.textContent =
      detail.status === 'ready'
        ? `${files.length} changed ${files.length === 1 ? 'file' : 'files'}`
        : '';
    this.showInfo(detail, commits, containedIn);
    this.render();
  }

  /** Shows or removes the image of the author after the images were turned on or off. */
  updateAvatar(): void {
    if (this.author === undefined) {
      return;
    }
    const { value, email } = this.author;
    value.querySelector('.avatar')?.remove();
    if (this.avatars.enabled) {
      value.prepend(this.avatars.createSlot(email));
    }
  }

  private showInfo(
    detail: Detail,
    commits: readonly Commit[],
    containedIn: ContainedInState | undefined,
  ): void {
    this.info.replaceChildren();
    this.author = undefined;
    this.info.scrollTop = 0;
    if (detail.status !== 'ready') {
      const text = {
        none: 'Select a commit to see its details.',
        loading: 'Loading…',
        error: detail.status === 'error' ? detail.message : '',
      }[detail.status];
      this.line(detail.status === 'error' ? 'detail-note error' : 'detail-note', text);
      return;
    }
    const { left, right, details } = detail;
    const describe = (hash: string): string => {
      const subject = commits.find((commit) => commit.hash === hash)?.subject;
      return subject === undefined ? shortRevision(hash) : `${shortRevision(hash)} ${subject}`;
    };
    if (right === WORKTREE) {
      this.line('detail-note', `Comparing ${shortRevision(left)} with the working tree`);
    }
    if (details === undefined) {
      this.line('detail-note', 'Comparing two commits');
      this.field('From', describe(left));
      this.field('To', describe(right));
      return;
    }
    this.field('Commit', details.hash);
    if (details.parents.length > 0) {
      this.parents(details.parents);
    }
    const author = this.field('Author', `${details.author} <${details.authorEmail}>`);
    this.author = { value: author, email: details.authorEmail };
    this.updateAvatar();
    this.field('Date', formatDate(details.authorDate));
    if (
      details.committer !== details.author ||
      details.committerEmail !== details.authorEmail ||
      details.committerDate !== details.authorDate
    ) {
      this.field('Committer', `${details.committer} <${details.committerEmail}>`);
      this.field('Committed', formatDate(details.committerDate));
    }
    if (details.parents.length > 1 && right !== WORKTREE) {
      this.line('detail-note', 'Merge commit: changes against the first parent');
    }
    this.line('detail-message', details.body);
    this.containedIn(details.hash, containedIn);
  }

  /** The parents as links that select the parent (SPEC F13.1). */
  private parents(parents: readonly string[]): void {
    const doc = this.info.ownerDocument;
    const row = this.line('detail-field', '');
    const label = doc.createElement('span');
    label.className = 'detail-label';
    label.textContent = 'Parents';
    const links = doc.createElement('span');
    parents.forEach((parent, i) => {
      if (i > 0) {
        links.appendChild(doc.createTextNode(' '));
      }
      links.appendChild(
        this.link(shortRevision(parent), `Go to ${parent}`, () => this.callbacks.onParent(parent)),
      );
    });
    row.append(label, links);
  }

  /** "Contained in" (SPEC F13.4): a link to ask for it, then the refs. */
  private containedIn(hash: string, state: ContainedInState | undefined): void {
    const doc = this.info.ownerDocument;
    const row = this.line('detail-field', '');
    const label = doc.createElement('span');
    label.className = 'detail-label';
    label.textContent = 'Contained in';
    const value = doc.createElement('span');
    row.append(label, value);
    if (state === undefined || state.hash !== hash) {
      value.appendChild(
        this.link('Show', 'List the branches and tags that contain this commit', () =>
          this.callbacks.onContainedIn(hash),
        ),
      );
    } else if (state.status === 'loading') {
      value.textContent = 'Loading…';
    } else if (state.status === 'error') {
      value.textContent = state.message;
      value.className = 'error';
    } else {
      const groups: [string, string[]][] = [
        ['Branches', state.branches],
        ['Remote branches', state.remotes],
        ['Tags', state.tags],
      ];
      const shown = groups.filter(([, names]) => names.length > 0);
      value.textContent = shown.length === 0 ? 'No branch or tag' : '';
      for (const [title, names] of shown) {
        const group = doc.createElement('div');
        group.textContent = `${title}: ${names.join(', ')}`;
        value.appendChild(group);
      }
    }
  }

  private link(text: string, title: string, run: () => void): HTMLElement {
    const link = this.info.ownerDocument.createElement('a');
    link.href = '#';
    link.className = 'detail-link';
    link.textContent = text;
    link.title = title;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      run();
    });
    return link;
  }

  private line(className: string, text: string): HTMLElement {
    const element = this.info.ownerDocument.createElement('div');
    element.className = className;
    element.textContent = text;
    this.info.appendChild(element);
    return element;
  }

  /** Adds a line with a label and returns the element of the value. */
  private field(name: string, value: string): HTMLElement {
    const row = this.line('detail-field', '');
    const label = this.info.ownerDocument.createElement('span');
    label.className = 'detail-label';
    label.textContent = name;
    const text = this.info.ownerDocument.createElement('span');
    text.textContent = value;
    row.append(label, text);
    return text;
  }

  private render(): void {
    const range = visibleRange({
      scrollTop: this.scroller.scrollTop,
      viewportHeight: this.scroller.clientHeight,
      count: this.files.length,
      rowHeight: FILE_ROW_HEIGHT,
    });
    const rows: HTMLElement[] = [];
    for (let index = range.first; index < range.last; index++) {
      const file = this.files[index];
      if (file !== undefined) {
        rows.push(this.createRow(file, index));
      }
    }
    this.content.replaceChildren(...rows);
  }

  private createRow(file: FileChange, index: number): HTMLElement {
    const doc = this.scroller.ownerDocument;
    const row = doc.createElement('div');
    row.className = 'file-row';
    row.dataset.index = String(index);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(index === this.cursor));
    if (index === this.cursor) {
      row.classList.add('selected');
    }
    row.style.transform = `translateY(${index * FILE_ROW_HEIGHT}px)`;
    row.style.height = `${FILE_ROW_HEIGHT}px`;
    row.title = fileLabel(file);

    const status = doc.createElement('span');
    status.className = `file-status status-${file.status}`;
    status.textContent = file.status;
    status.title = statusName(file.status);
    const path = doc.createElement('span');
    path.className = 'file-path';
    path.textContent = fileLabel(file);
    row.append(status, path);
    if (file.binary === true) {
      const binary = doc.createElement('span');
      binary.className = 'file-binary';
      binary.textContent = 'binary';
      row.appendChild(binary);
    }
    return row;
  }

  private rowIndex(event: Event): number | undefined {
    const target = event.target instanceof Element ? event.target.closest('.file-row') : null;
    return target instanceof HTMLElement ? Number(target.dataset.index) : undefined;
  }

  /**
   * Moves the cursor without replacing the rows: a row replaced between the two clicks of a
   * double-click would swallow the `dblclick` event.
   */
  private mark(index: number | undefined): void {
    if (index === undefined || this.files[index] === undefined) {
      return;
    }
    this.cursor = index;
    for (const row of this.content.children) {
      if (row instanceof HTMLElement) {
        const selected = Number(row.dataset.index) === index;
        row.classList.toggle('selected', selected);
        row.setAttribute('aria-selected', String(selected));
      }
    }
  }

  /** Cursor movement by keyboard: also scrolls the row into view. */
  private moveTo(index: number | undefined): void {
    if (index === undefined || this.files[index] === undefined) {
      return;
    }
    this.mark(index);
    const top = index * FILE_ROW_HEIGHT;
    if (top < this.scroller.scrollTop) {
      this.scroller.scrollTop = top;
    } else if (top + FILE_ROW_HEIGHT > this.scroller.scrollTop + this.scroller.clientHeight) {
      this.scroller.scrollTop = top + FILE_ROW_HEIGHT - this.scroller.clientHeight;
    }
    // Renders the rows of the new scroll position before the next key press.
    this.render();
  }

  private handleKey(event: KeyboardEvent): void {
    if (!isListKey(event.key)) {
      return;
    }
    event.preventDefault();
    if (event.key === 'Enter') {
      const file = this.files[this.cursor];
      if (file !== undefined) {
        this.callbacks.onOpen(file);
      }
      return;
    }
    this.moveTo(nextIndex(this.cursor, event.key, this.files.length, PAGE_ROWS));
  }

  private handleContextMenu(event: MouseEvent): void {
    event.preventDefault();
    let index = this.rowIndex(event);
    let { clientX: x, clientY: y } = event;
    if (index === undefined && event.button !== 2 && this.cursor >= 0) {
      // Context menu key: the event targets the list, not a row.
      index = this.cursor;
      this.moveTo(index);
      const box = this.scroller.getBoundingClientRect();
      x = box.left + 40;
      y = box.top + (index + 1) * FILE_ROW_HEIGHT - this.scroller.scrollTop;
    }
    const file = this.files[index ?? -1];
    if (file !== undefined) {
      this.mark(index);
      this.callbacks.onContextMenu(file, x, y);
    }
  }
}
