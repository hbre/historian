import { describe, expect, it } from 'vitest';
import * as read from '../../src/core/gitArgs';
import * as write from '../../src/core/gitWriteArgs';

const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const P = write.WRITE_PREFIX;

describe('gitWriteArgs', () => {
  it('keeps the network open for writes only', () => {
    expect(P).not.toContain('protocol.allow=never');
    expect(read.GLOBAL_PREFIX).toContain('protocol.allow=never');
  });

  it.each([
    [write.switchBranch('a'), ['switch', '--no-guess', '--no-overwrite-ignore', 'a']],
    [
      write.switchTrack('a', 'refs/remotes/origin/a'),
      [
        'switch',
        '--no-guess',
        '--no-overwrite-ignore',
        '--track',
        '-c',
        'a',
        'refs/remotes/origin/a',
      ],
    ],
    [write.switchDetach(SHA), ['switch', '--no-guess', '--no-overwrite-ignore', '--detach', SHA]],
    [
      write.switchCreate('a', SHA),
      ['switch', '--no-guess', '--no-overwrite-ignore', '-c', 'a', SHA],
    ],
    [write.createBranch('a', SHA), ['branch', '--no-track', 'a', SHA]],
    [write.stashPush('m'), ['stash', 'push', '--include-untracked', '-m', 'm']],
    [write.stashApply(SHA, true), ['stash', 'apply', '--index', SHA]],
    [write.stashApply(SHA, false), ['stash', 'apply', SHA]],
    [write.worktreeAdd('/w', 'a'), ['worktree', 'add', '--', '/w', 'a']],
    [
      write.worktreeAdd('/w', { name: 'a', start: SHA, track: false }),
      ['worktree', 'add', '-b', 'a', '--no-track', '--', '/w', SHA],
    ],
    [write.deleteBranch('a', false), ['branch', '-d', '--', 'a']],
    [write.deleteBranch('a', true), ['branch', '-D', '--', 'a']],
    [
      write.pushDelete('origin', 'a/b', SHA),
      [
        'push',
        '--no-follow-tags',
        `--force-with-lease=refs/heads/a/b:${SHA}`,
        'origin',
        ':refs/heads/a/b',
      ],
    ],
    [write.fetchAll(true), ['fetch', '--all', '--prune', '--no-prune-tags']],
    [write.fetchAll(false), ['fetch', '--all', '--no-prune', '--no-prune-tags']],
  ])('%j', (args, expected) => {
    expect(args).toEqual([...P, ...expected]);
  });

  it('never forces a switch or a worktree removal', () => {
    const args = write.worktreeRemove('/w');
    expect(args.slice(P.length)).toEqual([
      '-c',
      'status.showUntrackedFiles=normal',
      'worktree',
      'remove',
      '--',
      '/w',
    ]);
  });

  it.each(['', '-x', '--force', 'a\0b'])('rejects the name %j', (name) => {
    expect(() => write.switchBranch(name)).toThrow();
    expect(() => write.switchCreate(name, SHA)).toThrow();
    expect(() => write.createBranch(name, SHA)).toThrow();
    expect(() => write.deleteBranch(name, false)).toThrow();
    expect(() => write.pushDelete(name, 'a', SHA)).toThrow();
    expect(() => write.pushDelete('origin', name, SHA)).toThrow();
    expect(() => write.worktreeAdd('/w', name)).toThrow();
    expect(() => read.checkBranchName(name)).toThrow();
  });
});

describe('calls of iteration 4', () => {
  it.each([
    [write.cherryPick([SHA]), ['cherry-pick', SHA]],
    [write.cherryPick([SHA, SHA2], { recordOrigin: true }), ['cherry-pick', '-x', SHA, SHA2]],
    [write.cherryPick([SHA], { noCommit: true }), ['cherry-pick', '--no-commit', SHA]],
    [write.cherryPick([SHA], { mergeCommit: true }), ['cherry-pick', '-m', '1', SHA]],
    [write.revert([SHA]), ['revert', '--no-edit', SHA]],
    [
      write.revert([SHA2, SHA], { noCommit: true, mergeCommit: true }),
      ['revert', '--no-edit', '--no-commit', '-m', '1', SHA2, SHA],
    ],
    [write.revertQuit(), ['revert', '--quit']],
    [write.operationStep('cherry-pick', 'continue'), ['cherry-pick', '--continue']],
    [write.operationStep('revert', 'skip'), ['revert', '--skip']],
    [write.operationStep('revert', 'abort'), ['revert', '--abort']],
    [write.operationStep('cherry-pick', 'quit'), ['cherry-pick', '--quit']],
    [write.resetMerge(), ['reset', '--merge']],
    [write.reset('soft', SHA), ['reset', '--soft', SHA, '--']],
    [write.reset('mixed', SHA), ['reset', '--mixed', SHA, '--']],
    [write.reset('hard', SHA), ['reset', '--hard', SHA, '--']],
    [write.createTag('v1', SHA), ['tag', '--no-sign', 'v1', SHA]],
    [write.createTag('v1', SHA, '-m x'), ['tag', '-a', '-m', '-m x', 'v1', SHA]],
    [write.lsRemoteTag('origin', 'v1'), ['ls-remote', '--tags', 'origin', 'refs/tags/v1']],
    [
      write.pushTag('origin', 'v1'),
      ['push', '--no-follow-tags', 'origin', 'refs/tags/v1:refs/tags/v1'],
    ],
    [write.deleteTag('v1', SHA), ['update-ref', '--no-deref', '-d', 'refs/tags/v1', SHA]],
    [
      write.pushDeleteTag('origin', 'a/b', SHA),
      [
        'push',
        '--no-follow-tags',
        `--force-with-lease=refs/tags/a/b:${SHA}`,
        'origin',
        ':refs/tags/a/b',
      ],
    ],
  ])('%j', (args, expected) => {
    expect(args).toEqual([...P, ...expected]);
  });

  it('never forces a push or moves a tag', () => {
    const all = [
      write.pushTag('origin', 'v1'),
      write.pushDeleteTag('origin', 'v1', SHA),
      write.createTag('v1', SHA, 'm'),
      write.createTag('v1', SHA),
    ].flat();
    expect(all).not.toContain('--force');
    expect(all).not.toContain('-f');
    expect(all.filter((a) => /^\+|^--mirror$|^--tags$/.test(a))).toEqual([]);
  });

  it('uses an editor that keeps the message for continue', () => {
    expect(write.CONTINUE_ENV).toEqual({ GIT_EDITOR: 'true' });
  });

  it('refuses nonsense', () => {
    expect(() => write.cherryPick([])).toThrow(/At least one/);
    expect(() => write.revert([])).toThrow(/At least one/);
    expect(() => write.cherryPick([SHA], { noCommit: true, recordOrigin: true })).toThrow();
    expect(() => write.reset('keep' as write.ResetMode, SHA)).toThrow(/mode/);
    expect(() => write.createTag('v1', SHA, '  ')).toThrow(/empty/);
    expect(() => write.createTag('v1', SHA, 'a\0b')).toThrow(/NUL/);
  });

  it.each(['', '-x', '--force', 'a\0b'])('rejects the name %j', (name) => {
    expect(() => write.cherryPick([name])).toThrow();
    expect(() => write.cherryPick([SHA, name])).toThrow();
    expect(() => write.revert([name])).toThrow();
    expect(() => write.reset('hard', name)).toThrow();
    expect(() => write.createTag(name, SHA)).toThrow();
    expect(() => write.createTag('v1', name)).toThrow();
    expect(() => write.lsRemoteTag(name, 'v1')).toThrow();
    expect(() => write.lsRemoteTag('origin', name)).toThrow();
    expect(() => write.pushTag(name, 'v1')).toThrow();
    expect(() => write.pushTag('origin', name)).toThrow();
    expect(() => write.deleteTag(name, SHA)).toThrow();
    expect(() => write.deleteTag('v1', name)).toThrow();
    expect(() => write.pushDeleteTag(name, 'v1', SHA)).toThrow();
    expect(() => write.pushDeleteTag('origin', name, SHA)).toThrow();
    expect(() => write.pushDeleteTag('origin', 'v1', name)).toThrow();
  });
});
