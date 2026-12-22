// The dialogs of cherry-pick, revert, the stopped operations, reset and tags (SPEC F14 to F18,
// DESIGN "Cherry-pick, revert, reset, tags"). Core decides what needs a confirmation and refuses
// without it; this module asks, passes on exactly what it showed and reports. No runtime `vscode`
// import.
//
// Data loss never happens without a confirmation that names it: lost commits and files of a
// reset, the changes "Undo" discards, what "Abort" drops, commits only a deleted tag reaches.
import {
  ActionError,
  ApplyConflict,
  DirtyWorkingTree,
  EmptyResult,
  HeadMoved,
  ResetConfirmationRequired,
  UnresolvedFiles,
  WouldOverwrite,
} from '../core/actionErrors';
import type {
  ApplyActions,
  ApplyConfirmations,
  ApplyMode,
  ApplyOperation,
  ApplyOptions,
  ApplyResult,
} from '../core/applyActions';
import type { GitActions } from '../core/gitActions';
import { describeError } from '../core/repository';
import {
  canStash,
  needsConfirmation,
  resetLoss,
  type ResetActions,
  type ResetLoss,
  type ResetMode,
  type ResetPlan,
  type ResetResult,
} from '../core/resetActions';
import type { TagActions, TagDeletion } from '../core/tagActions';
import { listOf, t } from '../shared/l10n';
import type { OperationAction } from '../shared/protocol';
import { defaultRemote } from '../shared/remotes';
import type { ActionHost, Button, Choice } from './actionController';
import type { LogSession } from './panelManager';

/** One action that the user started. */
export interface Job {
  session: LogSession;
  actions: GitActions;
  apply: ApplyActions;
  reset: ResetActions;
  tags: TagActions;
  /** A writing call was started, so the view is read again. */
  changed: boolean;
  /**
   * Runs once the repository is free again and the view is reloaded: a notification whose
   * buttons start further actions.
   */
  after?: () => Promise<void>;
}

/** The core objects of a job besides `GitActions`. */
export type Operations = Pick<Job, 'apply' | 'reset' | 'tags'>;

/** What the flows need from `ActionController`. */
export interface FlowContext {
  readonly host: ActionHost;
  /** A writing call with a progress notification; marks the job as changed. */
  execute<T>(job: Job, title: string, call: () => Promise<T>): Promise<T>;
  /** Starts a further action (a button of a notification) like a new message. */
  start(session: LogSession, run: (job: Job) => Promise<void>): Promise<void>;
}

/** Longer file lists in a dialog are cut off. */
const MAX_LISTED = 15;

export function fileList(files: readonly string[]): string {
  const rest = files.length - MAX_LISTED;
  const shown = files.slice(0, MAX_LISTED).join('\n');
  return rest > 0 ? `${shown}\n${t('action.moreFiles', { count: rest })}` : shown;
}

type Step = Exclude<OperationAction, 'openScm'>;

const short = (hash: string): string => hash.slice(0, 8);

/** The commits of a message: one short hash, or both. */
function commits(hashes: readonly string[]): string {
  return listOf(hashes.map(short));
}

function modeChoices(operation: ApplyOperation): Choice<ApplyMode>[] {
  const commit: Choice<ApplyMode> = { label: t('apply.mode.commit'), value: 'commit' };
  const noCommit: Choice<ApplyMode> = {
    label: t('apply.mode.noCommit'),
    description: t('apply.mode.noCommit.detail'),
    value: 'noCommit',
  };
  if (operation === 'revert') {
    return [{ ...commit, description: t('apply.mode.commit.detail') }, noCommit];
  }
  return [
    commit,
    {
      label: t('apply.mode.recordOrigin'),
      description: t('apply.mode.recordOrigin.detail'),
      value: 'recordOrigin',
    },
    noCommit,
  ];
}

function resetModes(): Choice<ResetMode>[] {
  return (['mixed', 'soft', 'hard'] as const).map((mode) => ({
    label: t(`reset.mode.${mode}`),
    description: t(`reset.mode.${mode}.detail`),
    value: mode,
  }));
}

/**
 * The message of the typed errors of iteration 4 that need more than `error.message` (file
 * lists); `undefined` for the others.
 */
export function describeOperationError(error: unknown): string | undefined {
  if (error instanceof DirtyWorkingTree) {
    return `${error.message}\n${fileList(error.files)}`;
  }
  if (error instanceof WouldOverwrite && error.files.length > 0) {
    return `${t('action.untrackedInTheWay')}\n${fileList(error.files)}`;
  }
  return undefined;
}

export class OperationFlows {
  constructor(private readonly ctx: FlowContext) {}

  private get host(): ActionHost {
    return this.ctx.host;
  }

  /** The view may have been closed while a dialog was open; then nothing more happens. */
  private closed(job: Job): boolean {
    return job.session.signal.aborted;
  }

  /**
   * The notification of an operation that stopped (conflict, empty result, unresolved files), with
   * its buttons (SPEC F16.2); `undefined` for other errors, which the controller reports.
   */
  followUp(error: unknown, session: LogSession): (() => Promise<void>) | undefined {
    if (error instanceof ApplyConflict && error.stopped) {
      const files = fileList(error.files);
      return () =>
        this.offerSteps(session, `${error.message} ${t('apply.conflict.next')}\n${files}`, [
          'openScm',
          'continue',
          'skip',
          'abort',
        ]);
    }
    if (error instanceof EmptyResult) {
      return () =>
        this.offerSteps(session, `${error.message} ${t(`apply.empty.next.${error.operation}`)}`, [
          'skip',
          'abort',
        ]);
    }
    if (error instanceof UnresolvedFiles) {
      const files = fileList(error.files);
      return () =>
        this.offerSteps(session, `${error.message} ${t('apply.unresolved.next')}\n${files}`, [
          'openScm',
        ]);
    }
    return undefined;
  }

  private async offerSteps(
    session: LogSession,
    message: string,
    actions: OperationAction[],
  ): Promise<void> {
    const choice = await this.host.showError(
      `Historian: ${message}`,
      ...actions.map((action) => ({ label: t(`operation.${action}`), value: action })),
    );
    if (choice === undefined) return;
    if (choice === 'openScm') {
      await this.host.openSourceControl();
      return;
    }
    await this.ctx.start(session, (job) => this.step(job, choice));
  }

  /** SPEC F14 and F15. */
  async apply(job: Job, operation: ApplyOperation, hashes: readonly string[]): Promise<void> {
    const plan =
      operation === 'cherry-pick'
        ? await job.apply.planCherryPick(hashes)
        : await job.apply.planRevert(hashes);
    const onto = plan.branch ?? 'HEAD';
    const todo = plan.hashes.filter((sha) => !plan.alreadyOnBranch.includes(sha));
    if (todo.length === 0) {
      // F14.4
      const nothing = t('apply.nothingToDo', { count: plan.hashes.length, branch: onto });
      void this.host.showInfo(`Historian: ${nothing}`);
      return;
    }
    const single = todo.length === 1 ? short(todo[0] ?? '') : undefined;
    const names = { count: todo.length, commit: single ?? '', branch: onto };
    let title = t(
      single === undefined ? `apply.titleMany.${operation}` : `apply.title.${operation}`,
      names,
    );
    if (plan.alreadyOnBranch.length > 0) {
      // Only a cherry-pick of two commits leaves one out.
      title = t('apply.title.skipped', { ...names, skipped: commits(plan.alreadyOnBranch) });
    }
    const mode = await this.host.pick(title, modeChoices(operation));
    if (mode === undefined || this.closed(job)) return;

    const confirmed = await this.confirmApply(job, operation, todo, plan, onto);
    if (confirmed === undefined) return;

    const options: ApplyOptions = { mode, confirmed, expectedHead: plan.head };
    const progress = t(
      single === undefined ? `apply.progressMany.${operation}` : `apply.progress.${operation}`,
      names,
    );
    let result: ApplyResult;
    try {
      result = await this.ctx.execute(job, progress, () =>
        operation === 'cherry-pick'
          ? job.apply.cherryPick(plan.hashes, options)
          : job.apply.revert(plan.hashes, options),
      );
    } catch (error) {
      if (error instanceof ApplyConflict && !error.stopped) {
        // F16.3: only "Undo" is left, offered from this message only.
        job.after = () => this.offerUndo(job.session, error, plan.head);
        return;
      }
      throw error;
    }
    void this.host.showInfo(`Historian: ${applied(result, onto, mode)}`);
  }

  /** The confirmations of F14.3, F15.3 and F15.4; `undefined` if one is refused. */
  private async confirmApply(
    job: Job,
    operation: ApplyOperation,
    todo: readonly string[],
    plan: { mergeCommits: string[]; notOnBranch: string[] },
    onto: string,
  ): Promise<ApplyConfirmations | undefined> {
    const confirmed: ApplyConfirmations = {};
    const merges = plan.mergeCommits.filter((sha) => todo.includes(sha));
    if (merges.length > 0) {
      const subject = t('apply.merge', { count: merges.length, commits: commits(merges) });
      const yes = await this.host.confirm({
        message: `${subject} ${t(`apply.merge.ask.${operation}`)}`,
        detail: t(`apply.merge.detail.${operation}`),
        button: t(`apply.merge.button.${operation}`),
      });
      if (!yes || this.closed(job)) return undefined;
      confirmed.mergeCommit = true;
    }
    if (plan.notOnBranch.length > 0) {
      const outside = plan.notOnBranch;
      const yes = await this.host.confirm({
        message: t('apply.notOnBranch.ask', {
          count: outside.length,
          commits: commits(outside),
          branch: onto,
        }),
        detail: t('apply.notOnBranch.detail', { branch: onto }),
        button: t('apply.notOnBranch.button'),
      });
      if (!yes || this.closed(job)) return undefined;
      confirmed.notOnBranch = true;
    }
    return confirmed;
  }

  /** F16.3: conflicts without committing; "Undo" after a confirmation. */
  private async offerUndo(session: LogSession, error: ApplyConflict, head: string): Promise<void> {
    const choice = await this.host.showError(
      `Historian: ${error.message} ${t('undo.next')}\n${fileList(error.files)}`,
      { label: t('operation.openScm'), value: 'openScm' },
      { label: t('undo.button'), value: 'undo' },
    );
    if (choice === 'openScm') {
      await this.host.openSourceControl();
    } else if (choice === 'undo') {
      await this.ctx.start(session, (job) => this.undo(job, error, head));
    }
  }

  private async undo(job: Job, error: ApplyConflict, head: string): Promise<void> {
    const { operation } = error;
    const yes = await this.host.confirm({
      message: t(`undo.ask.${operation}`),
      detail: `${t(`undo.detail.${operation}`)}\n${fileList(error.changed)}`,
      button: t('undo.button'),
    });
    if (!yes || this.closed(job)) return;
    await this.ctx.execute(job, t(`undo.progress.${operation}`), () =>
      job.apply.undo(error.changed, head),
    );
    void this.host.showInfo(`Historian: ${t(`undo.done.${operation}`)}`);
  }

  /** SPEC F16.2: "Continue", "Skip", "Abort" (after a confirmation). */
  async step(job: Job, step: Step): Promise<void> {
    const operation = (await job.apply.operationState())?.kind;
    if (operation !== 'cherry-pick' && operation !== 'revert') {
      const text = t(operation === undefined ? 'operation.none' : `operation.notOurs.${operation}`);
      void this.host.showInfo(`Historian: ${text}`);
      return;
    }
    if (step === 'abort') {
      // Names what is lost: the commits made so far and every staged file (resolutions included).
      const loss = await job.apply.abortLoss();
      const lines: string[] = [t(`operation.abort.detail.${operation}`)];
      if (loss.commits > 0) {
        lines.push(t(`operation.abort.lostCommits.${operation}`, { count: loss.commits }));
      }
      if (loss.files.length > 0) {
        lines.push(`${t('operation.abort.lostFiles')}\n${fileList(loss.files)}`);
      }
      const yes = await this.host.confirm({
        message: t(`operation.abort.ask.${operation}`),
        detail: lines.join('\n\n'),
        button: t(`operation.abort.button.${operation}`),
      });
      if (!yes || this.closed(job)) return;
    }
    const progress =
      step === 'skip' ? t('operation.skip.progress') : t(`operation.${step}.progress.${operation}`);
    const { state: left } = await this.ctx.execute(job, progress, () =>
      step === 'continue'
        ? job.apply.continueOperation()
        : step === 'skip'
          ? job.apply.skipOperation()
          : job.apply.abortOperation(),
    );
    const done =
      left === undefined
        ? t(`operation.${step}.done.${operation}`)
        : t(`operation.stillInProgress.${left.kind}`);
    void this.host.showInfo(`Historian: ${done}`);
  }

  /** SPEC F17. */
  async reset(job: Job, hash: string): Promise<void> {
    const first = await job.reset.planReset(hash);
    const onto = first.branch ?? 'HEAD';
    const title = t('reset.title', { branch: onto, commit: short(hash) });
    const mode = await this.host.pick(title, resetModes());
    if (mode === undefined || this.closed(job)) return;
    let plan = first;
    // The state may change between the confirmation and the reset; then it is asked again.
    for (let attempt = 0; ; attempt++) {
      const answer = await this.confirmReset(plan, mode, attempt > 0);
      if (answer === undefined || this.closed(job)) return;
      try {
        const result = await this.ctx.execute(job, t('reset.progress', { branch: onto }), () =>
          job.reset.reset(hash, {
            mode,
            stashFirst: answer.stashFirst,
            expectedHead: first.head,
            expectedBranch: first.branch ?? null,
            confirmed: answer.confirmed,
          }),
        );
        job.after = () => this.reportReset(result);
        return;
      } catch (error) {
        if (!(error instanceof ResetConfirmationRequired) || attempt >= 2) throw error;
      }
      plan = await job.reset.planReset(hash);
      if (plan.head !== first.head || plan.branch !== first.branch) {
        throw new HeadMoved(first.head, plan.head);
      }
    }
  }

  /**
   * F17.2, F17.3: the confirmation if anything is lost, and the loss to pass as `confirmed`,
   * exactly as shown. `undefined` if refused.
   */
  private async confirmReset(
    plan: ResetPlan,
    mode: ResetMode,
    again: boolean,
  ): Promise<{ confirmed: ResetLoss; stashFirst: boolean } | undefined> {
    const loss = resetLoss(plan, mode);
    if (!needsConfirmation(loss)) return { confirmed: loss, stashFirst: false };
    const stash = canStash(plan, mode);
    const lines: string[] = [];
    if (loss.commits > 0) {
      lines.push(t('reset.lostCommits', { count: loss.commits }));
    }
    if (loss.files.length > 0) {
      const lost = mode === 'hard' ? 'reset.lostFiles.hard' : 'reset.lostFiles.mixed';
      lines.push(`${t(lost, { count: loss.files.length })}\n${fileList(loss.files)}`);
    }
    if (stash) {
      const kept = resetLoss(plan, mode, true).files;
      const sentences: string[] = [t('reset.stash.detail')];
      if (mode === 'mixed') sentences.push(t('reset.stash.mixed'));
      if (kept.length > 0) {
        const lost = t('reset.stash.lostAnyway', { count: kept.length });
        sentences.push(`${lost}\n${fileList(kept)}`);
      }
      lines.push(sentences.join(' '));
    }
    const ask = t('reset.ask', {
      branch: plan.branch ?? 'HEAD',
      commit: short(plan.target),
      mode,
    });
    const buttons: Button<'reset' | 'stash'>[] = [{ label: t('reset.button'), value: 'reset' }];
    if (stash) buttons.push({ label: t('reset.stash.button'), value: 'stash' });
    const choice = await this.host.confirmWith({
      message: again ? `${t('reset.changed')} ${ask}` : ask,
      detail: lines.join('\n\n'),
      buttons,
    });
    if (choice === 'reset') return { confirmed: loss, stashFirst: false };
    if (choice === 'stash') {
      return { confirmed: resetLoss(plan, mode, true), stashFirst: true };
    }
    return undefined;
  }

  /** F17.4. */
  private async reportReset(result: ResetResult): Promise<void> {
    const sentences = [
      t('reset.done', {
        branch: result.branch ?? 'HEAD',
        mode: result.mode,
        from: short(result.oldHead),
        to: short(result.newHead),
      }),
    ];
    if (result.stash !== undefined) {
      sentences.push(t('reset.done.stash', { commit: short(result.stash.sha) }));
    }
    const choice = await this.host.showInfo(`Historian: ${sentences.join(' ')}`, {
      label: t('reset.copyOldHash'),
      value: 'copy',
    });
    if (choice === 'copy') {
      await this.host.copy(result.oldHead);
    }
  }

  /** SPEC F18.1, then the push offer of F18.2. */
  async newTag(job: Job, hash: string): Promise<void> {
    const name = await this.host.input({
      title: t('tag.new.name', { commit: short(hash) }),
      validate: async (value) => {
        try {
          await job.tags.checkName(value);
          return undefined;
        } catch (error) {
          return describeError(error, job.session.repo);
        }
      },
    });
    if (name === undefined || this.closed(job)) return;
    const message = await this.host.input({
      title: t('tag.new.message', { tag: name }),
      value: '',
      validate: () => Promise.resolve(undefined),
    });
    if (message === undefined || this.closed(job)) return;
    const created = await this.ctx.execute(job, t('tag.new.progress', { tag: name }), () =>
      job.tags.createTag(hash, name, { message }),
    );
    // The tag exists now: a failure to list the remotes only leaves out the push offer.
    const remotes = await job.actions.remotes().catch((): string[] => []);
    const done = t(created.annotated ? 'tag.new.done.annotated' : 'tag.new.done', {
      tag: name,
      commit: short(created.hash),
    });
    const text = `Historian: ${done}`;
    if (remotes.length === 0) {
      void this.host.showInfo(text);
      return;
    }
    const remote = defaultRemote(remotes);
    const label =
      remote === undefined ? t('tag.push.button') : t('tag.push.button.remote', { remote });
    job.after = async () => {
      if ((await this.host.showInfo(text, { label, value: 'push' })) === undefined) return;
      await this.ctx.start(job.session, (next) => this.push(next, name, created.oid, remote, true));
    };
  }

  /** SPEC F18.2 from the tag badge of `hash`. */
  async pushTag(job: Job, name: string, hash: string): Promise<void> {
    const { local } = await job.tags.planTag(name, { remotes: [] });
    if (local?.commit !== hash) {
      throw new ActionError(t('tag.outdated', { tag: name }));
    }
    await this.push(job, name, local.oid, undefined, false);
  }

  private async push(
    job: Job,
    name: string,
    oid: string,
    remote: string | undefined,
    created: boolean,
  ): Promise<void> {
    const target = remote ?? (await this.pickRemote(job, name));
    if (target === undefined || this.closed(job)) return;
    try {
      const result = await this.ctx.execute(
        job,
        t('tag.push.progress', { tag: name, remote: target }),
        () => job.tags.pushTag(name, target, { expectedOid: oid }),
      );
      const done = result.upToDate ? 'tag.push.upToDate' : 'tag.push.done';
      void this.host.showInfo(`Historian: ${t(done, { tag: name, remote: target })}`);
    } catch (error) {
      if (!created) throw error;
      // F18.1: a failed push leaves the new tag.
      throw new ActionError(
        `${describeError(error, job.session.repo)} ${t('tag.push.localKept', { tag: name })}`,
        error instanceof ActionError ? error.gitMessage : '',
      );
    }
  }

  private async pickRemote(job: Job, name: string): Promise<string | undefined> {
    const remotes = await job.actions.remotes();
    if (remotes.length === 0) {
      throw new ActionError(t('remote.none'));
    }
    if (remotes.length === 1) return remotes[0];
    const first = defaultRemote(remotes);
    const ordered = [...remotes].sort((a, b) => Number(b === first) - Number(a === first));
    return this.host.pick(
      t('tag.push.title', { tag: name }),
      ordered.map((remote) => ({ label: remote, value: remote })),
    );
  }

  /** SPEC F18.3 to F18.5. */
  async deleteTag(job: Job, name: string, hash: string): Promise<void> {
    const lookup = `Historian: ${t('tag.delete.lookup', { tag: name })}`;
    const plan = await this.host.withProgress(lookup, () => job.tags.planTag(name));
    if (this.closed(job)) return;
    if (plan.local !== undefined && plan.local.commit !== hash) {
      throw new ActionError(t('tag.outdated', { tag: name }));
    }
    const choices: Choice<TagDeletion>[] = [];
    if (plan.local !== undefined) {
      const label = t('tag.delete.local', { tag: name });
      choices.push({ label, value: { local: plan.local.oid }, picked: true });
    }
    for (const { remote, oid, sameAsLocal } of plan.remotes) {
      if (oid === undefined) continue;
      choices.push({
        label: t('tag.delete.remote', { tag: name, remote }),
        description:
          plan.local === undefined || sameAsLocal ? undefined : t('tag.delete.otherObject'),
        value: { remotes: [{ remote, oid }] },
        picked: false,
      });
    }
    // F18.4
    const missing = plan.remotes.filter((remote) => remote.error !== undefined);
    const unknown = { tag: name, remotes: listOf(missing.map((remote) => remote.remote)) };
    if (choices.length === 0) {
      const nowhere = missing.length > 0 ? 'tag.delete.nowhere.unknown' : 'tag.delete.nowhere';
      void this.host.showInfo(`Historian: ${t(nowhere, unknown)}`);
      return;
    }
    const title = missing.length > 0 ? 'tag.delete.title.unknown' : 'tag.delete.title';
    const picked = await this.host.pickMany(t(title, unknown), choices);
    if (picked === undefined || picked.length === 0 || this.closed(job)) return;
    const selection: TagDeletion = {};
    const remotes = picked.flatMap((choice) => choice.remotes ?? []);
    const local = picked.find((choice) => choice.local !== undefined)?.local;
    if (local !== undefined) selection.local = local;
    if (remotes.length > 0) selection.remotes = remotes;

    const where = remotes.length === 0 ? 'local' : local === undefined ? 'remote' : 'both';
    const names = { tag: name, remotes: listOf(remotes.map(({ remote }) => remote)) };
    const detail: string[] = [];
    if (local !== undefined && plan.onlyReachableByTag > 0) {
      detail.push(t('tag.delete.lost', { count: plan.onlyReachableByTag }));
    }
    if (remotes.length > 0) {
      detail.push(t('tag.delete.onRemote'));
    }
    if (missing.length > 0) {
      const reasons = missing.map((remote) => `${remote.remote} (${remote.error ?? ''})`);
      detail.push(t('tag.delete.notAsked', { remotes: reasons.join(', ') }));
    }
    const yes = await this.host.confirm({
      message: t(`tag.delete.ask.${where}`, names),
      detail: detail.length > 0 ? detail.join('\n\n') : undefined,
      button: t('tag.delete.button'),
    });
    if (!yes || this.closed(job)) return;
    await this.ctx.execute(job, t('tag.delete.progress', { tag: name }), () =>
      job.tags.deleteTag(name, selection),
    );
    void this.host.showInfo(`Historian: ${t(`tag.delete.done.${where}`, names)}`);
  }
}

/** The notification after a cherry-pick or revert. */
function applied(result: ApplyResult, onto: string, mode: ApplyMode): string {
  const { operation, skipped } = result;
  const names = { commits: commits(result.applied), branch: onto };
  if (mode === 'noCommit' && result.unchanged === true) {
    return t(`apply.unchanged.${operation}`, names);
  }
  const sentences = [
    t(mode === 'noCommit' ? `apply.doneNoCommit.${operation}` : `apply.done.${operation}`, names),
  ];
  if (skipped.length > 0) {
    const left = { count: skipped.length, commits: commits(skipped), branch: onto };
    sentences.push(t('apply.skipped', left));
  }
  return sentences.join(' ');
}
