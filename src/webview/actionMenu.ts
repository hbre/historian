// Menu entries of the writing actions (SPEC F6 to F8) for a commit or one of its ref badges.
// Pure: no DOM, so they are testable with Vitest.
import type { RefAction } from '../shared/protocol';
import type { Ref } from '../shared/types';

export interface ActionMenuEntry {
  label: string;
  action: RefAction;
  disabled: boolean;
}

export interface ActionMenuContext {
  /** Writing actions are allowed (SPEC G2). */
  canWrite: boolean;
  localBranches: readonly string[];
  remotes: readonly string[];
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
    { label: 'Check out (detached)', action: 'checkoutDetached', disabled },
    { label: 'New branch here…', action: 'newBranch', disabled },
    { label: 'New worktree here…', action: 'newWorktree', disabled },
  ];
}

/**
 * Actions of a ref badge. `undefined` for a badge without actions of its own (HEAD, stash): the
 * menu of the commit is shown then. `<remote>/HEAD` has none at all.
 */
export function refActions(ref: Ref, context: ActionMenuContext): ActionMenuEntry[] | undefined {
  const disabled = !context.canWrite;
  const current = ref.isCurrent === true;
  if (ref.kind === 'tag') {
    return commitActions(context).filter((entry) => entry.action !== 'newWorktree');
  }
  if (ref.kind !== 'branch' && ref.kind !== 'remote') {
    return undefined;
  }
  let label = `Switch to ${ref.name}`;
  if (ref.kind === 'remote') {
    if (ref.name.endsWith('/HEAD')) {
      return [];
    }
    const local = localNameOf(ref.name, context.remotes);
    label = context.localBranches.includes(local)
      ? `Switch to ${local} (existing local branch)`
      : `Switch to ${local} (tracking ${ref.name})`;
  }
  return [
    { label, action: 'switch', disabled: disabled || current },
    { label: 'New worktree here…', action: 'newWorktree', disabled },
    { label: 'Delete branch…', action: 'delete', disabled: disabled || current },
  ];
}
