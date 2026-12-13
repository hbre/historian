// Pure helpers for the commit list: virtualization window, load trigger, keyboard
// navigation and ref badges. No DOM access, so they are testable with Vitest.
import type { Ref, RefKind } from '../shared/types';

/** Fixed row height in CSS pixels (the rows are positioned by index, see commitList.ts). */
export const ROW_HEIGHT = 24;

/** Extra rows rendered above and below the viewport to avoid blank areas while scrolling. */
export const OVERSCAN_ROWS = 10;

/** Load the next block when the last visible row is this close to the loaded end. */
export const LOAD_MORE_THRESHOLD = 50;

export interface VisibleRangeInput {
  scrollTop: number;
  viewportHeight: number;
  count: number;
  rowHeight?: number;
  overscan?: number;
}

/** Half-open index range `[first, last)` of the rows to render. */
export interface IndexRange {
  first: number;
  last: number;
}

/** Computes the rows that must be in the DOM for the current scroll position. */
export function visibleRange(input: VisibleRangeInput): IndexRange {
  const rowHeight = input.rowHeight ?? ROW_HEIGHT;
  const overscan = input.overscan ?? OVERSCAN_ROWS;
  if (input.count <= 0 || rowHeight <= 0) {
    return { first: 0, last: 0 };
  }
  const viewportHeight = Math.max(0, input.viewportHeight);
  // Clamp the scroll position to the last possible position, so that the window stays on the list.
  const maxTop = Math.max(0, input.count * rowHeight - viewportHeight);
  const top = Math.min(Math.max(0, input.scrollTop), maxTop);
  const bottom = top + viewportHeight;
  const first = Math.min(input.count, Math.max(0, Math.floor(top / rowHeight) - overscan));
  const last = Math.min(input.count, Math.max(first, Math.ceil(bottom / rowHeight) + overscan));
  return { first, last };
}

export interface LoadMoreInput {
  /** The host reports that more commits exist. */
  hasMore: boolean;
  /** A block request is already in flight. */
  loading: boolean;
  /** Number of commits currently loaded. */
  loaded: number;
  /** Index of the last row that is visible (or -1 for an empty list). */
  lastVisibleIndex: number;
  threshold?: number;
}

/** `true` if the next block should be requested now. */
export function shouldLoadMore(input: LoadMoreInput): boolean {
  if (!input.hasMore || input.loading) {
    return false;
  }
  const threshold = input.threshold ?? LOAD_MORE_THRESHOLD;
  return input.lastVisibleIndex >= input.loaded - threshold;
}

/** Keys handled by the list. Anything else is left to the browser. */
export type ListKey = 'ArrowUp' | 'ArrowDown' | 'Home' | 'End' | 'PageUp' | 'PageDown' | 'Enter';

const LIST_KEYS: ReadonlySet<string> = new Set<ListKey>([
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Enter',
]);

/** `true` if the key is one of the keys handled by the list. */
export function isListKey(key: string): key is ListKey {
  return LIST_KEYS.has(key);
}

/**
 * Index after a key press, or `undefined` if the key does not move the selection (Enter, unknown keys).
 *
 * `current` is the selected index or -1 (nothing selected). Arrow keys without a selection
 * start at the first row; the result is always clamped to `[0, count - 1]`.
 * `pageSize` is the number of rows moved by PageUp/PageDown.
 */
export function nextIndex(
  current: number,
  key: string,
  count: number,
  pageSize = 10,
): number | undefined {
  if (count <= 0 || !isListKey(key) || key === 'Enter') {
    return undefined;
  }
  const last = count - 1;
  const base = current < 0 ? -1 : Math.min(current, last);
  switch (key) {
    case 'ArrowDown':
      return base < 0 ? 0 : Math.min(last, base + 1);
    case 'ArrowUp':
      return base < 0 ? 0 : Math.max(0, base - 1);
    case 'Home':
      return 0;
    case 'End':
      return last;
    case 'PageDown':
      return base < 0 ? Math.min(last, pageSize - 1) : Math.min(last, base + pageSize);
    case 'PageUp':
      return base < 0 ? 0 : Math.max(0, base - pageSize);
  }
}

/** CSS class names of a ref badge, e.g. `ref ref-branch` (plus `ref-current` for the checked-out branch). */
export function refClassNames(ref: Ref): string {
  const kind: RefKind = ref.kind;
  const classes = ['ref', `ref-${kind}`];
  if (ref.isCurrent === true) {
    classes.push('ref-current');
  }
  return classes.join(' ');
}

/** Index of the commit with this hash, or -1. */
export function indexOfHash(hashes: readonly { hash: string }[], hash: string | undefined): number {
  if (hash === undefined) {
    return -1;
  }
  return hashes.findIndex((item) => item.hash === hash);
}

/**
 * Selection after a click (SPEC F3.1): a plain click selects one commit, Cmd/Ctrl-click adds a
 * second one, replaces the second one or removes one of two. The last entry is the one the
 * keyboard moves from.
 */
export function clickSelection(
  current: readonly string[],
  clicked: string,
  additive: boolean,
): string[] {
  const [first] = current;
  if (!additive || first === undefined) {
    return [clicked];
  }
  if (current.includes(clicked)) {
    return current.length > 1 ? current.filter((hash) => hash !== clicked) : [clicked];
  }
  return [first, clicked];
}

/** Smallest heights of the commit list and of the detail area in CSS pixels. */
export const MIN_LIST_HEIGHT = 3 * ROW_HEIGHT;
export const MIN_DETAIL_HEIGHT = 80;

/** Height of the detail area within `available` pixels (commit list plus detail area). */
export function clampDetailHeight(desired: number, available: number): number {
  return Math.max(MIN_DETAIL_HEIGHT, Math.min(desired, available - MIN_LIST_HEIGHT));
}
