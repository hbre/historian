// Parser for `--name-status -z` output of `git diff-tree` and `git diff`
// (see src/core/gitArgs.ts: filesOfCommit, filesBetween, filesVsWorktree).
//
// Format (with `-z` never quoted; paths byte-exact, incl. spaces, tabs, umlauts):
//   `<S>\0<path>\0`              for A, M, D, T, U
//   `<S><score>\0<old>\0<new>\0` for R and C (e.g. `R087`, `C100`)
//
// Decisions:
// - Unknown status letters (e.g. `X` "unknown", `B` only with `-B`) and incomplete
//   entries throw an `Error` with an English message. Git does not produce them with our
//   arguments; a silently incomplete file list would be worse.
// - `similarity` is set only for R/C (score as number, `R087` → 87); a score for
//   other letters (only possible with `-B`) is ignored.
// - Empty output (or only line breaks after the last `\0`) → `[]`.

import type { ChangeStatus, FileChange } from '../shared/types';

const STATUS_RE = /^([AMDRCTU])(\d{0,3})$/;

/**
 * Splits the `--name-status -z` output into file changes (order as delivered by Git).
 *
 * @throws Error on unknown status or missing path
 */
export function parseNameStatus(output: string): FileChange[] {
  const tokens = output.split('\0');
  const last = tokens[tokens.length - 1];
  if (last !== undefined && /^[\r\n]*$/.test(last)) {
    tokens.pop();
  }

  const changes: FileChange[] = [];
  let i = 0;
  const next = (what: string, status: string): string => {
    const value = tokens[i++];
    if (value === undefined || value.length === 0) {
      throw new Error(`File list: ${what} missing after status ${JSON.stringify(status)}`);
    }
    return value;
  };

  while (i < tokens.length) {
    const raw = tokens[i++] ?? '';
    const match = STATUS_RE.exec(raw);
    if (match === null) {
      throw new Error(`File list: unknown status ${JSON.stringify(raw)}`);
    }
    const status = match[1] as ChangeStatus;
    const score = match[2] ?? '';
    if (status === 'R' || status === 'C') {
      const oldPath = next('old path', raw);
      const path = next('new path', raw);
      const change: FileChange = { status, path, oldPath };
      if (score.length > 0) {
        change.similarity = Number(score);
      }
      changes.push(change);
    } else {
      changes.push({ status, path: next('path', raw) });
    }
  }
  return changes;
}

/**
 * Paths that `--numstat -z` reports as binary (`-\t-\t<path>\0`; for renames
 * `-\t-\t\0<old>\0<new>\0`, the new path is returned).
 */
export function parseBinaryPaths(output: string): Set<string> {
  const tokens = output.split('\0');
  const paths = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[i] ?? '');
    if (match === null) {
      continue;
    }
    let path = match[3] ?? '';
    if (path === '') {
      i += 2;
      path = tokens[i] ?? '';
    }
    if (match[1] === '-') {
      paths.add(path);
    }
  }
  return paths;
}
