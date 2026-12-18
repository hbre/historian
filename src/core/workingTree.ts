// File list of the "Working tree changes" row (SPEC F11.2): staged and unstaged changes against
// HEAD, untracked files marked as such, conflicted files as `U`. Pure merging of three Git outputs.
//
// Decisions:
// - `git diff HEAD` lists a conflicted file as `M`; the `--diff-filter=U` list overrides that.
//   A conflicted path missing from the HEAD diff is added as `U`.
// - Untracked files get status `A`, `untracked: true`. They are keyed separately from tracked
//   entries: a file removed from the index and still on disk (`git rm --cached f`) is listed twice
//   (`D` and untracked `A`), as `git status` does.
// - Untracked directories (`ls-files --others` prints a nested repository as `dir/`) are skipped:
//   there is nothing to diff.
// - Result is sorted by path, as the file list of a commit.

import type { FileChange, LogFilter } from '../shared/types';
import { parseNameStatus } from './diffTreeParser';
import { parseLogSearch } from './searchQuery';

/** What HEAD is: `hash` is missing in an empty repository, `branch` (full name) when detached. */
export interface HeadState {
  hash?: string;
  branch?: string;
}

/** The part of SPEC F11.4 that depends on the filter only: no search, no date range. */
export function filterAllowsWorkingTree(filter: LogFilter): boolean {
  return (
    filter.since === undefined &&
    filter.until === undefined &&
    parseLogSearch(filter.search) === undefined
  );
}

/**
 * Whether the list may start with the row "Working tree changes" (SPEC F11.4), apart from trust
 * and from whether there are changes. The row stands for HEAD, so the current branch must be part
 * of the list: scope "All"/"Current", or "Select…" with that branch among the refs. A range
 * (`A..B`, `A...B`) never shows it, a detached HEAD only with "All" and "Current".
 */
export function workingTreeEligible(filter: LogFilter, head: HeadState): boolean {
  if (head.hash === undefined || !filterAllowsWorkingTree(filter)) {
    return false;
  }
  const scope = filter.scope;
  if (scope.kind !== 'refs') {
    return true;
  }
  return (
    (scope.range === undefined || scope.range === 'both') &&
    head.branch !== undefined &&
    scope.refs.includes(head.branch)
  );
}

function splitPaths(output: string): string[] {
  return output.split('\0').filter((path) => path !== '');
}

/**
 * @param nameStatus output of `workingTreeChanges`
 * @param conflicted output of `conflictedFiles`
 * @param untracked output of `untrackedFiles`
 */
export function mergeWorkingTree(
  nameStatus: string,
  conflicted: string,
  untracked: string,
): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const change of parseNameStatus(nameStatus)) {
    byPath.set(change.path, change);
  }
  for (const path of splitPaths(conflicted)) {
    byPath.set(path, { status: 'U', path });
  }
  for (const path of splitPaths(untracked)) {
    if (!path.endsWith('/')) {
      byPath.set(`\0untracked:${path}`, { status: 'A', path, untracked: true });
    }
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
