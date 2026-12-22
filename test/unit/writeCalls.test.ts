// The writing and reading calls of iteration 4 (SPEC F14 to F18) against real Git, including a
// bare repository as remote (no network). They check what each argument list does, not the
// actions built on them.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyApplyFailure } from '../../src/core/actionErrors';
import { GitFailed } from '../../src/core/exec';
import * as read from '../../src/core/gitArgs';
import * as write from '../../src/core/gitWriteArgs';
import { parseUnmerged, splitNul } from '../../src/core/operationState';
import { commit, git, makeRepos, runner, write as writeFile, type Repos } from './actionRepo';

let repos: Repos;
let repo: string;

beforeEach(() => {
  repos = makeRepos();
  repo = repos.repo;
});

afterEach(() => {
  repos.cleanup();
});

function run(args: string[], env?: Record<string, string>): Promise<string> {
  return runner.run(args, { cwd: repo, env }).then((out) => out.toString('utf8'));
}

async function failure(args: string[]): Promise<string> {
  try {
    await run(args);
  } catch (error) {
    if (error instanceof GitFailed) return error.stderr;
    throw error;
  }
  throw new Error('The call should have failed');
}

function branchWithConflict(): string {
  git(repo, 'switch', '-q', '-c', 'side');
  const sha = commit(repo, 'file.txt', 'side\n', 'side');
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'file.txt', 'main\n', 'main');
  return sha;
}

describe('runner environment', () => {
  it('passes the environment of one call only', async () => {
    const out = await run(['var', 'GIT_EDITOR'], { GIT_EDITOR: 'my-editor' });
    expect(out.trim()).toBe('my-editor');
    expect((await run(['var', 'GIT_EDITOR'])).trim()).not.toBe('my-editor');
  });
});

describe('cherry-pick and revert', () => {
  it('continues with the prepared message and without an editor', async () => {
    const sha = branchWithConflict();
    const stderr = await failure(write.cherryPick([sha]));
    expect(classifyApplyFailure(stderr)).toBe('conflict');

    const unresolved = await failure(write.operationStep('cherry-pick', 'continue'));
    expect(classifyApplyFailure(unresolved)).toBe('unresolved');
    expect(parseUnmerged(await run(read.unmergedFiles()))).toEqual(['file.txt']);

    writeFile(repo, 'file.txt', 'both\n');
    git(repo, 'add', '--', 'file.txt');
    // An editor that fails proves that GIT_EDITOR of the call wins.
    await runner.run(write.operationStep('cherry-pick', 'continue'), {
      cwd: repo,
      env: { ...write.CONTINUE_ENV, GIT_SEQUENCE_EDITOR: 'false' },
    });
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('side');
  });

  it('records the origin, applies both commits in order and skips an empty one', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    const b = commit(repo, 'b.txt', 'b\n', 'B');
    git(repo, 'switch', '-q', 'main');
    await run(write.cherryPick([a, b], { recordOrigin: true }));
    expect(git(repo, 'log', '-2', '--format=%s').split('\n')).toEqual(['B', 'A']);
    expect(git(repo, 'log', '-1', '--format=%b')).toContain(`(cherry picked from commit ${b})`);

    // The same commit again changes nothing: the operation stops and waits for "Skip".
    const stderr = await failure(write.cherryPick([a]));
    expect(classifyApplyFailure(stderr)).toBe('empty');
    await run(write.operationStep('cherry-pick', 'skip'));
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('applies a merge commit relative to its first parent with -m 1', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    commit(repo, 'a.txt', 'a\n', 'A');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'm.txt', 'm\n', 'M');
    git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
    const merge = git(repo, 'rev-parse', 'HEAD');
    expect((await run(read.commitParents(merge))).trim().split(' ')).toHaveLength(2);

    git(repo, 'switch', '-q', '-c', 'target', 'main~1');
    expect(await failure(write.cherryPick([merge]))).toMatch(/merge but no -m option/);
    await run(write.cherryPick([merge], { mergeCommit: true, noCommit: true }));
    expect(git(repo, 'status', '--porcelain')).toBe('A  a.txt');
  });

  it('reports a conflict without committing and undoes it with reset --merge', async () => {
    const sha = branchWithConflict();
    const stderr = await failure(write.cherryPick([sha], { noCommit: true }));
    expect(classifyApplyFailure(stderr)).toBe('conflict');
    // Nothing to continue or abort (SPEC F16.3), but the conflict is there.
    expect(parseUnmerged(await run(read.unmergedFiles()))).toEqual(['file.txt']);
    await run(write.resetMerge());
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('reverts two commits, the newer first, and quits a revert without committing', async () => {
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    const b = commit(repo, 'b.txt', 'b\n', 'B');
    await run(write.revert([b, a]));
    expect(git(repo, 'log', '-2', '--format=%s').split('\n')).toEqual(['Revert "A"', 'Revert "B"']);
    await run(write.revert([git(repo, 'rev-parse', 'HEAD')], { noCommit: true }));
    await run(write.revertQuit());
    expect(git(repo, 'status', '--porcelain')).toBe('A  a.txt');
  });

  it('classifies a refusal because local changes would be overwritten', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const sha = commit(repo, 'file.txt', 'side\n', 'side');
    git(repo, 'switch', '-q', 'main');
    writeFile(repo, 'file.txt', 'dirty\n');
    const stderr = await failure(write.cherryPick([sha]));
    expect(classifyApplyFailure(stderr)).toBe('overwrite');
    expect(splitNul(await run(read.trackedChanges()))).toEqual(['file.txt']);
  });

  it('classifies other failures as other', () => {
    expect(classifyApplyFailure('fatal: bad revision')).toBe('other');
  });
});

describe('reset', () => {
  let first: string;
  let second: string;

  beforeEach(() => {
    first = git(repo, 'rev-parse', 'HEAD');
    second = commit(repo, 'two.txt', 'two\n', 'two');
  });

  it('moves the branch in every mode and keeps the right parts', async () => {
    await run(write.reset('soft', first));
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(first);
    expect(git(repo, 'status', '--porcelain')).toBe('A  two.txt');

    await run(write.reset('mixed', second));
    await run(write.reset('mixed', first));
    expect(git(repo, 'status', '--porcelain')).toBe('?? two.txt');

    await run(write.reset('hard', second));
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(second);
    writeFile(repo, 'file.txt', 'changed\n');
    await run(write.reset('hard', first));
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('counts the commits that no other ref keeps', async () => {
    const count = async (target: string, ref?: string): Promise<number> =>
      Number((await run(read.lostCommits(target, ref))).trim());
    expect(await count(first, 'refs/heads/main')).toBe(1);
    // Another branch or a tag at the commit keeps it.
    git(repo, 'branch', 'keep');
    expect(await count(first, 'refs/heads/main')).toBe(0);
    git(repo, 'branch', '-D', 'keep');
    expect(await count(first, 'refs/heads/main')).toBe(1);
    git(repo, 'tag', 'v1');
    expect(await count(first, 'refs/heads/main')).toBe(0);
    git(repo, 'tag', '-d', 'v1');
    // A remote-tracking branch keeps it too (origin/main is at `first`; push `second`).
    git(repo, 'push', '-q', 'origin', 'main');
    expect(await count(first, 'refs/heads/main')).toBe(0);
    // A detached HEAD has no branch to leave out: only its own commit is lost.
    git(repo, 'switch', '-q', '--detach');
    const detached = commit(repo, 'd.txt', 'd\n', 'detached');
    expect(await count(first)).toBe(1);
    // The target itself never counts.
    expect(await count(detached)).toBe(0);
  });

  it('lists what a hard reset would lose', async () => {
    // Changes to tracked files, staged or not.
    writeFile(repo, 'file.txt', 'changed\n');
    writeFile(repo, 'two.txt', 'staged\n');
    git(repo, 'add', '--', 'two.txt');
    expect(splitNul(await run(read.trackedChanges())).sort()).toEqual(['file.txt', 'two.txt']);
    git(repo, 'checkout', '-q', 'HEAD', '--', 'file.txt', 'two.txt');

    // `first` does not track `two.txt`; reset to `second` from `first` would overwrite an
    // untracked or ignored one.
    await run(write.reset('hard', first));
    writeFile(repo, 'two.txt', 'untracked\n');
    writeFile(repo, '.git/info/exclude', 'ignored.txt\n');
    expect(splitNul(await run(read.trackedOnlyByCommit(second)))).toEqual(['two.txt']);
    expect(splitNul(await run(read.trackedOnlyByCommit(first)))).toEqual([]);
  });
});

describe('tags', () => {
  it('creates a lightweight tag even if tag.gpgSign is set, and an annotated one', async () => {
    git(repo, 'config', 'tag.gpgSign', 'true');
    git(repo, 'config', 'gpg.program', 'false');
    const sha = git(repo, 'rev-parse', 'HEAD');
    await run(write.createTag('light', sha));
    expect(git(repo, 'cat-file', '-t', 'light')).toBe('commit');

    git(repo, 'config', 'tag.gpgSign', 'false');
    await run(write.createTag('annotated', sha, 'Release one'));
    expect(git(repo, 'cat-file', '-t', 'annotated')).toBe('tag');
    expect(git(repo, 'tag', '-n1', 'annotated')).toContain('Release one');
  });

  it('never moves an existing tag', async () => {
    const first = git(repo, 'rev-parse', 'HEAD');
    const second = commit(repo, 'two.txt', 'two\n', 'two');
    await run(write.createTag('v1', first));
    expect(await failure(write.createTag('v1', second))).toMatch(/already exists/);
    expect(git(repo, 'rev-parse', 'v1^{commit}')).toBe(first);
  });

  it('checks tag names', async () => {
    await run(read.checkTagName('release/1.0'));
    await expect(run(read.checkTagName('a b'))).rejects.toThrow(GitFailed);
    await expect(run(read.checkTagName('a..b'))).rejects.toThrow(GitFailed);
  });

  it('pushes a tag, finds it on the remote and refuses to overwrite a moved one', async () => {
    const first = git(repo, 'rev-parse', 'HEAD');
    const second = commit(repo, 'two.txt', 'two\n', 'two');
    expect((await run(write.lsRemoteTag('origin', 'v1'))).trim()).toBe('');

    await run(write.createTag('v1', first, 'one'));
    await run(write.pushTag('origin', 'v1'));
    const remote = (await run(write.lsRemoteTag('origin', 'v1'))).trim();
    const oid = git(repo, 'rev-parse', 'v1');
    expect(remote).toBe(`${oid}\trefs/tags/v1`);
    expect(oid).not.toBe(first); // the tag object, not the commit

    // The same tag again is up to date; a tag moved locally is refused.
    await run(write.pushTag('origin', 'v1'));
    git(repo, 'tag', '-f', 'v1', second);
    expect(await failure(write.pushTag('origin', 'v1'))).toMatch(/rejected|already exists/);
    expect(git(repo, '--git-dir', repos.remote, 'rev-parse', 'v1')).toBe(oid);
  });

  it('deletes a tag locally and on the remote only while it is unchanged', async () => {
    const first = git(repo, 'rev-parse', 'HEAD');
    const second = commit(repo, 'two.txt', 'two\n', 'two');
    await run(write.createTag('v1', first));
    await run(write.pushTag('origin', 'v1'));
    await run(['push', '-q', 'origin', 'main']);
    const oid = first;

    // Somebody moved the tag on the remote since the dialog asked.
    git(repos.remote, 'tag', '-f', 'v1', second);
    expect(await failure(write.pushDeleteTag('origin', 'v1', oid))).toMatch(/stale|rejected/);
    expect(git(repos.remote, 'rev-parse', 'v1')).toBe(second);

    await run(write.pushDeleteTag('origin', 'v1', second));
    expect((await run(write.lsRemoteTag('origin', 'v1'))).trim()).toBe('');
    // The local tag is leased as well: not deleted at another object.
    expect(await failure(write.deleteTag('v1', second))).toMatch(/v1/);
    expect(git(repo, 'tag', '--list')).toBe('v1');
    await run(write.deleteTag('v1', first));
    expect(git(repo, 'tag', '--list')).toBe('');
  });
});
