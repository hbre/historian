// File list of the "Working tree changes" row (SPEC F11.2): staged and unstaged changes against
// HEAD, untracked files marked as such, conflicted files as `U`. Pure parsing of
// `git status --porcelain=v2 -z` (see `workingTreeStatus` in gitArgs.ts).
//
// Decisions:
// - `git status` is used instead of `git diff HEAD`, because a porcelain diff rewrites the index
//   (refresh of stat-dirty entries) even with `GIT_OPTIONAL_LOCKS=0`; status does not.
// - Staged (X) and unstaged (Y) changes are merged into one status against HEAD: added stays `A`
//   (unless deleted again in the working tree: then the file is not listed), any deletion is `D`,
//   any type change `T`, everything else `M`. A rename or copy keeps `oldPath` and its score; a
//   renamed file that is deleted in the working tree is the deletion of the old path.
// - Unmerged entries (`u`) are `U`.
// - Untracked files get status `A`, `untracked: true`. They are keyed separately from tracked
//   entries: a file removed from the index and still on disk (`git rm --cached f`) is listed twice
//   (`D` and untracked `A`), as `git status` does.
// - Untracked directories (a nested repository is printed as `dir/`) are skipped: there is
//   nothing to diff. Ignored entries (`!`) and headers (`#`) are skipped.
// - Known difference to `git diff HEAD`: a file whose staged change is undone in the working
//   tree (content equals HEAD again) is still listed as `M`.
// - Result is sorted by path, as the file list of a commit.

import type { ChangeStatus, FileChange, LogFilter } from '../shared/types';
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

/** Status against HEAD of an ordinary entry (`1 XY …`), `undefined` if there is no change. */
function ordinaryStatus(xy: string): ChangeStatus | undefined {
  const [x = '.', y = '.'] = xy;
  if (x === 'A' || y === 'A') {
    return y === 'D' ? undefined : 'A';
  }
  if (x === 'D' || y === 'D') {
    return 'D';
  }
  return x === 'T' || y === 'T' ? 'T' : 'M';
}

/** Splits off `count` space-separated fields; the rest is the path (which may contain spaces). */
function fields(record: string, count: number): { fields: string[]; path: string } | undefined {
  const parts: string[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const space = record.indexOf(' ', at);
    if (space < 0) {
      return undefined;
    }
    parts.push(record.slice(at, space));
    at = space + 1;
  }
  const path = record.slice(at);
  return path === '' ? undefined : { fields: parts, path };
}

/**
 * Parses `git status --porcelain=v2 -z` into the working tree list.
 *
 * @throws Error on a record it does not understand
 */
export function parseWorkingTreeStatus(output: string): FileChange[] {
  const records = output.split('\0');
  const byPath = new Map<string, FileChange>();
  const fail = (record: string): never => {
    throw new Error(`Working tree status: unexpected record ${JSON.stringify(record)}`);
  };
  for (let i = 0; i < records.length; i++) {
    const record = records[i] ?? '';
    if (record === '' || record.startsWith('# ') || record.startsWith('! ')) {
      continue;
    }
    switch (record.slice(0, 2)) {
      case '1 ': {
        // 1 XY sub mH mI mW hH hI path
        const entry = fields(record, 8) ?? fail(record);
        const status = ordinaryStatus(entry.fields[1] ?? '');
        if (status !== undefined) {
          byPath.set(entry.path, { status, path: entry.path });
        }
        break;
      }
      case '2 ': {
        // 2 XY sub mH mI mW hH hI Xscore path NUL origPath
        const entry = fields(record, 9) ?? fail(record);
        const oldPath = records[++i] ?? '';
        if (oldPath === '') {
          fail(record);
        }
        const y = (entry.fields[1] ?? '')[1];
        const kind = /^([RC])(\d{1,3})$/.exec(entry.fields[8] ?? '') ?? fail(record);
        if (y === 'D') {
          // Renamed or copied in the index, then deleted in the working tree.
          if (kind[1] === 'R') {
            byPath.set(oldPath, { status: 'D', path: oldPath });
          }
          break;
        }
        byPath.set(entry.path, {
          status: kind[1] === 'C' ? 'C' : 'R',
          path: entry.path,
          oldPath,
          similarity: Number(kind[2]),
        });
        break;
      }
      case 'u ': {
        // u XY sub m1 m2 m3 mW h1 h2 h3 path
        const entry = fields(record, 10) ?? fail(record);
        byPath.set(entry.path, { status: 'U', path: entry.path });
        break;
      }
      case '? ': {
        const path = record.slice(2);
        if (path !== '' && !path.endsWith('/')) {
          byPath.set(`\0untracked:${path}`, { status: 'A', path, untracked: true });
        }
        break;
      }
      default:
        fail(record);
    }
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
