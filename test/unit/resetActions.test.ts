// Reset (SPEC F17) against real Git: every mode with every kind of file of F17.2.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ActionError,
  HeadMoved,
  OperationInProgress,
  ResetConfirmationRequired,
} from '../../src/core/actionErrors';
import { GitFailed } from '../../src/core/exec';
import {
  canStash,
  DiskPaths,
  lossCovered,
  needsConfirmation,
  ResetActions,
  resetLoss,
  type ResetPlan,
} from '../../src/core/resetActions';
import { commit, git, makeRepos, read, runner, write, type Repos } from './actionRepo';

let repos: Repos;
let repo: string;
let actions: ResetActions;

beforeEach(() => {
  repos = makeRepos();
  repo = repos.repo;
  actions = new ResetActions(repo, runner);
});

afterEach(() => {
  repos.cleanup();
});

async function rejection<T extends Error>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (error) {
    return error as T;
  }
  throw new Error('The call should have failed');
}

/** Runs a Git command that is expected to fail (conflicts). */
function gitFails(...args: string[]): void {
  try {
    git(repo, ...args);
  } catch {
    return;
  }
  throw new Error(`git ${args.join(' ')} should have failed`);
}

function head(): string {
  return git(repo, 'rev-parse', 'HEAD');
}

function remove(...paths: string[]): void {
  git(repo, 'rm', '-q', '-r', '--', ...paths);
}

/** Every file below the work tree (without `.git` folders) with its content. */
function files(dir = repo, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      Object.assign(result, files(join(dir, entry.name), `${path}/`));
    } else {
      result[path] = readFileSync(join(dir, entry.name), 'utf8');
    }
  }
  return result;
}

/** Working tree, index and HEAD, to prove that nothing changed. */
function state(): { head: string; files: Record<string, string>; index: string; status: string } {
  return {
    head: head(),
    files: files(),
    index: git(repo, 'ls-files', '-s'),
    status: git(repo, 'status', '--porcelain', '--ignored'),
  };
}

const caseInsensitiveFs = ((): boolean => {
  const dir = mkdtempSync(join(tmpdir(), 'historian-case-'));
  try {
    mkdirSync(join(dir, 'a'));
    return existsSync(join(dir, 'A'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

/**
 * Target T and HEAD one commit later, with every kind of file of F17.2 in the working tree:
 * - tracked changes: staged, unstaged, deleted, staged new, staged and changed again (partial);
 * - untracked and ignored files where T has a file, in a folder where T has a file, and a file
 *   where T has a folder;
 * - untracked and ignored files that T does not have (never lost);
 * - `gone.txt`: tracked only by the commit being left (not a lost file, its commit is counted).
 */
function everyKind(): string {
  write(repo, '.gitignore', '*.log\n');
  for (const file of [
    'staged.txt',
    'unstaged.txt',
    'deleted.txt',
    'partial.txt',
    't-untracked.txt',
    't-ignored.log',
    'dir-file',
    'parent/child.txt',
  ]) {
    write(repo, file, `target ${file}\n`);
  }
  git(repo, 'add', '-A');
  git(repo, 'add', '-f', '--', 't-ignored.log');
  git(repo, 'commit', '-q', '-m', 'T');
  const target = head();
  remove('t-untracked.txt', 't-ignored.log', 'dir-file', 'parent');
  commit(repo, 'gone.txt', 'only in HEAD\n', 'H');

  write(repo, 'staged.txt', 'staged\n');
  git(repo, 'add', '--', 'staged.txt');
  write(repo, 'unstaged.txt', 'unstaged\n');
  rmSync(join(repo, 'deleted.txt'));
  write(repo, 'new.txt', 'new\n');
  git(repo, 'add', '--', 'new.txt');
  write(repo, 'partial.txt', 'v1\n');
  git(repo, 'add', '--', 'partial.txt');
  write(repo, 'partial.txt', 'v2\n');
  write(repo, 't-untracked.txt', 'untracked\n');
  write(repo, 't-ignored.log', 'ignored\n');
  write(repo, 'dir-file/a.txt', 'untracked in folder\n');
  write(repo, 'dir-file/b.log', 'ignored in folder\n');
  write(repo, 'parent', 'untracked file in place of a folder\n');
  write(repo, 'free.txt', 'untracked, not in the way\n');
  write(repo, 'free.log', 'ignored, not in the way\n');
  return target;
}

const EVERY_KIND_HARD = {
  tracked: ['deleted.txt', 'new.txt', 'partial.txt', 'staged.txt', 'unstaged.txt'],
  untracked: ['dir-file/a.txt', 'parent', 't-untracked.txt'],
  ignored: ['dir-file/b.log', 't-ignored.log'],
};

describe('planReset', () => {
  it('counts the commits that no other branch, remote branch or tag keeps', async () => {
    const target = head();
    commit(repo, 'a.txt', 'a\n', 'A');
    commit(repo, 'b.txt', 'b\n', 'B');
    expect(await actions.planReset(target)).toEqual({
      target,
      head: head(),
      branch: 'main',
      lostCommits: 2,
      hardLoses: { tracked: [], untracked: [], ignored: [] },
      mixedLoses: [],
      unresolved: [],
    });
    git(repo, 'branch', 'keep', 'HEAD~1');
    expect((await actions.planReset(target)).lostCommits).toBe(1);
    git(repo, 'tag', 'v1');
    expect((await actions.planReset(target)).lostCommits).toBe(0);
    git(repo, 'tag', '-d', 'v1');
    git(repo, 'push', '-q', 'origin', 'main');
    expect((await actions.planReset(target)).lostCommits).toBe(0);
  });

  it('counts the commits of a detached HEAD', async () => {
    const target = head();
    git(repo, 'switch', '-q', '--detach');
    commit(repo, 'a.txt', 'a\n', 'A');
    const plan = await actions.planReset(target);
    expect(plan.branch).toBeUndefined();
    expect(plan.lostCommits).toBe(1);
  });

  it('lists every kind of file that a hard and a mixed reset lose', async () => {
    const target = everyKind();
    const plan = await actions.planReset(target);
    expect(plan.lostCommits).toBe(1);
    expect(plan.hardLoses).toEqual(EVERY_KIND_HARD);
    expect(plan.mixedLoses).toEqual(['partial.txt']);
    expect(plan.unresolved).toEqual([]);
    expect(resetLoss(plan, 'soft')).toEqual({ commits: 1, files: [] });
    expect(resetLoss(plan, 'mixed')).toEqual({ commits: 1, files: ['partial.txt'] });
    expect(resetLoss(plan, 'hard').files).toHaveLength(10);
    expect(resetLoss(plan, 'hard', true).files).toEqual(EVERY_KIND_HARD.ignored);
    expect(canStash(plan, 'hard')).toBe(true);
    expect(canStash(plan, 'mixed')).toBe(true);
    expect(canStash(plan, 'soft')).toBe(false);
  });

  it('changes nothing', async () => {
    const target = everyKind();
    const before = state();
    await actions.planReset(target);
    expect(state()).toEqual(before);
  });

  it('refuses during a merge, cherry-pick or revert', async () => {
    const target = head();
    git(repo, 'switch', '-q', '-c', 'side');
    commit(repo, 'file.txt', 'side\n', 'S');
    git(repo, 'switch', '-q', 'main');
    commit(repo, 'file.txt', 'main\n', 'M');
    gitFails('merge', 'side');
    expect(await rejection(actions.planReset(target))).toBeInstanceOf(OperationInProgress);
    expect(await rejection(actions.reset(target, { mode: 'soft' }))).toBeInstanceOf(
      OperationInProgress,
    );
    git(repo, 'merge', '--abort');
    gitFails('cherry-pick', 'side');
    const error = await rejection<OperationInProgress>(actions.planReset(target));
    expect(error.operation).toBe('cherry-pick');
  });

  it('refuses unknown commits, short hashes and an unborn branch', async () => {
    const target = head();
    expect(await rejection(actions.planReset('abc'))).toBeInstanceOf(ActionError);
    expect((await rejection(actions.planReset('f'.repeat(40)))).message).toMatch(/not a commit/);
    git(repo, 'switch', '-q', '--orphan', 'empty');
    expect((await rejection(actions.planReset(target))).message).toMatch(/no commits yet/);
  });
});

describe('reset modes', () => {
  it('soft moves the branch and keeps index and working tree', async () => {
    const target = everyKind();
    const before = state();
    const plan = await actions.planReset(target);
    const result = await actions.reset(target, {
      mode: 'soft',
      expectedHead: plan.head,
      expectedBranch: 'main',
      confirmed: resetLoss(plan, 'soft'),
    });
    expect(result).toEqual({ mode: 'soft', branch: 'main', oldHead: plan.head, newHead: target });
    expect(head()).toBe(target);
    expect(files()).toEqual(before.files);
    // What H committed is staged now, the staged changes stay staged.
    const staged = git(repo, 'diff', '--cached', '--name-only').split('\n');
    expect(staged).toEqual(expect.arrayContaining(['gone.txt', 'new.txt', 'staged.txt']));
    expect(git(repo, 'show', ':partial.txt')).toBe('v1');
  });

  it('mixed keeps the working tree and asks for the staged content it loses', async () => {
    const target = everyKind();
    const before = state();
    const plan = await actions.planReset(target);
    const error = await rejection<ResetConfirmationRequired>(
      actions.reset(target, { confirmed: { commits: 1, files: [] } }),
    );
    expect(error).toBeInstanceOf(ResetConfirmationRequired);
    expect(error.files).toEqual(['partial.txt']);
    expect(state()).toEqual(before);

    const result = await actions.reset(target, { confirmed: resetLoss(plan, 'mixed') });
    expect(result.mode).toBe('mixed');
    expect(head()).toBe(target);
    expect(files()).toEqual(before.files);
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('hard refuses unless every lost file and commit is confirmed; nothing changes', async () => {
    const target = everyKind();
    const before = state();
    const plan = await actions.planReset(target);
    const loss = resetLoss(plan, 'hard');
    for (const confirmed of [
      undefined,
      { commits: 1, files: loss.files.filter((file) => file !== 'parent') },
      { commits: 0, files: loss.files },
    ]) {
      const error = await rejection<ResetConfirmationRequired>(
        actions.reset(target, { mode: 'hard', ...(confirmed ? { confirmed } : {}) }),
      );
      expect(error).toBeInstanceOf(ResetConfirmationRequired);
      expect(error.commits).toBe(1);
      expect(error.files).toEqual(loss.files);
    }
    expect(state()).toEqual(before);
  });

  it('hard loses exactly the confirmed files', async () => {
    const target = everyKind();
    const plan = await actions.planReset(target);
    await actions.reset(target, { mode: 'hard', confirmed: resetLoss(plan, 'hard') });
    expect(head()).toBe(target);
    expect(read(repo, 't-untracked.txt')).toBe('target t-untracked.txt\n');
    expect(read(repo, 'dir-file')).toBe('target dir-file\n');
    expect(read(repo, 'parent/child.txt')).toBe('target parent/child.txt\n');
    expect(read(repo, 'gone.txt')).toBeUndefined();
    // What was not in the way survives.
    expect(read(repo, 'free.txt')).toBe('untracked, not in the way\n');
    expect(read(repo, 'free.log')).toBe('ignored, not in the way\n');
    expect(git(repo, 'status', '--porcelain')).toBe('?? free.txt');
  });

  it('needs no confirmation when nothing is lost', async () => {
    const target = head();
    commit(repo, 'a.txt', 'a\n', 'A');
    git(repo, 'branch', 'keep');
    for (const mode of ['soft', 'mixed', 'hard'] as const) {
      git(repo, 'reset', '-q', '--hard', 'keep');
      const plan = await actions.planReset(target);
      expect(needsConfirmation(resetLoss(plan, mode))).toBe(false);
      expect((await actions.reset(target, { mode })).newHead).toBe(target);
    }
  });

  it('resets a detached HEAD and leaves the branches alone', async () => {
    const target = head();
    const tip = commit(repo, 'a.txt', 'a\n', 'A');
    git(repo, 'switch', '-q', '--detach');
    const plan = await actions.planReset(target);
    expect(plan.lostCommits).toBe(0);
    const result = await actions.reset(target, { mode: 'hard', expectedBranch: null });
    expect(result).toEqual({ mode: 'hard', oldHead: tip, newHead: target });
    expect(git(repo, 'rev-parse', 'main')).toBe(tip);
    expect(git(repo, 'status', '--porcelain', '--branch').split('\n')[0]).toMatch(/no branch/);
  });

  it('refuses if HEAD moved or the branch changed since the plan', async () => {
    const target = head();
    commit(repo, 'a.txt', 'a\n', 'A');
    const plan = await actions.planReset(target);
    git(repo, 'switch', '-q', '-c', 'other');
    expect(
      await rejection(actions.reset(target, { expectedHead: plan.head, expectedBranch: 'main' })),
    ).toBeInstanceOf(HeadMoved);
    commit(repo, 'b.txt', 'b\n', 'B');
    expect(await rejection(actions.reset(target, { expectedHead: plan.head }))).toBeInstanceOf(
      HeadMoved,
    );
    expect(git(repo, 'rev-parse', 'other~1')).toBe(plan.head);
  });

  it('refuses an unknown mode', async () => {
    const target = head();
    const mode = 'keep' as 'soft';
    expect((await rejection(actions.reset(target, { mode }))).message).toMatch(/mode/);
  });
});

describe('stash, then reset', () => {
  it('keeps everything but the ignored files in the stash', async () => {
    const target = everyKind();
    const before = state();
    const plan = await actions.planReset(target);
    const result = await actions.reset(target, {
      mode: 'hard',
      stashFirst: true,
      expectedHead: plan.head,
      confirmed: resetLoss(plan, 'hard', true),
    });
    expect(head()).toBe(target);
    const stash = result.stash;
    if (stash === undefined) throw new Error('A stash was expected');
    expect(stash.entry).toBe('stash@{0}');
    expect(stash.subject).toMatch(/historian: before reset to/);
    expect(git(repo, 'stash', 'list', '--format=%H')).toBe(stash.sha);

    // Proof: back to the old HEAD, apply the stash, and everything is as before, except the
    // ignored files in the way, which were confirmed.
    git(repo, 'reset', '-q', '--hard', plan.head);
    git(repo, 'clean', '-q', '-f', '-d');
    git(repo, 'stash', 'apply', '-q', '--index', stash.sha);
    const lost = new Set(EVERY_KIND_HARD.ignored);
    const expected = Object.fromEntries(
      Object.entries(before.files).filter(([path]) => !lost.has(path)),
    );
    expect(files()).toEqual(expected);
    expect(git(repo, 'ls-files', '-s')).toBe(before.index);
  });

  it('refuses if an ignored file in the way was not confirmed', async () => {
    const target = everyKind();
    const before = state();
    const plan = await actions.planReset(target);
    const error = await rejection<ResetConfirmationRequired>(
      actions.reset(target, {
        mode: 'hard',
        stashFirst: true,
        confirmed: { commits: 1, files: ['t-ignored.log'] },
      }),
    );
    expect(error.files).toEqual(resetLoss(plan, 'hard', true).files);
    expect(state()).toEqual(before);
    expect(git(repo, 'stash', 'list')).toBe('');
  });

  it('keeps the staged content of a mixed reset', async () => {
    const target = everyKind();
    const plan = await actions.planReset(target);
    expect(resetLoss(plan, 'mixed', true)).toEqual({ commits: 1, files: [] });
    const result = await actions.reset(target, {
      stashFirst: true,
      confirmed: resetLoss(plan, 'mixed', true),
    });
    const sha = result.stash?.sha ?? '';
    expect(git(repo, 'show', `${sha}^2:partial.txt`)).toBe('v1');
    expect(git(repo, 'show', `${sha}:partial.txt`)).toBe('v2');
  });

  it('resets without a stash when there is nothing to stash', async () => {
    const target = head();
    commit(repo, 'a.txt', 'a\n', 'A');
    git(repo, 'branch', 'keep');
    const result = await actions.reset(target, { mode: 'hard', stashFirst: true });
    expect(result.stash).toBeUndefined();
    expect(head()).toBe(target);
  });

  it('changes nothing if the stash fails', async () => {
    const target = head();
    commit(repo, 'a.txt', 'a\n', 'A');
    write(repo, 'ita.txt', 'intent to add\n');
    git(repo, 'add', '-N', '--', 'ita.txt');
    const before = state();
    const plan = await actions.planReset(target);
    expect(plan.hardLoses.tracked).toEqual(['ita.txt']);
    const error = await rejection(
      actions.reset(target, {
        mode: 'hard',
        stashFirst: true,
        confirmed: resetLoss(plan, 'hard', true),
      }),
    );
    expect(error).toBeInstanceOf(ActionError);
    expect(error.message).toMatch(/Stashing failed; nothing was reset/);
    expect(state()).toEqual(before);
  });
});

describe('special files', () => {
  /** Unresolved `file.txt` after a conflicting `stash pop`, no operation in progress. */
  function unresolved(): string {
    const target = head();
    write(repo, 'file.txt', 'stashed\n');
    git(repo, 'stash', '-q');
    commit(repo, 'file.txt', 'committed\n', 'C');
    gitFails('stash', 'pop');
    return target;
  }

  it('lists unresolved files; soft and a stash refuse them, hard drops them', async () => {
    const target = unresolved();
    expect(await actions.operationState()).toBeUndefined();
    const plan = await actions.planReset(target);
    expect(plan).toMatchObject({
      unresolved: ['file.txt'],
      mixedLoses: ['file.txt'],
      hardLoses: { tracked: ['file.txt'] },
    });
    expect(canStash(plan, 'hard')).toBe(false);
    const before = state();
    const confirmed = { commits: 1, files: ['file.txt'] };
    for (const options of [
      { mode: 'soft' as const, confirmed },
      { mode: 'hard' as const, stashFirst: true, confirmed },
    ]) {
      const error = await rejection(actions.reset(target, options));
      expect(error.message).toMatch(/unresolved conflicts/);
    }
    expect(state()).toEqual(before);
    await actions.reset(target, { mode: 'hard', confirmed });
    expect(read(repo, 'file.txt')).toBe('one\n');
    expect(git(repo, 'ls-files', '-u')).toBe('');
  });

  it('counts a nested repository in the way as not stashable', async () => {
    commit(repo, 'nest', 'tracked file\n', 'N');
    const target = head();
    remove('nest');
    git(repo, 'commit', '-q', '-m', 'rm nest');
    git(repo, 'init', '-q', join(repo, 'nest'));
    write(repo, 'nest/inner.txt', 'inner\n');
    const plan = await actions.planReset(target);
    expect(plan.hardLoses).toEqual({ tracked: [], untracked: [], ignored: ['nest/'] });
    expect(canStash(plan, 'hard')).toBe(false);
    expect(resetLoss(plan, 'hard', true).files).toEqual(['nest/']);
  });

  it('counts a file inside a nested repository as not stashable', async () => {
    commit(repo, 'nest/n.txt', 'tracked file\n', 'N');
    const target = head();
    remove('nest');
    git(repo, 'commit', '-q', '-m', 'rm nest');
    git(repo, 'init', '-q', join(repo, 'nest'));
    write(repo, 'nest/n.txt', 'inner\n');
    expect((await actions.planReset(target)).hardLoses.ignored).toEqual(['nest/n.txt']);
  });

  it('does not count a folder of tracked files in place of a file', async () => {
    commit(repo, 'x', 'file in the target\n', 'X');
    const target = head();
    remove('x');
    commit(repo, 'x/inside.txt', 'tracked\n', 'folder');
    expect((await actions.planReset(target)).hardLoses).toEqual({
      tracked: [],
      untracked: [],
      ignored: [],
    });
  });

  it.runIf(caseInsensitiveFs)('finds an untracked file that differs only in case', async () => {
    commit(repo, 'README.md', 'target\n', 'R');
    const target = head();
    remove('README.md');
    git(repo, 'commit', '-q', '-m', 'rm');
    write(repo, 'readme.md', 'untracked\n');
    expect((await actions.planReset(target)).hardLoses.untracked).toEqual(['readme.md']);
  });

  it('a changed file marked assume-unchanged stops a hard reset; nothing is lost', async () => {
    commit(repo, 'flag.txt', 'target\n', 'F');
    const target = head();
    commit(repo, 'flag.txt', 'head\n', 'G');
    git(repo, 'branch', 'keep');
    write(repo, 'flag.txt', 'local\n');
    git(repo, 'update-index', '--assume-unchanged', '--', 'flag.txt');
    const plan = await actions.planReset(target);
    expect(plan.hardLoses.tracked).toEqual([]);
    const before = state();
    expect(await rejection(actions.reset(target, { mode: 'hard' }))).toBeInstanceOf(GitFailed);
    expect(state()).toEqual(before);
    expect(read(repo, 'flag.txt')).toBe('local\n');
  });
});

describe('DiskPaths', () => {
  it('finds what is in the way, in the spelling on disk', () => {
    write(repo, 'readme.md', 'x');
    write(repo, 'file-not-dir', 'x');
    write(repo, 'dir/sub.txt', 'x');
    const exact = new DiskPaths(repo, false);
    expect(exact.inTheWay('dir/sub.txt')).toBe('dir/sub.txt');
    expect(exact.inTheWay('dir')).toBe('dir');
    expect(exact.inTheWay('file-not-dir/a/b')).toBe('file-not-dir');
    expect(exact.inTheWay('dir/missing')).toBeUndefined();
    expect(exact.inTheWay('missing/x')).toBeUndefined();
    expect(exact.inTheWay('README.md')).toBeUndefined();
    expect(new DiskPaths(repo, true).inTheWay('README.md')).toBe('readme.md');
  });

  it('matches a name stored decomposed (NFD) when the case is ignored, as on macOS', () => {
    const nfd = 'cafe\u0301.txt';
    write(repo, nfd, 'x');
    expect(new DiskPaths(repo, true).inTheWay('Caf\u00e9.txt')).toBe(nfd);
  });
});

describe('resetLoss', () => {
  const plan: ResetPlan = {
    target: 'a'.repeat(40),
    head: 'b'.repeat(40),
    lostCommits: 0,
    hardLoses: { tracked: ['t'], untracked: ['u'], ignored: ['i'] },
    mixedLoses: ['t'],
    unresolved: [],
  };

  it('names what each mode loses', () => {
    expect(resetLoss(plan, 'soft')).toEqual({ commits: 0, files: [] });
    expect(resetLoss(plan, 'mixed')).toEqual({ commits: 0, files: ['t'] });
    expect(resetLoss(plan, 'hard')).toEqual({ commits: 0, files: ['i', 't', 'u'] });
    expect(resetLoss(plan, 'hard', true)).toEqual({ commits: 0, files: ['i'] });
    expect(resetLoss(plan, 'mixed', true)).toEqual({ commits: 0, files: [] });
  });

  it('decides whether a confirmation covers a loss', () => {
    const loss = { commits: 2, files: ['a', 'b'] };
    expect(lossCovered({ commits: 0, files: [] }, undefined)).toBe(true);
    expect(lossCovered(loss, undefined)).toBe(false);
    expect(lossCovered(loss, { commits: 2, files: ['b', 'a', 'c'] })).toBe(true);
    expect(lossCovered(loss, { commits: 1, files: ['a', 'b'] })).toBe(false);
    expect(lossCovered(loss, { commits: 2, files: ['a'] })).toBe(false);
  });

  it('offers a stash only if it saves files', () => {
    expect(canStash(plan, 'hard')).toBe(true);
    expect(
      canStash({ ...plan, hardLoses: { tracked: [], untracked: [], ignored: ['i'] } }, 'hard'),
    ).toBe(false);
    expect(canStash({ ...plan, unresolved: ['t'] }, 'hard')).toBe(false);
  });
});
