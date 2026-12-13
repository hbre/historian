import { describe, expect, it } from 'vitest';
import {
  clampDetailHeight,
  clickSelection,
  MIN_DETAIL_HEIGHT,
  MIN_LIST_HEIGHT,
  LOAD_MORE_THRESHOLD,
  OVERSCAN_ROWS,
  ROW_HEIGHT,
  indexOfHash,
  nextIndex,
  refClassNames,
  shouldLoadMore,
  visibleRange,
} from '../../src/webview/listModel';

describe('visibleRange (virtualization)', () => {
  const base = { rowHeight: 24, overscan: 0 };

  it('renders nothing for an empty list', () => {
    expect(visibleRange({ scrollTop: 0, viewportHeight: 500, count: 0 })).toEqual({
      first: 0,
      last: 0,
    });
  });

  it('starts at the top with the viewport rows and the default overscan', () => {
    const range = visibleRange({ scrollTop: 0, viewportHeight: 240, count: 1000 });
    expect(range).toEqual({ first: 0, last: 10 + OVERSCAN_ROWS });
  });

  it('covers a partially visible row at the bottom edge', () => {
    // 100 px viewport with 24 px rows: rows 0..4 are touched (ceil(100/24) = 5).
    expect(visibleRange({ ...base, scrollTop: 0, viewportHeight: 100, count: 50 })).toEqual({
      first: 0,
      last: 5,
    });
  });

  it('skips rows above the viewport', () => {
    // scrollTop 240 is exactly the start of row 10; viewport shows rows 10..14.
    expect(visibleRange({ ...base, scrollTop: 240, viewportHeight: 100, count: 50 })).toEqual({
      first: 10,
      last: 15,
    });
  });

  it('applies the overscan on both sides and clamps to the list', () => {
    const range = visibleRange({
      scrollTop: 240,
      viewportHeight: 100,
      count: 16,
      rowHeight: 24,
      overscan: 3,
    });
    expect(range).toEqual({ first: 7, last: 16 });
  });

  it('clamps a scroll position beyond the end to the last window', () => {
    // 100 rows of 24 px in a 240 px viewport: the largest scroll position is 2160.
    const range = visibleRange({
      scrollTop: 1_000_000,
      viewportHeight: 240,
      count: 100,
      rowHeight: 24,
      overscan: 2,
    });
    expect(range).toEqual({ first: 88, last: 100 });
  });

  it('shows the whole list when it fits into the viewport', () => {
    expect(
      visibleRange({ scrollTop: 100000, viewportHeight: 500, count: 20, overscan: 2 }),
    ).toEqual({ first: 0, last: 20 });
  });

  it('treats negative scroll positions as the top', () => {
    expect(visibleRange({ ...base, scrollTop: -50, viewportHeight: 24, count: 10 })).toEqual({
      first: 0,
      last: 1,
    });
  });

  it('uses the fixed row height by default', () => {
    expect(ROW_HEIGHT).toBeGreaterThan(0);
    const range = visibleRange({ scrollTop: ROW_HEIGHT * 100, viewportHeight: 0, count: 500 });
    expect(range.first).toBe(100 - OVERSCAN_ROWS);
  });

  it('keeps the window small for a huge list', () => {
    const range = visibleRange({ scrollTop: 5_000_000, viewportHeight: 800, count: 100_000 });
    expect(range.last - range.first).toBeLessThan(100);
  });
});

describe('shouldLoadMore', () => {
  const loaded = 500;

  it('loads when the last visible row is within the threshold of the loaded end', () => {
    expect(
      shouldLoadMore({
        hasMore: true,
        loading: false,
        loaded,
        lastVisibleIndex: loaded - LOAD_MORE_THRESHOLD,
      }),
    ).toBe(true);
  });

  it('does not load while the last visible row is far from the end', () => {
    expect(
      shouldLoadMore({
        hasMore: true,
        loading: false,
        loaded,
        lastVisibleIndex: loaded - LOAD_MORE_THRESHOLD - 1,
      }),
    ).toBe(false);
  });

  it('never loads when the host reports no more commits', () => {
    expect(
      shouldLoadMore({ hasMore: false, loading: false, loaded, lastVisibleIndex: loaded - 1 }),
    ).toBe(false);
  });

  it('never loads while a request is in flight', () => {
    expect(
      shouldLoadMore({ hasMore: true, loading: true, loaded, lastVisibleIndex: loaded - 1 }),
    ).toBe(false);
  });

  it('respects a custom threshold', () => {
    expect(
      shouldLoadMore({
        hasMore: true,
        loading: false,
        loaded: 10,
        lastVisibleIndex: 5,
        threshold: 0,
      }),
    ).toBe(false);
    expect(
      shouldLoadMore({
        hasMore: true,
        loading: false,
        loaded: 10,
        lastVisibleIndex: 10,
        threshold: 0,
      }),
    ).toBe(true);
  });
});

describe('nextIndex (keyboard navigation)', () => {
  it('returns undefined for an empty list', () => {
    expect(nextIndex(-1, 'ArrowDown', 0)).toBeUndefined();
  });

  it('returns undefined for keys that do not move the selection', () => {
    expect(nextIndex(3, 'Enter', 10)).toBeUndefined();
    expect(nextIndex(3, 'a', 10)).toBeUndefined();
  });

  it('moves down and up one row and clamps at the edges', () => {
    expect(nextIndex(3, 'ArrowDown', 10)).toBe(4);
    expect(nextIndex(3, 'ArrowUp', 10)).toBe(2);
    expect(nextIndex(9, 'ArrowDown', 10)).toBe(9);
    expect(nextIndex(0, 'ArrowUp', 10)).toBe(0);
  });

  it('selects the first row with an arrow key when nothing is selected', () => {
    expect(nextIndex(-1, 'ArrowDown', 10)).toBe(0);
    expect(nextIndex(-1, 'ArrowUp', 10)).toBe(0);
  });

  it('jumps to the first and last row with Home and End', () => {
    expect(nextIndex(5, 'Home', 10)).toBe(0);
    expect(nextIndex(5, 'End', 10)).toBe(9);
  });

  it('moves by a page with PageUp and PageDown and clamps', () => {
    expect(nextIndex(5, 'PageDown', 100, 10)).toBe(15);
    expect(nextIndex(95, 'PageDown', 100, 10)).toBe(99);
    expect(nextIndex(5, 'PageUp', 100, 10)).toBe(0);
    expect(nextIndex(-1, 'PageDown', 100, 10)).toBe(9);
    expect(nextIndex(-1, 'PageUp', 100, 10)).toBe(0);
  });

  it('clamps a selection that is beyond a shrunken list', () => {
    expect(nextIndex(50, 'ArrowDown', 10)).toBe(9);
    expect(nextIndex(50, 'ArrowUp', 10)).toBe(8);
  });
});

describe('refClassNames (ref badges)', () => {
  it('maps the kind to a class', () => {
    expect(refClassNames({ kind: 'branch', name: 'main' })).toBe('ref ref-branch');
    expect(refClassNames({ kind: 'remote', name: 'origin/main' })).toBe('ref ref-remote');
    expect(refClassNames({ kind: 'tag', name: 'v1' })).toBe('ref ref-tag');
    expect(refClassNames({ kind: 'head', name: 'HEAD' })).toBe('ref ref-head');
    expect(refClassNames({ kind: 'stash', name: 'stash@{0}' })).toBe('ref ref-stash');
  });

  it('adds ref-current for the checked-out branch only', () => {
    expect(refClassNames({ kind: 'branch', name: 'main', isCurrent: true })).toBe(
      'ref ref-branch ref-current',
    );
    expect(refClassNames({ kind: 'branch', name: 'dev', isCurrent: false })).toBe('ref ref-branch');
  });
});

describe('indexOfHash', () => {
  const list = [{ hash: 'a' }, { hash: 'b' }];

  it('finds the index or returns -1', () => {
    expect(indexOfHash(list, 'b')).toBe(1);
    expect(indexOfHash(list, 'z')).toBe(-1);
    expect(indexOfHash(list, undefined)).toBe(-1);
  });
});

describe('clickSelection', () => {
  it('selects one commit on a plain click', () => {
    expect(clickSelection(['a', 'b'], 'c', false)).toEqual(['c']);
    expect(clickSelection([], 'c', true)).toEqual(['c']);
  });

  it('adds, replaces and removes the second commit with Cmd/Ctrl', () => {
    expect(clickSelection(['a'], 'b', true)).toEqual(['a', 'b']);
    expect(clickSelection(['a', 'b'], 'c', true)).toEqual(['a', 'c']);
    expect(clickSelection(['a', 'b'], 'a', true)).toEqual(['b']);
    expect(clickSelection(['a'], 'a', true)).toEqual(['a']);
  });
});

describe('clampDetailHeight', () => {
  it('keeps both areas visible', () => {
    expect(clampDetailHeight(200, 600)).toBe(200);
    expect(clampDetailHeight(10, 600)).toBe(MIN_DETAIL_HEIGHT);
    expect(clampDetailHeight(900, 600)).toBe(600 - MIN_LIST_HEIGHT);
    expect(clampDetailHeight(200, 50)).toBe(MIN_DETAIL_HEIGHT);
  });
});
