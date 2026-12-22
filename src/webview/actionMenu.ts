// Menu entries of the writing actions (SPEC F6 to F8) for a commit or one of its ref badges.
// Pure: no DOM, so they are testable with Vitest.
import { t } from '../shared/l10n';
import type { CommitAction, RefAction, TagAction, ToHost } from '../shared/protocol';
import { defaultRemote } from '../shared/remotes';
import type { Ref } from '../shared/types';

export { defaultRemote } from '../shared/remotes';

/** `tag:` entries are the actions of a tag badge (`tagAction`), the rest are `refAction`s. */
export type MenuAction = RefAction | `commit:${CommitAction}` | `tag:${TagAction}`;

export interface ActionMenuEntry {
  label: string;
  action: MenuAction;
  disabled: boolean;
}

export interface ActionMenuContext {
  /** Writing actions are allowed (SPEC G2). */
  canWrite: boolean;
  localBranches: readonly string[];
  remotes: readonly string[];
  /** The branch HEAD points to; missing if HEAD is detached. */
  currentBranch?: string;
}

/** `origin/topic` → `topic`; a remote name may contain `/`, so the longest match counts. */
export function localNameOf(remoteBranch: string, remotes: readonly string[]): string {
  const remote = remotes
    .filter((name) => remoteBranch.startsWith(`${name}/`))
    .sort((a, b) => b.length - a.length)[0];
  return remoteBranch.slice((remote ?? remoteBranch.split('/')[0] ?? '').length + 1);
}

/** Actions about the commit itself. */
export function commitActions(context: ActionMenuContext): ActionMenuEntry[] {
  const disabled = !context.canWrite;
  return [
    { label: t('menu.checkoutDetached'), action: 'checkoutDetached', disabled },
    { label: t('menu.newBranch'), action: 'newBranch', disabled },
    { label: t('menu.newWorktree'), action: 'newWorktree', disabled },
  ];
}

/**
 * The entries of iteration 4 for the selected commits (`count`, one or two): cherry-pick, revert,
 * reset and new tag (SPEC F14.1, F15.1, F17.1, F18.1). Reset and a new tag are about one commit.
 * They stay enabled during an operation: the refusal of F16.4 explains itself better.
 */
export function operationEntries(context: ActionMenuContext, count = 1): ActionMenuEntry[] {
  const disabled = !context.canWrite;
  const branch = context.currentBranch ?? 'HEAD';
  const many = count > 1;
  return [
    {
      label: t('menu.cherryPick', { count, branch }),
      action: 'commit:cherryPick',
      disabled,
    },
    {
      label: t('menu.revert', { count }),
      action: 'commit:revert',
      disabled,
    },
    {
      label: t('menu.reset', { branch }),
      action: 'commit:reset',
      disabled: disabled || many,
    },
    { label: t('menu.newTag'), action: 'commit:newTag', disabled: disabled || many },
  ];
}

/** The message that a menu entry sends; `hashes` are the selected commits, `hash` the clicked one. */
export function entryMessage(
  entry: ActionMenuEntry,
  hash: string,
  hashes: [string] | [string, string],
  ref?: Ref,
): ToHost | undefined {
  if (entry.action.startsWith('commit:')) {
    return {
      type: 'commitAction',
      action: entry.action.slice('commit:'.length) as CommitAction,
      hashes,
    };
  }
  if (entry.action.startsWith('tag:')) {
    return ref === undefined
      ? undefined
      : { type: 'tagAction', action: entry.action.slice('tag:'.length) as TagAction, hash, ref };
  }
  return { type: 'refAction', action: entry.action as RefAction, hash, ref };
}

/**
 * Actions of a ref badge. `undefined` for a badge without actions of its own (HEAD, stash): the
 * menu of the commit is shown then. `<remote>/HEAD` has none at all.
 */
export function refActions(ref: Ref, context: ActionMenuContext): ActionMenuEntry[] | undefined {
  const disabled = !context.canWrite;
  const current = ref.isCurrent === true;
  if (ref.kind === 'tag') {
    const remote = defaultRemote(context.remotes);
    return [
      ...commitActions(context).filter((entry) => entry.action !== 'newWorktree'),
      {
        label: remote === undefined ? t('menu.pushTag') : t('menu.pushTag.remote', { remote }),
        action: 'tag:push',
        disabled: disabled || context.remotes.length === 0,
      },
      { label: t('menu.deleteTag'), action: 'tag:delete', disabled },
    ];
  }
  if (ref.kind !== 'branch' && ref.kind !== 'remote') {
    return undefined;
  }
  let label = t('menu.switchTo', { branch: ref.name });
  if (ref.kind === 'remote') {
    if (ref.name.endsWith('/HEAD')) {
      return [];
    }
    const local = localNameOf(ref.name, context.remotes);
    label = context.localBranches.includes(local)
      ? t('menu.switchTo.existing', { branch: local })
      : t('menu.switchTo.tracking', { branch: local, remoteBranch: ref.name });
  }
  return [
    { label, action: 'switch', disabled: disabled || current },
    { label: t('menu.newWorktree'), action: 'newWorktree', disabled },
    { label: t('menu.deleteBranch'), action: 'delete', disabled: disabled || current },
  ];
}
