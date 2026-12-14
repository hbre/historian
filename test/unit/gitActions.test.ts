// GitActions against real Git with a bare repository as remote.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ActionError,
  CheckedOutElsewhere,
  GitActions,
  IgnoredInTheWay,
  WouldOverwrite,
  type SwitchTarget,
} from '../../src/core/gitActions';
import { commit, git, makeRepos, read, runner, write, type Repos } from './actionRepo';

let repos: Repos;
let actions: GitActions;

beforeEach(() => {
  repos = makeRepos();
  actions = new GitActions(repos.repo, runner);
});

afterEach(() => {
  repos.cleanup();
});

describe('reads', () => {
  it('lists refs, remotes and worktrees', async () => {
    const refs = await actions.refs();
    expect(refs.find((ref) => ref.name === 'main')).toMatchObject({
      kind: 'local',
      upstream: 'refs/remotes/origin/main',
      upstreamRemote: 'origin',
      upstreamBranch: 'refs/heads/main',
    });
    expect(refs.find((ref) => ref.name === 'origin/HEAD')?.symref).toBe('refs/remotes/origin/main');
    expect(await actions.remotes()).toEqual(['origin']);
    git(repos.repo, 'worktree', 'add', '-q', join(repos.dir, 'linked tree'), '-b', 'linked');
    expect((await actions.worktrees()).map((tree) => [tree.path, tree.branch])).toEqual([
      [repos.repo, 'main'],
      [join(repos.dir, 'linked tree'), 'linked'],
    ]);
  });
});

describe('assertNewBranchName', () => {
  it('accepts a free, valid name', async () => {
    await expect(actions.assertNewBranchName('feature/new')).resolves.toBeUndefined();
  });

  it.each(['', '-f', 'a..b', 'a b', '@{-1}', 'HEAD', 'main', 'x.lock'])(
    'rejects %j',
    async (name) => {
      await expect(actions.assertNewBranchName(name)).rejects.toBeInstanceOf(ActionError);
    },
  );
});

const lines = (first: string, last: string): string => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;

function head(repo = repos.repo): string {
  return git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
}

function stashes(): string {
  return git(repos.repo, 'stash', 'list', '--format=%s');
}

const OTHER: SwitchTarget = { kind: 'branch', branch: 'other' };

/** Branch `other` that changes the first line of `long.txt`; back on `main`. */
function makeOther(): void {
  commit(repos.repo, 'long.txt', lines('1', '9'));
  git(repos.repo, 'switch', '-q', '-c', 'other');
  commit(repos.repo, 'long.txt', lines('other', '9'), 'other');
  git(repos.repo, 'switch', '-q', 'main');
}

describe('switchTo', () => {
  it('switches to a local branch', async () => {
    makeOther();
    expect(await actions.switchTo(OTHER)).toEqual({});
    expect(head()).toBe('other');
  });

  it('creates a tracking branch for a remote-only branch', async () => {
    git(repos.repo, 'push', '-q', 'origin', 'main:topic/x');
    await actions.switchTo({ kind: 'remote', remoteBranch: 'origin/topic/x' });
    expect(head()).toBe('topic/x');
    expect(git(repos.repo, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/topic/x');
  });

  it('knows remotes with a slash in their name', async () => {
    git(repos.repo, 'remote', 'add', 'my/fork', repos.remote);
    git(repos.repo, 'push', '-q', 'my/fork', 'main:topic');
    await actions.switchTo({ kind: 'remote', remoteBranch: 'my/fork/topic' });
    expect(head()).toBe('topic');
    expect(git(repos.repo, 'config', 'branch.topic.remote')).toBe('my/fork');
  });

  it('uses an existing local branch as it is', async () => {
    git(repos.repo, 'branch', 'topic');
    commit(repos.repo, 'more.txt', 'x\n');
    git(repos.repo, 'push', '-q', 'origin', 'main:topic');
    expect((await actions.trackingTarget('origin/topic')).local?.name).toBe('topic');
    const before = git(repos.repo, 'rev-parse', 'topic');
    await actions.switchTo({ kind: 'remote', remoteBranch: 'origin/topic' });
    expect(head()).toBe('topic');
    expect(git(repos.repo, 'rev-parse', 'HEAD')).toBe(before);
  });

  it('rejects origin/HEAD, unknown branches and abbreviated hashes', async () => {
    for (const target of [
      { kind: 'remote', remoteBranch: 'origin/HEAD' },
      { kind: 'branch', branch: 'nope' },
      { kind: 'detached', sha: 'main' },
    ] as const) {
      await expect(actions.switchTo(target)).rejects.toBeInstanceOf(ActionError);
    }
  });

  it('checks out detached and creates a branch', async () => {
    const sha = git(repos.repo, 'rev-parse', 'HEAD');
    await actions.switchTo({ kind: 'detached', sha });
    expect(head()).toBe('HEAD');
    await actions.switchTo({ kind: 'newBranch', branch: 'fresh', sha });
    expect(head()).toBe('fresh');
    await actions.createBranch('second', sha);
    expect(head()).toBe('fresh');
    expect(git(repos.repo, 'rev-parse', 'second')).toBe(sha);
    await expect(actions.createBranch('second', sha)).rejects.toBeInstanceOf(ActionError);
  });

  it('reports a branch checked out in another worktree', async () => {
    const tree = join(repos.dir, 'tree');
    git(repos.repo, 'worktree', 'add', '-q', tree, '-b', 'busy');
    const error = await actions
      .switchTo({ kind: 'branch', branch: 'busy' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CheckedOutElsewhere);
    expect((error as CheckedOutElsewhere).worktree).toBe(tree);
  });

  it('refuses to overwrite local changes and names the files', async () => {
    makeOther();
    write(repos.repo, 'long.txt', lines('1', 'local'));
    const error = await actions.switchTo(OTHER).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WouldOverwrite);
    expect((error as WouldOverwrite).files).toEqual(['long.txt']);
    expect(head()).toBe('main');
  });

  it('does not overwrite an ignored file, and restores the stash if switching fails', async () => {
    makeOther();
    git(repos.repo, 'switch', '-q', 'other');
    commit(repos.repo, '.env', 'tracked\n');
    git(repos.repo, 'switch', '-q', 'main');
    write(repos.repo, '.git/info/exclude', '.env\n');
    write(repos.repo, '.env', 'secret\n');
    write(repos.repo, 'file.txt', 'local\n');
    write(repos.repo, 'new.txt', 'untracked\n');
    for (const stash of [false, true]) {
      await expect(actions.switchTo(OTHER, { stash })).rejects.toBeInstanceOf(IgnoredInTheWay);
      expect(head()).toBe('main');
      expect(read(repos.repo, '.env')).toBe('secret\n');
      expect(read(repos.repo, 'file.txt')).toBe('local\n');
      expect(read(repos.repo, 'new.txt')).toBe('untracked\n');
      expect(stashes()).toBe('');
    }
  });
});

describe('stash, switch and restore', () => {
  it('restores staged, unstaged and untracked changes', async () => {
    makeOther();
    write(repos.repo, 'long.txt', lines('1', 'local'));
    write(repos.repo, 'file.txt', 'staged\n');
    git(repos.repo, 'add', 'file.txt');
    write(repos.repo, 'new.txt', 'untracked\n');
    expect(await actions.switchTo(OTHER, { stash: true })).toEqual({});
    expect(head()).toBe('other');
    expect(read(repos.repo, 'long.txt')).toBe(lines('other', 'local'));
    expect(git(repos.repo, 'diff', '--cached', '--name-only')).toBe('file.txt');
    expect(read(repos.repo, 'new.txt')).toBe('untracked\n');
    expect(stashes()).toBe('');
  });

  it('keeps the stash if restoring conflicts, and leaves other stashes alone', async () => {
    makeOther();
    write(repos.repo, 'file.txt', 'older\n');
    git(repos.repo, 'stash', 'push', '-q', '-m', 'mine');
    write(repos.repo, 'long.txt', lines('local', '9'));
    const result = await actions.switchTo(OTHER, { stash: true });
    expect(head()).toBe('other');
    expect(result.stashKept?.sha).toBe(git(repos.repo, 'rev-parse', 'stash@{0}'));
    expect(read(repos.repo, 'long.txt')).toContain('<<<<<<<');
    expect(git(repos.repo, 'show', 'stash@{0}:long.txt')).toBe(lines('local', '9').trimEnd());
    expect(stashes().split('\n')).toHaveLength(2);
    expect(stashes()).toContain('mine');
  });

  it('keeps the stash if only the staged state cannot be restored', async () => {
    makeOther();
    // The staged first line conflicts with `other`; the working tree no longer has it.
    write(repos.repo, 'long.txt', lines('staged-only', '9'));
    git(repos.repo, 'add', 'long.txt');
    write(repos.repo, 'long.txt', lines('1', 'worktree'));
    const result = await actions.switchTo(OTHER, { stash: true });
    expect(head()).toBe('other');
    expect(read(repos.repo, 'long.txt')).toBe(lines('other', 'worktree'));
    expect(result.stashKept?.reason).toMatch(/not what was staged/);
    expect(git(repos.repo, 'show', 'stash@{0}^2:long.txt')).toContain('staged-only');
  });

  it('just switches if there is nothing to stash', async () => {
    makeOther();
    write(repos.repo, 'file.txt', 'older\n');
    git(repos.repo, 'stash', 'push', '-q', '-m', 'mine');
    expect(await actions.switchTo(OTHER, { stash: true })).toEqual({});
    expect(head()).toBe('other');
    expect(stashes()).toContain('mine');
  });

  it('does not touch an unfinished merge', async () => {
    makeOther();
    git(repos.repo, 'merge', '-q', '--no-ff', '--no-commit', 'other');
    await expect(actions.switchTo(OTHER, { stash: true })).rejects.toThrow(/merge is in progress/);
    expect(git(repos.repo, 'rev-parse', '--verify', 'MERGE_HEAD')).not.toBe('');
    expect(stashes()).toBe('');
  });

  it('leaves a nested worktree in place', async () => {
    makeOther();
    git(repos.repo, 'worktree', 'add', '-q', join(repos.repo, 'nested'), '-b', 'nested');
    write(repos.repo, 'long.txt', lines('1', 'local'));
    await actions.switchTo(OTHER, { stash: true });
    expect(read(join(repos.repo, 'nested'), 'file.txt')).toBe('one\n');
    expect(head(join(repos.repo, 'nested'))).toBe('nested');
  });
});

describe('fetch', () => {
  it('removes stale remote branches but no local tags', async () => {
    git(repos.repo, 'push', '-q', 'origin', 'main:gone');
    git(repos.remote, 'update-ref', '-d', 'refs/heads/gone');
    git(repos.repo, 'tag', 'local-only');
    git(repos.repo, 'config', 'fetch.pruneTags', 'true');
    await actions.fetch();
    expect((await actions.refs()).map((ref) => ref.name)).not.toContain('origin/gone');
    expect(git(repos.repo, 'tag')).toBe('local-only');
    rmSync(repos.remote, { recursive: true });
    await expect(actions.fetch()).rejects.toThrow();
  });
});

describe('case-only branch names', () => {
  it('are rejected if the file system cannot tell them apart', async () => {
    git(repos.repo, 'branch', 'Feature/a');
    git(repos.repo, 'config', 'core.ignorecase', 'true');
    for (const name of ['feature/a', 'feature/b', 'MAIN']) {
      await expect(actions.assertNewBranchName(name)).rejects.toThrow(/only in case/);
    }
    git(repos.repo, 'config', 'core.ignorecase', 'false');
    await expect(actions.assertNewBranchName('feature/b')).resolves.toBeUndefined();
  });
});

describe('fetch with unusual refspecs', () => {
  it.each(['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*', '+refs/*:refs/*'])(
    'is refused for %s',
    async (refspec) => {
      git(repos.repo, 'config', '--add', 'remote.origin.fetch', refspec);
      git(repos.repo, 'branch', 'local-only');
      await expect(actions.fetch()).rejects.toThrow(/Fetch is not run/);
      expect(git(repos.repo, 'branch', '--list', 'local-only')).not.toBe('');
    },
  );

  it('does not prune other namespaces', async () => {
    git(repos.repo, 'config', '--add', 'remote.origin.fetch', '+refs/notes/*:refs/notes/*');
    git(repos.repo, 'notes', 'add', '-m', 'mine');
    await actions.fetch();
    expect(git(repos.repo, 'notes', 'show')).toBe('mine');
  });
});
