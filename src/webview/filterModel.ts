// Filter bar and View menu (SPEC F9, F10): the pure part. No DOM, so it is testable with Vitest.
import {
  DEFAULT_VIEW_OPTIONS,
  canFollow,
  dateRange,
  isFilterActive,
  sameFilter,
} from '../core/logFilter';
import type {
  LabelKind,
  LogFilter,
  LogScope,
  LogSearchInput,
  Ref,
  SearchField,
  ViewOptions,
} from '../shared/types';

/** The texts and switches of the filter bar. */
export interface FilterFields {
  /** `YYYY-MM-DD` or empty. */
  since: string;
  until: string;
  text: string;
  field: SearchField;
  regex: boolean;
  matchCase: boolean;
}

const PREFIXES: readonly [string, Ref['kind']][] = [
  ['refs/heads/', 'branch'],
  ['refs/remotes/', 'remote'],
  ['refs/tags/', 'tag'],
];

/** Full name of a ref badge (`refs/heads/main`); `undefined` for HEAD and the stash. */
export function fullRefName(ref: Ref): string | undefined {
  const prefix = PREFIXES.find(([, kind]) => kind === ref.kind)?.[0];
  return prefix === undefined ? undefined : `${prefix}${ref.name}`;
}

/** `refs/heads/main` → `main`, `refs/remotes/origin/x` → `origin/x`, `refs/tags/v1` → `v1`. */
export function shortRefName(refName: string): string {
  const prefix = PREFIXES.find(([p]) => refName.startsWith(p))?.[0];
  return prefix === undefined ? refName : refName.slice(prefix.length);
}

/** The filter that shows the log of one ref (badge menu "Show log of <ref>", SPEC F9.3). */
export function showLogOf(filter: LogFilter, ref: Ref): LogFilter | undefined {
  const name = fullRefName(ref);
  return name === undefined ? undefined : { ...filter, scope: { kind: 'refs', refs: [name] } };
}

/** Text of the selected refs in the branch filter, shortened after `max` names. */
export function refsLabel(refs: readonly string[], max = 3): string {
  const names = refs.slice(0, max).map(shortRefName);
  const rest = refs.length - names.length;
  return rest > 0 ? `${names.join(', ')} +${rest}` : names.join(', ');
}

export interface RangeOption {
  value: 'both' | 'exclude' | 'symmetric';
  label: string;
  title: string;
}

/** The modes of two refs A and B (SPEC F9.2). */
export function rangeOptions(a: string, b: string): RangeOption[] {
  const [x, y] = [shortRefName(a), shortRefName(b)];
  return [
    { value: 'both', label: `${x} and ${y}`, title: 'Both histories' },
    { value: 'exclude', label: `${x}..${y}`, title: `In ${y}, not in ${x}` },
    { value: 'symmetric', label: `${x}...${y}`, title: 'In one of them, not in both' },
  ];
}

/** The two refs of a scope with exactly two, else `undefined`. */
export function twoRefs(scope: LogScope): [string, string] | undefined {
  return scope.kind === 'refs' && scope.refs.length === 2
    ? [scope.refs[0] as string, scope.refs[1] as string]
    : undefined;
}

/** The filter with another range mode; only with exactly two refs. */
export function withRange(filter: LogFilter, range: RangeOption['value']): LogFilter {
  const scope = filter.scope;
  if (twoRefs(scope) === undefined || scope.kind !== 'refs') {
    return filter;
  }
  return { ...filter, scope: { ...scope, range } };
}

/** The filter with "All branches" or "Current branch". */
export function withScope(filter: LogFilter, kind: 'all' | 'current'): LogFilter {
  return { ...filter, scope: { kind } };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** The local day of a Unix time as `YYYY-MM-DD`. */
export function dayText(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The fields that show a filter. */
export function fieldsOf(filter: LogFilter): FilterFields {
  return {
    since: filter.since === undefined ? '' : dayText(filter.since),
    until: filter.until === undefined ? '' : dayText(filter.until),
    text: filter.search?.text ?? '',
    field: filter.search?.field ?? 'message',
    regex: filter.search?.regex ?? false,
    matchCase: filter.search?.matchCase ?? false,
  };
}

/**
 * The filter of the fields, with the scope of `base`. Throws for a malformed day or "To" before
 * "From" (`dateRange`). A range that ends before 1970 (`dateRange().empty`) cannot match any
 * commit; it becomes `since = until = 0`, which Git shows no commit for either.
 */
export function filterOf(base: LogFilter, fields: FilterFields): LogFilter {
  const range = dateRange(fields.since, fields.until);
  const filter: LogFilter = { scope: base.scope };
  if (range.empty === true) {
    filter.since = 0;
    filter.until = 0;
  } else {
    if (range.since !== undefined) {
      filter.since = range.since;
    }
    if (range.until !== undefined) {
      filter.until = range.until;
    }
  }
  const search: LogSearchInput = {
    text: fields.text,
    field: fields.field,
    regex: fields.regex,
    matchCase: fields.matchCase,
  };
  // The choices of an empty search are kept with it, so they survive the round trip.
  if (search.text !== '' || search.field !== 'message' || search.regex || search.matchCase) {
    filter.search = search;
  }
  return filter;
}

/** Whether the fields already show this filter (then they are left as the user typed them). */
export function fieldsShow(fields: FilterFields, filter: LogFilter): boolean {
  try {
    return sameFilter(filterOf(filter, fields), filter);
  } catch {
    return false;
  }
}

/** Whether "Clear" has anything to clear. */
export function canClear(filter: LogFilter): boolean {
  return isFilterActive(filter) || filter.search !== undefined;
}

/** Names of what limits the list, for the message of an empty list (SPEC F9.6). */
export function activeFilters(filter: LogFilter, view: ViewOptions): string[] {
  const names: string[] = [];
  const scope = filter.scope;
  if (scope.kind === 'current') {
    names.push('current branch');
  } else if (scope.kind === 'refs') {
    const pair = twoRefs(scope);
    if (pair !== undefined && scope.range === 'exclude') {
      names.push(`range ${shortRefName(pair[0])}..${shortRefName(pair[1])}`);
    } else if (pair !== undefined && scope.range === 'symmetric') {
      names.push(`range ${shortRefName(pair[0])}...${shortRefName(pair[1])}`);
    } else {
      names.push(`branches ${refsLabel(scope.refs)}`);
    }
  }
  if (filter.since !== undefined || filter.until !== undefined) {
    names.push('date range');
  }
  if (filter.search !== undefined && filter.search.text.trim() !== '') {
    names.push(`search "${filter.search.text.trim()}"`);
  }
  if (view.firstParent) {
    names.push('first parent');
  }
  if (view.noMerges) {
    names.push('no merges');
  }
  if (view.labeledOnly) {
    names.push('labeled commits only');
  }
  return names;
}

/** Text for a list without commits while filters are active; `undefined` if none are. */
export function emptyListMessage(filter: LogFilter, view: ViewOptions): string | undefined {
  const names = activeFilters(filter, view);
  if (names.length === 0) {
    return undefined;
  }
  return `No commits match the active filters: ${names.join(', ')}.${
    canClear(filter) ? ' "Clear" removes the filters.' : ''
  }`;
}

/** One entry of the View menu. */
export interface ViewMenuEntry {
  label: string;
  checked: boolean;
  disabled: boolean;
  /** Starts a new group (a line above it). */
  separated: boolean;
  /** The view options with this entry toggled. */
  toggle(view: ViewOptions): ViewOptions;
}

function toggleFlag(
  flag: 'firstParent' | 'noMerges' | 'labeledOnly' | 'followRenames',
): (view: ViewOptions) => ViewOptions {
  return (view) => ({ ...view, [flag]: !view[flag] });
}

function toggleLabel(kind: LabelKind): (view: ViewOptions) => ViewOptions {
  return (view) => {
    const hidden = view.hiddenLabels.includes(kind)
      ? view.hiddenLabels.filter((k) => k !== kind)
      : [...view.hiddenLabels, kind];
    return { ...view, hiddenLabels: hidden };
  };
}

/** The entries of the View menu (SPEC F10). "Follow renames" only in the log of a file. */
export function viewMenuEntries(
  view: ViewOptions = DEFAULT_VIEW_OPTIONS,
  path?: string,
): ViewMenuEntry[] {
  const label = (kind: LabelKind) => !view.hiddenLabels.includes(kind);
  return [
    {
      label: 'First parent',
      checked: view.firstParent,
      disabled: false,
      separated: false,
      toggle: toggleFlag('firstParent'),
    },
    {
      label: 'No merges',
      checked: view.noMerges,
      disabled: false,
      separated: false,
      toggle: toggleFlag('noMerges'),
    },
    {
      label: 'Labeled commits only',
      checked: view.labeledOnly,
      disabled: false,
      separated: false,
      toggle: toggleFlag('labeledOnly'),
    },
    {
      label: 'Follow renames',
      checked: view.followRenames,
      disabled: !canFollow(path),
      separated: false,
      toggle: toggleFlag('followRenames'),
    },
    {
      label: 'Show local branches',
      checked: label('branch'),
      disabled: false,
      separated: true,
      toggle: toggleLabel('branch'),
    },
    {
      label: 'Show remote branches',
      checked: label('remote'),
      disabled: false,
      separated: false,
      toggle: toggleLabel('remote'),
    },
    {
      label: 'Show tags',
      checked: label('tag'),
      disabled: false,
      separated: false,
      toggle: toggleLabel('tag'),
    },
  ];
}
