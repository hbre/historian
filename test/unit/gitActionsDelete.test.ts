// Delete branch (SPEC F8) against real Git with a bare remote.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActionError, GitActions, LeaseRejected, NotMerged } from '../../src/core/gitActions';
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

/** Branch with `commits` own commits, pushed unless `push` is false; back on `main`. */
function topic(name: string, commits = 1, push = true): string {
  git(repos.repo, 'switch', '-q', '-c', name);
  for (let i = 0; i < commits; i++) commit(repos.repo, `${name}${i}.txt`, 'x\n');
  if (push) git(repos.repo, 'push', '-q', '-u', 'origin', name);
  const sha = git(repos.repo, 'rev-parse', 'HEAD');
  git(repos.repo, 'switch', '-q', 'main');
  return sha;
}

function merge(name: string): void {
  git(repos.repo, 'merge', '-q', '--no-ff', '--no-edit', name);
}

function locals(): string[] {
  return git(repos.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
}

function onRemote(): string[] {
  return git(repos.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
}

const BOTH = { local: 'topic', remote: 'origin/topic' };

describe('deletionCandidates', () => {
  it('offers the upstream of a local branch and the local tracking branch of a remote one', async () => {
    const sha = topic('topic');
    const expected = {
      local: { branch: 'topic', sha, preselected: true },
      remote: {
        name: 'origin/topic',
        remote: 'origin',
        branch: 'topic',
        sha,
        isDefault: false,
        preselected: true,
      },
    };
    expect(await actions.deletionCandidates({ kind: 'branch', name: 'topic' })).toEqual(expected);
    expect(await actions.deletionCandidates({ kind: 'remote', name: 'origin/topic' })).toEqual(
      expected,
    );
  });

  it('lists only existing sides', async () => {
    topic('alone', 1, false);
    expect(await actions.deletionCandidates({ kind: 'branch', name: 'alone' })).not.toHaveProperty(
      'remote',
    );
    git(repos.repo, 'push', '-q', 'origin', 'main:remote-only');
    expect(
      await actions.deletionCandidates({ kind: 'remote', name: 'origin/remote-only' }),
    ).not.toHaveProperty('local');
  });

  it('refuses the current branch and does not offer it for a remote badge', async () => {
    await expect(actions.deletionCandidates({ kind: 'branch', name: 'main' })).rejects.toThrow(
      /current branch/,
    );
    const candidates = await actions.deletionCandidates({ kind: 'remote', name: 'origin/main' });
    expect(candidates.local).toBeUndefined();
    expect(candidates.localBlocked).toMatch(/current branch/);
    await expect(actions.deletionPlan({ local: 'main' })).rejects.toThrow(/current branch/);
  });

  it('does not preselect the default branch and asks for it separately', async () => {
    git(repos.repo, 'switch', '-q', '-c', 'elsewhere');
    const candidates = await actions.deletionCandidates({ kind: 'branch', name: 'main' });
    expect(candidates.remote).toMatchObject({ isDefault: true, preselected: false });
    const plan = await actions.deletionPlan({ remote: 'origin/main' });
    await expect(actions.deleteBranch(plan)).rejects.toThrow(/default branch/);
    expect(onRemote()).toContain('main');
  });

  it('preselects only the clicked side if the names differ', async () => {
    git(repos.repo, 'push', '-q', 'origin', 'main:develop');
    git(repos.repo, 'branch', '-q', 'feature', 'origin/develop');
    const local = await actions.deletionCandidates({ kind: 'branch', name: 'feature' });
    expect(local.local?.preselected).toBe(true);
    expect(local.remote).toMatchObject({ name: 'origin/develop', preselected: false });
    const remote = await actions.deletionCandidates({ kind: 'remote', name: 'origin/develop' });
    expect(remote.remote?.preselected).toBe(true);
    expect(remote.local).toMatchObject({ branch: 'feature', preselected: false });
  });

  it('takes main as the default branch without origin/HEAD', async () => {
    git(repos.repo, 'remote', 'set-head', 'origin', '--delete');
    git(repos.repo, 'switch', '-q', '-c', 'elsewhere');
    const candidates = await actions.deletionCandidates({ kind: 'branch', name: 'main' });
    expect(candidates.remote).toMatchObject({ isDefault: true, preselected: false });
  });

  it('keeps the HEAD branch of a bare main repository', async () => {
    const tree = join(repos.dir, 'tree');
    git(repos.remote, 'worktree', 'add', '-q', tree, '-b', 'work');
    const bare = new GitActions(tree, runner);
    await expect(bare.deletionPlan({ local: 'main' })).rejects.toThrow(/bare repository/);
  });

  it('takes the branch name on the remote from the fetch refspec', async () => {
    topic('topic');
    git(repos.repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/pre/*');
    git(repos.repo, 'fetch', '-q', 'origin');
    const candidates = await actions.deletionCandidates({
      kind: 'remote',
      name: 'origin/pre/topic',
    });
    expect(candidates.remote).toMatchObject({ remote: 'origin', branch: 'topic' });
  });
});

describe('deleting merged and unmerged branches', () => {
  it('deletes a merged branch on both sides without a question', async () => {
    topic('topic');
    merge('topic');
    const plan = await actions.deletionPlan(BOTH);
    expect(plan).toMatchObject({
      local: { merged: true },
      remote: { merged: true },
      lostCommits: 0,
    });
    await actions.deleteBranch(plan);
    expect(locals()).toEqual(['main']);
    expect(onRemote()).toEqual(['main']);
    expect(git(repos.repo, 'branch', '-r')).not.toContain('topic');
  });

  it('asks before a pushed but unmerged branch loses both sides', async () => {
    topic('topic', 2);
    const plan = await actions.deletionPlan(BOTH);
    expect(plan).toMatchObject({
      local: { merged: false },
      remote: { merged: false },
      lostCommits: 2,
    });
    await expect(actions.deleteBranch(plan)).rejects.toBeInstanceOf(NotMerged);
    expect(locals()).toContain('topic');
    expect(onRemote()).toContain('topic');
    await actions.deleteBranch(plan, { unmerged: true });
    expect(locals()).toEqual(['main']);
    expect(onRemote()).toEqual(['main']);
  });

  it('counts a local branch alone against its upstream', async () => {
    topic('topic');
    const plan = await actions.deletionPlan({ local: 'topic' });
    expect(plan).toMatchObject({ local: { merged: true }, lostCommits: 0 });
    await actions.deleteBranch(plan);
    expect(locals()).toEqual(['main']);
    expect(onRemote()).toContain('topic');
  });

  it('asks if the local branch is ahead of its upstream', async () => {
    topic('topic');
    merge('topic');
    git(repos.repo, 'switch', '-q', 'topic');
    commit(repos.repo, 'ahead.txt', 'x\n');
    git(repos.repo, 'switch', '-q', 'main');
    const plan = await actions.deletionPlan({ local: 'topic' });
    expect(plan).toMatchObject({ local: { merged: false }, lostCommits: 1 });
  });

  it('uses HEAD without an upstream', async () => {
    topic('topic', 1, false);
    expect((await actions.deletionPlan({ local: 'topic' })).local?.merged).toBe(false);
    merge('topic');
    expect((await actions.deletionPlan({ local: 'topic' })).local?.merged).toBe(true);
  });

  it('counts a remote branch alone as merged if the local branch has it', async () => {
    topic('topic');
    const plan = await actions.deletionPlan({ remote: 'origin/topic' });
    expect(plan).toMatchObject({ remote: { merged: true }, lostCommits: 0 });
    await actions.deleteBranch(plan);
    expect(onRemote()).toEqual(['main']);
    expect(locals()).toContain('topic');
  });

  it('asks for a remote-only branch with commits of its own', async () => {
    topic('topic');
    git(repos.repo, 'branch', '-q', '-D', 'topic');
    const plan = await actions.deletionPlan({ remote: 'origin/topic' });
    expect(plan).toMatchObject({ remote: { merged: false }, lostCommits: 1 });
  });

  it('counts nothing as lost that a tag or another branch keeps', async () => {
    const sha = topic('topic', 2);
    git(repos.repo, 'tag', '-a', '-m', 'keep', 'keep', sha);
    git(repos.repo, 'tag', 'blob', git(repos.repo, 'hash-object', '-w', 'file.txt'));
    expect((await actions.deletionPlan(BOTH)).lostCommits).toBe(0);
  });
});

describe('safety of the deletion', () => {
  it('leaves everything if the branch on the remote has moved', async () => {
    topic('topic');
    merge('topic');
    const plan = await actions.deletionPlan(BOTH);
    git(repos.remote, 'update-ref', 'refs/heads/topic', 'refs/heads/main');
    await expect(actions.deleteBranch(plan)).rejects.toBeInstanceOf(LeaseRejected);
    expect(locals()).toContain('topic');
    expect(onRemote()).toContain('topic');
  });

  it('does nothing if the branch got commits after the confirmation', async () => {
    topic('topic');
    const plan = await actions.deletionPlan(BOTH);
    git(repos.repo, 'switch', '-q', 'topic');
    commit(repos.repo, 'late.txt', 'x\n');
    git(repos.repo, 'switch', '-q', 'main');
    await expect(actions.deleteBranch(plan, { unmerged: true })).rejects.toThrow(/changed/);
    expect(locals()).toContain('topic');
    expect(onRemote()).toContain('topic');
  });
});

describe('a branch in a linked worktree', () => {
  let tree: string;

  beforeEach(() => {
    topic('topic');
    merge('topic');
    tree = join(repos.dir, 'tree');
    git(repos.repo, 'worktree', 'add', '-q', tree, 'topic');
  });

  it('removes the worktree only after confirmation, and names ignored files', async () => {
    write(repos.repo, '.git/info/exclude', '.env\n');
    write(tree, '.env', 'secret\n');
    const plan = await actions.deletionPlan(BOTH);
    expect(plan.worktree).toEqual({ path: tree, changed: [], ignored: ['.env'] });
    await expect(actions.deleteBranch(plan)).rejects.toThrow(/checked out in/);
    expect(existsSync(tree)).toBe(true);
    expect(onRemote()).toContain('topic');
    await actions.deleteBranch(plan, { worktree: true });
    expect(existsSync(tree)).toBe(false);
    expect(locals()).toEqual(['main']);
    expect(onRemote()).toEqual(['main']);
  });

  it.each(['topic0.txt', 'untracked.txt'])(
    'keeps everything if %s is changed, even with untracked files hidden',
    async (file) => {
      git(repos.repo, 'config', 'status.showUntrackedFiles', 'no');
      write(tree, file, 'changed\n');
      const plan = await actions.deletionPlan(BOTH);
      expect(plan.worktree?.changed).toEqual([file]);
      await expect(actions.deleteBranch(plan, { worktree: true })).rejects.toThrow(/has changes/);
      expect(read(tree, file)).toBe('changed\n');
      expect(onRemote()).toContain('topic');
    },
  );

  it.each(['--assume-unchanged', '--skip-worktree'])(
    'keeps a worktree with a file marked %s',
    async (flag) => {
      git(tree, 'update-index', flag, 'topic0.txt');
      write(tree, 'topic0.txt', 'hidden edit\n');
      const plan = await actions.deletionPlan({ local: 'topic' });
      await expect(actions.deleteBranch(plan, { worktree: true })).rejects.toThrow(/has changes/);
      expect(read(tree, 'topic0.txt')).toBe('hidden edit\n');
    },
  );

  it('does not delete ignored files that appeared after the confirmation', async () => {
    write(repos.repo, '.git/info/exclude', '.env\n');
    const plan = await actions.deletionPlan({ local: 'topic' });
    write(tree, '.env', 'secret\n');
    await expect(actions.deleteBranch(plan, { worktree: true })).rejects.toThrow(/changed/);
    expect(read(tree, '.env')).toBe('secret\n');
  });

  it('does not remove a locked worktree or one that contains another', async () => {
    git(repos.repo, 'worktree', 'add', '-q', join(tree, 'nested'), '-b', 'nested');
    await expect(actions.deletionPlan({ local: 'topic' })).rejects.toThrow(/contains another/);
    git(repos.repo, 'worktree', 'remove', join(tree, 'nested'));
    git(repos.repo, 'worktree', 'lock', tree);
    await expect(actions.deletionPlan({ local: 'topic' })).rejects.toThrow(/locked/);
  });

  it('never removes the worktree of this window or the main worktree', async () => {
    const linked = new GitActions(tree, runner);
    await expect(linked.deletionPlan({ local: 'topic' })).rejects.toBeInstanceOf(ActionError);
    await expect(linked.deletionPlan({ local: 'main' })).rejects.toThrow(/main worktree/);
    const candidates = await linked.deletionCandidates({ kind: 'branch', name: 'main' });
    expect(candidates.local).toBeUndefined();
  });
});
