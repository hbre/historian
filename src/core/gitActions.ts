// GitActions: the writing actions of one repository (DESIGN "Writing actions", SPEC F6 to F8).
//
// Decisions:
// - `core` decides (what is merged, what needs confirmation); the VS Code side only asks and
//   reports. No `vscode` import.
// - Reads use the argument lists of gitArgs.ts, writes those of gitWriteArgs.ts.
// - Every action reads the current state itself and does not trust what the view showed.

import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import { ActionError, CheckedOutElsewhere, NotMerged, WouldOverwrite } from './actionErrors';
import {
  branchRefs,
  checkBranchName,
  checkIgnore,
  gitCommonDir,
  gitPath,
  remoteNames,
  stashList,
  worktreeList,
} from './gitArgs';
import * as writes from './gitWriteArgs';
import {
  parseBranchRefs,
  parseRemoteNames,
  parseStashList,
  parseWorktrees,
  type RefEntry,
  type StashEntry,
  type Worktree,
} from './repoParsers';
import { proposedWorktreePath, WORKTREES_DIR, type WorktreeLocation } from './worktreePath';

export * from './actionErrors';

/** Real path, or the absolute path if it does not exist. */
export function samePath(a: string, b: string): boolean {
  return realPathOrSelf(a) === realPathOrSelf(b);
}

function realPathOrSelf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export type SwitchTarget =
  | { kind: 'branch'; branch: string }
  /** A remote-tracking branch, short name (`origin/topic`). */
  | { kind: 'remote'; remoteBranch: string }
  | { kind: 'detached'; sha: string }
  | { kind: 'newBranch'; branch: string; sha: string };

export interface SwitchResult {
  /**
   * The stash that was not (completely) restored and therefore still exists, and what Git said
   * about it.
   */
  stashKept?: { sha: string; reason: string };
}

/** A remote-tracking branch and the local branch that "switch" uses for it (SPEC F6.2). */
export interface TrackingTarget {
  remote: RefEntry;
  localName: string;
  /** The existing local branch of that name; it is used as it is. */
  local?: RefEntry;
}

/** What a new worktree checks out (SPEC F7.2); never a detached HEAD. */
export type WorktreeSource =
  | { kind: 'branch'; branch: string }
  /** A remote-tracking branch: a new tracking branch, or the existing local one. */
  | { kind: 'remote'; remoteBranch: string }
  | { kind: 'newBranch'; branch: string; sha: string };

/** Files that mark an unfinished operation whose state a stash would destroy. */
const OPERATION_FILES = [
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
] as const;

const WOULD_OVERWRITE_RE = /would be (overwritten|removed) by|would lose untracked files/i;
const IN_USE_RE = /(?:already checked out|already used by worktree) at '(.+)'/;
const FULL_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function assertHash(sha: string): string {
  if (!FULL_HASH.test(sha)) {
    throw new ActionError(`"${sha}" is not a full commit hash.`);
  }
  return sha;
}

/** A failed writing call as a typed error, if it is one of the known refusals. */
function typedError(error: unknown, branch: string): unknown {
  if (!(error instanceof GitFailed)) {
    return error;
  }
  const { stderr } = error;
  if (WOULD_OVERWRITE_RE.test(stderr)) {
    const files = stderr
      .split('\n')
      .flatMap((line) => (line.startsWith('\t') ? [line.slice(1)] : []));
    return new WouldOverwrite(files, stderr);
  }
  const inUse = IN_USE_RE.exec(stderr);
  if (inUse?.[1] !== undefined) {
    return new CheckedOutElsewhere(branch, inUse[1], stderr);
  }
  if (/is not fully merged/.test(stderr)) {
    return new NotMerged(branch, stderr);
  }
  return error;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A new worktree needs a path that is free or an empty folder (SPEC F7.3). */
function assertFree(path: string): void {
  let entries: string[];
  try {
    entries = readdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new ActionError(`"${path}" cannot be used as a worktree folder.`, messageOf(error));
  }
  if (entries.length > 0) {
    throw new ActionError(`The folder "${path}" is not empty.`);
  }
}

export class GitActions {
  /**
   * @param root work tree of the view (cwd of all calls); may be a linked worktree
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    private readonly runner: Runner = createExecRunner(),
  ) {}

  /** Local branches, remote-tracking branches and tags. */
  async refs(): Promise<RefEntry[]> {
    return parseBranchRefs(await this.read(branchRefs()));
  }

  async remotes(): Promise<string[]> {
    return parseRemoteNames(await this.read(remoteNames()));
  }

  /** All worktrees, the main worktree first. */
  async worktrees(): Promise<Worktree[]> {
    try {
      return parseWorktrees(await this.read(worktreeList()), '\0');
    } catch (error) {
      // Git < 2.36 does not know `-z` (usage error).
      if (!(error instanceof GitFailed && error.exitCode === 129)) {
        throw error;
      }
      return parseWorktrees(await this.read(worktreeList(false)), '\n');
    }
  }

  /**
   * Rejects what Git would not accept as a new branch name, and what it would expand (`@{-1}`).
   */
  async assertNewBranchName(name: string): Promise<void> {
    const invalid = new ActionError(`"${name}" is not a valid branch name.`);
    if (name === '' || name.startsWith('-') || name.includes('@{') || name === 'HEAD') {
      throw invalid;
    }
    try {
      await this.read(checkBranchName(name));
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode !== null) throw invalid;
      throw error;
    }
    if ((await this.refs()).some((ref) => ref.kind === 'local' && ref.name === name)) {
      throw new ActionError(`A branch named "${name}" already exists.`);
    }
  }

  /** The local branch behind a remote-tracking branch (`origin/topic` → `topic`). */
  async trackingTarget(remoteBranch: string): Promise<TrackingTarget> {
    const [refs, remotes] = await Promise.all([this.refs(), this.remotes()]);
    const remote = refs.find((ref) => ref.kind === 'remote' && ref.name === remoteBranch);
    // The longest match, because a remote name may contain `/`.
    const prefix = remotes
      .filter((name) => remoteBranch.startsWith(`${name}/`))
      .sort((a, b) => b.length - a.length)[0];
    if (remote === undefined || remote.symref !== undefined || prefix === undefined) {
      throw new ActionError(`"${remoteBranch}" is not a remote branch.`);
    }
    const localName = remoteBranch.slice(prefix.length + 1);
    const local = refs.find((ref) => ref.kind === 'local' && ref.name === localName);
    return local === undefined ? { remote, localName } : { remote, localName, local };
  }

  /**
   * Switches to a branch, commit or new branch (SPEC F6.1, F6.2, F6.5).
   *
   * @param options.stash stash local changes including untracked files, switch and restore them
   *   (F6.3); offered after a `WouldOverwrite`
   * @throws WouldOverwrite, CheckedOutElsewhere
   */
  async switchTo(target: SwitchTarget, options: { stash?: boolean } = {}): Promise<SwitchResult> {
    const { args, label } = await this.prepareSwitch(target);
    const run = async (): Promise<void> => {
      try {
        await this.write(args);
      } catch (error) {
        throw typedError(error, label);
      }
    };
    if (options.stash !== true) {
      await run();
      return {};
    }
    return this.stashed(label, run);
  }

  /** `git branch <name> <sha>`, without switching (SPEC F6.5). */
  async createBranch(name: string, sha: string): Promise<void> {
    assertHash(sha);
    await this.assertNewBranchName(name);
    await this.write(writes.createBranch(name, sha));
  }

  /** `git fetch --all --prune` (SPEC F6.6). */
  async fetch(): Promise<void> {
    await this.write(writes.fetchAll());
  }

  /** The branches at this commit that a new worktree can check out (SPEC F7.2). */
  async worktreeBranches(sha: string): Promise<WorktreeSource[]> {
    const [refs, trees] = await Promise.all([this.refs(), this.worktrees()]);
    const busy = new Set(trees.map((tree) => tree.branch));
    const choices: WorktreeSource[] = [];
    for (const ref of refs.filter((r) => r.sha === sha && r.symref === undefined)) {
      if (ref.kind === 'local' && !busy.has(ref.name)) {
        choices.push({ kind: 'branch', branch: ref.name });
      } else if (ref.kind === 'remote') {
        const { localName } = await this.trackingTarget(ref.name);
        if (!busy.has(localName)) choices.push({ kind: 'remote', remoteBranch: ref.name });
      }
    }
    return choices;
  }

  /** The path F7.3 proposes, relative to the main worktree also in a linked one. */
  async proposeWorktreePath(location: WorktreeLocation, branch: string): Promise<string> {
    return proposedWorktreePath(location, (await this.mainWorktree()).path, branch);
  }

  /**
   * `git worktree add` (SPEC F7). Below `.worktrees/` of the main worktree, that folder is also
   * added to `info/exclude`, so that `git status` stays clean.
   *
   * @returns the branch of the new worktree
   * @throws CheckedOutElsewhere
   */
  async addWorktree(path: string, source: WorktreeSource): Promise<{ branch: string }> {
    if (!isAbsolute(path)) {
      throw new ActionError(`The worktree path must be absolute: "${path}"`);
    }
    assertFree(path);
    const { args, branch } = await this.prepareWorktree(path, source);
    const main = await this.mainWorktree();
    try {
      await this.write(args);
    } catch (error) {
      throw typedError(error, branch);
    }
    if (!main.bare) {
      await this.excludeWorktreesDir(main.path, path);
    }
    return { branch };
  }

  private async mainWorktree(): Promise<Worktree> {
    const [main] = await this.worktrees();
    if (main === undefined) {
      throw new ActionError('Git lists no worktree.');
    }
    return main;
  }

  private async prepareWorktree(
    path: string,
    source: WorktreeSource,
  ): Promise<{ args: string[]; branch: string }> {
    switch (source.kind) {
      case 'newBranch':
        assertHash(source.sha);
        await this.assertNewBranchName(source.branch);
        return {
          args: writes.worktreeAdd(path, { name: source.branch, start: source.sha, track: false }),
          branch: source.branch,
        };
      case 'remote': {
        const { remote, localName, local } = await this.trackingTarget(source.remoteBranch);
        if (local !== undefined) {
          return this.prepareWorktree(path, { kind: 'branch', branch: localName });
        }
        await this.assertNewBranchName(localName);
        const start = remote.refName;
        return {
          args: writes.worktreeAdd(path, { name: localName, start, track: true }),
          branch: localName,
        };
      }
      case 'branch': {
        const { branch } = source;
        const refs = await this.refs();
        if (!refs.some((ref) => ref.kind === 'local' && ref.name === branch)) {
          throw new ActionError(`There is no local branch "${branch}".`);
        }
        const tree = (await this.worktrees()).find((t) => t.branch === branch);
        if (tree !== undefined) {
          throw new CheckedOutElsewhere(branch, tree.path);
        }
        return { args: writes.worktreeAdd(path, branch), branch };
      }
    }
  }

  /** F7.4: adds `.worktrees/` to `info/exclude` if `path` is below it and it is not ignored. */
  private async excludeWorktreesDir(main: string, path: string): Promise<void> {
    const inside = relative(realPathOrSelf(main), realPathOrSelf(path)).split(sep);
    if (inside.length < 2 || inside[0] !== WORKTREES_DIR) return;
    const entry = `${WORKTREES_DIR}/`;
    try {
      await this.read(checkIgnore(entry), { cwd: main });
      return;
    } catch (error) {
      // Exit code 1: not ignored.
      if (!(error instanceof GitFailed && error.exitCode === 1)) throw error;
    }
    const common = resolve(main, (await this.read(gitCommonDir(), { cwd: main })).trimEnd());
    const file = join(common, 'info', 'exclude');
    mkdirSync(join(common, 'info'), { recursive: true });
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const separator = text === '' || text.endsWith('\n') ? '' : '\n';
    appendFileSync(file, `${separator}${entry}\n`);
  }

  /** The `git switch` call for a target, after checking that the target exists and is free. */
  private async prepareSwitch(target: SwitchTarget): Promise<{ args: string[]; label: string }> {
    switch (target.kind) {
      case 'detached':
        return { args: writes.switchDetach(assertHash(target.sha)), label: target.sha.slice(0, 8) };
      case 'newBranch':
        assertHash(target.sha);
        await this.assertNewBranchName(target.branch);
        return { args: writes.switchCreate(target.branch, target.sha), label: target.branch };
      case 'remote': {
        const { remote, localName, local } = await this.trackingTarget(target.remoteBranch);
        if (local !== undefined) {
          return this.prepareSwitch({ kind: 'branch', branch: localName });
        }
        await this.assertNewBranchName(localName);
        return { args: writes.switchTrack(localName, remote.refName), label: localName };
      }
      case 'branch': {
        const { branch } = target;
        const refs = await this.refs();
        if (!refs.some((ref) => ref.kind === 'local' && ref.name === branch)) {
          throw new ActionError(`There is no local branch "${branch}".`);
        }
        const other = (await this.worktrees()).find(
          (tree) => tree.branch === branch && !samePath(tree.path, this.root),
        );
        if (other !== undefined) {
          throw new CheckedOutElsewhere(branch, other.path);
        }
        return { args: writes.switchBranch(branch), label: branch };
      }
    }
  }

  /** Stash, `run`, restore. Whatever happens, the changes end up restored or in the stash. */
  private async stashed(label: string, run: () => Promise<void>): Promise<SwitchResult> {
    await this.assertNoOperationInProgress();
    // Unique, to find exactly this entry again: the stash list is shared with other worktrees.
    const message = `historian: switch to ${label} [${randomUUID()}]`;
    const own = (): Promise<StashEntry | undefined> =>
      this.findStash((entry) => entry.subject.endsWith(message));
    try {
      await this.write(writes.stashPush(message));
    } catch (error) {
      const partial = await own();
      if (partial === undefined) throw error;
      throw new ActionError(
        `Stashing failed. What was stashed is kept in the stash (${partial.sha.slice(0, 8)}).`,
        messageOf(error),
      );
    }
    // No entry if there was nothing to stash.
    const sha = (await own())?.sha;
    if (sha === undefined) {
      await run();
      return {};
    }
    try {
      await run();
    } catch (error) {
      const reason = await this.restoreStash(sha);
      if (reason === undefined) throw error;
      throw new ActionError(
        `${messageOf(error)}\n\nYour changes could not be restored; they are kept in the stash ` +
          `(${sha.slice(0, 8)}).`,
        reason,
      );
    }
    const reason = await this.restoreStash(sha);
    return reason === undefined ? {} : { stashKept: { sha, reason } };
  }

  /**
   * Applies the stash commit and drops its entry. Returns why it failed, with the stash kept, or
   * `undefined` on success. Never throws, so that the caller can report the stash.
   */
  private async restoreStash(sha: string): Promise<string | undefined> {
    try {
      try {
        await this.write(writes.stashApply(sha, true));
      } catch (error) {
        // Nothing was touched; restore without the staged state.
        if (!(error instanceof GitFailed && /conflicts in index/i.test(error.stderr))) throw error;
        await this.write(writes.stashApply(sha, false));
      }
    } catch (error) {
      return error instanceof GitFailed && error.stderr !== ''
        ? error.stderr
        : 'The stashed changes conflict with the files in the working tree.';
    }
    await this.dropStash(sha).catch(() => undefined);
    return undefined;
  }

  /** Drops the entry of this commit. `drop` only takes positions, which others can shift. */
  private async dropStash(sha: string): Promise<void> {
    const stash = await this.findStash((entry) => entry.sha === sha);
    if (stash === undefined) return;
    const out = await this.write(writes.stashDrop(stash.entry));
    const dropped = /\(([0-9a-f]{40,64})\)/.exec(out)?.[1];
    if (dropped !== undefined && dropped !== sha) {
      await this.write(writes.stashStore(dropped, 'restored by Historian'));
    }
  }

  private async findStash(match: (entry: StashEntry) => boolean): Promise<StashEntry | undefined> {
    return parseStashList(await this.read(stashList())).find(match);
  }

  private async assertNoOperationInProgress(): Promise<void> {
    for (const [file, operation] of OPERATION_FILES) {
      const path = (await this.read(gitPath(file))).replace(/\n$/, '');
      if (existsSync(resolve(this.root, path))) {
        throw new ActionError(`A ${operation} is in progress. Finish or abort it first.`);
      }
    }
  }

  /** A read-only call. */
  private async read(args: readonly string[], options: RunOptions = {}): Promise<string> {
    return (await this.runner.run(args, { cwd: this.root, ...options })).toString('utf8');
  }

  /** A writing call, with the longer timeout. */
  private async write(args: readonly string[], cwd = this.root): Promise<string> {
    const out = await this.runner.run(args, { cwd, timeoutMs: writes.WRITE_TIMEOUT_MS });
    return out.toString('utf8');
  }
}
