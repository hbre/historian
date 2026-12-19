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
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import {
  ActionError,
  CheckedOutElsewhere,
  IgnoredInTheWay,
  LeaseRejected,
  NotMerged,
  WouldOverwrite,
} from './actionErrors';
import {
  isUnmerged,
  type DeletionCandidates,
  type DeletionConfirmations,
  type DeletionPlan,
  type DeletionSelection,
  type RemoteBranch,
  type WorktreeToRemove,
} from './branchDeletion';
import {
  branchRefs,
  checkBranchName,
  checkIgnore,
  countRevisions,
  fetchRefspecs,
  gitCommonDir,
  gitPath,
  headRef,
  ignoreCase,
  indexFlags,
  isAncestor,
  remoteNames,
  revParseCommit,
  stashList,
  statusEntries,
  worktreeList,
} from './gitArgs';
import * as writes from './gitWriteArgs';
import {
  parseBranchRefs,
  parseRemoteNames,
  parseStashList,
  parseStatusEntries,
  parseWorktrees,
  sourcesOfTrackingRef,
  type RefEntry,
  type StashEntry,
  type Worktree,
} from './repoParsers';
import { proposedWorktreePath, WORKTREES_DIR, type WorktreeLocation } from './worktreePath';

export * from './actionErrors';
export * from './branchDeletion';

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

/** A branch that "New worktree here…" offers, with what a remote one would check out. */
export type WorktreeChoice =
  | { kind: 'branch'; branch: string }
  /** `localSha`: where the existing local branch `localName` is; missing if there is none. */
  | { kind: 'remote'; remoteBranch: string; localName: string; localSha?: string };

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
    return new CheckedOutElsewhere(branch, normalize(inUse[1]), stderr);
  }
  if (/is not fully merged/.test(stderr)) {
    return new NotMerged(branch, stderr);
  }
  return error;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether a refspec destination such as `refs/*` can name a local branch or tag. */
function writesBranchesOrTags(target: string): boolean {
  const fixed = target.split('*')[0] ?? '';
  return ['refs/heads/', 'refs/tags/'].some(
    (space) => fixed.startsWith(space) || (target.includes('*') && space.startsWith(fixed)),
  );
}

/** Whether two branch names differ only in case, in the whole name or in a folder of it. */
function collidesInCase(a: string, b: string): boolean {
  const [first, second] = [a.split('/'), b.split('/')];
  for (let i = 0; i < Math.min(first.length, second.length); i++) {
    const [x = '', y = ''] = [first[i], second[i]];
    if (x.toLowerCase() !== y.toLowerCase()) return false;
    if (x !== y) return true;
  }
  return false;
}

/** The content of a file, empty if there is none. */
function readIfPresent(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

/** A new worktree needs a path that is free or an empty folder (SPEC F7.3). */
export function assertFree(path: string): void {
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

/** `trackingTarget` on refs and remote names that are already read. */
function trackingIn(
  refs: readonly RefEntry[],
  remotes: readonly string[],
  remoteBranch: string,
): TrackingTarget {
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

export class GitActions {
  /**
   * @param root work tree of the view (cwd of all calls); may be a linked worktree
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    private readonly runner: Runner = createExecRunner(),
  ) {}

  /** Git directory shared by all worktrees: identifies the repository. */
  async commonDir(): Promise<string> {
    return realPathOrSelf(resolve(this.root, (await this.read(gitCommonDir())).trimEnd()));
  }

  /** Local branches, remote-tracking branches and tags. */
  async refs(): Promise<RefEntry[]> {
    return parseBranchRefs(await this.read(branchRefs()));
  }

  /** The short name of the branch HEAD points to; `undefined` if HEAD is detached. */
  async currentBranch(): Promise<string | undefined> {
    try {
      const ref = (await this.read(headRef())).trim();
      return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  async remotes(): Promise<string[]> {
    return parseRemoteNames(await this.read(remoteNames()));
  }

  /** All worktrees, the main worktree first, with paths as the platform writes them. */
  async worktrees(): Promise<Worktree[]> {
    // Git writes `/` also on Windows.
    const trees = await this.listedWorktrees();
    return trees.map((tree) => ({ ...tree, path: normalize(tree.path) }));
  }

  private async listedWorktrees(): Promise<Worktree[]> {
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
    const branches = (await this.refs()).filter((ref) => ref.kind === 'local');
    if (branches.some((ref) => ref.name === name)) {
      throw new ActionError(`A branch named "${name}" already exists.`);
    }
    // On a case-insensitive file system both would share one ref file.
    const other = branches.find((ref) => collidesInCase(ref.name, name));
    if (other !== undefined && (await this.ignoresCase())) {
      throw new ActionError(
        `"${name}" differs only in case from the branch "${other.name}", which this file ` +
          'system cannot tell apart.',
      );
    }
  }

  /** The local branch behind a remote-tracking branch (`origin/topic` → `topic`). */
  async trackingTarget(remoteBranch: string): Promise<TrackingTarget> {
    const [refs, remotes] = await Promise.all([this.refs(), this.remotes()]);
    return trackingIn(refs, remotes, remoteBranch);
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
        const typed = typedError(error, label);
        if (typed instanceof WouldOverwrite) {
          const ignored = await this.ignored(typed.files);
          if (ignored.length > 0) throw new IgnoredInTheWay(ignored, typed.gitMessage);
        }
        throw typed;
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
    let prune = true;
    for (const remote of await this.remotes()) {
      for (const refspec of await this.refspecs(remote)) {
        const target = refspec.startsWith('^') ? '' : (refspec.split(':')[1] ?? '');
        if (target === '' || target.startsWith('refs/remotes/')) continue;
        if (writesBranchesOrTags(target)) {
          throw new ActionError(
            `Fetch is not run: the refspec "${refspec}" of "${remote}" overwrites local ` +
              'branches or tags. Fetch in a terminal if that is intended.',
          );
        }
        // Pruning would delete local refs of that namespace, e.g. notes.
        prune = false;
      }
    }
    await this.write(writes.fetchAll(prune));
  }

  private async refspecs(remote: string): Promise<string[]> {
    try {
      return (await this.read(fetchRefspecs(remote))).split('\0').filter(Boolean);
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return [];
      throw error;
    }
  }

  /** The branches at this commit that a new worktree can check out (SPEC F7.2). */
  async worktreeBranches(sha: string): Promise<WorktreeChoice[]> {
    const [refs, trees] = await Promise.all([this.refs(), this.worktrees()]);
    const busy = new Set(trees.map((tree) => tree.branch));
    const remotes = await this.remotes();
    const choices: WorktreeChoice[] = [];
    for (const ref of refs.filter((r) => r.sha === sha && r.symref === undefined)) {
      if (ref.kind === 'local' && !busy.has(ref.name)) {
        choices.push({ kind: 'branch', branch: ref.name });
      } else if (ref.kind === 'remote' && remotes.some((r) => ref.name.startsWith(`${r}/`))) {
        // Tracking refs of a removed remote are left out.
        const { localName, local } = trackingIn(refs, remotes, ref.name);
        if (!busy.has(localName)) {
          const at = local === undefined ? {} : { localSha: local.sha };
          choices.push({ kind: 'remote', remoteBranch: ref.name, localName, ...at });
        }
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
    const text = readIfPresent(file);
    const separator = text === '' || text.endsWith('\n') ? '' : '\n';
    appendFileSync(file, `${separator}${entry}\n`);
  }

  /**
   * The sides "Delete branch…" offers on a branch badge (SPEC F8.1 to F8.3).
   *
   * @throws ActionError for the current branch, or if no side can be deleted
   */
  async deletionCandidates(badge: {
    kind: 'branch' | 'remote';
    name: string;
  }): Promise<DeletionCandidates> {
    const [refs, trees] = await Promise.all([this.refs(), this.worktrees()]);
    const locals = refs.filter((ref) => ref.kind === 'local');
    let local: RefEntry | undefined;
    let tracking: RefEntry | undefined;
    if (badge.kind === 'branch') {
      local = locals.find((ref) => ref.name === badge.name);
      if (local === undefined) {
        throw new ActionError(`There is no local branch "${badge.name}".`);
      }
      if (trees.some((t) => t.branch === badge.name && samePath(t.path, this.root))) {
        throw new ActionError(`"${badge.name}" is the current branch.`);
      }
      const { upstream, upstreamRemote } = local;
      if (upstreamRemote !== '.') {
        tracking = refs.find((ref) => ref.kind === 'remote' && ref.refName === upstream);
      }
    } else {
      tracking = refs.find((ref) => ref.kind === 'remote' && ref.name === badge.name);
      if (tracking === undefined || tracking.symref !== undefined) {
        throw new ActionError(`"${badge.name}" is not a remote branch.`);
      }
      const { refName } = tracking;
      const followers = locals.filter((ref) => ref.upstream === refName);
      local =
        followers.find((ref) => refName.endsWith(`/${ref.name}`)) ??
        (followers.length === 1 ? followers[0] : undefined);
    }

    let remote: RemoteBranch | undefined;
    if (tracking !== undefined) {
      try {
        remote = await this.remoteBranch(tracking, refs);
      } catch (error) {
        // The local branch can still be deleted.
        if (badge.kind === 'remote' || !(error instanceof ActionError)) throw error;
      }
    }
    // E.g. `feature`, created from `origin/develop`, has that as its upstream: the other side of a
    // different name is offered, but not preselected.
    const sameName = local !== undefined && remote?.branch === local.name;
    const candidates: DeletionCandidates = {};
    if (local !== undefined) {
      const blocked = this.localBlocked(local.name, trees, await this.bareHead(trees));
      if (blocked === undefined) {
        const preselected = badge.kind === 'branch' || sameName;
        candidates.local = { branch: local.name, sha: local.sha, preselected };
      } else {
        candidates.localBlocked = blocked;
      }
    }
    if (remote !== undefined) {
      const preselected = !remote.isDefault && (badge.kind === 'remote' || sameName);
      candidates.remote = { ...remote, preselected };
    }
    if (candidates.local === undefined && candidates.remote === undefined) {
      throw new ActionError(candidates.localBlocked ?? 'There is nothing to delete.');
    }
    return candidates;
  }

  /**
   * What deleting the selected sides means: merged state (F8.4), commits that would become
   * unreachable (F8.5) and the worktree in the way (F8.7). Changes nothing.
   */
  async deletionPlan(selection: DeletionSelection): Promise<DeletionPlan> {
    const [refs, trees] = await Promise.all([this.refs(), this.worktrees()]);
    const plan: DeletionPlan = { lostCommits: 0 };
    const deleted = new Set<string>();

    let tracking: RefEntry | undefined;
    let remote: RemoteBranch | undefined;
    if (selection.remote !== undefined) {
      tracking = refs.find(
        (ref) => ref.kind === 'remote' && ref.name === selection.remote && !ref.symref,
      );
      if (tracking === undefined) {
        throw new ActionError(`There is no remote branch "${selection.remote}".`);
      }
      remote = await this.remoteBranch(tracking, refs);
      deleted.add(tracking.refName);
    }

    let local: RefEntry | undefined;
    if (selection.local !== undefined) {
      local = refs.find((ref) => ref.kind === 'local' && ref.name === selection.local);
      if (local === undefined) {
        throw new ActionError(`There is no local branch "${selection.local}".`);
      }
      const blocked = this.localBlocked(local.name, trees, await this.bareHead(trees));
      if (blocked !== undefined) {
        throw new ActionError(blocked);
      }
      deleted.add(local.refName);
      const tree = trees.find((t) => t.branch === selection.local);
      if (tree !== undefined) {
        plan.worktree = await this.worktreeToRemove(tree, trees);
      }
    }
    if (deleted.size === 0) {
      throw new ActionError('Nothing is selected.');
    }

    const head = await this.tip('HEAD');
    if (local !== undefined) {
      // Like `git branch -d`: the upstream, unless it is missing or deleted too; then HEAD.
      const { upstream } = local;
      const kept = refs.find((ref) => ref.refName === upstream && !deleted.has(ref.refName));
      plan.local = {
        branch: local.name,
        sha: local.sha,
        merged: await this.reachable(local.sha, kept?.sha ?? head),
      };
    }
    if (remote !== undefined && tracking !== undefined) {
      // Alone, also the local branch that follows it keeps the commits.
      const bases = [head];
      if (local === undefined) {
        const { refName } = tracking;
        bases.push(
          ...refs
            .filter((ref) => ref.kind === 'local' && ref.upstream === refName)
            .map((r) => r.sha),
        );
      }
      let merged = false;
      for (const base of bases) {
        merged ||= await this.reachable(remote.sha, base);
      }
      plan.remote = { ...remote, merged };
    }

    const tips = [plan.local?.sha, plan.remote?.sha].filter((sha) => sha !== undefined);
    const remaining = [
      ...refs.filter((ref) => !deleted.has(ref.refName) && !deleted.has(ref.symref ?? '')),
      // HEADs keep commits too, except the one that goes with the worktree.
      ...trees.filter((t) => t.path !== plan.worktree?.path).map((t) => ({ sha: t.head ?? '' })),
    ].map((ref) => ref.sha);
    const lines = [...tips, ...remaining.filter((sha) => FULL_HASH.test(sha)).map((s) => `^${s}`)];
    plan.lostCommits = Number(
      (await this.read(countRevisions(), { input: `${lines.join('\n')}\n` })).trim(),
    );
    return plan;
  }

  /**
   * Deletes what `plan` describes: the remote branch first, so that a failed push leaves the local
   * one untouched; then the worktree and the local branch. The state is read again; if it no longer
   * matches what was confirmed, nothing happens.
   *
   * @throws NotMerged, LeaseRejected, ActionError
   */
  async deleteBranch(plan: DeletionPlan, confirmed: DeletionConfirmations = {}): Promise<void> {
    const now = await this.deletionPlan({ local: plan.local?.branch, remote: plan.remote?.name });
    if (
      now.local?.sha !== plan.local?.sha ||
      now.remote?.sha !== plan.remote?.sha ||
      now.remote?.remote !== plan.remote?.remote ||
      now.remote?.branch !== plan.remote?.branch ||
      now.worktree?.path !== plan.worktree?.path ||
      // Ignored files are deleted with the worktree: only those the user was shown.
      now.worktree?.ignored.some((file) => !plan.worktree?.ignored.includes(file)) === true ||
      now.lostCommits > plan.lostCommits
    ) {
      throw new ActionError('The branches have changed in the meantime. Try again.');
    }
    const name = now.local?.branch ?? now.remote?.name ?? '';
    if (isUnmerged(now) && confirmed.unmerged !== true) {
      throw new NotMerged(name);
    }
    if (now.remote?.isDefault === true && confirmed.defaultBranch !== true) {
      throw new ActionError(
        `"${now.remote.name}" is the default branch of "${now.remote.remote}".`,
      );
    }
    if (now.worktree !== undefined) {
      if (confirmed.worktree !== true) {
        throw new ActionError(`"${name}" is checked out in "${now.worktree.path}".`);
      }
      if (now.worktree.changed.length > 0) {
        throw new ActionError(
          `The worktree "${now.worktree.path}" has changes and is not removed:\n` +
            now.worktree.changed.join('\n'),
        );
      }
    }

    if (now.remote !== undefined) {
      await this.deleteRemote(now.remote);
    }
    if (now.local === undefined) return;
    try {
      if (now.worktree !== undefined) {
        await this.write(writes.worktreeRemove(now.worktree.path));
      }
      // Once more right before: `-D` would take new commits with it.
      if ((await this.tip(`refs/heads/${now.local.branch}`)) !== now.local.sha) {
        throw new ActionError(`"${now.local.branch}" has changed in the meantime.`);
      }
      await this.write(writes.deleteBranch(now.local.branch, !now.local.merged));
    } catch (error) {
      const typed = typedError(error, now.local.branch);
      if (now.remote === undefined) throw typed;
      throw new ActionError(
        `"${now.remote.name}" was deleted on the remote, but the local branch ` +
          `"${now.local.branch}" was not:\n${messageOf(typed)}`,
        messageOf(error),
      );
    }
  }

  /** Why a local branch cannot be deleted from here, or `undefined`. */
  private localBlocked(
    branch: string,
    trees: readonly Worktree[],
    bareHead: string | undefined,
  ): string | undefined {
    const holding = trees.filter((tree) => tree.branch === branch);
    if (holding.some((tree) => samePath(tree.path, this.root))) {
      return `"${branch}" is the current branch.`;
    }
    if (branch === bareHead) {
      return `"${branch}" is the HEAD branch of the bare repository.`;
    }
    const [main] = trees;
    if (main !== undefined && holding.includes(main)) {
      return `"${branch}" is checked out in the main worktree "${main.path}".`;
    }
    return holding.length > 1
      ? `"${branch}" is checked out in several worktrees. Remove them first.`
      : undefined;
  }

  /** The HEAD branch of a bare main repository, which `worktree list` does not tell. */
  private async bareHead(trees: readonly Worktree[]): Promise<string | undefined> {
    const [main] = trees;
    if (main?.bare !== true) return undefined;
    try {
      const ref = await this.read(headRef(), { cwd: main.path });
      return ref.trimEnd().replace(/^refs\/heads\//, '');
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  private async worktreeToRemove(
    tree: Worktree,
    trees: readonly Worktree[],
  ): Promise<WorktreeToRemove> {
    if (tree.locked !== undefined) {
      throw new ActionError(`The worktree "${tree.path}" is locked. ${tree.locked}`.trim());
    }
    // Removing the folder would take a worktree inside it along.
    const nested = trees.find((other) => {
      const inside = relative(realPathOrSelf(tree.path), realPathOrSelf(other.path));
      return inside !== '' && !inside.startsWith(`..`) && !isAbsolute(inside);
    });
    if (nested !== undefined) {
      throw new ActionError(`The worktree "${tree.path}" contains another one: "${nested.path}".`);
    }
    if (!existsSync(tree.path)) {
      return { path: tree.path, changed: [], ignored: [] };
    }
    const status = parseStatusEntries(await this.read(statusEntries(), { cwd: tree.path }));
    // `status` does not look at these, and `worktree remove` would delete edits in them.
    const hidden = (await this.read(indexFlags(), { cwd: tree.path }))
      .split('\0')
      .filter((entry) => /^[a-zS] /.test(entry))
      .map((entry) => entry.slice(2))
      .filter((file) => existsSync(join(tree.path, file)));
    return { path: tree.path, changed: [...status.changed, ...hidden], ignored: status.ignored };
  }

  /** The remote and branch name behind a remote-tracking branch, per the fetch refspecs. */
  private async remoteBranch(tracking: RefEntry, refs: readonly RefEntry[]): Promise<RemoteBranch> {
    const matches: { remote: string; branch: string }[] = [];
    for (const remote of await this.remotes()) {
      for (const source of sourcesOfTrackingRef(tracking.refName, await this.refspecs(remote))) {
        if (source.startsWith('refs/heads/')) {
          matches.push({ remote, branch: source.slice('refs/heads/'.length) });
        }
      }
    }
    const [match] = matches;
    if (match === undefined || matches.length > 1) {
      throw new ActionError(`Cannot tell which remote branch "${tracking.name}" stands for.`);
    }
    const head = refs.find((ref) => ref.name === `${match.remote}/HEAD`);
    // Without `<remote>/HEAD` the default branch is unknown; assume the usual names.
    const isDefault =
      head?.symref === undefined
        ? match.branch === 'main' || match.branch === 'master'
        : head.symref === tracking.refName;
    return { name: tracking.name, ...match, sha: tracking.sha, isDefault };
  }

  private async deleteRemote({ remote, branch, sha }: RemoteBranch): Promise<void> {
    try {
      await this.write(writes.pushDelete(remote, branch, sha));
    } catch (error) {
      if (error instanceof GitFailed && /stale info/.test(error.stderr)) {
        throw new LeaseRejected(remote, branch, error.stderr);
      }
      throw error;
    }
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

  private async reachable(tip: string, base: string | undefined): Promise<boolean> {
    if (base === undefined) return false;
    try {
      await this.read(isAncestor(tip, base));
      return true;
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return false;
      throw error;
    }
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

  private async ignored(files: readonly string[]): Promise<string[]> {
    const result: string[] = [];
    for (const file of files) {
      try {
        await this.read(checkIgnore(file));
        result.push(file);
      } catch (error) {
        // Exit code 1: not ignored. Anything else must not hide the refusal of the switch.
        if (!(error instanceof GitFailed)) throw error;
      }
    }
    return result;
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
        `${messageOf(error)}\n\nYour changes were not completely restored; they are kept in the stash ` +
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
        // What was only staged exists nowhere else, so the entry stays.
        return 'The files are restored, but not what was staged.';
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

  private async ignoresCase(): Promise<boolean> {
    try {
      return (await this.read(ignoreCase())).trim() === 'true';
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return false;
      throw error;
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
