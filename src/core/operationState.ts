// Which operation is in progress in a repository (SPEC F16, DESIGN "Cherry-pick, revert, reset,
// tags"). Read-only: `rev-parse --git-path` for the marker files, `diff --diff-filter=U` for the
// unresolved files. Also finds operations that were started outside the extension.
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

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OperationInProgress, type OperationKind } from './actionErrors';
import type { Runner, RunOptions } from './exec';
import { gitPath, unmergedFiles } from './gitArgs';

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
  const files = await Promise.all(
    [...MARKERS.map(([file]) => file), 'sequencer'].map(async (file) => {
      const path = (await run(gitPath(file))).replace(/\r?\n$/, '');
      return resolve(root, path);
    }),
  );
  const kind =
    MARKERS.find((_, i) => existsSync(files[i] ?? ''))?.[1] ??
    readSequencerKind(resolve(files[MARKERS.length] ?? '', 'todo'));
  if (kind === undefined) {
    return undefined;
  }
  return { kind, unresolved: splitNul(await run(unmergedFiles())) };
}

function readSequencerKind(todoPath: string): 'cherry-pick' | 'revert' | undefined {
  try {
    return sequencerKind(readFileSync(todoPath, 'utf8'));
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
