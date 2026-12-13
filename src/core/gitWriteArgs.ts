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
