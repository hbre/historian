import { describe, expect, it } from 'vitest';
import {
  parseBranchRefs,
  parseStashList,
  parseStatusEntries,
  parseWorktrees,
  sourceOfTrackingRef,
} from '../../src/core/repoParsers';

const SHA = 'a'.repeat(40);

describe('parseBranchRefs', () => {
  it('reads kind, upstream and symref', () => {
    const output = [
      ['refs/heads/f/x', SHA, 'refs/remotes/my/fork/x', 'my/fork', 'refs/heads/x', ''],
      ['refs/remotes/origin/HEAD', SHA, '', '', '', 'refs/remotes/origin/main'],
      ['refs/tags/v1', SHA, '', '', '', ''],
    ]
      .map((fields) => fields.join('\0'))
      .join('\n');
    expect(parseBranchRefs(`${output}\n`)).toEqual([
      {
        kind: 'local',
        refName: 'refs/heads/f/x',
        name: 'f/x',
        sha: SHA,
        upstream: 'refs/remotes/my/fork/x',
        upstreamRemote: 'my/fork',
        upstreamBranch: 'refs/heads/x',
      },
      {
        kind: 'remote',
        refName: 'refs/remotes/origin/HEAD',
        name: 'origin/HEAD',
        sha: SHA,
        symref: 'refs/remotes/origin/main',
      },
      { kind: 'tag', refName: 'refs/tags/v1', name: 'v1', sha: SHA },
    ]);
  });
});

describe('sourceOfTrackingRef', () => {
  it('maps a tracking ref back through the fetch refspecs', () => {
    const standard = ['+refs/heads/*:refs/remotes/origin/*'];
    expect(sourceOfTrackingRef('refs/remotes/origin/a/b', standard)).toBe('refs/heads/a/b');
    expect(sourceOfTrackingRef('refs/remotes/other/a', standard)).toBeUndefined();
    const renamed = ['^refs/heads/skip', '+refs/heads/*:refs/remotes/origin/pr/*'];
    expect(sourceOfTrackingRef('refs/remotes/origin/pr/1', renamed)).toBe('refs/heads/1');
    expect(sourceOfTrackingRef('refs/remotes/origin/main', renamed)).toBeUndefined();
    const single = ['refs/heads/main:refs/remotes/origin/trunk'];
    expect(sourceOfTrackingRef('refs/remotes/origin/trunk', single)).toBe('refs/heads/main');
  });
});

describe('parseWorktrees', () => {
  const fields = [
    'worktree /a',
    `HEAD ${SHA}`,
    'branch refs/heads/main',
    '',
    'worktree /b c',
    `HEAD ${SHA}`,
    'detached',
    'locked',
    'prunable gitdir file points to non-existent location',
    '',
  ];

  it.each(['\0', '\n'] as const)('reads records separated by %j', (separator) => {
    expect(parseWorktrees(fields.join(separator), separator)).toEqual([
      { path: '/a', head: SHA, branch: 'main', bare: false, detached: false },
      {
        path: '/b c',
        head: SHA,
        bare: false,
        detached: true,
        locked: '',
        prunable: 'gitdir file points to non-existent location',
      },
    ]);
  });
});

describe('status and stash lists', () => {
  it('separates ignored from changed entries', () => {
    expect(parseStatusEntries(' M a\0?? b c\0!! node_modules/\0')).toEqual({
      changed: ['a', 'b c'],
      ignored: ['node_modules/'],
    });
  });

  it('reads the stash list', () => {
    expect(parseStashList(`${SHA}\0stash@{0}\0On main: x\n`)).toEqual([
      { sha: SHA, entry: 'stash@{0}', subject: 'On main: x' },
    ]);
  });
});
