// ApplyActions: cherry-pick and revert of one or two commits and the stopped operations of one
// repository (DESIGN "Cherry-pick, revert, reset, tags", SPEC F14 to F16). No `vscode` import.
//
// Decisions:
// - `core` decides what needs a confirmation (`plan…`) and refuses an action whose confirmation
//   the caller did not pass (`ConfirmationRequired`); the VS Code side only asks.
// - Every action reads the state itself right before it writes: operation in progress (F16.4),
//   HEAD (`expectedHead`), changes to tracked files (F14.2).
// - "Apply without committing" never leaves an operation behind (acceptance criterion 3): after
//   the call, `<operation> --quit` removes what Git keeps (`REVERT_HEAD`, the sequencer state of
//   a multi-commit run that stopped). After a conflict only "Undo" (`undo`) is left (F16.3).
//   After any other failure the clean tree it started from is restored with `reset --merge`.
// - A cherry-pick or revert that stops in commit mode (conflict, empty result) stays in progress
//   for "Continue", "Skip" or "Abort"; the error says so.

import { readFileSync } from 'node:fs';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import {
  ActionError,
  AlreadyOnBranch,
  ApplyConflict,
  classifyApplyFailure,
  ConfirmationRequired,
  DirtyWorkingTree,
  EmptyResult,
  HeadMoved,
  UnresolvedFiles,
  WouldOverwrite,
  type ApplyConfirmation,
} from './actionErrors';
import { assertHash } from './gitActions';
import {
  commitParents,
  countRevisions,
  headRef,
  isAncestor,
  revParseCommit,
  sortedByDate,
  stagedChanges,
  trackedChanges,
  unmergedFiles,
} from './gitArgs';
import * as writes from './gitWriteArgs';
import {
  assertNoOperation,
  gitDirPaths,
  parseUnmerged,
  readOperationState,
  splitNul,
  type OperationState,
} from './operationState';

export type ApplyOperation = 'cherry-pick' | 'revert';

/**
 * How the changes are applied (F14.2, F15.2): `commit` (default), `recordOrigin` (`-x`, cherry-pick
 * only) or `noCommit` (index and working tree only, needs no changes to tracked files).
 */
export type ApplyMode = 'commit' | 'recordOrigin' | 'noCommit';

/** What the dialogs need to know before the action runs. */
export interface ApplyPlan {
  operation: ApplyOperation;
  /** The commits in the order they are applied: cherry-pick older first, revert newer first. */
  hashes: string[];
  /** Merge commits among `hashes`; applied relative to the first parent, needs a confirmation. */
  mergeCommits: string[];
  /** Cherry-pick: commits that are part of the current branch already; they are not applied. */
  alreadyOnBranch: string[];
  /** Revert: commits that are not part of the current branch; needs a confirmation (F15.4). */
  notOnBranch: string[];
  /** HEAD when planning; pass it as `expectedHead` to refuse if HEAD moved in the meantime. */
  head: string;
  /** Short name of the current branch, `undefined` if HEAD is detached. */
  branch?: string;
}

/** The confirmations the user has given. */
export type ApplyConfirmations = Partial<Record<ApplyConfirmation, boolean>>;

export interface ApplyOptions {
  mode?: ApplyMode;
  confirmed?: ApplyConfirmations;
  /** `ApplyPlan.head`; `HeadMoved` if HEAD is somewhere else now. */
  expectedHead?: string;
}

export interface ApplyResult {
  operation: ApplyOperation;
  /** The commits that were applied; cherry-pick leaves out `skipped`. */
  applied: string[];
  /** Cherry-pick: commits left out because the current branch has them already (F14.4). */
  skipped: string[];
  /** HEAD afterwards. */
  head: string;
  /** Without committing: the changes were in the tree already, nothing differs from HEAD. */
  unchanged?: boolean;
}

/** What "Abort" discards (F16.2). */
export interface AbortLoss {
  operation: ApplyOperation;
  /** Commits the operation has made so far; they are no longer on the branch afterwards. */
  commits: number;
  /** Files whose staged changes are dropped: the changes applied so far and the resolutions. */
  files: string[];
}

/** The trimmed content of a file, `undefined` if it cannot be read. */
function readTrimmed(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
}

/** After "Continue", "Skip" or "Abort": what is still in progress (`undefined`: nothing). */
export interface StepResult {
  state?: OperationState;
}

const OPERATIONS: readonly string[] = ['cherry-pick', 'revert'];

export class ApplyActions {
  /**
   * @param root work tree of the view (cwd of all calls); may be a linked worktree
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    private readonly runner: Runner = createExecRunner(),
  ) {}

  /** The operation in progress, also one started outside the extension (F16.1). */
  operationState(): Promise<OperationState | undefined> {
    return readOperationState(this.runner, this.root);
  }

  /**
   * What cherry-picking `hashes` needs: the order, merge commits and commits the branch has
   * already (F14.1, F14.3, F14.4).
   *
   * @throws OperationInProgress (F16.4), ActionError for an unknown commit or an unborn branch
   */
  planCherryPick(hashes: readonly string[]): Promise<ApplyPlan> {
    return this.plan('cherry-pick', hashes);
  }

  /** What reverting `hashes` needs (F15.1, F15.3, F15.4). */
  planRevert(hashes: readonly string[]): Promise<ApplyPlan> {
    return this.plan('revert', hashes);
  }

  /**
   * Cherry-picks one or two commits onto the current branch, the older one first (F14).
   *
   * @throws OperationInProgress, AlreadyOnBranch, ConfirmationRequired, HeadMoved,
   *   DirtyWorkingTree (also: local changes in the way), WouldOverwrite, ApplyConflict, EmptyResult
   */
  cherryPick(hashes: readonly string[], options: ApplyOptions = {}): Promise<ApplyResult> {
    return this.apply('cherry-pick', hashes, options);
  }

  /**
   * Reverts one or two commits, the newer one first (F15). Same errors as `cherryPick`, except
   * for `AlreadyOnBranch`; a commit outside the branch needs `confirmed.notOnBranch`.
   */
  revert(hashes: readonly string[], options: ApplyOptions = {}): Promise<ApplyResult> {
    return this.apply('revert', hashes, options);
  }

  /**
   * Commits the resolved commit with the prepared message and goes on with the rest (F16.2).
   *
   * @throws UnresolvedFiles (before Git runs), ApplyConflict if the next commit stops,
   *   EmptyResult if the resolution changes nothing (then "Skip" is what is left)
   */
  async continueOperation(): Promise<StepResult> {
    const state = await this.stoppedOperation();
    if (state.unresolved.length > 0) {
      throw new UnresolvedFiles(state.unresolved);
    }
    return this.step(state.kind, 'continue', writes.CONTINUE_ENV);
  }

  /** Leaves out the current commit, also one that became empty, and goes on (F16.2). */
  async skipOperation(): Promise<StepResult> {
    const state = await this.stoppedOperation();
    return this.step(state.kind, 'skip');
  }

  /**
   * Returns to the state before the operation (F16.2); the caller asks for a confirmation first.
   * Nothing from the first commit up to the stop survives.
   */
  async abortOperation(): Promise<StepResult> {
    const state = await this.stoppedOperation();
    return this.step(state.kind, 'abort');
  }

  /**
   * What "Abort" discards, for its confirmation (F16.2): the commits the operation has made so
   * far (Git rewinds to `sequencer/head` only while HEAD is still at `sequencer/abort-safety`) and
   * the files whose index differs from HEAD, which holds the conflict resolutions (`reset
   * --merge`). Unstaged changes to other files survive.
   *
   * @throws ActionError if no cherry-pick or revert is in progress
   */
  async abortLoss(): Promise<AbortLoss> {
    const state = await this.stoppedOperation();
    const [staged, commits] = await Promise.all([this.stagedFiles(), this.sequencerCommits()]);
    const files = [...new Set([...staged, ...state.unresolved])];
    return { operation: state.kind, commits, files };
  }

  /** Commits a multi-commit run has made since it started; 0 if Git would not rewind. */
  private async sequencerCommits(): Promise<number> {
    const [headFile, safetyFile] = await gitDirPaths(this.runner, this.root, [
      'sequencer/head',
      'sequencer/abort-safety',
    ]);
    const start = readTrimmed(headFile ?? '');
    const safety = readTrimmed(safetyFile ?? '');
    const head = await this.tip('HEAD');
    if (start === undefined || head === undefined || safety !== head || start === head) return 0;
    const count = await this.read(countRevisions(), { input: `${head}\n^${start}\n` });
    return Number.parseInt(count.trim(), 10) || 0;
  }

  /**
   * "Undo" after conflicts of an action without committing (F16.3): `reset --merge` back to HEAD.
   * Safe only right after such a conflict, because the tree had no changes to tracked files
   * before the action; offer it from that message only, after a confirmation. `actionChanged` is
   * `ApplyConflict.changed` of that conflict: `reset --merge` also drops staged changes, so undo
   * refuses if a file outside it has staged changes now (the user staged it after the conflict).
   * Unstaged changes the user made later to files the action did not touch survive.
   *
   * @throws OperationInProgress (use "Abort" there), HeadMoved, ActionError if there is nothing
   *   to undo or other staged changes would be lost
   */
  async undo(actionChanged: readonly string[], expectedHead?: string): Promise<void> {
    assertNoOperation(await this.operationState());
    await this.assertHead(expectedHead);
    const [changed, unmerged] = await Promise.all([this.changedFiles(), this.unresolvedFiles()]);
    if (changed.length === 0 && unmerged.length === 0) {
      throw new ActionError('There is nothing to undo.');
    }
    const own = new Set(actionChanged);
    const foreign = (await this.stagedFiles()).filter((file) => !own.has(file));
    if (foreign.length > 0) {
      throw new ActionError(
        `Undo would also discard staged changes that the action did not make: ` +
          `${foreign.join(', ')}. Unstage or commit them first.`,
      );
    }
    await this.write(writes.resetMerge());
  }

  private async plan(operation: ApplyOperation, hashes: readonly string[]): Promise<ApplyPlan> {
    assertNoOperation(await this.operationState());
    const unique = [...new Set(hashes.map(assertHash))];
    if (unique.length < 1 || unique.length > 2) {
      throw new ActionError('Select one or two commits.');
    }
    const head = await this.tip('HEAD');
    if (head === undefined) {
      throw new ActionError('The current branch has no commits yet.');
    }
    for (const sha of unique) {
      if ((await this.tip(sha)) === undefined) {
        throw new ActionError(`"${sha}" is not a commit of this repository.`);
      }
    }
    const oldestFirst = await this.oldestFirst(unique);
    const ordered = operation === 'cherry-pick' ? oldestFirst : [...oldestFirst].reverse();
    const mergeCommits: string[] = [];
    const onBranch: string[] = [];
    for (const sha of ordered) {
      const parents = (await this.read(commitParents(sha))).trim().split(/\s+/).filter(Boolean);
      if (parents.length > 1) mergeCommits.push(sha);
      if (await this.reaches(sha, head)) onBranch.push(sha);
    }
    const branch = await this.branchName();
    return {
      operation,
      hashes: ordered,
      mergeCommits,
      alreadyOnBranch: operation === 'cherry-pick' ? onBranch : [],
      notOnBranch: operation === 'revert' ? ordered.filter((sha) => !onBranch.includes(sha)) : [],
      head,
      ...(branch === undefined ? {} : { branch }),
    };
  }

  private async apply(
    operation: ApplyOperation,
    hashes: readonly string[],
    options: ApplyOptions,
  ): Promise<ApplyResult> {
    const mode = options.mode ?? 'commit';
    if (operation === 'revert' && mode === 'recordOrigin') {
      throw new ActionError('A revert does not record an origin.');
    }
    const noCommit = mode === 'noCommit';
    const plan = await this.plan(operation, hashes);
    await this.assertHead(options.expectedHead, plan.head);

    const todo = plan.hashes.filter((sha) => !plan.alreadyOnBranch.includes(sha));
    if (todo.length === 0) {
      throw new AlreadyOnBranch(plan.alreadyOnBranch);
    }
    const merges = plan.mergeCommits.filter((sha) => todo.includes(sha));
    if (merges.length > 0 && options.confirmed?.mergeCommit !== true) {
      throw new ConfirmationRequired('mergeCommit', merges);
    }
    if (plan.notOnBranch.length > 0 && options.confirmed?.notOnBranch !== true) {
      throw new ConfirmationRequired('notOnBranch', plan.notOnBranch);
    }
    if (noCommit) {
      const changed = await this.changedFiles();
      if (changed.length > 0) {
        throw new DirtyWorkingTree(changed);
      }
    }

    const mergeCommit = merges.length > 0;
    const args =
      operation === 'cherry-pick'
        ? writes.cherryPick(todo, { noCommit, recordOrigin: mode === 'recordOrigin', mergeCommit })
        : writes.revert(todo, { noCommit, mergeCommit });
    let failure: unknown;
    try {
      await this.write(args);
    } catch (error) {
      failure = error;
    }
    let settled = true;
    if (noCommit) {
      settled = await this.settle(operation, failure !== undefined && !isConflict(failure));
    }
    if (failure !== undefined) {
      const error = await this.applyFailure(operation, noCommit, failure);
      if (!settled && error instanceof Error) {
        error.message = `${error.message}\n${NOT_RESTORED}`;
      }
      throw error;
    }
    const result: ApplyResult = {
      operation,
      applied: todo,
      skipped: plan.alreadyOnBranch,
      head: (await this.tip('HEAD')) ?? plan.head,
    };
    if (noCommit && (await this.changedFiles()).length === 0) {
      result.unchanged = true;
    }
    return result;
  }

  /**
   * After a run without committing: no operation may be left in progress. `restore`: the run
   * failed for another reason than a conflict, so the clean tree before it is restored.
   * Returns false if that failed: changes of the run may still be in the index and work tree.
   */
  private async settle(operation: ApplyOperation, restore: boolean): Promise<boolean> {
    try {
      const state = await this.operationState();
      if (state !== undefined && OPERATIONS.includes(state.kind)) {
        await this.write(writes.operationStep(operation, 'quit'));
      }
      if (restore) {
        await this.write(writes.resetMerge());
      }
      return true;
    } catch {
      // The failure of the action itself stays the message; the caller adds that the changes
      // of the run may have been left behind.
      return false;
    }
  }

  /** The typed error for a failed cherry-pick or revert. */
  private async applyFailure(
    operation: ApplyOperation,
    noCommit: boolean,
    error: unknown,
  ): Promise<unknown> {
    if (!(error instanceof GitFailed)) {
      return error;
    }
    const { stderr } = error;
    switch (classifyApplyFailure(stderr)) {
      case 'conflict': {
        const files = await this.unresolvedFiles();
        const changed = noCommit ? [...new Set([...(await this.stagedFiles()), ...files])] : files;
        return new ApplyConflict(operation, !noCommit, files, stderr, changed);
      }
      case 'empty':
        return new EmptyResult(operation, stderr);
      case 'overwrite':
        return this.overwriteError(stderr);
      default:
        return error;
    }
  }

  /** Changes to tracked files are in the way (commit or stash first), or untracked files are. */
  private async overwriteError(stderr: string): Promise<unknown> {
    let changed: string[] = [];
    try {
      changed = await this.changedFiles();
    } catch {
      // Without HEAD there are no tracked changes to name.
    }
    if (changed.length > 0) {
      return new DirtyWorkingTree(changed);
    }
    const files = stderr
      .split('\n')
      .flatMap((line) => (line.startsWith('\t') ? [line.slice(1)] : []));
    return new WouldOverwrite(files, stderr);
  }

  private async stoppedOperation(): Promise<OperationState & { kind: ApplyOperation }> {
    const state = await this.operationState();
    if (state === undefined) {
      throw new ActionError('No cherry-pick or revert is in progress.');
    }
    if (state.kind !== 'cherry-pick' && state.kind !== 'revert') {
      throw new ActionError(
        `A ${state.kind} is in progress. Finish or abort it with Git or Source Control.`,
      );
    }
    return { ...state, kind: state.kind };
  }

  private async step(
    operation: ApplyOperation,
    command: writes.OperationCommand,
    env?: Record<string, string>,
  ): Promise<StepResult> {
    try {
      await this.write(writes.operationStep(operation, command), env);
    } catch (error) {
      throw await this.stepFailure(operation, error);
    }
    const state = await this.operationState();
    return state === undefined ? {} : { state };
  }

  private async stepFailure(operation: ApplyOperation, error: unknown): Promise<unknown> {
    if (!(error instanceof GitFailed)) {
      return error;
    }
    const { stderr } = error;
    switch (classifyApplyFailure(stderr)) {
      case 'unresolved':
        return new UnresolvedFiles(await this.unresolvedFiles(), stderr);
      case 'conflict':
        return new ApplyConflict(operation, true, await this.unresolvedFiles(), stderr);
      case 'empty':
        return new EmptyResult(operation, stderr);
      case 'overwrite':
        return this.overwriteError(stderr);
      default:
        return error;
    }
  }

  /** Oldest commit first: by ancestry, otherwise by commit date. */
  private async oldestFirst(shas: readonly string[]): Promise<string[]> {
    const [a, b] = shas;
    if (a === undefined || b === undefined) return [...shas];
    if (await this.reaches(a, b)) return [a, b];
    if (await this.reaches(b, a)) return [b, a];
    const newestFirst = splitLines(await this.read(sortedByDate([a, b])));
    return newestFirst.reverse();
  }

  private async assertHead(expected: string | undefined, known?: string): Promise<void> {
    if (expected === undefined) return;
    const actual = known ?? (await this.tip('HEAD'));
    if (actual !== expected) {
      throw new HeadMoved(expected, actual ?? '');
    }
  }

  private async branchName(): Promise<string | undefined> {
    try {
      return (await this.read(headRef())).trimEnd().replace(/^refs\/heads\//, '');
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  private changedFiles(): Promise<string[]> {
    return this.read(trackedChanges()).then(splitNul);
  }

  /** Files whose index differs from HEAD (also unresolved files). */
  private stagedFiles(): Promise<string[]> {
    return this.read(stagedChanges()).then(splitNul);
  }

  private unresolvedFiles(): Promise<string[]> {
    return this.read(unmergedFiles()).then(parseUnmerged);
  }

  /** Commit of a revision, `undefined` if there is none (unborn HEAD). */
  private async tip(rev: string): Promise<string | undefined> {
    try {
      return (await this.read(revParseCommit(rev))).trim();
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  private async reaches(tip: string, base: string): Promise<boolean> {
    try {
      await this.read(isAncestor(tip, base));
      return true;
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return false;
      throw error;
    }
  }

  private async read(args: readonly string[], options: RunOptions = {}): Promise<string> {
    return (await this.runner.run(args, { cwd: this.root, ...options })).toString('utf8');
  }

  /** A writing call, with the longer timeout (hooks may run). */
  private async write(args: readonly string[], env?: Record<string, string>): Promise<string> {
    const options: RunOptions = { cwd: this.root, timeoutMs: writes.WRITE_TIMEOUT_MS };
    if (env !== undefined) options.env = env;
    return (await this.runner.run(args, options)).toString('utf8');
  }
}

/** Added to the failure of a run without committing whose changes could not be removed. */
export const NOT_RESTORED =
  'The changes applied so far could not be removed and may still be staged. Check the working tree.';

function isConflict(error: unknown): boolean {
  return error instanceof GitFailed && classifyApplyFailure(error.stderr) === 'conflict';
}

function splitLines(output: string): string[] {
  return output.split('\n').filter((line) => line.length > 0);
}
