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
import { defaultRemote } from '../shared/remotes';
import type { ActionHost, Choice } from './actionController';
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
  return rest > 0 ? `${shown}\n… and ${String(rest)} more` : shown;
}

const OPEN_SCM = 'Open Source Control';
const CONTINUE = 'Continue';
const SKIP = 'Skip';
const ABORT = 'Abort';
const UNDO = 'Undo';
const RESET = 'Reset';
const STASH_THEN_RESET = 'Stash, then Reset';
const COPY_OLD_HASH = 'Copy old hash';

type Step = 'continue' | 'skip' | 'abort';

const short = (hash: string): string => hash.slice(0, 8);

function count(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? '' : 's'}`;
}

function joinAnd(items: readonly string[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/** The commits of a message: one short hash, or both. */
function commits(hashes: readonly string[]): string {
  return joinAnd(hashes.map(short));
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function modeChoices(operation: ApplyOperation): Choice<ApplyMode>[] {
  const noCommit: Choice<ApplyMode> = {
    label: 'Apply without committing',
    description: 'into index and working tree; needs no changes to tracked files',
    value: 'noCommit',
  };
  if (operation === 'revert') {
    return [{ label: 'Commit', description: "with Git's message", value: 'commit' }, noCommit];
  }
  return [
    { label: 'Commit', value: 'commit' },
    {
      label: 'Commit and record the origin',
      description: 'adds "(cherry picked from commit …)" to the message',
      value: 'recordOrigin',
    },
    noCommit,
  ];
}

const RESET_MODES: Choice<ResetMode>[] = [
  {
    label: 'Mixed',
    description: 'default: keep the working tree, reset the index',
    value: 'mixed',
  },
  { label: 'Soft', description: 'keep the index and the working tree', value: 'soft' },
  { label: 'Hard', description: 'discard all changes to tracked files', value: 'hard' },
];

/**
 * The message of the typed errors of iteration 4 that need more than `error.message` (file
 * lists); `undefined` for the others.
 */
export function describeOperationError(error: unknown): string | undefined {
  if (error instanceof DirtyWorkingTree) {
    return `${error.message}\n${fileList(error.files)}`;
  }
  if (error instanceof WouldOverwrite && error.files.length > 0) {
    return (
      'Untracked files would be overwritten. Move or delete them first:\n' + fileList(error.files)
    );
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
        this.offerSteps(
          session,
          `${error.message} Resolve the conflicts, then continue, skip this commit or abort:\n${files}`,
          [OPEN_SCM, CONTINUE, SKIP, ABORT],
        );
    }
    if (error instanceof EmptyResult) {
      return () =>
        this.offerSteps(
          session,
          `${error.message} Skip this commit or abort the ${error.operation}.`,
          [SKIP, ABORT],
        );
    }
    if (error instanceof UnresolvedFiles) {
      const files = fileList(error.files);
      return () =>
        this.offerSteps(
          session,
          `${error.message} Resolve and stage them, then continue:\n${files}`,
          [OPEN_SCM],
        );
    }
    return undefined;
  }

  private async offerSteps(session: LogSession, message: string, buttons: string[]): Promise<void> {
    const choice = await this.host.showError(`Historian: ${message}`, ...buttons);
    if (choice === undefined || !buttons.includes(choice)) return;
    if (choice === OPEN_SCM) {
      await this.host.openSourceControl();
      return;
    }
    const step: Step = choice === CONTINUE ? 'continue' : choice === SKIP ? 'skip' : 'abort';
    await this.ctx.start(session, (job) => this.step(job, step));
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
      const subject = plan.hashes.length === 1 ? 'The commit is' : 'Both commits are';
      void this.host.showInfo(
        `Historian: ${subject} already part of ${onto}; nothing is cherry-picked.`,
      );
      return;
    }
    const what = todo.length === 1 ? short(todo[0] ?? '') : `${String(todo.length)} commits`;
    const skipped =
      plan.alreadyOnBranch.length > 0
        ? ` (${commits(plan.alreadyOnBranch)} is already part of ${onto} and is left out)`
        : '';
    const title =
      operation === 'cherry-pick'
        ? `Cherry-pick ${what} onto ${onto}${skipped}`
        : `Revert ${what} on ${onto}`;
    const mode = await this.host.pick(title, modeChoices(operation));
    if (mode === undefined || this.closed(job)) return;

    const confirmed = await this.confirmApply(job, operation, todo, plan, onto);
    if (confirmed === undefined) return;

    const options: ApplyOptions = { mode, confirmed, expectedHead: plan.head };
    const verb = operation === 'cherry-pick' ? 'Cherry-picking' : 'Reverting';
    let result: ApplyResult;
    try {
      result = await this.ctx.execute(job, `${verb} ${what}…`, () =>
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
      const subject = `${commits(merges)} ${merges.length === 1 ? 'is a merge commit' : 'are merge commits'}.`;
      const yes = await this.host.confirm(
        operation === 'cherry-pick'
          ? {
              message: `${subject} Cherry-pick the changes relative to the first parent?`,
              detail: 'The changes that the merge brought into its first parent are applied.',
              button: 'Cherry-pick',
            }
          : {
              message: `${subject} Revert the changes relative to the first parent?`,
              detail:
                'Merging the same branch again later will not bring these changes back; ' +
                'they would have to be reverted again (revert the revert).',
              button: 'Revert',
            },
      );
      if (!yes || this.closed(job)) return undefined;
      confirmed.mergeCommit = true;
    }
    if (plan.notOnBranch.length > 0) {
      const many = plan.notOnBranch.length > 1;
      const yes = await this.host.confirm({
        message: `${commits(plan.notOnBranch)} ${many ? 'are' : 'is'} not part of ${onto}. Revert anyway?`,
        detail: `The inverse of the changes is applied to ${onto}.`,
        button: 'Revert Anyway',
      });
      if (!yes || this.closed(job)) return undefined;
      confirmed.notOnBranch = true;
    }
    return confirmed;
  }

  /** F16.3: conflicts without committing; "Undo" after a confirmation. */
  private async offerUndo(session: LogSession, error: ApplyConflict, head: string): Promise<void> {
    const choice = await this.host.showError(
      `Historian: ${error.message} Resolve the conflicts in Source Control, or undo:\n` +
        fileList(error.files),
      OPEN_SCM,
      UNDO,
    );
    if (choice === OPEN_SCM) {
      await this.host.openSourceControl();
    } else if (choice === UNDO) {
      await this.ctx.start(session, (job) => this.undo(job, error, head));
    }
  }

  private async undo(job: Job, error: ApplyConflict, head: string): Promise<void> {
    const yes = await this.host.confirm({
      message: `Undo the ${error.operation}?`,
      detail:
        `The changes of the ${error.operation} in these files are discarded, including your ` +
        `conflict resolutions:\n${fileList(error.changed)}`,
      button: UNDO,
    });
    if (!yes || this.closed(job)) return;
    await this.ctx.execute(job, `Undoing the ${error.operation}…`, () =>
      job.apply.undo(error.changed, head),
    );
    void this.host.showInfo(`Historian: The ${error.operation} was undone.`);
  }

  /** SPEC F16.2: "Continue", "Skip", "Abort" (after a confirmation). */
  async step(job: Job, step: Step): Promise<void> {
    const state = await job.apply.operationState();
    if (state === undefined || (state.kind !== 'cherry-pick' && state.kind !== 'revert')) {
      void this.host.showInfo(
        state === undefined
          ? 'Historian: No cherry-pick or revert is in progress.'
          : `Historian: A ${state.kind} is in progress; finish it in Source Control or a terminal.`,
      );
      return;
    }
    const operation = state.kind;
    if (step === 'abort') {
      // Names what is lost: the commits made so far and every staged file (resolutions included).
      const loss = await job.apply.abortLoss();
      const lines = [`This returns to the state before the ${operation} started.`];
      if (loss.commits > 0) {
        lines.push(
          `${count(loss.commits, 'commit')} that the ${operation} has made so far ` +
            `${loss.commits === 1 ? 'is' : 'are'} discarded.`,
        );
      }
      if (loss.files.length > 0) {
        lines.push(
          'The changes in these files are discarded, including your conflict resolutions:\n' +
            fileList(loss.files),
        );
      }
      const yes = await this.host.confirm({
        message: `Abort the ${operation}?`,
        detail: lines.join('\n\n'),
        button: `Abort ${capitalized(operation)}`,
      });
      if (!yes || this.closed(job)) return;
    }
    const titles: Record<Step, string> = {
      continue: `Continuing the ${operation}…`,
      skip: `Skipping the commit…`,
      abort: `Aborting the ${operation}…`,
    };
    const { state: left } = await this.ctx.execute(job, titles[step], () =>
      step === 'continue'
        ? job.apply.continueOperation()
        : step === 'skip'
          ? job.apply.skipOperation()
          : job.apply.abortOperation(),
    );
    const done: Record<Step, string> = {
      continue: `The ${operation} is complete.`,
      skip: `Skipped the commit; the ${operation} is complete.`,
      abort: `The ${operation} was aborted.`,
    };
    void this.host.showInfo(
      `Historian: ${left === undefined ? done[step] : `A ${left.kind} is still in progress.`}`,
    );
  }

  /** SPEC F17. */
  async reset(job: Job, hash: string): Promise<void> {
    const first = await job.reset.planReset(hash);
    const onto = first.branch ?? 'HEAD';
    const mode = await this.host.pick(`Reset ${onto} to ${short(hash)}`, RESET_MODES);
    if (mode === undefined || this.closed(job)) return;
    let plan = first;
    // The state may change between the confirmation and the reset; then it is asked again.
    for (let attempt = 0; ; attempt++) {
      const answer = await this.confirmReset(plan, mode, attempt > 0);
      if (answer === undefined || this.closed(job)) return;
      try {
        const result = await this.ctx.execute(job, `Resetting ${onto}…`, () =>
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
      lines.push(
        `${count(loss.commits, 'commit')} will no longer be reachable from any branch or tag.`,
      );
    }
    if (loss.files.length > 0) {
      const its = loss.files.length === 1 ? 'its' : 'their';
      const what = mode === 'hard' ? `${its} contents` : `${its} staged contents`;
      lines.push(`${count(loss.files.length, 'file')} will lose ${what}:\n${fileList(loss.files)}`);
    }
    if (stash) {
      const kept = resetLoss(plan, mode, true).files;
      lines.push(
        `"${STASH_THEN_RESET}" first stashes the changes to tracked files and the untracked ` +
          'files and keeps the stash.' +
          (mode === 'mixed'
            ? ' Unlike a plain mixed reset, the working tree then does not keep these changes; ' +
              'they are in the stash.'
            : '') +
          (kept.length > 0
            ? ` Ignored files and nested repositories are not stashed; these ` +
              `${count(kept.length, 'file')} are lost anyway:\n${fileList(kept)}`
            : ''),
      );
    }
    const name = plan.branch ?? 'HEAD';
    const choice = await this.host.confirmWith({
      message:
        (again ? 'The repository has changed since the last confirmation. ' : '') +
        `Reset ${name} to ${short(plan.target)} (${mode})? This loses data.`,
      detail: lines.join('\n\n'),
      buttons: stash ? [RESET, STASH_THEN_RESET] : [RESET],
    });
    if (choice === RESET) return { confirmed: loss, stashFirst: false };
    if (choice === STASH_THEN_RESET) {
      return { confirmed: resetLoss(plan, mode, true), stashFirst: true };
    }
    return undefined;
  }

  /** F17.4. */
  private async reportReset(result: ResetResult): Promise<void> {
    const stash =
      result.stash === undefined
        ? ''
        : ` Your changes are kept in the stash (${short(result.stash.sha)}).`;
    const choice = await this.host.showInfo(
      `Historian: Reset ${result.branch ?? 'HEAD'} (${result.mode}) from ` +
        `${short(result.oldHead)} to ${short(result.newHead)}.${stash}`,
      COPY_OLD_HASH,
    );
    if (choice === COPY_OLD_HASH) {
      await this.host.copy(result.oldHead);
    }
  }

  /** SPEC F18.1, then the push offer of F18.2. */
  async newTag(job: Job, hash: string): Promise<void> {
    const name = await this.host.input({
      title: `New tag at ${short(hash)}: name`,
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
      title: `Tag ${name}: message (leave empty for a lightweight tag)`,
      value: '',
      validate: () => Promise.resolve(undefined),
    });
    if (message === undefined || this.closed(job)) return;
    const created = await this.ctx.execute(job, `Creating the tag ${name}…`, () =>
      job.tags.createTag(hash, name, { message }),
    );
    // The tag exists now: a failure to list the remotes only leaves out the push offer.
    const remotes = await job.actions.remotes().catch((): string[] => []);
    const text =
      `Historian: Created the ${created.annotated ? 'annotated ' : ''}tag ${name} at ` +
      `${short(created.hash)}.`;
    if (remotes.length === 0) {
      void this.host.showInfo(text);
      return;
    }
    const remote = defaultRemote(remotes);
    const button = remote === undefined ? 'Push Tag…' : `Push to ${remote}`;
    job.after = async () => {
      if ((await this.host.showInfo(text, button)) !== button) return;
      await this.ctx.start(job.session, (next) => this.push(next, name, created.oid, remote, true));
    };
  }

  /** SPEC F18.2 from the tag badge of `hash`. */
  async pushTag(job: Job, name: string, hash: string): Promise<void> {
    const { local } = await job.tags.planTag(name, { remotes: [] });
    if (local?.commit !== hash) {
      throw new ActionError(`The tag ${name} has changed since the list was loaded. Refresh it.`);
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
      const result = await this.ctx.execute(job, `Pushing ${name} to ${target}…`, () =>
        job.tags.pushTag(name, target, { expectedOid: oid }),
      );
      void this.host.showInfo(
        `Historian: ${result.upToDate ? `${name} is on ${target} already.` : `Pushed ${name} to ${target}.`}`,
      );
    } catch (error) {
      if (!created) throw error;
      // F18.1: a failed push leaves the new tag.
      throw new ActionError(
        `${describeError(error, job.session.repo)} The tag ${name} was created locally and is kept.`,
        error instanceof ActionError ? error.gitMessage : '',
      );
    }
  }

  private async pickRemote(job: Job, name: string): Promise<string | undefined> {
    const remotes = await job.actions.remotes();
    if (remotes.length === 0) {
      throw new ActionError('This repository has no remote.');
    }
    if (remotes.length === 1) return remotes[0];
    const first = defaultRemote(remotes);
    const ordered = [...remotes].sort((a, b) => Number(b === first) - Number(a === first));
    return this.host.pick(
      `Push tag ${name} to`,
      ordered.map((remote) => ({ label: remote, value: remote })),
    );
  }

  /** SPEC F18.3 to F18.5. */
  async deleteTag(job: Job, name: string, hash: string): Promise<void> {
    const plan = await this.host.withProgress(`Historian: Looking up ${name} on the remotes…`, () =>
      job.tags.planTag(name),
    );
    if (this.closed(job)) return;
    if (plan.local !== undefined && plan.local.commit !== hash) {
      throw new ActionError(`The tag ${name} has changed since the list was loaded. Refresh it.`);
    }
    const choices: Choice<TagDeletion>[] = [];
    if (plan.local !== undefined) {
      choices.push({ label: `local ${name}`, value: { local: plan.local.oid }, picked: true });
    }
    for (const { remote, oid, sameAsLocal } of plan.remotes) {
      if (oid === undefined) continue;
      choices.push({
        label: `${name} on ${remote}`,
        description:
          plan.local === undefined || sameAsLocal ? undefined : 'another object than the local tag',
        value: { remotes: [{ remote, oid }] },
        picked: false,
      });
    }
    // F18.4
    const missing = plan.remotes.filter((remote) => remote.error !== undefined);
    const unknown =
      missing.length > 0
        ? ` (could not ask ${joinAnd(missing.map((remote) => remote.remote))})`
        : '';
    if (choices.length === 0) {
      void this.host.showInfo(
        `Historian: The tag ${name} exists neither locally nor on a remote${unknown}.`,
      );
      return;
    }
    const picked = await this.host.pickMany(`Delete tag ${name}${unknown}`, choices);
    if (picked === undefined || picked.length === 0 || this.closed(job)) return;
    const selection: TagDeletion = {};
    const remotes = picked.flatMap((choice) => choice.remotes ?? []);
    const local = picked.find((choice) => choice.local !== undefined)?.local;
    if (local !== undefined) selection.local = local;
    if (remotes.length > 0) selection.remotes = remotes;

    const sides = joinAnd([
      ...(local === undefined ? [] : ['locally']),
      ...remotes.map(({ remote }) => `on ${remote}`),
    ]);
    const detail: string[] = [];
    if (local !== undefined && plan.onlyReachableByTag > 0) {
      const lost = plan.onlyReachableByTag;
      detail.push(
        `${count(lost, 'commit')} ${lost === 1 ? 'is' : 'are'} reachable only from this tag ` +
          'and will no longer be reachable.',
      );
    }
    if (remotes.length > 0) {
      detail.push('A tag deleted on a remote is gone for everybody who uses that remote.');
    }
    if (missing.length > 0) {
      detail.push(
        'Not asked: ' +
          missing.map((remote) => `${remote.remote} (${remote.error ?? ''})`).join(', '),
      );
    }
    const yes = await this.host.confirm({
      message: `Delete the tag ${name} ${sides}?`,
      detail: detail.length > 0 ? detail.join('\n\n') : undefined,
      button: 'Delete Tag',
    });
    if (!yes || this.closed(job)) return;
    await this.ctx.execute(job, `Deleting the tag ${name}…`, () =>
      job.tags.deleteTag(name, selection),
    );
    void this.host.showInfo(`Historian: Deleted the tag ${name} ${sides}.`);
  }
}

/** The notification after a cherry-pick or revert. */
function applied(result: ApplyResult, onto: string, mode: ApplyMode): string {
  const what =
    result.applied.length === 1 ? short(result.applied[0] ?? '') : commits(result.applied);
  const left =
    result.skipped.length > 0
      ? ` ${commits(result.skipped)} ${result.skipped.length === 1 ? 'was' : 'were'} already part of ${onto}.`
      : '';
  if (mode === 'noCommit') {
    return result.unchanged === true
      ? `The ${result.operation} of ${what} changed nothing.`
      : `Applied the ${result.operation} of ${what} to the index and working tree without ` +
          `committing.${left}`;
  }
  const done =
    result.operation === 'cherry-pick' ? `Cherry-picked ${what} onto` : `Reverted ${what} on`;
  return `${done} ${onto}.${left}`;
}
