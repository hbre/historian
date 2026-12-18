import { describe, expect, it } from 'vitest';
import type { LogFilter, LogScope, Ref, ViewOptions } from '../../src/shared/types';
import {
  DEFAULT_FILTER,
  DEFAULT_VIEW_OPTIONS,
  dateRange,
  endOfLocalDay,
  graphParents,
  isFilterActive,
  isGraphVisible,
  logOptions,
  normalizeView,
  parseLogFilter,
  parseViewOptions,
  sameFilter,
  startOfLocalDay,
  startRevisions,
  swapRefs,
  validateFilter,
  visibleRefs,
} from '../../src/core/logFilter';

const view = (patch: Partial<ViewOptions> = {}): ViewOptions => ({
  ...DEFAULT_VIEW_OPTIONS,
  ...patch,
});
const filter = (patch: Partial<LogFilter> = {}): LogFilter => ({ ...DEFAULT_FILTER, ...patch });
const search = (text: string, extra: Partial<NonNullable<LogFilter['search']>> = {}) => ({
  text,
  field: 'message' as const,
  regex: false,
  matchCase: false,
  ...extra,
});

describe('date range', () => {
  it('covers whole local days, both inclusive', () => {
    const { since, until } = dateRange('2024-03-10', '2024-03-12');
    expect(since).toBe(new Date(2024, 2, 10, 0, 0, 0).getTime() / 1000);
    expect(until).toBe(new Date(2024, 2, 12, 23, 59, 59).getTime() / 1000);
  });

  it('is one whole day when From and To are the same', () => {
    const { since, until } = dateRange('2024-06-01', '2024-06-01');
    expect(until! - since!).toBe(86399);
  });

  it('copes with days of 23 or 25 hours (DST) and month ends', () => {
    expect(endOfLocalDay(2024, 12, 31)).toBe(new Date(2025, 0, 1).getTime() / 1000 - 1);
    expect(endOfLocalDay(2024, 2, 29)).toBe(startOfLocalDay(2024, 3, 1) - 1);
    for (const [m, d] of [
      [3, 31],
      [10, 27],
    ] as const) {
      const start = startOfLocalDay(2024, m, d);
      expect(endOfLocalDay(2024, m, d)).toBe(startOfLocalDay(2024, m, d + 1) - 1);
      expect(start).toBeLessThan(endOfLocalDay(2024, m, d));
    }
  });

  it('allows each end to be missing', () => {
    expect(dateRange('2024-01-01', undefined)).toEqual({ since: startOfLocalDay(2024, 1, 1) });
    expect(dateRange('', '2024-01-01')).toEqual({ until: endOfLocalDay(2024, 1, 1) });
    expect(dateRange(undefined, '  ')).toEqual({});
  });

  it('clamps days before 1970 and returns an empty range when "To" is before the epoch', () => {
    expect(dateRange('1960-05-01', '1999-01-01').since).toBe(0);
    expect(dateRange('1960-05-01', undefined)).toEqual({ since: 0 });
    expect(dateRange(undefined, '1960-05-01')).toEqual({ empty: true });
    expect(dateRange('1950-01-01', '1960-05-01')).toEqual({ empty: true });
  });

  it('rejects malformed days, impossible days and To before From', () => {
    expect(() => dateRange('1.2.2024', undefined)).toThrow(/YYYY-MM-DD/);
    expect(() => dateRange('2024-02-30', undefined)).toThrow(/calendar/);
    expect(() => dateRange('2024-05-02', '2024-05-01')).toThrow(/before/);
  });
});

describe('validateFilter and isFilterActive', () => {
  it('accepts the default and reports it as inactive', () => {
    expect(validateFilter(DEFAULT_FILTER)).toBe(DEFAULT_FILTER);
    expect(isFilterActive(DEFAULT_FILTER)).toBe(false);
    expect(isFilterActive(filter({ search: search('  ') }))).toBe(false);
  });

  it('reports scope, dates and search as active', () => {
    expect(isFilterActive(filter({ scope: { kind: 'current' } }))).toBe(true);
    expect(isFilterActive(filter({ since: 1 }))).toBe(true);
    expect(isFilterActive(filter({ until: 1 }))).toBe(true);
    expect(isFilterActive(filter({ search: search('x') }))).toBe(true);
  });

  it('rejects empty selections, option-like refs and ranges without two refs', () => {
    expect(() => validateFilter(filter({ scope: { kind: 'refs', refs: [] } }))).toThrow();
    expect(() => validateFilter(filter({ scope: { kind: 'refs', refs: ['--all'] } }))).toThrow(
      /Invalid ref/,
    );
    expect(() =>
      validateFilter(filter({ scope: { kind: 'refs', refs: ['refs/heads/a'], range: 'exclude' } })),
    ).toThrow(/two refs/);
    expect(() =>
      validateFilter(
        filter({ scope: { kind: 'refs', refs: ['a', 'b', 'c'], range: 'symmetric' } }),
      ),
    ).toThrow(/two refs/);
  });

  it('rejects since after until and negative times', () => {
    expect(() => validateFilter(filter({ since: 10, until: 5 }))).toThrow();
    expect(() => validateFilter(filter({ since: -1 }))).toThrow();
  });
});

describe('startRevisions', () => {
  const refs = (
    range?: 'both' | 'exclude' | 'symmetric',
    list = ['refs/heads/a', 'refs/heads/b'],
  ) => filter({ scope: { kind: 'refs', refs: list, range } });

  it('lists the refs for both histories', () => {
    expect(startRevisions(refs())).toEqual(['refs/heads/a', 'refs/heads/b']);
    expect(startRevisions(refs('both'))).toEqual(['refs/heads/a', 'refs/heads/b']);
    expect(startRevisions(refs(undefined, ['refs/tags/v1']))).toEqual(['refs/tags/v1']);
  });

  it('maps A..B to B and ^A', () => {
    expect(startRevisions(refs('exclude'))).toEqual(['refs/heads/b', '^refs/heads/a']);
  });

  it('maps A...B to both tips and ^base for every merge base', () => {
    expect(startRevisions(refs('symmetric'), ['b1', 'b2'])).toEqual([
      'refs/heads/a',
      'refs/heads/b',
      '^b1',
      '^b2',
    ]);
    expect(startRevisions(refs('symmetric'))).toEqual(['refs/heads/a', 'refs/heads/b']);
  });

  it('refuses scopes that are not a selection', () => {
    expect(() => startRevisions(DEFAULT_FILTER)).toThrow();
  });

  it('swaps A and B', () => {
    const swapped = swapRefs(refs('exclude'));
    expect(startRevisions(swapped)).toEqual(['refs/heads/a', '^refs/heads/b']);
    expect(swapRefs(DEFAULT_FILTER)).toBe(DEFAULT_FILTER);
  });
});

describe('logOptions', () => {
  it('is empty without filter and options', () => {
    expect(logOptions(DEFAULT_FILTER, DEFAULT_VIEW_OPTIONS, undefined)).toEqual({});
  });

  it('maps dates and passes the Git version decision', () => {
    expect(logOptions(filter({ since: 5, until: 9 }), view(), undefined)).toEqual({
      since: 5,
      sinceAsFilter: true,
      until: 9,
    });
    expect(logOptions(filter({ since: 5 }), view(), undefined, false).sinceAsFilter).toBe(false);
  });

  it('splits a message search into terms and keeps a regex whole', () => {
    expect(
      logOptions(filter({ search: search('fix "two words"') }), view(), undefined).search,
    ).toEqual({ field: 'message', terms: ['fix', 'two words'], regex: false, matchCase: false });
    expect(
      logOptions(
        filter({ search: search('a b', { regex: true, matchCase: true }) }),
        view(),
        undefined,
      ).search,
    ).toEqual({ field: 'message', terms: ['a b'], regex: true, matchCase: true });
  });

  it('keeps the whole text for author and committer', () => {
    for (const field of ['author', 'committer'] as const) {
      expect(
        logOptions(filter({ search: search('Ada Lovelace', { field }) }), view(), undefined).search,
      ).toEqual({ field, terms: ['Ada Lovelace'], regex: false, matchCase: false });
    }
  });

  it('keeps the author: prefix of the message field', () => {
    expect(
      logOptions(filter({ search: search('author: Ada L') }), view(), undefined).search,
    ).toEqual({ field: 'author', terms: ['Ada L'], regex: false, matchCase: false });
  });

  it('maps the view options', () => {
    expect(
      logOptions(
        DEFAULT_FILTER,
        view({ firstParent: true, noMerges: true, labeledOnly: true }),
        undefined,
      ),
    ).toEqual({ firstParent: true, noMerges: true, simplifyByDecoration: true });
  });

  it('follows renames only with a path', () => {
    const v = view({ followRenames: true });
    expect(logOptions(DEFAULT_FILTER, v, undefined).follow).toBeUndefined();
    expect(logOptions(DEFAULT_FILTER, v, 'a.txt').follow).toBe(true);
    expect(logOptions(DEFAULT_FILTER, view(), 'a.txt').follow).toBeUndefined();
  });
});

describe('isGraphVisible', () => {
  it('is visible for scope, first parent and labeled only', () => {
    expect(isGraphVisible(DEFAULT_FILTER, DEFAULT_VIEW_OPTIONS)).toBe(true);
    expect(isGraphVisible(filter({ scope: { kind: 'current' } }), view())).toBe(true);
    expect(isGraphVisible(DEFAULT_FILTER, view({ firstParent: true }))).toBe(true);
    expect(isGraphVisible(DEFAULT_FILTER, view({ labeledOnly: true }))).toBe(true);
  });

  it('is hidden for search, date range, no merges and follow', () => {
    expect(isGraphVisible(filter({ search: search('x') }), view())).toBe(false);
    expect(isGraphVisible(filter({ since: 1 }), view())).toBe(false);
    expect(isGraphVisible(filter({ until: 1 }), view())).toBe(false);
    expect(isGraphVisible(DEFAULT_FILTER, view({ noMerges: true }))).toBe(false);
    expect(isGraphVisible(DEFAULT_FILTER, view({ followRenames: true }), 'a.txt')).toBe(false);
    for (const range of ['exclude', 'symmetric'] as const) {
      const scope: LogScope = { kind: 'refs', refs: ['a', 'b'], range };
      expect(isGraphVisible(filter({ scope }), view())).toBe(false);
    }
    const both: LogScope = { kind: 'refs', refs: ['a', 'b'], range: 'both' };
    expect(isGraphVisible(filter({ scope: both }), view())).toBe(true);
  });

  it('ignores follow when the log has no single file, and an empty search', () => {
    expect(isGraphVisible(DEFAULT_FILTER, view({ followRenames: true }))).toBe(true);
    expect(isGraphVisible(DEFAULT_FILTER, view({ followRenames: true }), '')).toBe(true);
    expect(isGraphVisible(filter({ search: search('   ') }), view())).toBe(true);
  });
});

describe('view options helpers', () => {
  it('keeps only the first parent for the graph with "First parent"', () => {
    expect(graphParents(['a', 'b'], view({ firstParent: true }))).toEqual(['a']);
    expect(graphParents(['a', 'b'], view())).toEqual(['a', 'b']);
    expect(graphParents([], view({ firstParent: true }))).toEqual([]);
  });

  it('completes stored view options and drops unknown labels', () => {
    expect(normalizeView(undefined)).toEqual(DEFAULT_VIEW_OPTIONS);
    expect(
      normalizeView({
        noMerges: true,
        hiddenLabels: ['tag', 'tag', 'bogus' as never, 'remote'],
      }),
    ).toEqual(view({ noMerges: true, hiddenLabels: ['tag', 'remote'] }));
  });

  it('hides label kinds but never HEAD or the current branch', () => {
    const refs: Ref[] = [
      { kind: 'head', name: 'HEAD' },
      { kind: 'branch', name: 'main', isCurrent: true },
      { kind: 'branch', name: 'dev' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'v1' },
    ];
    expect(visibleRefs(refs, view())).toBe(refs);
    expect(
      visibleRefs(refs, view({ hiddenLabels: ['branch', 'remote', 'tag'] })).map((r) => r.name),
    ).toEqual(['HEAD', 'main']);
    expect(visibleRefs(refs, view({ hiddenLabels: ['tag'] })).map((r) => r.name)).toEqual([
      'HEAD',
      'main',
      'dev',
      'origin/main',
    ]);
  });
});

describe('parseLogFilter (untrusted input)', () => {
  it('accepts every valid shape and drops unknown fields', () => {
    const refs = { kind: 'refs', refs: ['refs/heads/a', 'refs/heads/b'], range: 'symmetric' };
    expect(parseLogFilter({ scope: { kind: 'all' }, extra: 1 })).toEqual({
      scope: { kind: 'all' },
    });
    expect(parseLogFilter({ scope: refs, since: 1, until: 2, search: search('x') })).toEqual({
      scope: refs,
      since: 1,
      until: 2,
      search: search('x'),
    });
    expect(parseLogFilter({ scope: { kind: 'refs', refs: ['refs/tags/v1'] } })).toEqual({
      scope: { kind: 'refs', refs: ['refs/tags/v1'] },
    });
  });

  it('rejects malformed or invalid filters', () => {
    const bad: unknown[] = [
      null,
      [],
      { scope: 'all' },
      { scope: { kind: 'none' } },
      { scope: { kind: 'refs', refs: 'main' } },
      { scope: { kind: 'refs', refs: [1] } },
      { scope: { kind: 'refs', refs: [] } },
      { scope: { kind: 'refs', refs: ['-x'] } },
      { scope: { kind: 'refs', refs: ['a'], range: 'exclude' } },
      { scope: { kind: 'refs', refs: ['a', 'b'], range: 'sideways' } },
      { scope: { kind: 'all' }, since: '1' },
      { scope: { kind: 'all' }, since: -1 },
      { scope: { kind: 'all' }, since: 1.5 },
      { scope: { kind: 'all' }, since: 3, until: 2 },
      { scope: { kind: 'all' }, search: { ...search('x'), field: 'body' } },
      { scope: { kind: 'all' }, search: { ...search('x'), regex: 'yes' } },
      { scope: { kind: 'all' }, search: search('a\0b') },
      { scope: { kind: 'all' }, search: 'x' },
    ];
    for (const raw of bad) {
      expect(parseLogFilter(raw)).toBeUndefined();
    }
  });
});

describe('parseViewOptions (untrusted input)', () => {
  it('accepts complete view options', () => {
    const raw = { ...view({ noMerges: true }), hiddenLabels: ['tag', 'tag'], extra: true };
    expect(parseViewOptions(raw)).toEqual(view({ noMerges: true, hiddenLabels: ['tag'] }));
  });

  it('rejects missing flags, wrong types and unknown labels', () => {
    expect(parseViewOptions(undefined)).toBeUndefined();
    expect(parseViewOptions({ ...view(), firstParent: undefined })).toBeUndefined();
    expect(parseViewOptions({ ...view(), noMerges: 'true' })).toBeUndefined();
    expect(parseViewOptions({ ...view(), hiddenLabels: 'tag' })).toBeUndefined();
    expect(parseViewOptions({ ...view(), hiddenLabels: ['stash'] })).toBeUndefined();
  });
});

describe('sameFilter', () => {
  it('compares field by field, with "both" as the default range of two refs', () => {
    const two: LogScope = { kind: 'refs', refs: ['a', 'b'] };
    expect(sameFilter(filter({ scope: two }), filter({ scope: { ...two, range: 'both' } }))).toBe(
      true,
    );
    expect(
      sameFilter(filter({ scope: two }), filter({ scope: { ...two, refs: ['b', 'a'] } })),
    ).toBe(false);
    expect(sameFilter(filter({ since: 1 }), filter())).toBe(false);
    expect(sameFilter(filter({ search: search('x') }), filter({ search: search('x') }))).toBe(true);
    expect(
      sameFilter(filter({ search: search('x') }), filter({ search: search('x', { regex: true }) })),
    ).toBe(false);
  });
});
