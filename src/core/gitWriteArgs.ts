// Argument lists of all writing Git calls (table "Git calls" in the section "Writing actions" of
// docs/DESIGN.md). Read-only calls stay in gitArgs.ts. No shell, no VS Code dependency.
//
// `--no-overwrite-ignore` on every switch: by default Git silently replaces an ignored file (e.g.
// `.env`) with the tracked file of the target branch.

/**
 * Global options before every writing subcommand. Unlike the read prefix:
 * - without `protocol.allow=never`, because fetch and push need the network;
 * - without `--literal-pathspecs`: `stash push -u` removes the stashed untracked files with a
 *   magic pathspec and would leave them in place. No writing call passes paths as pathspecs.
 */
export const WRITE_PREFIX: readonly string[] = [
  '-c',
  'core.quotepath=off',
  '-c',
  'color.ui=never',
  '-c',
  'core.fsmonitor=false',
];

/** Hooks and the network may take long. */
export const WRITE_TIMEOUT_MS = 5 * 60_000;

function git(...args: string[]): string[] {
  return [...WRITE_PREFIX, ...args];
}

/** A branch, remote or revision argument: never empty, never read as an option. */
function assertName(value: string, what = 'Name'): string {
  if (value.length === 0) {
    throw new Error(`${what} must not be empty`);
  }
  if (value.startsWith('-')) {
    throw new Error(`${what} must not start with "-": ${value}`);
  }
  if (value.includes('\0')) {
    throw new Error(`${what} contains a NUL character`);
  }
  return value;
}

const SWITCH = ['switch', '--no-guess', '--no-overwrite-ignore'] as const;

export function switchBranch(branch: string): string[] {
  return git(...SWITCH, assertName(branch, 'Branch'));
}

/** New local branch `branch` that tracks `remoteRef` (full ref name), and switch to it. */
export function switchTrack(branch: string, remoteRef: string): string[] {
  return git(
    ...SWITCH,
    '--track',
    '-c',
    assertName(branch, 'Branch'),
    assertName(remoteRef, 'Start point'),
  );
}

export function switchDetach(sha: string): string[] {
  return git(...SWITCH, '--detach', assertName(sha, 'Hash'));
}

export function switchCreate(branch: string, sha: string): string[] {
  return git(...SWITCH, '-c', assertName(branch, 'Branch'), assertName(sha, 'Hash'));
}

export function createBranch(branch: string, sha: string): string[] {
  return git('branch', '--no-track', assertName(branch, 'Branch'), assertName(sha, 'Hash'));
}

export function stashPush(message: string): string[] {
  return git('stash', 'push', '--include-untracked', '-m', assertName(message, 'Message'));
}

/** `apply` accepts a commit id, unlike `pop`; `index` also restores what was staged. */
export function stashApply(sha: string, index: boolean): string[] {
  return git('stash', 'apply', ...(index ? ['--index'] : []), assertName(sha, 'Hash'));
}

/** `entry` is `stash@{n}`. */
export function stashDrop(entry: string): string[] {
  return git('stash', 'drop', assertName(entry, 'Stash entry'));
}

/** Puts a dropped stash commit back into the stash list. */
export function stashStore(sha: string, message: string): string[] {
  return git('stash', 'store', '-m', assertName(message, 'Message'), assertName(sha, 'Hash'));
}

export interface NewWorktreeBranch {
  name: string;
  /** Start point: a hash, or the full name of a remote-tracking branch. */
  start: string;
  /** Set the start point as upstream. */
  track: boolean;
}

/** `worktree add` with an existing local branch or with a new one. */
export function worktreeAdd(path: string, branch: string | NewWorktreeBranch): string[] {
  const target = assertName(path, 'Path');
  if (typeof branch === 'string') {
    return git('worktree', 'add', '--', target, assertName(branch, 'Branch'));
  }
  return git(
    'worktree',
    'add',
    '-b',
    assertName(branch.name, 'Branch'),
    branch.track ? '--track' : '--no-track',
    '--',
    target,
    assertName(branch.start, 'Start point'),
  );
}

/**
 * Never `--force`. `worktree remove` checks cleanliness with `git status`, which the
 * configuration can blind to untracked files.
 */
export function worktreeRemove(path: string): string[] {
  return git(
    '-c',
    'status.showUntrackedFiles=normal',
    'worktree',
    'remove',
    '--',
    assertName(path, 'Path'),
  );
}

export function deleteBranch(branch: string, force: boolean): string[] {
  return git('branch', force ? '-D' : '-d', '--', assertName(branch, 'Branch'));
}

/** Deletes `branch` on the remote only if it is still at `sha`. */
export function pushDelete(remote: string, branch: string, sha: string): string[] {
  const ref = `refs/heads/${assertName(branch, 'Branch')}`;
  return git(
    'push',
    '--no-follow-tags',
    `--force-with-lease=${ref}:${assertName(sha, 'Hash')}`,
    assertName(remote, 'Remote'),
    `:${ref}`,
  );
}

/** `--no-prune-tags`: `fetch.pruneTags` would also delete local tags. */
export function fetchAll(prune: boolean): string[] {
  return git('fetch', '--all', prune ? '--prune' : '--no-prune', '--no-prune-tags');
}

/** Commits to apply; an empty list would make Git start a different operation. */
function assertHashes(shas: readonly string[]): string[] {
  if (shas.length === 0) {
    throw new Error('At least one commit is required');
  }
  return shas.map((sha) => assertName(sha, 'Hash'));
}

export interface CherryPickOptions {
  /** `--no-commit`: apply the changes to the index and the working tree only. */
  noCommit?: boolean;
  /** `-x`: append "(cherry picked from commit …)" to the message. Not with `noCommit`. */
  recordOrigin?: boolean;
  /** `-m 1`: a merge commit is applied relative to its first parent. Only if one is a merge. */
  mergeCommit?: boolean;
}

/** Cherry-picks the commits in the given order (the caller puts the older one first). */
export function cherryPick(shas: readonly string[], options: CherryPickOptions = {}): string[] {
  if (options.noCommit === true && options.recordOrigin === true) {
    throw new Error('"Apply without committing" does not record the origin');
  }
  return git(
    'cherry-pick',
    ...(options.noCommit === true ? ['--no-commit'] : []),
    ...(options.recordOrigin === true ? ['-x'] : []),
    ...(options.mergeCommit === true ? ['-m', '1'] : []),
    ...assertHashes(shas),
  );
}

export interface RevertOptions {
  /** `--no-commit`: apply the changes to the index and the working tree only. */
  noCommit?: boolean;
  /** `-m 1`: a merge commit is reverted relative to its first parent. Only if one is a merge. */
  mergeCommit?: boolean;
}

/** Reverts the commits in the given order (the caller puts the newer one first). */
export function revert(shas: readonly string[], options: RevertOptions = {}): string[] {
  return git(
    'revert',
    '--no-edit',
    ...(options.noCommit === true ? ['--no-commit'] : []),
    ...(options.mergeCommit === true ? ['-m', '1'] : []),
    ...assertHashes(shas),
  );
}

/**
 * After `revert --no-commit`: removes `REVERT_HEAD` and the sequencer state, keeps the changes.
 * Without it the view would show a revert in progress.
 */
export function revertQuit(): string[] {
  return git('revert', '--quit');
}

export type OperationCommand = 'continue' | 'skip' | 'abort' | 'quit';

/**
 * `cherry-pick|revert --continue|--skip|--abort|--quit`. `--continue` has to run with
 * `CONTINUE_ENV`, or Git opens the editor for the prepared message. `--quit` forgets the
 * operation and keeps the changes (what is left of a multi-commit run without committing).
 */
export function operationStep(
  operation: 'cherry-pick' | 'revert',
  command: OperationCommand,
): string[] {
  return git(operation, `--${command}`);
}

/** Environment of `operationStep(…, 'continue')`: keeps the prepared commit message. */
export const CONTINUE_ENV: Readonly<Record<string, string>> = { GIT_EDITOR: 'true' };

/**
 * Returns to HEAD and keeps unrelated local changes: the "Undo" after conflicts of an action
 * without committing (SPEC F16.3). Safe only if the working tree had no changes before it.
 */
export function resetMerge(): string[] {
  return git('reset', '--merge');
}

export type ResetMode = 'soft' | 'mixed' | 'hard';

/** `reset --soft|--mixed|--hard <sha> --`: moves the current branch (SPEC F17). */
export function reset(mode: ResetMode, sha: string): string[] {
  if (!['soft', 'mixed', 'hard'].includes(mode)) {
    throw new Error(`Unknown reset mode: ${String(mode)}`);
  }
  return git('reset', `--${mode}`, assertName(sha, 'Hash'), '--');
}

/**
 * A new tag at `sha`. Without a message it is lightweight, with `--no-sign`, so that `tag.gpgSign`
 * does not turn it into a signed tag that needs a message. With a message it is annotated and
 * follows the Git configuration. Git never moves an existing tag without `-f`.
 */
export function createTag(name: string, sha: string, message?: string): string[] {
  const tag = assertName(name, 'Tag');
  const target = assertName(sha, 'Hash');
  if (message === undefined) {
    return git('tag', '--no-sign', tag, target);
  }
  if (message.trim().length === 0) {
    throw new Error('Message must not be empty');
  }
  if (message.includes('\0')) {
    throw new Error('Message contains a NUL character');
  }
  return git('tag', '-a', '-m', message, tag, target);
}

/**
 * The object a tag has on a remote, as `<oid>\trefs/tags/<name>` (empty if it has none).
 * Read-only, but it needs the network and therefore the write prefix.
 */
export function lsRemoteTag(remote: string, name: string): string[] {
  return git(
    'ls-remote',
    '--tags',
    assertName(remote, 'Remote'),
    `refs/tags/${assertName(name, 'Tag')}`,
  );
}

/** Pushes one tag, never forced: Git refuses if the remote has the name at another object. */
export function pushTag(remote: string, name: string): string[] {
  const ref = `refs/tags/${assertName(name, 'Tag')}`;
  return git('push', '--no-follow-tags', assertName(remote, 'Remote'), `${ref}:${ref}`);
}

/**
 * Deletes the local tag `name` only if it still points to `oid` (the tag object, if annotated):
 * `update-ref -d` with the old value is atomic, unlike `tag -d`. `--no-deref`: a symbolic ref is
 * deleted itself, never the ref it points to.
 */
export function deleteTag(name: string, oid: string): string[] {
  return git(
    'update-ref',
    '--no-deref',
    '-d',
    `refs/tags/${assertName(name, 'Tag')}`,
    assertName(oid, 'Object'),
  );
}

/** Deletes `name` on the remote only if it is still at `oid` (the tag object, if annotated). */
export function pushDeleteTag(remote: string, name: string, oid: string): string[] {
  const ref = `refs/tags/${assertName(name, 'Tag')}`;
  return git(
    'push',
    '--no-follow-tags',
    `--force-with-lease=${ref}:${assertName(oid, 'Object')}`,
    assertName(remote, 'Remote'),
    `:${ref}`,
  );
}
