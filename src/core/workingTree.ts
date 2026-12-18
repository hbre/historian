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

import type { FileChange } from '../shared/types';
import { parseNameStatus } from './diffTreeParser';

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
