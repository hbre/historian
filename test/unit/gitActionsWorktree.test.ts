// New worktrees (SPEC F7) against real Git.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActionError, CheckedOutElsewhere, GitActions } from '../../src/core/gitActions';
import { directoryName, proposedWorktreePath } from '../../src/core/worktreePath';
import { git, makeRepos, read, runner, write, type Repos } from './actionRepo';

let repos: Repos;
let actions: GitActions;
let sha: string;

beforeEach(() => {
  repos = makeRepos();
  actions = new GitActions(repos.repo, runner);
  sha = git(repos.repo, 'rev-parse', 'HEAD');
});

afterEach(() => {
  repos.cleanup();
});

function status(): string {
  return git(repos.repo, 'status', '--porcelain');
}

function excluded(): string[] {
  return (read(repos.repo, '.git/info/exclude') ?? '')
    .split('\n')
    .filter((line) => line === '.worktrees/');
}

describe('worktreePath', () => {
  it('turns a branch name into a directory name', () => {
    expect(directoryName('feature/a/b')).toBe('feature-a-b');
    expect(directoryName('a<b>"c|d')).toBe('a-b--c-d');
  });

  it('proposes both locations', () => {
    // With the separators of the platform.
    expect(proposedWorktreePath('inside', '/x/repo', 'f/a')).toBe(join('/x/repo/.worktrees/f-a'));
    expect(proposedWorktreePath('sibling', '/x/repo', 'f/a')).toBe(join('/x/repo--f-a'));
    expect(proposedWorktreePath('sibling', '/x/repo.git', 'a')).toBe(join('/x/repo--a'));
  });
});

describe('addWorktree', () => {
  it('creates a worktree inside and keeps the status clean', async () => {
    for (const branch of ['feature/one', 'feature/two']) {
      const path = await actions.proposeWorktreePath('inside', branch);
      await actions.addWorktree(path, { kind: 'newBranch', branch, sha });
      expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    }
    expect(excluded()).toHaveLength(1);
    expect(status()).toBe('');
  });

  it('creates a sibling worktree without touching info/exclude', async () => {
    const path = await actions.proposeWorktreePath('sibling', 'f/x');
    expect(path).toBe(join(repos.dir, 'repo--f-x'));
    await actions.addWorktree(path, { kind: 'newBranch', branch: 'f/x', sha });
    expect(read(path, 'file.txt')).toBe('one\n');
    expect(excluded()).toHaveLength(0);
  });

  it('places it below the main worktree also from a linked one', async () => {
    const linked = join(repos.dir, 'linked');
    git(repos.repo, 'worktree', 'add', '-q', linked, '-b', 'linked');
    const fromLinked = new GitActions(linked, runner);
    const path = await fromLinked.proposeWorktreePath('inside', 'next');
    expect(path).toBe(join(repos.repo, '.worktrees', 'next'));
    await fromLinked.addWorktree(path, { kind: 'newBranch', branch: 'next', sha });
    expect(excluded()).toHaveLength(1);
    expect(status()).toBe('');
  });

  it('does not add an entry if the folder is already ignored', async () => {
    write(repos.repo, '.git/info/exclude', '.work*');
    await actions.addWorktree(join(repos.repo, '.worktrees', 'a'), {
      kind: 'newBranch',
      branch: 'a',
      sha,
    });
    expect(read(repos.repo, '.git/info/exclude')).toBe('.work*');
  });

  it('keeps the last line of info/exclude intact', async () => {
    write(repos.repo, '.git/info/exclude', '*.log');
    await actions.addWorktree(join(repos.repo, '.worktrees', 'a'), {
      kind: 'newBranch',
      branch: 'a',
      sha,
    });
    expect(read(repos.repo, '.git/info/exclude')).toBe('*.log\n.worktrees/\n');
  });

  it('accepts an empty folder and rejects an occupied one', async () => {
    const empty = join(repos.dir, 'empty');
    mkdirSync(empty);
    await actions.addWorktree(empty, { kind: 'newBranch', branch: 'a', sha });
    const occupied = join(repos.dir, 'occupied');
    write(occupied, 'keep.txt', 'x');
    for (const path of [occupied, join(occupied, 'keep.txt'), 'relative']) {
      await expect(
        actions.addWorktree(path, { kind: 'newBranch', branch: 'b', sha }),
      ).rejects.toBeInstanceOf(ActionError);
    }
    expect(git(repos.repo, 'branch', '--list', 'b')).toBe('');
  });

  it('tracks a remote branch, or uses the local one', async () => {
    git(repos.repo, 'push', '-q', 'origin', 'main:topic');
    const first = join(repos.dir, 'first');
    expect(
      await actions.addWorktree(first, { kind: 'remote', remoteBranch: 'origin/topic' }),
    ).toEqual({ branch: 'topic' });
    expect(git(first, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/topic');
    git(repos.repo, 'worktree', 'remove', first);
    const second = join(repos.dir, 'second');
    await actions.addWorktree(second, { kind: 'remote', remoteBranch: 'origin/topic' });
    expect(git(second, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('topic');
  });

  it('offers only branches that are free', async () => {
    git(repos.repo, 'branch', 'free');
    git(repos.repo, 'push', '-q', 'origin', 'main:topic');
    expect(await actions.worktreeBranches(sha)).toEqual([
      { kind: 'branch', branch: 'free' },
      { kind: 'remote', remoteBranch: 'origin/topic', localName: 'topic' },
    ]);
    await expect(
      actions.addWorktree(join(repos.dir, 'w'), { kind: 'branch', branch: 'main' }),
    ).rejects.toBeInstanceOf(CheckedOutElsewhere);
  });
});
