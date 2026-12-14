import { describe, expect, it } from 'vitest';
import { commitActions, localNameOf, refActions } from '../../src/webview/actionMenu';

const context = { canWrite: true, localBranches: ['main'], remotes: ['origin', 'up/stream'] };
const labels = (entries: { label: string; disabled: boolean }[] | undefined) =>
  entries?.map((entry) => (entry.disabled ? `(${entry.label})` : entry.label));

describe('localNameOf', () => {
  it('strips the longest remote name', () => {
    expect(localNameOf('origin/feature/x', context.remotes)).toBe('feature/x');
    expect(localNameOf('up/stream/topic', context.remotes)).toBe('topic');
    expect(localNameOf('gone/topic', context.remotes)).toBe('topic');
  });
});

describe('refActions', () => {
  it('disables switch and delete for the current branch', () => {
    const entries = refActions({ kind: 'branch', name: 'main', isCurrent: true }, context);
    expect(labels(entries)).toEqual(['(Switch to main)', 'New worktree here…', '(Delete branch…)']);
  });

  it('says whether a remote branch is tracked or an existing local branch is used', () => {
    expect(refActions({ kind: 'remote', name: 'origin/topic' }, context)?.[0]?.label).toBe(
      'Switch to topic (tracking origin/topic)',
    );
    expect(refActions({ kind: 'remote', name: 'origin/main' }, context)?.[0]?.label).toBe(
      'Switch to main (existing local branch)',
    );
  });

  it('has no actions for <remote>/HEAD', () => {
    expect(refActions({ kind: 'remote', name: 'origin/HEAD' }, context)).toEqual([]);
  });

  it('offers detached checkout and new branch for a tag', () => {
    expect(refActions({ kind: 'tag', name: 'v1' }, context)?.map((entry) => entry.action)).toEqual([
      'checkoutDetached',
      'newBranch',
    ]);
  });

  it('leaves HEAD and stash badges to the menu of the commit', () => {
    expect(refActions({ kind: 'head', name: 'HEAD' }, context)).toBeUndefined();
    expect(refActions({ kind: 'stash', name: 'stash' }, context)).toBeUndefined();
  });

  it('disables everything where writing is not allowed', () => {
    const readOnly = { ...context, canWrite: false };
    const entries = [
      ...commitActions(readOnly),
      ...(refActions({ kind: 'branch', name: 'topic' }, readOnly) ?? []),
    ];
    expect(entries.every((entry) => entry.disabled)).toBe(true);
  });
});
