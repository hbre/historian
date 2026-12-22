/**
 * Filter and view options of the log (SPEC F9, F10; DESIGN "Filter, navigation and lookups").
 * Validation, mapping to the options of `logBlock`, start revisions for `log --stdin` and the
 * decision whether the graph is shown. Pure functions, no `vscode` import.
 */

import { t } from '../shared/l10n';
import type { LabelKind, LogFilter, LogSearchInput, Ref, ViewOptions } from '../shared/types';
import type { LogBlockOptions } from './gitArgs';
import { parseLogSearch } from './searchQuery';

export const DEFAULT_FILTER: LogFilter = { scope: { kind: 'all' } };

export const DEFAULT_VIEW_OPTIONS: ViewOptions = {
  firstParent: false,
  noMerges: false,
  labeledOnly: false,
  followRenames: false,
  hiddenLabels: [],
};

const LABEL_KINDS: readonly LabelKind[] = ['branch', 'remote', 'tag'];

/** Start of the local day (00:00:00.000) as Unix seconds. `month` is 1 to 12. */
export function startOfLocalDay(year: number, month: number, day: number): number {
  return Math.floor(new Date(year, month - 1, day, 0, 0, 0, 0).getTime() / 1000);
}

/**
 * End of the local day as Unix seconds: the last second of the day, so the day is included.
 * Computed as the start of the next day minus one second, so days of 23 or 25 hours (DST) work.
 */
export function endOfLocalDay(year: number, month: number, day: number): number {
  return Math.floor(new Date(year, month - 1, day + 1, 0, 0, 0, 0).getTime() / 1000) - 1;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDay(text: string): [number, number, number] {
  const m = DAY.exec(text.trim());
  if (!m) {
    throw new Error(t('toolbar.dateFormat', { date: text }));
  }
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
    throw new Error(t('toolbar.noSuchDay', { date: text }));
  }
  return [year, month, day];
}

/**
 * The date range of the filter fields (`YYYY-MM-DD`, local days, both inclusive, each optional;
 * an empty text counts as not set). Throws for malformed days or a "To" before "From".
 * Days before 1970-01-01 (negative Unix seconds): `since` is clamped to 0; a "To" that ends before
 * the epoch cannot match any commit, so the result is `{ empty: true }` (no `since`/`until`).
 */
export function dateRange(
  from: string | undefined,
  to: string | undefined,
): { since?: number; until?: number; empty?: true } {
  const result: { since?: number; until?: number; empty?: true } = {};
  if (from !== undefined && from.trim() !== '') {
    result.since = startOfLocalDay(...parseDay(from));
  }
  if (to !== undefined && to.trim() !== '') {
    result.until = endOfLocalDay(...parseDay(to));
  }
  if (result.since !== undefined && result.until !== undefined && result.since > result.until) {
    throw new Error(t('toolbar.untilBeforeSince'));
  }
  if (result.until !== undefined && result.until < 0) {
    return { empty: true };
  }
  if (result.since !== undefined && result.since < 0) {
    result.since = 0;
  }
  return result;
}

/** `true` if the filter limits the list in any way (scope other than "All branches" included). */
export function isFilterActive(filter: LogFilter): boolean {
  return (
    filter.scope.kind !== 'all' ||
    filter.since !== undefined ||
    filter.until !== undefined ||
    parseLogSearch(filter.search) !== undefined
  );
}

function checkRefName(ref: string): void {
  if (ref.length === 0 || ref.startsWith('-') || ref.includes('\0')) {
    throw new Error(`Invalid ref: ${JSON.stringify(ref)}`);
  }
}

/** Throws on a filter that must not be passed to Git. Returns the filter for chaining. */
export function validateFilter(filter: LogFilter): LogFilter {
  const scope = filter.scope;
  if (scope.kind === 'refs') {
    if (scope.refs.length === 0) {
      throw new Error('Select at least one ref');
    }
    scope.refs.forEach(checkRefName);
    if (scope.range !== undefined && scope.range !== 'both' && scope.refs.length !== 2) {
      throw new Error('A range needs exactly two refs');
    }
  }
  for (const [name, value] of [
    ['since', filter.since],
    ['until', filter.until],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`${name} must be a non-negative integer: ${value}`);
    }
  }
  if (filter.since !== undefined && filter.until !== undefined && filter.since > filter.until) {
    throw new Error('"until" is before "since"');
  }
  return filter;
}

/** Complete view options from stored, possibly partial data; unknown labels are dropped. */
export function normalizeView(view: Partial<ViewOptions> | undefined): ViewOptions {
  const hidden = (view?.hiddenLabels ?? []).filter((k): k is LabelKind => LABEL_KINDS.includes(k));
  return {
    firstParent: view?.firstParent === true,
    noMerges: view?.noMerges === true,
    labeledOnly: view?.labeledOnly === true,
    followRenames: view?.followRenames === true,
    hiddenLabels: [...new Set(hidden)],
  };
}

/**
 * `true` if the search, date range, "No merges", "Follow renames" or a range scope (`A..B`,
 * `A...B`) is active (SPEC F10.6). "Follow renames" only counts when the log has a `path`.
 */
export function hidesGraph(filter: LogFilter, view: ViewOptions, path?: string): boolean {
  const range = filter.scope.kind === 'refs' ? filter.scope.range : undefined;
  return (
    parseLogSearch(filter.search) !== undefined ||
    filter.since !== undefined ||
    filter.until !== undefined ||
    view.noMerges ||
    (view.followRenames && canFollow(path)) ||
    range === 'exclude' ||
    range === 'symmetric'
  );
}

/**
 * Whether the graph is shown (DESIGN "Decisions"): hidden for search, date range, no merges,
 * follow and the range scopes `A..B`/`A...B` (excluded parents would leave open lanes); shown for
 * other scopes, first parent and labeled only.
 *
 * @param path path of the log; "Follow renames" is ignored without one (see `logOptions`)
 */
export function isGraphVisible(filter: LogFilter, view: ViewOptions, path?: string): boolean {
  return !hidesGraph(filter, view, path);
}

/** Parents the graph layout uses: only the first one with "First parent". */
export function graphParents(parents: string[], view: ViewOptions): string[] {
  return view.firstParent ? parents.slice(0, 1) : parents;
}

/** Whether the log can follow renames: exactly one path (the caller checks that it is a file). */
export function canFollow(path: string | undefined): boolean {
  return path !== undefined && path.length > 0;
}

/** Options for `logBlock` from filter, view options and path (not scope, see `startRevisions`). */
export function logOptions(
  filter: LogFilter,
  view: ViewOptions,
  path: string | undefined,
  sinceAsFilter = true,
): Pick<
  LogBlockOptions,
  | 'since'
  | 'until'
  | 'sinceAsFilter'
  | 'search'
  | 'firstParent'
  | 'noMerges'
  | 'simplifyByDecoration'
  | 'follow'
> {
  const options: ReturnType<typeof logOptions> = {};
  if (filter.since !== undefined) {
    options.since = filter.since;
    options.sinceAsFilter = sinceAsFilter;
  }
  if (filter.until !== undefined) {
    options.until = filter.until;
  }
  const search = parseLogSearch(filter.search);
  if (search !== undefined) {
    options.search = {
      field: search.field,
      terms: search.terms,
      regex: search.regex,
      matchCase: search.matchCase,
    };
  }
  if (view.firstParent) {
    options.firstParent = true;
  }
  if (view.noMerges) {
    options.noMerges = true;
  }
  if (view.labeledOnly) {
    options.simplifyByDecoration = true;
  }
  if (view.followRenames && canFollow(path)) {
    options.follow = true;
  }
  return options;
}

/**
 * Start revisions for `log --stdin` of a `refs` scope (one entry per line). Both histories: the
 * refs; `exclude` (`A..B`): `<B>` and `^<A>`; `symmetric` (`A...B`): `<A>`, `<B>` and `^<base>`
 * for each merge base (`bases`, from `mergeBases`). `all` and `current` are not handled here
 * (`startPoints`).
 */
export function startRevisions(filter: LogFilter, bases: string[] = []): string[] {
  const scope = filter.scope;
  if (scope.kind !== 'refs') {
    throw new Error('startRevisions only handles a selection of refs');
  }
  validateFilter(filter);
  const [a, b] = scope.refs;
  if (scope.range === 'exclude' && a !== undefined && b !== undefined) {
    return [b, `^${a}`];
  }
  if (scope.range === 'symmetric' && a !== undefined && b !== undefined) {
    return [a, b, ...bases.map((base) => `^${base}`)];
  }
  return [...scope.refs];
}

/** The two refs swapped (button in F9.2); other scopes stay as they are. */
export function swapRefs(filter: LogFilter): LogFilter {
  const scope = filter.scope;
  if (scope.kind !== 'refs' || scope.refs.length !== 2) {
    return filter;
  }
  return {
    ...filter,
    scope: { ...scope, refs: [scope.refs[1] as string, scope.refs[0] as string] },
  };
}

/** Labels shown in a row: hidden kinds removed; the current branch and HEAD always stay. */
export function visibleRefs(refs: Ref[], view: ViewOptions): Ref[] {
  if (view.hiddenLabels.length === 0) {
    return refs;
  }
  const hidden = new Set<string>(view.hiddenLabels);
  return refs.filter((ref) => {
    if (ref.kind === 'head' || ref.isCurrent === true) {
      return true;
    }
    return !(
      (ref.kind === 'branch' && hidden.has('branch')) ||
      (ref.kind === 'remote' && hidden.has('remote')) ||
      (ref.kind === 'tag' && hidden.has('tag'))
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SEARCH_FIELDS: ReadonlySet<string> = new Set(['message', 'author', 'committer']);
const RANGES: ReadonlySet<string> = new Set(['both', 'exclude', 'symmetric']);
const MAX_REFS = 1000;

/**
 * A `LogFilter` from untrusted data (a webview message), or `undefined` if it does not have the
 * shape or `validateFilter` rejects it. Unknown fields are dropped.
 */
export function parseLogFilter(raw: unknown): LogFilter | undefined {
  if (!isRecord(raw) || !isRecord(raw.scope)) {
    return undefined;
  }
  const { kind, refs, range } = raw.scope;
  let scope: LogFilter['scope'];
  if (kind === 'all' || kind === 'current') {
    scope = { kind };
  } else if (kind === 'refs') {
    if (
      !Array.isArray(refs) ||
      refs.length > MAX_REFS ||
      !refs.every((ref) => typeof ref === 'string')
    ) {
      return undefined;
    }
    if (range !== undefined && (typeof range !== 'string' || !RANGES.has(range))) {
      return undefined;
    }
    scope = {
      kind,
      refs: [...(refs as string[])],
      ...(range === undefined ? {} : { range: range as 'both' | 'exclude' | 'symmetric' }),
    };
  } else {
    return undefined;
  }
  const filter: LogFilter = { scope };
  for (const key of ['since', 'until'] as const) {
    const value = raw[key];
    if (value !== undefined) {
      if (typeof value !== 'number') {
        return undefined;
      }
      filter[key] = value;
    }
  }
  const search = raw.search;
  if (search !== undefined) {
    if (
      !isRecord(search) ||
      typeof search.text !== 'string' ||
      typeof search.field !== 'string' ||
      !SEARCH_FIELDS.has(search.field) ||
      typeof search.regex !== 'boolean' ||
      typeof search.matchCase !== 'boolean' ||
      search.text.includes('\0')
    ) {
      return undefined;
    }
    filter.search = {
      text: search.text,
      field: search.field as LogSearchInput['field'],
      regex: search.regex,
      matchCase: search.matchCase,
    };
  }
  try {
    return validateFilter(filter);
  } catch {
    return undefined;
  }
}

/** `ViewOptions` from untrusted data, or `undefined` if a field has the wrong type. */
export function parseViewOptions(raw: unknown): ViewOptions | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const flags = ['firstParent', 'noMerges', 'labeledOnly', 'followRenames'] as const;
  if (!flags.every((flag) => typeof raw[flag] === 'boolean')) {
    return undefined;
  }
  const hidden = raw.hiddenLabels;
  if (
    !Array.isArray(hidden) ||
    !hidden.every((k) => typeof k === 'string' && LABEL_KINDS.includes(k as LabelKind))
  ) {
    return undefined;
  }
  return normalizeView(raw as Partial<ViewOptions>);
}

/** Whether two filters are the same (field by field; ref order counts). */
export function sameFilter(a: LogFilter, b: LogFilter): boolean {
  return JSON.stringify(canonicalFilter(a)) === JSON.stringify(canonicalFilter(b));
}

function canonicalFilter(filter: LogFilter): unknown {
  const scope = filter.scope;
  return [
    scope.kind,
    scope.kind === 'refs' ? scope.refs : null,
    scope.kind === 'refs' && scope.refs.length === 2 ? (scope.range ?? 'both') : null,
    filter.since ?? null,
    filter.until ?? null,
    filter.search === undefined
      ? null
      : [filter.search.text, filter.search.field, filter.search.regex, filter.search.matchCase],
  ];
}
