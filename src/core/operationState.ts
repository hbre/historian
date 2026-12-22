// Which operation is in progress in a repository (SPEC F16, DESIGN "Cherry-pick, revert, reset,
// tags"). Read-only: `rev-parse --git-path` for the marker files, `ls-files --unmerged` for
// the unresolved files; neither runs filters. Also finds operations that were started outside the extension.
//
// Decisions:
// - Marker files and directories of the Git directory of this worktree: `rebase-merge` and
//   `rebase-apply` (rebase, also `am`), `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` and
//   `sequencer`. A rebase wins over the rest: it uses `CHERRY_PICK_HEAD` itself.
// - A multi-commit cherry-pick or revert keeps `sequencer/todo` also after the user committed the
//   resolved commit by hand, when no `CHERRY_PICK_HEAD` is left. The first command of the todo
//   list tells which of the two it is.
// - The operation of a single `revert --no-commit` (`REVERT_HEAD` without anything to continue)
//   must not be left behind by the extension: it runs `revert --quit` (gitWriteArgs.revertQuit).

import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { OperationInProgress, type OperationKind } from './actionErrors';
import type { Runner, RunOptions } from './exec';
import { gitPaths, unmergedFiles } from './gitArgs';

export type { OperationKind } from './actionErrors';

export interface OperationState {
  kind: OperationKind;
  /** Files with unresolved conflicts, in Git's order. */
  unresolved: string[];
}

/** Marker files in the order of precedence. */
const MARKERS = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
] as const;

/** The kind of a sequencer todo list (`pick …` or `revert …`), if it names one. */
export function sequencerKind(todo: string): 'cherry-pick' | 'revert' | undefined {
  for (const line of todo.split('\n')) {
    const command = line.trim().split(/\s+/, 1)[0] ?? '';
    if (command === '' || command.startsWith('#')) continue;
    if (command === 'pick') return 'cherry-pick';
    if (command === 'revert') return 'revert';
    return undefined;
  }
  return undefined;
}

/** Splits NUL-terminated Git output (`-z`). */
export function splitNul(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0);
}

/** The paths of `unmergedFiles`: up to three entries `<mode> <object> <stage>\t<path>` per file. */
export function parseUnmerged(output: string): string[] {
  return [...new Set(splitNul(output).map((entry) => entry.slice(entry.indexOf('\t') + 1)))];
}

/**
 * The operation in progress in the worktree at `root`, or `undefined`. `unresolved` is read only
 * if there is one.
 */
export async function readOperationState(
  runner: Runner,
  root: string,
  options: RunOptions = {},
): Promise<OperationState | undefined> {
  const run = async (args: string[]): Promise<string> =>
    (await runner.run(args, { ...options, cwd: root })).toString('utf8');
  // One process for all marker paths: this runs with every list load.
  const files = await gitDirPaths(
    runner,
    root,
    [...MARKERS.map(([file]) => file), 'sequencer'],
    options,
  );
  const present = await Promise.all(MARKERS.map((_, i) => exists(files[i] ?? '')));
  const kind =
    MARKERS.find((_, i) => present[i])?.[1] ??
    (await readSequencerKind(resolve(files[MARKERS.length] ?? '', 'todo')));
  if (kind === undefined) {
    return undefined;
  }
  return { kind, unresolved: parseUnmerged(await run(unmergedFiles())) };
}

/**
 * Absolute paths of files inside the Git directory of the worktree at `root` (`rev-parse
 * --git-path`, which knows linked worktrees and `GIT_DIR`), in the order of `names`.
 */
export async function gitDirPaths(
  runner: Runner,
  root: string,
  names: readonly string[],
  options: RunOptions = {},
): Promise<string[]> {
  const output = (await runner.run(gitPaths(names), { ...options, cwd: root })).toString('utf8');
  const lines = output.split(/\r?\n/).slice(0, names.length);
  if (lines.length !== names.length) {
    throw new Error(`git rev-parse --git-path returned ${String(lines.length)} paths`);
  }
  return lines.map((path) => resolve(root, path));
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function readSequencerKind(todoPath: string): Promise<'cherry-pick' | 'revert' | undefined> {
  try {
    return sequencerKind(await readFile(todoPath, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Cherry-pick, revert and reset are refused during any operation (SPEC F16.4). */
export function assertNoOperation(state: OperationState | undefined): void {
  if (state !== undefined) {
    throw new OperationInProgress(state.kind);
  }
}
