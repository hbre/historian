// The writing actions of a view (SPEC F6 to F8, DESIGN "Writing actions"; F14 to F18 in
// `operationFlows.ts`): asks, shows progress and reports; what an action does and what needs
// confirmation is decided in core. No runtime `vscode` import.
//
// Security: hashes must be commits of the delivered list and refs must be badges of that commit;
// GitActions reads the current state again before it writes.
import { isAbsolute } from 'node:path';
import {
  ActionError,
  assertFree,
  CheckedOutElsewhere,
  isUnmerged,
  WouldOverwrite,
  type DeletionConfirmations,
  type DeletionPlan,
  type DeletionSelection,
  type GitActions,
  type SwitchTarget,
  type WorktreeSource,
} from '../core/gitActions';
import { ApplyActions } from '../core/applyActions';
import { describeError } from '../core/repository';
import { ResetActions } from '../core/resetActions';
import { TagActions } from '../core/tagActions';
import { t } from '../shared/l10n';
import type { CommitAction, RefAction, TagAction, ToHost } from '../shared/protocol';
import type { Ref } from '../shared/types';
import type { HistorianConfig } from './config';
import {
  describeOperationError,
  fileList,
  OperationFlows,
  type Job,
  type Operations,
} from './operationFlows';
import type { LogSession } from './panelManager';
import { restrictedMessage } from './trust';

export interface Choice<T> {
  label: string;
  description?: string;
  value: T;
  /** Preselected in a multi-selection. */
  picked?: boolean;
}

export interface InputRequest {
  title: string;
  value?: string;
  /** Why the value is not accepted, or `undefined`. */
  validate(value: string): Promise<string | undefined>;
}

export interface Confirmation {
  message: string;
  detail?: string;
  /** Label of the button that confirms; the other one is Cancel. */
  button: string;
}

/** A button of a message. The answer is its `value`; the translated label is never compared. */
export interface Button<T extends string> {
  label: string;
  value: T;
}

export interface ActionHost {
  isTrusted(repo: string): boolean;
  config(): HistorianConfig;
  /** QuickPick; `undefined` if dismissed. */
  pick<T>(title: string, choices: Choice<T>[]): PromiseLike<T | undefined>;
  pickMany<T>(title: string, choices: Choice<T>[]): PromiseLike<T[] | undefined>;
  input(request: InputRequest): PromiseLike<string | undefined>;
  /** Modal warning. */
  confirm(confirmation: Confirmation): PromiseLike<boolean>;
  /** Modal warning with several confirming buttons; the chosen one, `undefined` for Cancel. */
  confirmWith<T extends string>(confirmation: {
    message: string;
    detail?: string;
    buttons: Button<T>[];
  }): PromiseLike<T | undefined>;
  copy(text: string): PromiseLike<unknown>;
  withProgress<T>(title: string, run: () => Promise<T>): PromiseLike<T>;
  /** Resolves with the chosen button, if any; do not await it for a plain message. */
  showError<T extends string>(message: string, ...buttons: Button<T>[]): PromiseLike<T | undefined>;
  showInfo<T extends string>(message: string, ...buttons: Button<T>[]): PromiseLike<T | undefined>;
  showRestricted(message: string): void;
  /** Opens the Source Control view (button of the operation bar, SPEC F16.1). */
  openSourceControl(): PromiseLike<unknown>;
  openFolderInNewWindow(path: string): PromiseLike<unknown>;
}

/** The messages that `handle` takes. */
const WRITING: ReadonlySet<ToHost['type']> = new Set([
  'fetch',
  'refAction',
  'commitAction',
  'tagAction',
  'operationAction',
]);

/** The core objects of cherry-pick, revert, reset and tags, with the default runner. */
function defaultOperations(repo: string): Operations {
  return {
    apply: new ApplyActions(repo),
    reset: new ResetActions(repo),
    tags: new TagActions(repo),
  };
}

/** What a new worktree of a remote branch checks out; it may not be the clicked commit. */
function remoteDescription(localName: string, localSha: string | undefined, hash: string): string {
  if (localSha === undefined) return t('worktree.new.creates', { branch: localName });
  return localSha === hash
    ? t('worktree.new.uses', { branch: localName })
    : t('worktree.new.usesOther', { branch: localName, commit: localSha.slice(0, 8) });
}

export class ActionController {
  /** Repositories (common Git directory) with an action in progress (SPEC G3). */
  private readonly busy = new Set<string>();
  private readonly flows: OperationFlows;

  constructor(
    private readonly host: ActionHost,
    private readonly createActions: (repo: string) => GitActions,
    private readonly createOperations: (repo: string) => Operations = defaultOperations,
  ) {
    this.flows = new OperationFlows({
      host,
      execute: (job, title, call) => this.execute(job, title, call),
      start: (session, run) => this.start(session, run),
    });
  }

  /**
   * Handles `fetch`, `refAction` and the actions of iteration 4 (`commitAction`, `tagAction`,
   * `operationAction`); other messages and unknown commits or refs are ignored.
   */
  async handle(message: ToHost, session: LogSession): Promise<void> {
    if (message.type === 'operationAction' && message.action === 'openScm') {
      // Changes nothing, so it needs no trust.
      await this.host.openSourceControl();
      return;
    }
    if (!WRITING.has(message.type)) {
      return;
    }
    if (!this.host.isTrusted(session.repo)) {
      this.host.showRestricted(restrictedMessage('actions'));
      return;
    }
    const run = this.prepare(message, session);
    if (run !== undefined) {
      await this.exclusive(session, run);
    }
  }

  /** A further action from a button of a notification: trust and one action at a time again. */
  private async start(session: LogSession, run: (job: Job) => Promise<void>): Promise<void> {
    if (!this.host.isTrusted(session.repo)) {
      this.host.showRestricted(restrictedMessage('actions'));
      return;
    }
    await this.exclusive(session, run);
  }

  /** The action of a message after its hashes and badges are checked, or `undefined`. */
  private prepare(message: ToHost, session: LogSession): ((job: Job) => Promise<void>) | undefined {
    switch (message.type) {
      case 'fetch':
        return (job) => this.fetch(job);
      case 'refAction': {
        const commit = session.commit(message.hash);
        if (commit === undefined) {
          return undefined;
        }
        let ref: Ref | undefined;
        if (message.ref !== undefined) {
          const { kind, name } = message.ref;
          ref = commit.refs.find((badge) => badge.kind === kind && badge.name === name);
          if (ref === undefined) {
            return undefined;
          }
        }
        return (job) => this.refAction(job, message.action, message.hash, ref);
      }
      case 'commitAction': {
        // Every commit must be one of the list; the order of the two is the webview's, core sorts.
        if (message.hashes.some((hash) => session.commit(hash) === undefined)) {
          return undefined;
        }
        const { action, hashes } = message;
        return (job) => this.commitAction(job, action, hashes);
      }
      case 'tagAction': {
        const { action, hash } = message;
        const tag = session
          .commit(hash)
          ?.refs.find((badge) => badge.kind === 'tag' && badge.name === message.ref.name);
        return tag === undefined ? undefined : (job) => this.tagAction(job, action, tag.name, hash);
      }
      case 'operationAction': {
        const { action } = message;
        return action === 'openScm' ? undefined : (job) => this.flows.step(job, action);
      }
      default:
        return undefined;
    }
  }

  /** Runs one action per repository at a time, reports its errors and reloads the view. */
  private async exclusive(session: LogSession, run: (job: Job) => Promise<void>): Promise<void> {
    const job: Job = {
      session,
      actions: this.createActions(session.repo),
      ...this.createOperations(session.repo),
      changed: false,
    };
    let key: string | undefined;
    try {
      const repository = await job.actions.commonDir();
      if (this.busy.has(repository)) {
        void this.host.showInfo(`Historian: ${t('action.busy')}`);
        return;
      }
      key = repository;
      this.busy.add(key);
      await run(job);
    } catch (error) {
      job.after = this.flows.followUp(error, session);
      if (job.after === undefined) this.report(error, session);
    } finally {
      if (key !== undefined) {
        this.busy.delete(key);
      }
      if (job.changed && !session.signal.aborted) {
        await session.reload();
      }
    }
    // A notification with buttons; the repository is free again and the view up to date.
    await job.after?.();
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
    const listed = describeOperationError(error);
    if (listed !== undefined) {
      void this.host.showError(`Historian: ${listed}`);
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
    const choice = await this.host.showError(`Historian: ${error.message}`, {
      label: t('worktree.open'),
      value: 'open',
    });
    if (choice === 'open') {
      await this.openFolder(error.worktree);
    }
  }

  /** Runs after the action, so a failure is reported here. */
  private async openFolder(path: string): Promise<void> {
    try {
      await this.host.openFolderInNewWindow(path);
    } catch (error) {
      void this.host.showError(`Historian: ${describeError(error, path)}`);
    }
  }

  private async fetch(job: Job): Promise<void> {
    await this.execute(job, t('fetch.progress'), () => job.actions.fetch());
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
          await this.switchTo(job, { kind: 'branch', branch: ref.name }, ref.name);
        } else if (ref?.kind === 'remote') {
          await this.switchTo(job, { kind: 'remote', remoteBranch: ref.name }, ref.name);
        }
        return;
      case 'checkoutDetached':
        await this.switchTo(job, { kind: 'detached', sha: hash }, hash.slice(0, 8));
        return;
      case 'newBranch':
        await this.newBranch(job, hash);
        return;
      case 'newWorktree':
        await this.newWorktree(job, hash, ref);
        return;
      case 'delete':
        if (ref?.kind === 'branch' || ref?.kind === 'remote') {
          await this.deleteBranch(job, { kind: ref.kind, name: ref.name });
        }
        return;
    }
  }

  /** SPEC F14, F15, F17, F18.1 with the checked hashes. */
  private async commitAction(job: Job, action: CommitAction, hashes: string[]): Promise<void> {
    const [hash] = hashes;
    switch (action) {
      case 'cherryPick':
        return this.flows.apply(job, 'cherry-pick', hashes);
      case 'revert':
        return this.flows.apply(job, 'revert', hashes);
      case 'reset':
        return hash === undefined ? undefined : this.flows.reset(job, hash);
      case 'newTag':
        return hash === undefined ? undefined : this.flows.newTag(job, hash);
    }
  }

  /** SPEC F18.2, F18.3 for the tag badge `name` of `hash`. */
  private async tagAction(job: Job, action: TagAction, name: string, hash: string): Promise<void> {
    if (action === 'push') {
      await this.flows.pushTag(job, name, hash);
    } else {
      await this.flows.deleteTag(job, name, hash);
    }
  }

  /** The view may have been closed while a dialog was open; then nothing more happens. */
  private closed(job: Job): boolean {
    return job.session.signal.aborted;
  }

  /** SPEC F6.1 to F6.5, with the offer of F6.3 if local changes are in the way. */
  private async switchTo(job: Job, target: SwitchTarget, label: string): Promise<void> {
    try {
      await this.execute(job, t('switch.progress', { target: label }), () =>
        job.actions.switchTo(target),
      );
      return;
    } catch (error) {
      if (!(error instanceof WouldOverwrite)) throw error;
      const stash = await this.host.confirm({
        message: t('switch.wouldOverwrite', { target: label }),
        detail: `${fileList(error.files)}\n\n${t('switch.stash.detail')}`,
        button: t('switch.stash'),
      });
      if (!stash || this.closed(job)) return;
    }
    const { stashKept } = await this.execute(job, t('switch.progress', { target: label }), () =>
      job.actions.switchTo(target, { stash: true }),
    );
    if (stashKept !== undefined) {
      const kept = t('switch.stashKept', { target: label, commit: stashKept.sha.slice(0, 8) });
      void this.host.showError(`Historian: ${kept}\n${stashKept.reason}`);
    }
  }

  private askBranchName(job: Job, title: string): PromiseLike<string | undefined> {
    return this.host.input({
      title,
      validate: async (name) => {
        try {
          await job.actions.assertNewBranchName(name);
          return undefined;
        } catch (error) {
          return describeError(error, job.session.repo);
        }
      },
    });
  }

  /** SPEC F6.5. */
  private async newBranch(job: Job, hash: string): Promise<void> {
    const title = t('branch.new.title', { commit: hash.slice(0, 8) });
    const name = await this.askBranchName(job, title);
    if (name === undefined || this.closed(job)) return;
    const switchToIt = await this.host.pick(t('branch.new.choose', { branch: name }), [
      { label: t('branch.new.switch'), value: true },
      { label: t('branch.new.stay'), value: false },
    ]);
    if (switchToIt === undefined || this.closed(job)) return;
    if (switchToIt) {
      await this.switchTo(job, { kind: 'newBranch', branch: name, sha: hash }, name);
    } else {
      await this.execute(job, t('branch.new.progress', { branch: name }), () =>
        job.actions.createBranch(name, hash),
      );
    }
  }

  /** The branches of F7.2 with their local names; the branch of the clicked badge comes first. */
  private async worktreeChoices(
    job: Job,
    hash: string,
    ref: Ref | undefined,
  ): Promise<Choice<{ source: WorktreeSource; branch: string } | 'new'>[]> {
    const sources = await job.actions.worktreeBranches(hash);
    const locals = new Set(
      sources.flatMap((source) => (source.kind === 'branch' ? [source.branch] : [])),
    );
    const choices: (Choice<{ source: WorktreeSource; branch: string }> & { first: boolean })[] = [];
    for (const source of sources) {
      if (source.kind === 'branch') {
        const first = ref?.kind === 'branch' && ref.name === source.branch;
        const { branch } = source;
        choices.push({ label: branch, value: { source, branch }, first });
      } else {
        const { localName, localSha } = source;
        // Listed as the local branch itself.
        if (locals.has(localName)) continue;
        choices.push({
          label: source.remoteBranch,
          description: remoteDescription(localName, localSha, hash),
          value: { source, branch: localName },
          first: ref?.kind === 'remote' && ref.name === source.remoteBranch,
        });
      }
    }
    choices.sort((a, b) => Number(b.first) - Number(a.first));
    return [...choices, { label: t('worktree.new.newBranch'), value: 'new' }];
  }

  /** SPEC F7. */
  private async newWorktree(job: Job, hash: string, ref: Ref | undefined): Promise<void> {
    const choices = await this.worktreeChoices(job, hash, ref);
    const title = t('worktree.new.title', { commit: hash.slice(0, 8) });
    const picked = await this.host.pick(title, choices);
    if (picked === undefined || this.closed(job)) return;

    let target: { source: WorktreeSource; branch: string };
    if (picked === 'new') {
      const name = await this.askBranchName(job, t('worktree.new.branchName'));
      if (name === undefined || this.closed(job)) return;
      target = { source: { kind: 'newBranch', branch: name, sha: hash }, branch: name };
    } else {
      target = picked;
    }

    const { worktreeLocation, openWorktreeAfterCreate } = this.host.config();
    const proposed = await job.actions.proposeWorktreePath(worktreeLocation, target.branch);
    const path = await this.host.input({
      title: t('worktree.new.folder', { branch: target.branch }),
      value: proposed,
      validate: async (value) => {
        if (!isAbsolute(value)) return t('worktree.new.relativePath');
        try {
          assertFree(value);
          return undefined;
        } catch (error) {
          return describeError(error, job.session.repo);
        }
      },
    });
    if (path === undefined || this.closed(job)) return;
    await this.execute(job, t('worktree.new.progress', { branch: target.branch }), () =>
      job.actions.addWorktree(path, target.source),
    );
    // Not awaited: the notification stays open, the repository is free again.
    void this.offerOpen(path, openWorktreeAfterCreate);
  }

  /** SPEC F7.5. */
  private async offerOpen(
    path: string,
    mode: HistorianConfig['openWorktreeAfterCreate'],
  ): Promise<void> {
    if (mode === 'newWindow') {
      await this.openFolder(path);
      return;
    }
    const buttons: Button<'open' | 'copy'>[] = [
      { label: t('worktree.openInNewWindow'), value: 'open' },
      { label: t('worktree.copyPath'), value: 'copy' },
    ];
    const choice = await this.host.showInfo(
      `Historian: ${t('worktree.new.done', { path })}`,
      ...(mode === 'ask' ? buttons : []),
    );
    if (choice === 'open') {
      await this.openFolder(path);
    } else if (choice === 'copy') {
      await this.host.copy(path);
    }
  }

  /** SPEC F8. */
  private async deleteBranch(
    job: Job,
    badge: { kind: 'branch' | 'remote'; name: string },
  ): Promise<void> {
    const { local, remote, localBlocked } = await job.actions.deletionCandidates(badge);
    const choices: Choice<DeletionSelection>[] = [];
    if (local !== undefined) {
      choices.push({
        label: t('branch.delete.local', { branch: local.branch }),
        value: { local: local.branch },
        picked: local.preselected,
      });
    }
    if (remote !== undefined) {
      choices.push({
        label: t('branch.delete.remote', { branch: `${remote.remote}/${remote.branch}` }),
        description: remote.isDefault ? t('branch.delete.default') : undefined,
        value: { remote: remote.name },
        picked: remote.preselected,
      });
    }
    const title = t('branch.delete.title');
    const picked = await this.host.pickMany(
      localBlocked === undefined ? title : `${title} (${localBlocked})`,
      choices,
    );
    if (picked === undefined || picked.length === 0 || this.closed(job)) return;

    const plan = await job.actions.deletionPlan(Object.assign({}, ...picked) as DeletionSelection);
    const confirmed = await this.confirmDeletion(plan);
    if (confirmed === undefined || this.closed(job)) return;
    const name = plan.local?.branch ?? plan.remote?.name ?? '';
    await this.execute(job, t('branch.delete.progress', { branch: name }), () =>
      job.actions.deleteBranch(plan, confirmed),
    );
  }

  /** The confirmations of F8.3, F8.5 and F8.7; `undefined` if one is refused. */
  private async confirmDeletion(plan: DeletionPlan): Promise<DeletionConfirmations | undefined> {
    const confirmed: DeletionConfirmations = {};
    const { worktree, remote, local } = plan;
    if (worktree !== undefined) {
      if (worktree.changed.length > 0) {
        throw new ActionError(
          `${t('worktree.remove.hasChanges', { path: worktree.path })}\n${fileList(worktree.changed)}`,
        );
      }
      const ignored =
        worktree.ignored.length > 0
          ? `${t('worktree.remove.ignored')}\n${fileList(worktree.ignored)}`
          : undefined;
      const yes = await this.host.confirm({
        message: t('worktree.remove.ask', { branch: local?.branch ?? '', path: worktree.path }),
        detail: ignored,
        button: t('worktree.remove.button'),
      });
      if (!yes) return undefined;
      confirmed.worktree = true;
    }
    if (remote?.isDefault === true) {
      const yes = await this.host.confirm({
        message: t('branch.default.ask', { branch: remote.branch, remote: remote.remote }),
        button: t('branch.default.delete'),
      });
      if (!yes) return undefined;
      confirmed.defaultBranch = true;
    }
    if (isUnmerged(plan)) {
      const [branch = '', remoteBranch] = [
        local?.merged === false ? local.branch : undefined,
        remote?.merged === false ? remote.name : undefined,
      ].filter((name) => name !== undefined);
      const lost = plan.lostCommits;
      const yes = await this.host.confirm({
        message:
          remoteBranch === undefined
            ? t('branch.unmerged.ask', { branch })
            : t('branch.unmerged.askBoth', { branch, remoteBranch }),
        detail:
          lost === 0
            ? t('branch.unmerged.nothingLost')
            : t('branch.unmerged.lost', { count: lost }),
        button: t('branch.unmerged.delete'),
      });
      if (!yes) return undefined;
      confirmed.unmerged = true;
    }
    return confirmed;
  }
}
