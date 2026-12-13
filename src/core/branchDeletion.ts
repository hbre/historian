// Types of "Delete branch" (SPEC F8); the logic is in GitActions.

/** A local branch side of a deletion. */
export interface LocalBranch {
  branch: string;
  sha: string;
}

/** A remote branch side of a deletion. */
export interface RemoteBranch {
  /** Short name of the remote-tracking branch, e.g. `origin/topic`. */
  name: string;
  remote: string;
  /** Name of the branch on the remote. */
  branch: string;
  /** Where the last fetch saw it; the deletion is leased on this. */
  sha: string;
  /** `<remote>/HEAD` points to it: not preselected and confirmed separately (F8.3). */
  isDefault: boolean;
}

/** The sides the dialog offers (F8.2). */
export interface DeletionCandidates {
  local?: LocalBranch & { preselected: boolean };
  remote?: RemoteBranch & { preselected: boolean };
  /** Why the local tracking branch is not offered. */
  localBlocked?: string;
}

/** The selected sides: local branch name, short name of the remote-tracking branch. */
export interface DeletionSelection {
  local?: string;
  remote?: string;
}

/** The linked worktree that has the local branch checked out (F8.7). */
export interface WorktreeToRemove {
  path: string;
  /** Modified or untracked files; then it cannot be removed. */
  changed: string[];
  /** Ignored files and folders, which the removal deletes without Git asking. */
  ignored: string[];
}

/** What a deletion would do and which confirmations it needs. */
export interface DeletionPlan {
  local?: LocalBranch & { merged: boolean };
  remote?: RemoteBranch & { merged: boolean };
  /** Commits no remaining branch, tag or worktree HEAD reaches afterwards (F8.5). */
  lostCommits: number;
  worktree?: WorktreeToRemove;
}

/** What the user has confirmed. */
export interface DeletionConfirmations {
  /** Delete although not merged (F8.5). */
  unmerged?: boolean;
  /** Delete the default branch of the remote (F8.3). */
  defaultBranch?: boolean;
  /** Remove the worktree of the local branch (F8.7). */
  worktree?: boolean;
}

export function isUnmerged(plan: DeletionPlan): boolean {
  return plan.local?.merged === false || plan.remote?.merged === false;
}
