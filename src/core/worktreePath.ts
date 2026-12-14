// Proposed path of a new worktree (SPEC F7.3). Pure string handling, no Git, no VS Code.

import { basename, dirname, join } from 'node:path';

/** Setting `historian.worktreeLocation`. */
export type WorktreeLocation = 'inside' | 'sibling';

/** Folder below the main worktree for `inside`. */
export const WORKTREES_DIR = '.worktrees';

/** A branch name as one directory name: `/` and characters some file systems reject become `-`. */
export function directoryName(branch: string): string {
  return branch.replace(/[/\\<>:"|?*]/g, '-').replace(/[. ]+$/, '') || '-';
}

/**
 * `inside`: `<main>/.worktrees/<branch>`; `sibling`: `<main>/../<repo-name>--<branch>`.
 *
 * @param main main worktree, also if the view shows a linked one
 */
export function proposedWorktreePath(
  location: WorktreeLocation,
  main: string,
  branch: string,
): string {
  const directory = directoryName(branch);
  if (location === 'inside') {
    return join(main, WORKTREES_DIR, directory);
  }
  // A bare main repository is usually called `<name>.git`.
  const name = basename(main).replace(/(.)\.git$/, '$1');
  return join(dirname(main), `${name}--${directory}`);
}
