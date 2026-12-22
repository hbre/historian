import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../../src/shared/l10n';
import {
  commitActions,
  defaultRemote,
  entryMessage,
  localNameOf,
  operationEntries,
  refActions,
} from '../../src/webview/actionMenu';

const context = { canWrite: true, localBranches: ['main'], remotes: ['origin', 'up/stream'] };
const labels = (entries: { label: string; disabled: boolean }[] | undefined) =>
  entries?.map((entry) => (entry.disabled ? `(${entry.label})` : entry.label));

afterEach(() => setLanguage('en'));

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

  it('offers detached checkout, new branch, push and delete for a tag', () => {
    expect(refActions({ kind: 'tag', name: 'v1' }, context)?.map((entry) => entry.action)).toEqual([
      'checkoutDetached',
      'newBranch',
      'tag:push',
      'tag:delete',
    ]);
  });

  it('names the remote of "Push tag" and disables it without remotes', () => {
    const tag = { kind: 'tag', name: 'v1' } as const;
    const label = (remotes: string[]) =>
      labels(refActions(tag, { ...context, remotes })?.filter((e) => e.action === 'tag:push'));
    expect(label(['upstream', 'origin'])).toEqual(['Push tag to origin…']);
    expect(label(['upstream'])).toEqual(['Push tag to upstream…']);
    expect(label(['a', 'b'])).toEqual(['Push tag to…']);
    expect(label([])).toEqual(['(Push tag to…)']);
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

describe('defaultRemote', () => {
  it('prefers origin, else the only remote', () => {
    expect(defaultRemote(['b', 'origin'])).toBe('origin');
    expect(defaultRemote(['b'])).toBe('b');
    expect(defaultRemote(['a', 'b'])).toBeUndefined();
    expect(defaultRemote([])).toBeUndefined();
  });
});

describe('operationEntries (SPEC F14.1, F15.1, F17.1, F18.1)', () => {
  it('names the current branch', () => {
    expect(labels(operationEntries({ ...context, currentBranch: 'main' }))).toEqual([
      'Cherry-pick onto main…',
      'Revert…',
      'Reset main to this…',
      'New tag here…',
    ]);
  });

  it('has German labels, also for two commits, and the same actions', () => {
    const inBranch = { ...context, currentBranch: 'main' };
    const english = operationEntries(inBranch, 2);
    setLanguage('de');
    expect(labels(operationEntries(inBranch))).toEqual([
      'Cherry-Pick auf main…',
      'Revert…',
      'Reset von main auf diesen Commit…',
      'Neues Tag hier…',
    ]);
    const german = operationEntries(inBranch, 2);
    expect(labels(german)?.slice(0, 2)).toEqual([
      'Cherry-Pick von 2 Commits auf main…',
      'Revert von 2 Commits…',
    ]);
    expect(german.map((entry) => entry.action)).toEqual(english.map((entry) => entry.action));
  });

  it('says HEAD when HEAD is detached', () => {
    expect(labels(operationEntries(context))).toEqual([
      'Cherry-pick onto HEAD…',
      'Revert…',
      'Reset HEAD to this…',
      'New tag here…',
    ]);
  });

  it('applies two commits for cherry-pick and revert, but not reset and a new tag', () => {
    expect(labels(operationEntries({ ...context, currentBranch: 'main' }, 2))).toEqual([
      'Cherry-pick 2 commits onto main…',
      'Revert 2 commits…',
      '(Reset main to this…)',
      '(New tag here…)',
    ]);
  });

  it('disables everything where writing is not allowed', () => {
    const entries = operationEntries({ ...context, canWrite: false });
    expect(entries.every((entry) => entry.disabled)).toBe(true);
  });
});

describe('entryMessage', () => {
  const [one, two] = ['a'.repeat(40), 'b'.repeat(40)];
  const entry = (action: Parameters<typeof entryMessage>[0]['action']) => ({
    label: 'x',
    action,
    disabled: false,
  });

  it('sends commit actions for the selected commits', () => {
    expect(entryMessage(entry('commit:revert'), one!, [one!, two!])).toEqual({
      type: 'commitAction',
      action: 'revert',
      hashes: [one, two],
    });
  });

  it('sends tag actions with the badge, and nothing without one', () => {
    const ref = { kind: 'tag', name: 'v1' } as const;
    expect(entryMessage(entry('tag:delete'), one!, [one!], ref)).toEqual({
      type: 'tagAction',
      action: 'delete',
      hash: one,
      ref,
    });
    expect(entryMessage(entry('tag:delete'), one!, [one!])).toBeUndefined();
  });

  it('keeps refAction for the old entries', () => {
    expect(entryMessage(entry('newBranch'), one!, [one!])).toEqual({
      type: 'refAction',
      action: 'newBranch',
      hash: one,
      ref: undefined,
    });
  });
});
