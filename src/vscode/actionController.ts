// The writing actions of a view (SPEC F6 to F8, DESIGN "Writing actions"): asks, shows progress
// and reports; what an action does and what needs confirmation is decided in GitActions. No
// runtime `vscode` import.
//
// Security: hashes must be commits of the delivered list and refs must be badges of that commit;
// GitActions reads the current state again before it writes.
import { CheckedOutElsewhere, ActionError, type GitActions } from '../core/gitActions';
import { describeError } from '../core/repository';
import type { RefAction, ToHost } from '../shared/protocol';
import type { Ref } from '../shared/types';
import type { LogSession } from './panelManager';
import { RESTRICTED_REASON } from './trust';

export interface ActionHost {
  isTrusted(repo: string): boolean;
  withProgress<T>(title: string, run: () => Promise<T>): PromiseLike<T>;
  /** Resolves with the chosen button, if any; do not await it for a plain message. */
  showError(message: string, ...buttons: string[]): PromiseLike<string | undefined>;
  showInfo(message: string, ...buttons: string[]): PromiseLike<string | undefined>;
  showRestricted(message: string): void;
  openFolderInNewWindow(path: string): PromiseLike<unknown>;
}

const RESTRICTED = `Actions that change the repository are not available ${RESTRICTED_REASON}`;
const BUSY = 'Another Git action is still running in this repository.';
const OPEN_WORKTREE = 'Open Worktree';

/** One action that the user started. */
interface Job {
  session: LogSession;
  actions: GitActions;
  /** A writing call was started, so the view is read again. */
  changed: boolean;
}

export class ActionController {
  /** Repositories (common Git directory) with an action in progress (SPEC G3). */
  private readonly busy = new Set<string>();

  constructor(
    private readonly host: ActionHost,
    private readonly createActions: (repo: string) => GitActions,
  ) {}

  /** Handles `fetch` and `refAction`; other messages and unknown commits or refs are ignored. */
  async handle(message: ToHost, session: LogSession): Promise<void> {
    if (message.type !== 'fetch' && message.type !== 'refAction') {
      return;
    }
    if (!this.host.isTrusted(session.repo)) {
      this.host.showRestricted(RESTRICTED);
      return;
    }
    let run: (job: Job) => Promise<void>;
    if (message.type === 'fetch') {
      run = (job) => this.fetch(job);
    } else {
      const commit = session.commit(message.hash);
      if (commit === undefined) {
        return;
      }
      let ref: Ref | undefined;
      if (message.ref !== undefined) {
        const { kind, name } = message.ref;
        ref = commit.refs.find((badge) => badge.kind === kind && badge.name === name);
        if (ref === undefined) {
          return;
        }
      }
      run = (job) => this.refAction(job, message.action, message.hash, ref);
    }
    await this.exclusive(session, run);
  }

  /** Runs one action per repository at a time, reports its errors and reloads the view. */
  private async exclusive(session: LogSession, run: (job: Job) => Promise<void>): Promise<void> {
    const job: Job = { session, actions: this.createActions(session.repo), changed: false };
    let key: string | undefined;
    try {
      const repository = await job.actions.commonDir();
      if (this.busy.has(repository)) {
        void this.host.showInfo(`Historian: ${BUSY}`);
        return;
      }
      key = repository;
      this.busy.add(key);
      await run(job);
    } catch (error) {
      this.report(error, session);
    } finally {
      if (key !== undefined) {
        this.busy.delete(key);
      }
      if (job.changed && !session.signal.aborted) {
        await session.reload();
      }
    }
  }

  /** A writing call with a progress notification. */
  private async execute<T>(job: Job, title: string, call: () => Promise<T>): Promise<T> {
    job.changed = true;
    return await this.host.withProgress(`Historian: ${title}`, call);
  }

  /** Shows Git's message (SPEC G3). */
  private report(error: unknown, session: LogSession): void {
    if (error instanceof CheckedOutElsewhere) {
      void this.offerWorktree(error);
      return;
    }
    let message = describeError(error, session.repo);
    if (error instanceof ActionError && !message.includes(error.gitMessage)) {
      message = `${message}\n${error.gitMessage}`;
    }
    void this.host.showError(`Historian: ${message}`);
  }

  /** SPEC F6.4. */
  private async offerWorktree(error: CheckedOutElsewhere): Promise<void> {
    const choice = await this.host.showError(`Historian: ${error.message}`, OPEN_WORKTREE);
    if (choice === OPEN_WORKTREE) {
      await this.host.openFolderInNewWindow(error.worktree);
    }
  }

  private async fetch(job: Job): Promise<void> {
    await this.execute(job, 'Fetching all remotes…', () => job.actions.fetch());
  }

  private async refAction(
    job: Job,
    action: RefAction,
    hash: string,
    ref: Ref | undefined,
  ): Promise<void> {
    switch (action) {
      case 'switch':
        if (ref?.kind === 'branch') {
          await this.switchTo(job, { kind: 'branch', branch: ref.name });
        } else if (ref?.kind === 'remote') {
          await this.switchTo(job, { kind: 'remote', remoteBranch: ref.name });
        }
        return;
      case 'checkoutDetached':
        await this.switchTo(job, { kind: 'detached', sha: hash });
        return;
    }
  }

  private async switchTo(job: Job, target: Parameters<GitActions['switchTo']>[0]): Promise<void> {
    await this.execute(job, 'Switching…', () => job.actions.switchTo(target));
  }
}
