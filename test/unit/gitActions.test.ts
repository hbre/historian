// GitActions against real Git with a bare repository as remote.
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActionError, GitActions } from '../../src/core/gitActions';
import { git, makeRepos, runner, type Repos } from './actionRepo';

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
