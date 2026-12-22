// Header row of the commit list (SPEC F19.1, F19.2): the titles and the borders that change the
// widths. The cells have the classes of the rows, so the same rules in styles.css lay out both; the
// widths are CSS variables on `body`, so a drag moves header and rows without rendering them again.
import {
  DEFAULT_DISPLAY_OPTIONS,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
} from '../core/displayOptions';
import { t } from '../shared/l10n';
import type { ColumnId, DisplayOptions } from '../shared/types';
import { COLUMNS, resizedWidth } from './displayModel';
import { graphWidth } from './graphRenderer';

export interface ColumnHeaderCallbacks {
  /** The user set the width of a column (end of a drag or key step); `undefined` = default. */
  onWidth(column: ColumnId, width: number | undefined): void;
  /** Right click or the context menu key on the header. */
  onContextMenu(x: number, y: number): void;
}

const KEY_STEP = 10;

export class ColumnHeader {
  private display: DisplayOptions = DEFAULT_DISPLAY_OPTIONS;
  private lanes = 0;
  /** A width that shows already but is not stored: during a drag or until a key is released. */
  private pending: { column: ColumnId; width: number } | undefined;
  private dragging = false;
  /** Where `followList` left the header. */
  private followed = 0;
  private readonly cells = new Map<ColumnId | 'message', HTMLElement>();
  private readonly borders = new Map<ColumnId, HTMLElement>();

  constructor(
    private readonly header: HTMLElement,
    private readonly list: HTMLElement,
    private readonly callbacks: ColumnHeaderCallbacks,
  ) {
    const doc = header.ownerDocument;
    for (const column of COLUMNS) {
      const title = t(`list.column.${column}`);
      const cell = doc.createElement('div');
      cell.className = `cell cell-${column}`;
      const label = doc.createElement('span');
      label.className = 'column-label';
      label.textContent = title;
      // A narrow column (a graph of one lane) cuts the title off.
      label.title = title;
      cell.appendChild(label);
      if (column !== 'message') {
        const border = this.createBorder(column);
        this.borders.set(column, border);
        cell.appendChild(border);
      }
      this.cells.set(column, cell);
      header.appendChild(cell);
    }
    this.cell('graph').hidden = true;

    header.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      callbacks.onContextMenu(event.clientX, event.clientY);
    });
    list.addEventListener('scroll', () => this.followList());
    // The focus on a border outside of the view scrolls the header. The event of `followList` can
    // come a frame later, when the list has moved on: it must not take the list back.
    header.addEventListener('scroll', () => {
      if (header.scrollLeft !== this.followed) {
        list.scrollLeft = header.scrollLeft;
        this.followList();
      }
    });
    // Reports the width without the scroll bar, also when only the scroll bar came or went.
    new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        const scrollBar = list.getBoundingClientRect().width - entry.contentRect.width;
        header.style.setProperty('--scroll-bar', `${Math.max(0, scrollBar)}px`);
        this.followList();
        this.announceWidths();
      }
    }).observe(list);
  }

  /** `lanes` is the lane count of the graph column of the list; 0 = the list shows no graph. */
  update(display: DisplayOptions, lanes: number): void {
    if (display === this.display && lanes === this.lanes) {
      return;
    }
    this.display = display;
    this.lanes = lanes;
    for (const [column, cell] of this.cells) {
      cell.hidden =
        column !== 'message' &&
        (display.hiddenColumns.includes(column) || (column === 'graph' && lanes === 0));
    }
    this.cell('graph').style.width = `${graphWidth(lanes)}px`;
    if (this.pending !== undefined && this.cell(this.pending.column).hidden) {
      this.pending = undefined;
    }
    this.applyWidths();
    this.followList();
  }

  private cell(column: ColumnId | 'message'): HTMLElement {
    const cell = this.cells.get(column);
    if (cell === undefined) {
      throw new Error(`No column ${column}`);
    }
    return cell;
  }

  private followList(): void {
    this.header.scrollLeft = this.list.scrollLeft;
    // Not the value that was set: the browser rounds and limits it.
    this.followed = this.header.scrollLeft;
  }

  private applyWidths(): void {
    const { style } = this.header.ownerDocument.body;
    for (const column of COLUMNS) {
      if (column === 'message') {
        continue;
      }
      const width =
        this.pending?.column === column ? this.pending.width : this.display.widths[column];
      if (width === undefined) {
        style.removeProperty(`--col-${column}`);
      } else {
        style.setProperty(`--col-${column}`, `${width}px`);
      }
    }
    this.announceWidths();
  }

  /** Tells screen readers the widths on the screen. */
  private announceWidths(): void {
    for (const [column, border] of this.borders) {
      const cell = this.cell(column);
      if (!cell.hidden) {
        const { width } = cell.getBoundingClientRect();
        border.setAttribute('aria-valuenow', String(Math.round(width)));
      }
    }
  }

  /**
   * The width a column has on the screen, which a narrow view can make smaller than the stored
   * one, and how much the message can give before it reaches its minimum.
   */
  private measure(column: ColumnId): { width: number; room: number } {
    const message = this.cell('message');
    const minimum = parseFloat(getComputedStyle(message).minWidth);
    return {
      width: this.cell(column).getBoundingClientRect().width,
      room: message.getBoundingClientRect().width - minimum,
    };
  }

  /** The border right of the graph, or left of the other columns: it lies in the gap. */
  private createBorder(column: ColumnId): HTMLElement {
    const border = this.header.ownerDocument.createElement('div');
    border.className = 'column-border';
    border.tabIndex = 0;
    border.dataset.column = column;
    border.setAttribute('role', 'separator');
    border.setAttribute('aria-orientation', 'vertical');
    border.setAttribute('aria-label', t(`list.columnWidth.${column}`));
    border.setAttribute('aria-valuemin', String(MIN_COLUMN_WIDTH));
    border.setAttribute('aria-valuemax', String(MAX_COLUMN_WIDTH));
    // Moving the border to the right makes the graph wider and the other columns narrower.
    const direction = column === 'graph' ? 1 : -1;

    border.addEventListener('pointerdown', (event) => {
      // Ctrl and a click opens the context menu on macOS.
      if (event.button !== 0 || event.ctrlKey) {
        return;
      }
      event.preventDefault();
      this.store();
      this.dragging = true;
      border.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const { width, room } = this.measure(column);
      const move = (moved: PointerEvent): void => {
        const wanted = width + direction * (moved.clientX - startX);
        this.preview(column, resizedWidth(wanted, width, room));
      };
      const end = (): void => {
        border.removeEventListener('pointermove', move);
        border.removeEventListener('lostpointercapture', end);
        this.dragging = false;
        this.store();
      };
      border.addEventListener('pointermove', move);
      border.addEventListener('lostpointercapture', end);
    });
    border.addEventListener('dblclick', () => {
      this.pending = undefined;
      if (this.display.widths[column] !== undefined) {
        this.callbacks.onWidth(column, undefined);
      }
    });

    border.addEventListener('keydown', (event) => {
      // `Alt+Left` and `Alt+Right` go through the history.
      const modified = event.altKey || event.ctrlKey || event.metaKey;
      if (modified || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) {
        return;
      }
      event.preventDefault();
      if (this.dragging) {
        return;
      }
      const { width, room } = this.measure(column);
      const step = direction * (event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP);
      const next = resizedWidth(width + step, width, room);
      if (next !== undefined) {
        this.preview(column, next);
      }
    });
    // A key that is held down repeats `keydown`; the width is stored once, when it is released.
    const keysDone = (): void => {
      if (!this.dragging) {
        this.store();
      }
    };
    border.addEventListener('keyup', keysDone);
    border.addEventListener('blur', keysDone);
    return border;
  }

  /** Shows a width without storing it; `undefined` = the stored one. */
  private preview(column: ColumnId, width: number | undefined): void {
    // The column can disappear during a drag: a search hides the graph, another view a column.
    if (this.cell(column).hidden) {
      return;
    }
    this.pending = width === undefined ? undefined : { column, width };
    this.applyWidths();
  }

  private store(): void {
    const { pending } = this;
    this.pending = undefined;
    if (pending !== undefined && this.display.widths[pending.column] !== pending.width) {
      this.callbacks.onWidth(pending.column, pending.width);
    }
  }
}
