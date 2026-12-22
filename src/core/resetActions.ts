// ResetActions: reset of the current branch (or a detached HEAD) to a commit (SPEC F17, DESIGN
// "Cherry-pick, revert, reset, tags"). No `vscode` import.
//
// Decisions:
// - `planReset` tells what each mode loses, `resetLoss` what a chosen mode (with or without a
//   stash first) loses. `reset` reads the state again right before it writes and refuses with
//   `ResetConfirmationRequired` if that loss is not covered by what the caller confirmed.
// - A hard reset loses the changes to tracked files (index or working tree against HEAD) and every
//   untracked or ignored file in the way of a file of the target: at its path, at the path of a
//   folder the target needs (a file there is replaced), or below a folder the target replaces by a
//   file. Git overwrites all of these without warning, nested repositories included (verified with
//   Git 2.56).
// - A mixed reset loses staged content that the working tree no longer has (changed again after
//   staging) and the stages of unresolved files. Not in SPEC F17.2; see DESIGN "Implementation
//   (T31)".
// - "Stash, then reset" stashes with `--include-untracked` and keeps the stash. A stash does not
//   take ignored files nor nested repositories; they stay in the loss. Before the reset runs, the
//   loss is computed again: anything the stash did not take and the user did not confirm stops the
//   reset.
// - Files marked assume-unchanged or skip-worktree hide their changes from `diff`; Git refuses the
//   reset if it would have to overwrite such a changed file ("not uptodate"), so nothing is lost.

import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ActionError, HeadMoved, ResetConfirmationRequired } from './actionErrors';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import { assertHash } from './gitActions';
import {
  headRef,
  ignoreCase,
  lostCommits,
  otherFiles,
  revParseCommit,
  stagedChanges,
  stashList,
  trackedChanges,
  trackedOnlyByCommit,
  unmergedFiles,
  unstagedChanges,
} from './gitArgs';
import * as writes from './gitWriteArgs';
import {
  assertNoOperation,
  parseUnmerged,
  readOperationState,
  splitNul,
  type OperationState,
} from './operationState';
import { parseStashList, type StashEntry } from './repoParsers';

export type ResetMode = writes.ResetMode;

/** Files a hard reset loses, by what a stash can do for them. */
export interface ResetFiles {
  /** Changes to tracked files in the index or the working tree; a stash takes them. */
  tracked: string[];
  /** Untracked files in the way of a file of the target; a stash takes them. */
  untracked: string[];
  /**
   * Ignored files in the way, and nested repositories in the way (ending in `/`) or files inside
   * them; a stash does not take them.
   */
  ignored: string[];
}

/** What the dialogs need to know before the reset runs. */
export interface ResetPlan {
  /** The commit the branch moves to. */
  target: string;
  /** HEAD when planning; pass it as `expectedHead`. */
  head: string;
  /** Short name of the current branch, `undefined` if HEAD is detached ("Reset HEAD"). */
  branch?: string;
  /** Commits that no branch, remote-tracking branch or tag reaches any more after the reset. */
  lostCommits: number;
  /** Files whose contents a hard reset loses. */
  hardLoses: ResetFiles;
  /** Files whose staged content a mixed reset loses (staged, then changed again; unresolved). */
  mixedLoses: string[];
  /**
   * Files with unresolved conflicts outside an operation (e.g. after a conflicting `stash pop`).
   * A soft reset and a stash refuse them.
   */
  unresolved: string[];
}

/** What a reset loses; nothing needs a confirmation if both are empty. */
export interface ResetLoss {
  commits: number;
  files: string[];
}

export interface ResetOptions {
  /** Default `mixed` (F17.1). */
  mode?: ResetMode;
  /** "Stash, then reset" (F17.3): stash including untracked files and keep the stash. */
  stashFirst?: boolean;
  /** `ResetPlan.head`; `HeadMoved` if HEAD is somewhere else now. */
  expectedHead?: string;
  /** `ResetPlan.branch`, `null` for a detached HEAD; `HeadMoved` if HEAD is on another branch. */
  expectedBranch?: string | null;
  /** The loss the user confirmed (`resetLoss` of the plan shown). */
  confirmed?: ResetLoss;
}

export interface ResetResult {
  mode: ResetMode;
  /** The branch that moved, `undefined` for a detached HEAD. */
  branch?: string;
  /** HEAD before the reset, for "Copy old hash" (F17.4). */
  oldHead: string;
  newHead: string;
  /** The stash made by "Stash, then reset"; absent if there was nothing to stash. */
  stash?: StashEntry;
}

/** Pathspecs per `ls-files` call, far below the argument limits of every platform. */
const PATHS_PER_CALL = 200;

/**
 * What a reset in `mode` loses according to `plan` (F17.2): the lost commits in every mode, files
 * for mixed and hard. With `stashFirst` only what a stash cannot take.
 */
export function resetLoss(plan: ResetPlan, mode: ResetMode, stashFirst = false): ResetLoss {
  let files: string[] = [];
  if (mode === 'hard') {
    const { tracked, untracked, ignored } = plan.hardLoses;
    files = stashFirst ? ignored : [...tracked, ...untracked, ...ignored];
  } else if (mode === 'mixed' && !stashFirst) {
    files = plan.mixedLoses;
  }
  return { commits: plan.lostCommits, files: sortedUnique(files) };
}

/** Whether the reset needs a confirmation (F17.2). */
export function needsConfirmation(loss: ResetLoss): boolean {
  return loss.commits > 0 || loss.files.length > 0;
}

/**
 * Whether "Stash, then reset" saves files that the reset in `mode` would lose (F17.3). Not with
 * unresolved files, which a stash refuses.
 */
export function canStash(plan: ResetPlan, mode: ResetMode): boolean {
  return (
    plan.unresolved.length === 0 &&
    resetLoss(plan, mode, true).files.length < resetLoss(plan, mode).files.length
  );
}

/** Whether `confirmed` covers `loss`: not more commits, no file that was not named. */
export function lossCovered(loss: ResetLoss, confirmed: ResetLoss | undefined): boolean {
  if (!needsConfirmation(loss)) return true;
  if (confirmed === undefined) return false;
  const named = new Set(confirmed.files);
  return loss.commits <= confirmed.commits && loss.files.every((file) => named.has(file));
}

export class ResetActions {
  /**
   * @param root top of the work tree of the view (cwd of all calls); may be a linked worktree
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    private readonly runner: Runner = createExecRunner(),
  ) {}

  operationState(): Promise<OperationState | undefined> {
    return readOperationState(this.runner, this.root);
  }

  /**
   * What resetting the current branch (or the detached HEAD) to `hash` loses in each mode.
   * Changes nothing, except that Git may refresh the stat information of the index.
   *
   * @throws OperationInProgress (F16.4), ActionError for an unknown commit or an unborn branch
   */
  async planReset(hash: string): Promise<ResetPlan> {
    assertNoOperation(await this.operationState());
    assertHash(hash);
    const head = await this.tip('HEAD');
    if (head === undefined) {
      throw new ActionError('The current branch has no commits yet.');
    }
    const target = await this.tip(hash);
    if (target === undefined) {
      throw new ActionError(`"${hash}" is not a commit of this repository.`);
    }
    const ref = await this.currentRef();
    // One after the other: a porcelain `diff` may refresh the index.
    const lost = Number.parseInt((await this.read(lostCommits(target, ref))).trim(), 10);
    const tracked = await this.list(trackedChanges());
    const staged = new Set(await this.list(stagedChanges()));
    const unstaged = await this.list(unstagedChanges());
    const unresolved = parseUnmerged(await this.read(unmergedFiles()));
    const inTheWay = await this.filesInTheWay(await this.list(trackedOnlyByCommit(target)));
    const plan: ResetPlan = {
      target,
      head,
      lostCommits: Number.isNaN(lost) ? 0 : lost,
      hardLoses: { tracked: sortedUnique(tracked), ...inTheWay },
      mixedLoses: sortedUnique([...unstaged.filter((file) => staged.has(file)), ...unresolved]),
      unresolved: sortedUnique(unresolved),
    };
    if (ref !== undefined) plan.branch = ref.slice('refs/heads/'.length);
    return plan;
  }

  /**
   * Resets the current branch (or the detached HEAD) to `hash` (F17). Refuses during any
   * operation, if HEAD moved (`expectedHead`, `expectedBranch`) and if the reset would lose more
   * than `confirmed`. With `stashFirst` the stash is kept, also if the reset fails afterwards.
   *
   * @throws OperationInProgress, HeadMoved, ResetConfirmationRequired, ActionError (unresolved
   *   files with a soft reset or a stash, nothing reset after a stash), GitFailed
   */
  async reset(hash: string, options: ResetOptions = {}): Promise<ResetResult> {
    const mode = options.mode ?? 'mixed';
    if (!['soft', 'mixed', 'hard'].includes(mode)) {
      throw new ActionError(`Unknown reset mode: ${String(mode)}`);
    }
    const stashFirst = options.stashFirst === true;
    const plan = await this.planReset(hash);
    assertExpected(plan, options);
    if (plan.unresolved.length > 0 && (mode === 'soft' || stashFirst)) {
      throw new ActionError(
        `${String(plan.unresolved.length)} file(s) have unresolved conflicts. ` +
          (mode === 'soft'
            ? 'A soft reset keeps the index and cannot keep them; resolve them first.'
            : 'A stash cannot take them; resolve them first.'),
      );
    }
    const loss = resetLoss(plan, mode, stashFirst);
    if (!lossCovered(loss, options.confirmed)) {
      throw new ResetConfirmationRequired(loss.commits, loss.files);
    }

    const stash = stashFirst ? await this.stash(plan) : undefined;
    if (stashFirst) {
      // Also without a new entry: whatever is left must have been confirmed.
      const after = await this.planReset(hash);
      if (after.head !== plan.head || !lossCovered(resetLoss(after, mode), options.confirmed)) {
        throw new ActionError(
          'The stash did not take all changes, so nothing was reset.' +
            (stash === undefined
              ? ''
              : ` What was stashed is kept in the stash (${stash.sha.slice(0, 8)}).`),
        );
      }
    }
    try {
      await this.write(writes.reset(mode, plan.target));
    } catch (error) {
      if (stash === undefined) throw error;
      throw new ActionError(
        `The reset failed. Your changes are kept in the stash (${stash.sha.slice(0, 8)}).`,
        error instanceof GitFailed ? error.stderr : messageOf(error),
      );
    }
    const result: ResetResult = {
      mode,
      oldHead: plan.head,
      newHead: (await this.tip('HEAD')) ?? plan.target,
    };
    if (plan.branch !== undefined) result.branch = plan.branch;
    if (stash !== undefined) result.stash = stash;
    return result;
  }

  /** `stash push --include-untracked`; the new entry, `undefined` if there was nothing to stash. */
  private async stash(plan: ResetPlan): Promise<StashEntry | undefined> {
    // Unique, to find exactly this entry: the stash list is shared with other worktrees.
    const message = `historian: before reset to ${plan.target.slice(0, 8)} [${randomUUID()}]`;
    const own = async (): Promise<StashEntry | undefined> =>
      parseStashList(await this.read(stashList())).find((entry) => entry.subject.endsWith(message));
    try {
      await this.write(writes.stashPush(message));
    } catch (error) {
      const partial = await own();
      const gitMessage = error instanceof GitFailed ? error.stderr : messageOf(error);
      throw new ActionError(
        partial === undefined
          ? 'Stashing failed; nothing was reset.'
          : `Stashing failed; nothing was reset. What was stashed is kept in the stash ` +
              `(${partial.sha.slice(0, 8)}).`,
        gitMessage,
      );
    }
    return own();
  }

  /**
   * The untracked and ignored files in the way of the target's files `paths` (which the index
   * does not have). Nested repositories and files inside them count as ignored.
   */
  private async filesInTheWay(
    paths: readonly string[],
  ): Promise<Pick<ResetFiles, 'untracked' | 'ignored'>> {
    const untracked: string[] = [];
    const ignored: string[] = [];
    if (paths.length === 0) return { untracked, ignored };
    const finder = new DiskPaths(this.root, await this.ignoresCase());
    const candidates = new Set<string>();
    for (const path of paths) {
      const found = finder.inTheWay(path);
      if (found === undefined) continue;
      if (finder.insideNestedRepository(found)) {
        ignored.push(found);
      } else {
        candidates.add(found);
      }
    }
    const list = [...candidates];
    for (let i = 0; i < list.length; i += PATHS_PER_CALL) {
      const chunk = list.slice(i, i + PATHS_PER_CALL);
      for (const file of await this.list(otherFiles(chunk, false))) {
        (file.endsWith('/') ? ignored : untracked).push(file);
      }
      ignored.push(...(await this.list(otherFiles(chunk, true))));
    }
    return { untracked: sortedUnique(untracked), ignored: sortedUnique(ignored) };
  }

  private async ignoresCase(): Promise<boolean> {
    try {
      return (await this.read(ignoreCase())).trim() === 'true';
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return false;
      throw error;
    }
  }

  /** Full name of the current branch, `undefined` if HEAD is detached. */
  private async currentRef(): Promise<string | undefined> {
    try {
      const ref = (await this.read(headRef())).trimEnd();
      return ref.startsWith('refs/heads/') ? ref : undefined;
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  /** Commit of a revision, `undefined` if there is none (unborn HEAD, unknown hash). */
  private async tip(rev: string): Promise<string | undefined> {
    try {
      return (await this.read(revParseCommit(rev))).trim();
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  private async list(args: readonly string[]): Promise<string[]> {
    return splitNul(await this.read(args));
  }

  private async read(args: readonly string[]): Promise<string> {
    return (await this.runner.run(args, { cwd: this.root })).toString('utf8');
  }

  /** A writing call, with the longer timeout. */
  private async write(args: readonly string[]): Promise<string> {
    const options: RunOptions = { cwd: this.root, timeoutMs: writes.WRITE_TIMEOUT_MS };
    return (await this.runner.run(args, options)).toString('utf8');
  }
}

/**
 * Looks up repository-relative paths on disk, without following symbolic links. With
 * `ignoreCase` a name matches an entry that differs only in case, as on the file systems where
 * Git sets `core.ignorecase`.
 */
export class DiskPaths {
  private readonly entries = new Map<string, string[]>();

  constructor(
    readonly root: string,
    readonly ignoreCase: boolean,
  ) {}

  /**
   * What a file of the target at `path` replaces on disk: the entry at `path` itself, or the
   * first entry on the way there that is not a folder (Git replaces it by a folder). The path is
   * spelled as on disk. `undefined` if nothing is in the way.
   */
  inTheWay(path: string): string | undefined {
    const parts = path.split('/');
    const found: string[] = [];
    for (const [i, part] of parts.entries()) {
      const name = this.entry(found, part);
      if (name === undefined) return undefined;
      found.push(name);
      const stats = lstatSync(join(this.root, ...found), { throwIfNoEntry: false });
      if (stats === undefined) return undefined;
      if (i < parts.length - 1 && !stats.isDirectory()) break;
    }
    return found.join('/');
  }

  /** Whether a folder above `path` (below the root) is a nested repository. */
  insideNestedRepository(path: string): boolean {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const git = join(this.root, ...parts.slice(0, i), '.git');
      if (lstatSync(git, { throwIfNoEntry: false }) !== undefined) return true;
    }
    return false;
  }

  /** The name of the entry `name` in the folder `dir` (parts below the root), as on disk. */
  private entry(dir: readonly string[], name: string): string | undefined {
    const key = dir.join('/');
    let names = this.entries.get(key);
    if (names === undefined) {
      try {
        names = readdirSync(join(this.root, ...dir));
      } catch {
        names = [];
      }
      this.entries.set(key, names);
    }
    if (names.includes(name)) return name;
    if (!this.ignoreCase) return undefined;
    const folded = foldName(name);
    return names.find((entry) => foldName(entry) === folded);
  }
}

/**
 * A name as the case-insensitive file systems of macOS and Windows compare it: case and Unicode
 * normalization do not matter (Git reports NFC names on macOS; HFS+ stores NFD).
 */
function foldName(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

function assertExpected(plan: ResetPlan, options: ResetOptions): void {
  if (options.expectedHead !== undefined && options.expectedHead !== plan.head) {
    throw new HeadMoved(options.expectedHead, plan.head);
  }
  if (options.expectedBranch !== undefined && options.expectedBranch !== (plan.branch ?? null)) {
    throw new HeadMoved(options.expectedHead ?? plan.head, plan.head);
  }
}

function sortedUnique(files: readonly string[]): string[] {
  return [...new Set(files)].sort();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
