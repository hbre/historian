import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_FILTER, DEFAULT_VIEW_OPTIONS, startOfLocalDay } from '../../src/core/logFilter';
import { setLanguage } from '../../src/shared/l10n';
import type { LogFilter, ViewOptions } from '../../src/shared/types';
import {
  activeFilters,
  canClear,
  dayText,
  emptyListMessage,
  fieldsOf,
  fieldsShow,
  filterOf,
  fullRefName,
  rangeOptions,
  refsLabel,
  shortRefName,
  showLogOf,
  twoRefs,
  viewMenuEntries,
  withRange,
  withScope,
  type FilterFields,
} from '../../src/webview/filterModel';

const EMPTY_FIELDS: FilterFields = {
  since: '',
  until: '',
  text: '',
  field: 'message',
  regex: false,
  matchCase: false,
};

const view = (patch: Partial<ViewOptions> = {}): ViewOptions => ({
  ...DEFAULT_VIEW_OPTIONS,
  ...patch,
});

const TWO: LogFilter = { scope: { kind: 'refs', refs: ['refs/heads/main', 'refs/heads/topic'] } };

describe('ref names', () => {
  it('builds the full name of a badge', () => {
    expect(fullRefName({ kind: 'branch', name: 'feature/x' })).toBe('refs/heads/feature/x');
    expect(fullRefName({ kind: 'remote', name: 'origin/main' })).toBe('refs/remotes/origin/main');
    expect(fullRefName({ kind: 'tag', name: 'v1' })).toBe('refs/tags/v1');
    expect(fullRefName({ kind: 'head', name: 'HEAD' })).toBeUndefined();
    expect(fullRefName({ kind: 'stash', name: 'stash' })).toBeUndefined();
  });

  it('shortens full names', () => {
    expect(shortRefName('refs/heads/main')).toBe('main');
    expect(shortRefName('refs/remotes/origin/x')).toBe('origin/x');
    expect(shortRefName('refs/tags/v1')).toBe('v1');
    expect(shortRefName('HEAD')).toBe('HEAD');
  });

  it('labels a selection and shortens a long one', () => {
    expect(refsLabel(['refs/heads/a', 'refs/tags/b'])).toBe('a, b');
    expect(refsLabel(['refs/heads/a', 'refs/heads/b', 'refs/heads/c', 'refs/heads/d'])).toBe(
      'a, b, c +1',
    );
  });
});

describe('scope changes', () => {
  it('shows the log of a badge and keeps the other filters (SPEC F9.3)', () => {
    const filter: LogFilter = { ...DEFAULT_FILTER, since: 5 };
    expect(showLogOf(filter, { kind: 'tag', name: 'v1' })).toEqual({
      scope: { kind: 'refs', refs: ['refs/tags/v1'] },
      since: 5,
    });
    expect(showLogOf(filter, { kind: 'head', name: 'HEAD' })).toBeUndefined();
  });

  it('offers the range modes only for two refs', () => {
    expect(twoRefs(TWO.scope)).toEqual(['refs/heads/main', 'refs/heads/topic']);
    expect(twoRefs({ kind: 'refs', refs: ['a'] })).toBeUndefined();
    expect(twoRefs({ kind: 'all' })).toBeUndefined();
    expect(rangeOptions('refs/heads/main', 'refs/heads/topic').map((o) => o.label)).toEqual([
      'main and topic',
      'main..topic',
      'main...topic',
    ]);
    expect(withRange(TWO, 'exclude').scope).toEqual({ ...TWO.scope, range: 'exclude' });
    expect(withRange(DEFAULT_FILTER, 'exclude')).toBe(DEFAULT_FILTER);
  });

  it('switches to all or current branches', () => {
    expect(withScope({ ...TWO, until: 9 }, 'current')).toEqual({
      scope: { kind: 'current' },
      until: 9,
    });
  });
});

describe('fields', () => {
  it('shows nothing for the default filter', () => {
    expect(fieldsOf(DEFAULT_FILTER)).toEqual(EMPTY_FIELDS);
    expect(filterOf(DEFAULT_FILTER, EMPTY_FIELDS)).toEqual(DEFAULT_FILTER);
  });

  it('turns days into whole local days and back', () => {
    const fields = { ...EMPTY_FIELDS, since: '2024-03-10', until: '2024-03-12' };
    const filter = filterOf(TWO, fields);
    expect(filter.scope).toBe(TWO.scope);
    expect(filter.since).toBe(startOfLocalDay(2024, 3, 10));
    expect(filter.until).toBe(startOfLocalDay(2024, 3, 13) - 1);
    expect(fieldsOf(filter)).toEqual(fields);
    expect(dayText(startOfLocalDay(2001, 1, 2))).toBe('2001-01-02');
  });

  it('throws for "To" before "From"', () => {
    expect(() =>
      filterOf(DEFAULT_FILTER, { ...EMPTY_FIELDS, since: '2024-03-10', until: '2024-03-01' }),
    ).toThrow();
  });

  it('turns a range before 1970 into one that matches nothing', () => {
    const fields = { ...EMPTY_FIELDS, until: '1960-01-01' };
    expect(filterOf(DEFAULT_FILTER, fields)).toEqual({
      scope: { kind: 'all' },
      since: 0,
      until: 0,
    });
    // The field keeps what the user typed.
    expect(fieldsShow(fields, filterOf(DEFAULT_FILTER, fields))).toBe(true);
  });

  it('keeps the search choices, also with an empty text', () => {
    const fields = { ...EMPTY_FIELDS, field: 'committer' as const, regex: true };
    const filter = filterOf(DEFAULT_FILTER, fields);
    expect(filter.search).toEqual({ text: '', field: 'committer', regex: true, matchCase: false });
    expect(fieldsOf(filter)).toEqual(fields);
    expect(canClear(filter)).toBe(true);
  });

  it('says whether the fields already show a filter', () => {
    const filter: LogFilter = {
      ...DEFAULT_FILTER,
      search: { text: 'fix', field: 'message', regex: false, matchCase: false },
    };
    expect(fieldsShow({ ...EMPTY_FIELDS, text: 'fix' }, filter)).toBe(true);
    expect(fieldsShow({ ...EMPTY_FIELDS, text: 'fi' }, filter)).toBe(false);
    expect(fieldsShow({ ...EMPTY_FIELDS, since: 'x' }, filter)).toBe(false);
  });
});

describe('active filters and the empty list (SPEC F9.6)', () => {
  afterEach(() => setLanguage('en'));

  it('has nothing to clear without filters', () => {
    expect(canClear(DEFAULT_FILTER)).toBe(false);
    expect(activeFilters(DEFAULT_FILTER, view())).toEqual([]);
    expect(emptyListMessage(DEFAULT_FILTER, view())).toBeUndefined();
  });

  it('names every active filter', () => {
    const filter: LogFilter = {
      scope: { ...TWO.scope, kind: 'refs', range: 'exclude' } as LogFilter['scope'],
      since: 1,
      search: { text: ' fix ', field: 'message', regex: false, matchCase: false },
    };
    expect(
      activeFilters(filter, view({ noMerges: true, labeledOnly: true, firstParent: true })),
    ).toEqual([
      'range main..topic',
      'date range',
      'search "fix"',
      'first parent',
      'no merges',
      'labeled commits only',
    ]);
    expect(activeFilters(withRange(TWO, 'symmetric'), view())).toEqual(['range main...topic']);
    expect(activeFilters(TWO, view())).toEqual(['branches main, topic']);
    expect(activeFilters(withScope(TWO, 'current'), view())).toEqual(['current branch']);
  });

  it('says that filters are active and how to clear them', () => {
    expect(emptyListMessage(TWO, view())).toBe(
      'No commits match the active filters: branches main, topic. "Clear" removes the filters.',
    );
    expect(emptyListMessage(DEFAULT_FILTER, view({ noMerges: true }))).toBe(
      'No commits match the active filters: no merges.',
    );
  });

  it('says it in German too', () => {
    setLanguage('de');
    expect(emptyListMessage(TWO, view({ noMerges: true }))).toBe(
      'Kein Commit passt zu den aktiven Filtern: Branches main, topic, keine Merges. ' +
        '„Leeren“ entfernt die Filter.',
    );
  });
});

describe('View menu (SPEC F10)', () => {
  it('lists the options with their state', () => {
    const entries = viewMenuEntries(view({ noMerges: true, hiddenLabels: ['tag'] }));
    expect(entries.map((e) => [e.label, e.checked, e.disabled])).toEqual([
      ['First parent', false, false],
      ['No merges', true, false],
      ['Labeled commits only', false, false],
      ['Follow renames', false, true],
      ['Show local branches', true, false],
      ['Show remote branches', true, false],
      ['Show tags', false, false],
    ]);
    expect(entries.filter((e) => e.separated).map((e) => e.label)).toEqual(['Show local branches']);
  });

  it('enables "Follow renames" in the log of a file', () => {
    const follow = viewMenuEntries(view(), 'a.txt').find((e) => e.label === 'Follow renames');
    expect(follow?.disabled).toBe(false);
  });

  it('toggles flags and labels', () => {
    const entries = viewMenuEntries(view());
    const byLabel = (label: string) => entries.find((e) => e.label === label);
    expect(byLabel('First parent')?.toggle(view())).toEqual(view({ firstParent: true }));
    const hidden = byLabel('Show tags')?.toggle(view({ hiddenLabels: ['remote'] }));
    expect(hidden).toEqual(view({ hiddenLabels: ['remote', 'tag'] }));
    expect(byLabel('Show tags')?.toggle(hidden ?? view())).toEqual(
      view({ hiddenLabels: ['remote'] }),
    );
  });
});
