// Typed errors of the writing actions. `message` is meant for the user; `gitMessage` keeps what
// Git said (SPEC G3).

import { t } from '../shared/l10n';

export class ActionError extends Error {
  constructor(
    message: string,
    readonly gitMessage = '',
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** A switch would overwrite local changes or untracked files (SPEC F6.3). */
export class WouldOverwrite extends ActionError {
  constructor(
    readonly files: readonly string[],
    gitMessage: string,
  ) {
    super(gitMessage, gitMessage);
  }
}

/** Ignored files are in the way of a switch; a stash does not take them (move them away). */
export class IgnoredInTheWay extends ActionError {
  constructor(
    readonly files: readonly string[],
    gitMessage: string,
  ) {
    super(t('action.ignoredInTheWay', { files: files.join(', ') }), gitMessage);
  }
}

/** The branch is checked out in another worktree (SPEC F6.4). */
export class CheckedOutElsewhere extends ActionError {
  constructor(
    readonly branch: string,
    readonly worktree: string,
    gitMessage = '',
  ) {
    super(t('branch.checkedOutElsewhere', { branch, path: worktree }), gitMessage);
  }
}

/** The branch is not merged and its deletion was not confirmed (SPEC F8.5). */
export class NotMerged extends ActionError {
  constructor(
    readonly branch: string,
    gitMessage = '',
  ) {
    super(t('branch.unmerged', { branch }), gitMessage);
  }
}

/** The branch on the remote is no longer where the last fetch saw it (SPEC F8.6). */
export class LeaseRejected extends ActionError {
  constructor(
    readonly remote: string,
    readonly branch: string,
    gitMessage: string,
  ) {
    super(t('branch.delete.leaseRejected', { branch, remote }), gitMessage);
  }
}

/** The kinds of operation that Git can leave unfinished (SPEC F16). */
export type OperationKind = 'cherry-pick' | 'revert' | 'merge' | 'rebase';

/** A merge, rebase, cherry-pick or revert is in progress; the action is refused (SPEC F16.4). */
export class OperationInProgress extends ActionError {
  constructor(readonly operation: OperationKind) {
    super(`${t(`operation.inProgress.${operation}`)} ${t('operation.finishFirst')}`);
  }
}

/** The working tree or index has changes to tracked files; "apply without committing" needs none. */
export class DirtyWorkingTree extends ActionError {
  constructor(readonly files: readonly string[]) {
    super(t('action.dirty'));
  }
}

/**
 * Applying a commit stopped with conflicts. `stopped`: the operation is in progress and can be
 * continued, skipped or aborted (SPEC F16.1); otherwise it ran without committing and only
 * "Undo" is left (F16.3).
 */
export class ApplyConflict extends ActionError {
  constructor(
    readonly operation: 'cherry-pick' | 'revert',
    readonly stopped: boolean,
    readonly files: readonly string[],
    gitMessage: string,
    /**
     * Without committing: every file that differs from HEAD in the index right after the action
     * (what it staged and the unresolved files). Pass it to `ApplyActions.undo`.
     */
    readonly changed: readonly string[] = files,
  ) {
    super(t(stopped ? `apply.conflict.${operation}` : `undo.conflict.${operation}`), gitMessage);
  }
}

/** The commit leaves nothing to commit; the operation waits for "Skip" (SPEC F16.2). */
export class EmptyResult extends ActionError {
  constructor(
    readonly operation: 'cherry-pick' | 'revert',
    gitMessage: string,
  ) {
    super(t(`apply.empty.${operation}`), gitMessage);
  }
}

/** "Continue" with unresolved files (SPEC F16.2). */
export class UnresolvedFiles extends ActionError {
  constructor(
    readonly files: readonly string[],
    gitMessage = '',
  ) {
    super(t('apply.unresolved', { count: files.length }), gitMessage);
  }
}

/** Every given commit is part of the current branch already; nothing is applied (SPEC F14.4). */
export class AlreadyOnBranch extends ActionError {
  constructor(readonly hashes: readonly string[]) {
    super(t('apply.alreadyOnBranch', { count: hashes.length }));
  }
}

/** What the user has to confirm before cherry-pick or revert runs (SPEC F14.3, F15.3, F15.4). */
export type ApplyConfirmation = 'mergeCommit' | 'notOnBranch';

/** The action needs a confirmation that the caller did not pass. `hashes` are the commits concerned. */
export class ConfirmationRequired extends ActionError {
  constructor(
    readonly confirmation: ApplyConfirmation,
    readonly hashes: readonly string[],
  ) {
    super(
      t(
        confirmation === 'mergeCommit'
          ? 'apply.merge.unconfirmed'
          : 'apply.notOnBranch.unconfirmed',
      ),
    );
  }
}

/**
 * A reset would lose more than the caller confirmed (SPEC F17.2): `commits` that become
 * unreachable and `files` whose contents are lost, as the state is now.
 */
export class ResetConfirmationRequired extends ActionError {
  constructor(
    readonly commits: number,
    readonly files: readonly string[],
  ) {
    super(t('reset.unconfirmed', { commits, files: files.length }));
  }
}

/** HEAD is no longer where the confirmation saw it. */
export class HeadMoved extends ActionError {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(t('action.headMoved'));
  }
}

/** The tag exists locally already; it is never moved (SPEC F18.1). */
export class TagExists extends ActionError {
  constructor(
    readonly tag: string,
    gitMessage = '',
  ) {
    super(t('tag.exists', { tag }), gitMessage);
  }
}

/** The remote has a tag of this name at another object; it is not overwritten (SPEC F18.2). */
export class RemoteTagDiffers extends ActionError {
  constructor(
    readonly remote: string,
    readonly tag: string,
    gitMessage = '',
  ) {
    super(t('tag.remoteDiffers', { tag, remote }), gitMessage);
  }
}

/** The tag on the remote has changed since the dialog asked (SPEC F18.5). */
export class RemoteTagMoved extends ActionError {
  constructor(
    readonly remote: string,
    readonly tag: string,
    gitMessage: string,
  ) {
    super(t('tag.remoteChanged', { tag, remote }), gitMessage);
  }
}

/** The repository has no remote of that name, or none at all (SPEC F18.2). */
export class NoRemote extends ActionError {
  constructor(readonly remote?: string) {
    super(remote === undefined ? t('remote.none') : t('remote.unknown', { remote }));
  }
}

export type ApplyFailure = 'conflict' | 'empty' | 'overwrite' | 'unresolved' | 'other';

/**
 * What the output of a failed cherry-pick, revert or `--continue` says (stderr and stdout, which
 * Git splits between them). The runner sets `LC_ALL=C`, so the English wording is stable.
 */
export function classifyApplyFailure(output: string): ApplyFailure {
  if (/now empty, possibly due to conflict resolution|nothing to commit/i.test(output)) {
    return 'empty';
  }
  if (/would be overwritten by (cherry-pick|revert|merge)/i.test(output)) {
    return 'overwrite';
  }
  if (/unmerged files|unresolved conflict|needs merge/i.test(output)) {
    return 'unresolved';
  }
  if (/CONFLICT|could not (apply|revert)/.test(output)) {
    return 'conflict';
  }
  return 'other';
}
