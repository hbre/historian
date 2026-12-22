// Cherry-pick, revert and stopped operations (SPEC F14 to F16) against real Git.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ActionError,
  AlreadyOnBranch,
  ApplyConflict,
  ConfirmationRequired,
  DirtyWorkingTree,
  EmptyResult,
  HeadMoved,
  OperationInProgress,
  UnresolvedFiles,
  WouldOverwrite,
} from '../../src/core/actionErrors';
import { ApplyActions } from '../../src/core/applyActions';
import { GitFailed, type Runner } from '../../src/core/exec';
import { commit, git, makeRepos, read, runner, write, type Repos } from './actionRepo';

let repos: Repos;
let repo: string;
let actions: ApplyActions;

beforeEach(() => {
  repos = makeRepos();
  repo = repos.repo;
  actions = new ApplyActions(repo, runner);
});

afterEach(() => {
  repos.cleanup();
});

/** The error a promise rejects with. */
async function rejection<T extends Error>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (error) {
    return error as T;
  }
  throw new Error('The call should have failed');
}

function head(): string {
  return git(repo, 'rev-parse', 'HEAD');
}

function status(): string {
  return git(repo, 'status', '--porcelain');
}

function subjects(count: number): string[] {
  return git(repo, 'log', `-${String(count)}`, '--format=%s').split('\n');
}

function inProgress(): string[] {
  return ['CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer'].filter((name) =>
    existsSync(join(repo, '.git', name)),
  );
}

/** `side` with commits A and B (files a.txt, b.txt); back on `main`. */
function side(): { a: string; b: string } {
  git(repo, 'switch', '-q', '-c', 'side');
  const a = commit(repo, 'a.txt', 'a\n', 'A');
  const b = commit(repo, 'b.txt', 'b\n', 'B');
  git(repo, 'switch', '-q', 'main');
  return { a, b };
}

/** `side` with the commit S that conflicts with M on `main` (file.txt); on `main`. */
function conflicting(): string {
  git(repo, 'switch', '-q', '-c', 'side');
  const s = commit(repo, 'file.txt', 'side\n', 'S');
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'file.txt', 'main\n', 'M');
  return s;
}

function resolve(file: string, content: string): void {
  write(repo, file, content);
  git(repo, 'add', '--', file);
}

/** A merge commit M on `main` that brings `side` (commit A) with a commit of its own before. */
function mergeCommit(): string {
  git(repo, 'switch', '-q', '-c', 'feature');
  commit(repo, 'a.txt', 'a\n', 'A');
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'm.txt', 'm\n', 'on main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
  const merge = head();
  git(repo, 'switch', '-q', '-c', 'target', 'main~1');
  return merge;
}

describe('plan', () => {
  it('puts the older commit first for a cherry-pick, the newer one first for a revert', async () => {
    const { a, b } = side();
    const pick = await actions.planCherryPick([b, a]);
    expect(pick.hashes).toEqual([a, b]);
    expect(pick).toMatchObject({ operation: 'cherry-pick', branch: 'main', head: head() });
    expect((await actions.planRevert([a, b])).hashes).toEqual([b, a]);
  });

  it('orders unrelated commits by commit date', async () => {
    git(repo, 'switch', '-q', '-c', 'one');
    write(repo, 'one.txt', '1\n');
    git(repo, 'add', '--', 'one.txt');
    execFileSync('git', ['commit', '-q', '-m', 'one'], {
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Ada',
        GIT_AUTHOR_EMAIL: 'ada@example.com',
        GIT_COMMITTER_NAME: 'Ada',
        GIT_COMMITTER_EMAIL: 'ada@example.com',
        GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
      },
    });
    const one = head();
    git(repo, 'switch', '-q', 'main');
    const two = commit(repo, 'two.txt', '2\n', 'two');
    expect((await actions.planCherryPick([two, one])).hashes).toEqual([one, two]);
    expect((await actions.planRevert([one, two])).hashes).toEqual([two, one]);
  });

  it('reports merge commits, commits the branch has and commits it does not have', async () => {
    const merge = mergeCommit();
    const mainTip = git(repo, 'rev-parse', 'main~1');
    const plan = await actions.planCherryPick([merge, mainTip]);
    expect(plan.mergeCommits).toEqual([merge]);
    expect(plan.alreadyOnBranch).toEqual([mainTip]);
    expect(plan.notOnBranch).toEqual([]);

    const revert = await actions.planRevert([merge, mainTip]);
    expect(revert.notOnBranch).toEqual([merge]);
    expect(revert.alreadyOnBranch).toEqual([]);
  });

  it('names no branch for a detached HEAD', async () => {
    const { a } = side();
    git(repo, 'switch', '-q', '--detach', 'main');
    expect((await actions.planCherryPick([a])).branch).toBeUndefined();
  });

  it('rejects abbreviations, unknown commits, other counts and an unborn branch', async () => {
    const { a, b } = side();
    expect(await rejection(actions.planCherryPick([a.slice(0, 8)]))).toBeInstanceOf(ActionError);
    expect(await rejection(actions.planCherryPick(['0'.repeat(40)]))).toBeInstanceOf(ActionError);
    expect(await rejection(actions.planCherryPick([]))).toBeInstanceOf(ActionError);
    const c = git(repo, 'rev-parse', 'side~2');
    expect(await rejection(actions.planCherryPick([a, b, c]))).toBeInstanceOf(ActionError);
    git(repo, 'switch', '-q', '--orphan', 'empty');
    expect(await rejection<ActionError>(actions.planCherryPick([a]))).toMatchObject({
      message: expect.stringContaining('no commits'),
    });
  });
});

describe('cherry-pick', () => {
  it('commits a commit onto the current branch', async () => {
    const { a } = side();
    const result = await actions.cherryPick([a]);
    expect(subjects(1)).toEqual(['A']);
    expect(result).toMatchObject({ applied: [a], skipped: [], head: head() });
    expect(git(repo, 'log', '-1', '--format=%B')).not.toContain('cherry picked');
    expect(inProgress()).toEqual([]);
  });

  it('records the origin on request', async () => {
    const { a } = side();
    await actions.cherryPick([a], { mode: 'recordOrigin' });
    expect(git(repo, 'log', '-1', '--format=%B')).toContain(`(cherry picked from commit ${a})`);
  });

  it('applies two commits in order, whatever order they were given in', async () => {
    const { a, b } = side();
    const result = await actions.cherryPick([b, a]);
    expect(subjects(2)).toEqual(['B', 'A']);
    expect(result.applied).toEqual([a, b]);
  });

  it('leaves out a commit that the branch has and refuses if all are there (F14.4)', async () => {
    const { a, b } = side();
    git(repo, 'merge', '-q', '--ff-only', 'side~1');
    const result = await actions.cherryPick([a, b]);
    expect(result).toMatchObject({ applied: [b], skipped: [a] });
    expect(subjects(2)).toEqual(['B', 'A']);
    // The copy of B has another hash once the clock passed a second; make both part of the branch.
    git(repo, 'reset', '-q', '--hard', 'side');
    const error = await rejection<AlreadyOnBranch>(actions.cherryPick([a, b]));
    expect(error).toBeInstanceOf(AlreadyOnBranch);
    expect(error.hashes).toEqual([a, b]);
  });

  it('applies a merge commit relative to its first parent after a confirmation (F14.3)', async () => {
    const merge = mergeCommit();
    // Before the commit on `main`, so that the merge differs from its first parent by A only.
    git(repo, 'switch', '-q', '-c', 'earlier', 'main~2');
    const before = head();
    const error = await rejection<ConfirmationRequired>(actions.cherryPick([merge]));
    expect(error).toBeInstanceOf(ConfirmationRequired);
    expect(error).toMatchObject({ confirmation: 'mergeCommit', hashes: [merge] });
    expect(head()).toBe(before);

    await actions.cherryPick([merge], { confirmed: { mergeCommit: true } });
    expect(read(repo, 'a.txt')).toBe('a\n');
    expect(read(repo, 'm.txt')).toBeUndefined();
    expect(git(repo, 'rev-list', '--parents', '-1', 'HEAD').split(' ')).toHaveLength(2);
  });

  it('passes -m 1 for a merge commit together with an ordinary one', async () => {
    const merge = mergeCommit();
    git(repo, 'switch', '-q', '-c', 'other', 'target');
    const plain = commit(repo, 'p.txt', 'p\n', 'plain');
    git(repo, 'switch', '-q', 'target');
    const result = await actions.cherryPick([plain, merge], { confirmed: { mergeCommit: true } });
    expect([...result.applied].sort()).toEqual([plain, merge].sort());
    expect(subjects(2).sort()).toEqual(['merge', 'plain']);
  });

  it('refuses if HEAD moved since the plan', async () => {
    const { a } = side();
    const plan = await actions.planCherryPick([a]);
    commit(repo, 'x.txt', 'x\n', 'x');
    const error = await rejection<HeadMoved>(actions.cherryPick([a], { expectedHead: plan.head }));
    expect(error).toBeInstanceOf(HeadMoved);
    expect(subjects(1)).toEqual(['x']);
  });

  it('works on a detached HEAD', async () => {
    const { a } = side();
    git(repo, 'switch', '-q', '--detach');
    await actions.cherryPick([a]);
    expect(subjects(1)).toEqual(['A']);
  });

  it('keeps unrelated changes to tracked files in commit mode', async () => {
    commit(repo, 'other.txt', 'one\n', 'other');
    const { a } = side();
    write(repo, 'other.txt', 'edited\n');
    await actions.cherryPick([a]);
    expect(status()).toBe(' M other.txt');
  });

  it('names the changed files if they are in the way', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const s = commit(repo, 'file.txt', 'side\n', 'S');
    git(repo, 'switch', '-q', 'main');
    write(repo, 'file.txt', 'dirty\n');
    const error = await rejection<DirtyWorkingTree>(actions.cherryPick([s]));
    expect(error).toBeInstanceOf(DirtyWorkingTree);
    expect(error.files).toEqual(['file.txt']);
    expect(inProgress()).toEqual([]);
  });

  it('names untracked files that are in the way', async () => {
    const { a } = side();
    write(repo, 'a.txt', 'mine\n');
    const error = await rejection<WouldOverwrite>(actions.cherryPick([a]));
    expect(error).toBeInstanceOf(WouldOverwrite);
    expect(error.files).toEqual(['a.txt']);
    expect(read(repo, 'a.txt')).toBe('mine\n');
  });
});

describe('conflicts and stopped operations', () => {
  it('stops with a conflict, continues with the prepared message and ends (F16.2)', async () => {
    const s = conflicting();
    const error = await rejection<ApplyConflict>(actions.cherryPick([s]));
    expect(error).toBeInstanceOf(ApplyConflict);
    expect(error).toMatchObject({ operation: 'cherry-pick', stopped: true, files: ['file.txt'] });
    expect(await actions.operationState()).toEqual({
      kind: 'cherry-pick',
      unresolved: ['file.txt'],
    });

    const refused = await rejection<UnresolvedFiles>(actions.continueOperation());
    expect(refused).toBeInstanceOf(UnresolvedFiles);
    expect(refused.files).toEqual(['file.txt']);

    resolve('file.txt', 'both\n');
    expect(await actions.continueOperation()).toEqual({});
    expect(subjects(1)).toEqual(['S']);
    expect(read(repo, 'file.txt')).toBe('both\n');
    expect(inProgress()).toEqual([]);
    expect(await actions.operationState()).toBeUndefined();
  });

  it('aborts and restores HEAD and the working tree (acceptance 1)', async () => {
    const s = conflicting();
    const before = head();
    await rejection(actions.cherryPick([s]));
    expect(await actions.abortLoss()).toEqual({
      operation: 'cherry-pick',
      commits: 0,
      files: ['file.txt'],
    });
    expect(await actions.abortOperation()).toEqual({});
    expect(head()).toBe(before);
    expect(status()).toBe('');
    expect(read(repo, 'file.txt')).toBe('main\n');
  });

  it('aborts after the first of two commits was committed', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    const s = commit(repo, 'file.txt', 'side\n', 'S');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'file.txt', 'main\n', 'M');
    const before = head();
    const error = await rejection<ApplyConflict>(actions.cherryPick([s, a]));
    expect(error.stopped).toBe(true);
    expect(subjects(1)).toEqual(['A']);
    expect(await actions.abortLoss()).toEqual({
      operation: 'cherry-pick',
      commits: 1,
      files: ['file.txt'],
    });
    await actions.abortOperation();
    expect(head()).toBe(before);
    expect(status()).toBe('');
    expect(inProgress()).toEqual([]);
  });

  it('skips the commit that stopped and goes on with the next one', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const s = commit(repo, 'file.txt', 'side\n', 'S');
    const b = commit(repo, 'b.txt', 'b\n', 'B');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'file.txt', 'main\n', 'M');
    await rejection(actions.cherryPick([s, b]));
    expect(await actions.skipOperation()).toEqual({});
    expect(subjects(2)).toEqual(['B', 'M']);
    expect(read(repo, 'file.txt')).toBe('main\n');
    expect(inProgress()).toEqual([]);
  });

  it('continues with the second commit, which stops again', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const s1 = commit(repo, 'one.txt', 'side\n', 'S1');
    const s2 = commit(repo, 'two.txt', 'side\n', 'S2');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'one.txt', 'main\n', 'M1');
    commit(repo, 'two.txt', 'main\n', 'M2');
    await rejection(actions.cherryPick([s1, s2]));
    resolve('one.txt', 'one\n');
    const second = await rejection<ApplyConflict>(actions.continueOperation());
    expect(second).toMatchObject({ stopped: true, files: ['two.txt'] });
    expect(subjects(1)).toEqual(['S1']);
    resolve('two.txt', 'two\n');
    expect(await actions.continueOperation()).toEqual({});
    expect(subjects(2)).toEqual(['S2', 'S1']);
  });

  it('reports what is left after "Skip" ends in another conflict', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const s1 = commit(repo, 'one.txt', 'side\n', 'S1');
    const s2 = commit(repo, 'two.txt', 'side\n', 'S2');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'one.txt', 'main\n', 'M1');
    commit(repo, 'two.txt', 'main\n', 'M2');
    await rejection(actions.cherryPick([s1, s2]));
    const next = await rejection<ApplyConflict>(actions.skipOperation());
    expect(next.files).toEqual(['two.txt']);
    expect(await actions.operationState()).toEqual({
      kind: 'cherry-pick',
      unresolved: ['two.txt'],
    });
  });

  it('stops on an empty result and leaves "Skip" (F16.2)', async () => {
    const { a } = side();
    await actions.cherryPick([a]);
    // The same change under another commit: nothing is left to commit.
    git(repo, 'switch', '-q', '-c', 'twin', 'main~1');
    const twin = commit(repo, 'a.txt', 'a\n', 'A again');
    git(repo, 'switch', '-q', 'main');
    const error = await rejection<EmptyResult>(actions.cherryPick([twin]));
    expect(error).toBeInstanceOf(EmptyResult);
    expect(await actions.operationState()).toEqual({ kind: 'cherry-pick', unresolved: [] });
    expect(await rejection(actions.continueOperation())).toBeInstanceOf(EmptyResult);
    expect(await actions.skipOperation()).toEqual({});
    expect(subjects(1)).toEqual(['A']);
    expect(status()).toBe('');
  });

  it('continues an operation whose resolved commit was committed by hand', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const s = commit(repo, 'file.txt', 'side\n', 'S');
    const b = commit(repo, 'b.txt', 'b\n', 'B');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'file.txt', 'main\n', 'M');
    await rejection(actions.cherryPick([s, b]));
    resolve('file.txt', 'both\n');
    git(repo, 'commit', '-q', '-m', 'resolved by hand');
    expect(await actions.operationState()).toEqual({ kind: 'cherry-pick', unresolved: [] });
    expect(await actions.continueOperation()).toEqual({});
    expect(subjects(2)).toEqual(['B', 'resolved by hand']);
  });

  it('refuses cherry-pick, revert and undo while an operation is in progress (F16.4)', async () => {
    const s = conflicting();
    await rejection(actions.cherryPick([s]));
    for (const call of [
      () => actions.planCherryPick([s]),
      () => actions.cherryPick([s]),
      () => actions.revert([s]),
      () => actions.undo([]),
    ]) {
      const error = await rejection<OperationInProgress>(call());
      expect(error).toBeInstanceOf(OperationInProgress);
      expect(error.operation).toBe('cherry-pick');
    }
  });

  it('refuses during a merge and does not continue it', async () => {
    const { a } = side();
    git(repo, 'switch', '-q', '-c', 'x');
    commit(repo, 'file.txt', 'x\n', 'x');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'file.txt', 'main\n', 'm');
    expect(() => git(repo, 'merge', 'x')).toThrow();
    expect((await rejection<OperationInProgress>(actions.cherryPick([a]))).operation).toBe('merge');
    expect(await rejection(actions.continueOperation())).toBeInstanceOf(ActionError);
    expect(await rejection(actions.abortOperation())).toBeInstanceOf(ActionError);
    expect(await actions.operationState()).toMatchObject({ kind: 'merge' });
  });

  it('says that nothing is in progress', async () => {
    for (const call of [
      () => actions.continueOperation(),
      () => actions.skipOperation(),
      () => actions.abortOperation(),
    ]) {
      expect(await rejection<ActionError>(call())).toMatchObject({
        message: 'No cherry-pick or revert is in progress.',
      });
    }
  });

  it('handles an operation that was started outside the extension', async () => {
    const s = conflicting();
    git(repo, 'revert', '--no-edit', 'HEAD', '--no-commit');
    git(repo, 'reset', '-q', '--hard');
    expect(() => git(repo, 'cherry-pick', s)).toThrow();
    expect(await actions.operationState()).toMatchObject({ kind: 'cherry-pick' });
    await actions.abortOperation();
    expect(await actions.operationState()).toBeUndefined();
  });
});

describe('apply without committing', () => {
  it('stages the changes and leaves no operation (acceptance 3)', async () => {
    const { a, b } = side();
    const before = head();
    const result = await actions.cherryPick([b, a], { mode: 'noCommit' });
    expect(result).toMatchObject({ applied: [a, b], head: before });
    expect(result.unchanged).toBeUndefined();
    expect(status().split('\n')).toEqual(['A  a.txt', 'A  b.txt']);
    expect(head()).toBe(before);
    expect(inProgress()).toEqual([]);
    expect(await actions.operationState()).toBeUndefined();
  });

  it('requires no changes to tracked files', async () => {
    commit(repo, 'other.txt', 'one\n', 'other');
    const { a } = side();
    write(repo, 'other.txt', 'edited\n');
    const error = await rejection<DirtyWorkingTree>(actions.cherryPick([a], { mode: 'noCommit' }));
    expect(error).toBeInstanceOf(DirtyWorkingTree);
    expect(error.files).toEqual(['other.txt']);

    git(repo, 'checkout', '-q', '--', 'other.txt');
    write(repo, 'staged.txt', 's\n');
    git(repo, 'add', '--', 'staged.txt');
    expect(
      await rejection(actions.revert([git(repo, 'rev-parse', 'HEAD')], { mode: 'noCommit' })),
    ).toBeInstanceOf(DirtyWorkingTree);
    expect(read(repo, 'other.txt')).toBe('one\n');
  });

  it('ignores untracked files', async () => {
    const { a } = side();
    write(repo, 'untracked.txt', 'u\n');
    await actions.cherryPick([a], { mode: 'noCommit' });
    expect(status().split('\n')).toEqual(['A  a.txt', '?? untracked.txt']);
  });

  it('reports a conflict, leaves nothing to continue and undoes it (F16.3)', async () => {
    const s = conflicting();
    const before = head();
    const error = await rejection<ApplyConflict>(actions.cherryPick([s], { mode: 'noCommit' }));
    expect(error).toBeInstanceOf(ApplyConflict);
    expect(error).toMatchObject({ stopped: false, files: ['file.txt'] });
    expect(inProgress()).toEqual([]);
    expect(await actions.operationState()).toBeUndefined();
    expect(status()).toBe('UU file.txt');

    expect(error.changed).toEqual(['file.txt']);

    await actions.undo(error.changed, before);
    expect(status()).toBe('');
    expect(read(repo, 'file.txt')).toBe('main\n');
    expect(head()).toBe(before);
  });

  it('undo refuses to drop changes the user staged after the conflict', async () => {
    commit(repo, 'other.txt', 'one\n', 'other');
    const s = conflicting();
    const error = await rejection<ApplyConflict>(actions.cherryPick([s], { mode: 'noCommit' }));
    write(repo, 'other.txt', 'mine\n');
    git(repo, 'add', '--', 'other.txt');
    const refusal = await rejection<ActionError>(actions.undo(error.changed));
    expect(refusal.message).toContain('other.txt');
    expect(read(repo, 'other.txt')).toBe('mine\n');
    expect(status().split('\n')).toEqual(['UU file.txt', 'M  other.txt']);

    // Unstaged, the change survives the undo.
    git(repo, 'restore', '--staged', '--', 'other.txt');
    await actions.undo(error.changed);
    expect(read(repo, 'other.txt')).toBe('mine\n');
    expect(status()).toBe(' M other.txt');
  });

  it('leaves no sequencer state when the second of two commits conflicts', async () => {
    git(repo, 'switch', '-q', '-c', 'side');
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    const s = commit(repo, 'file.txt', 'side\n', 'S');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'file.txt', 'main\n', 'M');
    const error = await rejection<ApplyConflict>(actions.cherryPick([a, s], { mode: 'noCommit' }));
    expect(error.stopped).toBe(false);
    expect([...error.changed].sort()).toEqual(['a.txt', 'file.txt']);
    expect(inProgress()).toEqual([]);
    expect(await actions.operationState()).toBeUndefined();
    // A later cherry-pick is not blocked by what was left.
    await actions.undo(error.changed);
    expect(status()).toBe('');
    await actions.cherryPick([a]);
    expect(subjects(1)).toEqual(['A']);
  });

  it('leaves no REVERT_HEAD after a revert, with or without a conflict', async () => {
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    const result = await actions.revert([a], { mode: 'noCommit' });
    expect(result.applied).toEqual([a]);
    expect(status()).toBe('D  a.txt');
    expect(inProgress()).toEqual([]);
    git(repo, 'reset', '-q', '--hard');

    const edit = commit(repo, 'a.txt', 'edited\n', 'edit');
    commit(repo, 'a.txt', 'edited again\n', 'edit again');
    const error = await rejection<ApplyConflict>(actions.revert([edit], { mode: 'noCommit' }));
    expect(error).toMatchObject({ operation: 'revert', stopped: false, files: ['a.txt'] });
    expect(inProgress()).toEqual([]);
    expect(await actions.operationState()).toBeUndefined();
    await actions.undo(error.changed);
    expect(status()).toBe('');
  });

  it('reports that the changes were in the tree already', async () => {
    const { a } = side();
    await actions.cherryPick([a]);
    git(repo, 'switch', '-q', '-c', 'twin', 'main~1');
    const twin = commit(repo, 'a.txt', 'a\n', 'A again');
    git(repo, 'switch', '-q', 'main');
    const result = await actions.cherryPick([twin], { mode: 'noCommit' });
    expect(result.unchanged).toBe(true);
    expect(inProgress()).toEqual([]);
  });

  it('restores the clean tree if an untracked file is in the way of the second commit', async () => {
    const { a, b } = side();
    write(repo, 'b.txt', 'mine\n');
    const error = await rejection<WouldOverwrite>(actions.cherryPick([a, b], { mode: 'noCommit' }));
    expect(error).toBeInstanceOf(WouldOverwrite);
    expect(status()).toBe('?? b.txt');
    expect(read(repo, 'a.txt')).toBeUndefined();
    expect(inProgress()).toEqual([]);
  });

  it('says so if the changes of a failed run without committing cannot be removed', async () => {
    const { a, b } = side();
    write(repo, 'b.txt', 'mine\n');
    const failing: Runner = {
      run: (args, options) =>
        args.includes('--merge') && args.includes('reset')
          ? Promise.reject(new GitFailed('reset failed', args, 128, 'fatal: index.lock'))
          : runner.run(args, options),
      stream: (args, options) => runner.stream(args, options),
    };
    const error = await rejection<ActionError>(
      new ApplyActions(repo, failing).cherryPick([a, b], { mode: 'noCommit' }),
    );
    expect(error).toBeInstanceOf(ActionError);
    expect(error.message).toContain('could not be removed and may still be staged');
    expect(read(repo, 'a.txt')).toBe('a\n');
  });

  it('undo refuses without anything to undo and when HEAD moved', async () => {
    expect(await rejection<ActionError>(actions.undo([]))).toMatchObject({
      message: 'There is nothing to undo.',
    });
    const s = conflicting();
    await rejection(actions.cherryPick([s], { mode: 'noCommit' }));
    expect(await rejection(actions.undo(['file.txt'], '0'.repeat(40)))).toBeInstanceOf(HeadMoved);
    expect(status()).toBe('UU file.txt');
  });

  it('does not accept the origin with a revert', async () => {
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    expect(await rejection(actions.revert([a], { mode: 'recordOrigin' }))).toBeInstanceOf(
      ActionError,
    );
  });
});

describe('revert', () => {
  it('commits with the message of Git and reverts two commits, the newer one first', async () => {
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    const b = commit(repo, 'b.txt', 'b\n', 'B');
    const result = await actions.revert([a, b]);
    expect(result.applied).toEqual([b, a]);
    expect(subjects(2)).toEqual(['Revert "A"', 'Revert "B"']);
    expect(existsSync(join(repo, 'a.txt'))).toBe(false);
    expect(existsSync(join(repo, 'b.txt'))).toBe(false);
  });

  it('needs a confirmation for a commit outside the branch (F15.4)', async () => {
    const { a } = side();
    const error = await rejection<ConfirmationRequired>(actions.revert([a]));
    expect(error).toMatchObject({ confirmation: 'notOnBranch', hashes: [a] });
    expect(subjects(1)).not.toEqual(['Revert "A"']);
  });

  it('reverts a merge commit relative to its first parent after a confirmation (F15.3)', async () => {
    const merge = mergeCommit();
    git(repo, 'switch', '-q', 'main');
    const error = await rejection<ConfirmationRequired>(actions.revert([merge]));
    expect(error).toMatchObject({ confirmation: 'mergeCommit', hashes: [merge] });
    await actions.revert([merge], { confirmed: { mergeCommit: true } });
    expect(existsSync(join(repo, 'a.txt'))).toBe(false);
    expect(read(repo, 'm.txt')).toBe('m\n');
  });

  it('stops with a conflict and is continued with the prepared message', async () => {
    const edit = commit(repo, 'a.txt', 'one\n', 'edit');
    commit(repo, 'a.txt', 'two\n', 'edit again');
    const error = await rejection<ApplyConflict>(actions.revert([edit]));
    expect(error).toMatchObject({ operation: 'revert', stopped: true, files: ['a.txt'] });
    expect(await actions.operationState()).toEqual({ kind: 'revert', unresolved: ['a.txt'] });
    expect(await rejection(actions.continueOperation())).toBeInstanceOf(UnresolvedFiles);
    resolve('a.txt', 'resolved\n');
    expect(await actions.continueOperation()).toEqual({});
    expect(subjects(1)).toEqual(['Revert "edit"']);
    expect(inProgress()).toEqual([]);
  });

  it('aborts a revert', async () => {
    const edit = commit(repo, 'a.txt', 'one\n', 'edit');
    commit(repo, 'a.txt', 'two\n', 'edit again');
    const before = head();
    await rejection(actions.revert([edit]));
    await actions.abortOperation();
    expect(head()).toBe(before);
    expect(status()).toBe('');
  });

  it('names changes to tracked files that are in the way', async () => {
    const a = commit(repo, 'a.txt', 'a\n', 'A');
    write(repo, 'a.txt', 'dirty\n');
    const error = await rejection<DirtyWorkingTree>(actions.revert([a]));
    expect(error.files).toEqual(['a.txt']);
    expect(inProgress()).toEqual([]);
  });
});
