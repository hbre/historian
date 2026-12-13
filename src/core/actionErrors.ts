// Typed errors of the writing actions. `message` is meant for the user; `gitMessage` keeps what
// Git said (SPEC G3).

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
    super(`Ignored files would be overwritten: ${files.join(', ')}`, gitMessage);
  }
}

/** The branch is checked out in another worktree (SPEC F6.4). */
export class CheckedOutElsewhere extends ActionError {
  constructor(
    readonly branch: string,
    readonly worktree: string,
    gitMessage = '',
  ) {
    super(`"${branch}" is checked out in the worktree "${worktree}".`, gitMessage);
  }
}

/** The branch is not merged and its deletion was not confirmed (SPEC F8.5). */
export class NotMerged extends ActionError {
  constructor(
    readonly branch: string,
    gitMessage = '',
  ) {
    super(`"${branch}" is not fully merged.`, gitMessage);
  }
}

/** The branch on the remote is no longer where the last fetch saw it (SPEC F8.6). */
export class LeaseRejected extends ActionError {
  constructor(
    readonly remote: string,
    readonly branch: string,
    gitMessage: string,
  ) {
    super(
      `"${branch}" on "${remote}" has moved since the last fetch. Fetch and try again.`,
      gitMessage,
    );
  }
}
