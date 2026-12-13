import { describe, expect, it } from 'vitest';
import * as read from '../../src/core/gitArgs';
import * as write from '../../src/core/gitWriteArgs';

const SHA = 'a'.repeat(40);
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
