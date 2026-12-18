// Operation state (SPEC F16) against real Git.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OperationInProgress } from '../../src/core/actionErrors';
import { GitFailed } from '../../src/core/exec';
import * as write from '../../src/core/gitWriteArgs';
import {
  assertNoOperation,
  readOperationState,
  sequencerKind,
  splitNul,
} from '../../src/core/operationState';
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

function state() {
  return readOperationState(runner, repo);
}

/** `side` has two commits, the first conflicts with `main` on `file.txt`. */
function conflictingBranches(): { first: string; second: string } {
  git(repo, 'switch', '-q', '-c', 'side');
  const first = commit(repo, 'file.txt', 'side\n', 'side 1');
  const second = commit(repo, 'g.txt', 'g\n', 'side 2');
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'file.txt', 'main\n', 'main 1');
  return { first, second };
}

async function pick(shas: string[], options: write.CherryPickOptions = {}, cwd = repo) {
  await runner.run(write.cherryPick(shas, options), { cwd });
}

describe('readOperationState', () => {
  it('finds nothing in a clean repository', async () => {
    expect(await state()).toBeUndefined();
  });

  it('finds a cherry-pick with its unresolved files', async () => {
    const { first, second } = conflictingBranches();
    await expect(pick([first, second])).rejects.toThrow(GitFailed);
    expect(await state()).toEqual({ kind: 'cherry-pick', unresolved: ['file.txt'] });

    writeFile(repo, 'file.txt', 'both\n');
    git(repo, 'add', '--', 'file.txt');
    expect(await state()).toEqual({ kind: 'cherry-pick', unresolved: [] });
  });

  it('finds the rest of a sequence after the resolved commit was made by hand', async () => {
    const { first, second } = conflictingBranches();
    await expect(pick([first, second])).rejects.toThrow(GitFailed);
    writeFile(repo, 'file.txt', 'both\n');
    git(repo, 'add', '--', 'file.txt');
    git(repo, 'commit', '-q', '-m', 'resolved');
    expect(await state()).toEqual({ kind: 'cherry-pick', unresolved: [] });

    await runner.run(write.operationStep('cherry-pick', 'abort'), { cwd: repo });
    expect(await state()).toBeUndefined();
  });

  it('finds a revert', async () => {
    const one = commit(repo, 'file.txt', 'two\n', 'two');
    commit(repo, 'file.txt', 'three\n', 'three');
    await expect(runner.run(write.revert([one]), { cwd: repo })).rejects.toThrow(GitFailed);
    expect(await state()).toEqual({ kind: 'revert', unresolved: ['file.txt'] });
  });

  it('finds a merge', async () => {
    conflictingBranches();
    expect(() => git(repo, 'merge', 'side')).toThrow();
    expect(await state()).toEqual({ kind: 'merge', unresolved: ['file.txt'] });
  });

  it('finds a rebase before the cherry-pick it uses', async () => {
    conflictingBranches();
    git(repo, 'switch', '-q', 'side');
    expect(() => git(repo, 'rebase', 'main')).toThrow();
    expect(await state()).toEqual({ kind: 'rebase', unresolved: ['file.txt'] });
  });

  it('works in a linked worktree', async () => {
    const { first } = conflictingBranches();
    const tree = `${repos.dir}/tree`;
    git(repo, 'worktree', 'add', '-q', '--detach', tree, 'main');
    await expect(pick([first], {}, tree)).rejects.toThrow(GitFailed);
    expect(await readOperationState(runner, tree)).toEqual({
      kind: 'cherry-pick',
      unresolved: ['file.txt'],
    });
    expect(await state()).toBeUndefined();
  });

  it('sees no operation after a conflicting "apply without committing"', async () => {
    const { first } = conflictingBranches();
    await expect(pick([first], { noCommit: true })).rejects.toThrow(GitFailed);
    // No CHERRY_PICK_HEAD: nothing to continue or abort (SPEC F16.3).
    expect(await state()).toBeUndefined();
    await runner.run(write.resetMerge(), { cwd: repo });
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('sees no operation after a revert without committing and revertQuit', async () => {
    const added = commit(repo, 'g.txt', 'g\n', 'add g');
    await runner.run(write.revert([added], { noCommit: true }), { cwd: repo });
    // The revert leaves REVERT_HEAD behind, so the bar would claim a revert in progress.
    expect(await state()).toEqual({ kind: 'revert', unresolved: [] });
    await runner.run(write.revertQuit(), { cwd: repo });
    expect(await state()).toBeUndefined();
    expect(git(repo, 'status', '--porcelain')).toBe('D  g.txt');
  });
});

describe('assertNoOperation', () => {
  it('refuses with the kind', () => {
    expect(() => assertNoOperation(undefined)).not.toThrow();
    expect(() => assertNoOperation({ kind: 'merge', unresolved: [] })).toThrow(OperationInProgress);
    expect(() => assertNoOperation({ kind: 'rebase', unresolved: [] })).toThrow(/rebase/);
  });
});

describe('sequencerKind and splitNul', () => {
  it('reads the first command', () => {
    expect(sequencerKind('pick abc one\npick def two\n')).toBe('cherry-pick');
    expect(sequencerKind('# comment\n\nrevert abc one\n')).toBe('revert');
    expect(sequencerKind('')).toBeUndefined();
    expect(sequencerKind('exec true\n')).toBeUndefined();
  });

  it('splits NUL-terminated output', () => {
    expect(splitNul('a b\0c\0')).toEqual(['a b', 'c']);
    expect(splitNul('')).toEqual([]);
  });
});
