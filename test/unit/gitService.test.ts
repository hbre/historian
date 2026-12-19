// Integration tests for GitService against the fixture repo (real Git, no VS Code).
// The repo is created per run by test/fixtures/make-repo.sh in a temporary directory.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SH } from './sh';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExecRunner,
  GitFailed,
  GitNotFound,
  NotARepository,
  type Runner,
} from '../../src/core/exec';
import { GitService, parseSearchQuery } from '../../src/core/gitService';
import type { Commit } from '../../src/shared/types';

const MAKE_REPO = fileURLToPath(new URL('../fixtures/make-repo.sh', import.meta.url));
const HEAD_SUBJECT = 'Umlauts „quote“ <tag> & 100% | ✓ 🎉 ; [x] \\ end';

// Isolated from user and system Git configuration (same as the fixture script).
const runner = createExecRunner({
  env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});

let tmp: string;
let repo: string;
let service: GitService;
let all: Commit[];
let main: Commit[];

function subjects(commits: Commit[]): string[] {
  return commits.map((c) => c.subject);
}

function find(commits: Commit[], subject: string): Commit {
  const found = commits.find((c) => c.subject === subject);
  if (found === undefined) {
    throw new Error(`Commit not found: ${subject}`);
  }
  return found;
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'historian-t06-'));
  repo = join(tmp, 'fixture');
  execFileSync(SH, [MAKE_REPO, repo], { stdio: 'ignore' });
  service = new GitService(repo, runner);
  all = await service.loadCommits(0, true);
  main = await service.loadCommits(0, false);
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('parseSearchQuery', () => {
  it('splits author prefix, message text and hash prefix', () => {
    expect(parseSearchQuery('')).toEqual({});
    expect(parseSearchQuery('   ')).toEqual({});
    expect(parseSearchQuery('author: Grace Hopper ')).toEqual({ author: 'Grace Hopper' });
    expect(parseSearchQuery('AUTHOR:ada')).toEqual({ author: 'ada' });
    expect(parseSearchQuery('author:')).toEqual({});
    expect(parseSearchQuery('Octopus')).toEqual({ grep: 'Octopus' });
    expect(parseSearchQuery('abc')).toEqual({ grep: 'abc' });
    expect(parseSearchQuery('ABCDEF0')).toEqual({ grep: 'ABCDEF0', revision: 'abcdef0' });
    expect(parseSearchQuery('author:abcd')).toEqual({ author: 'abcd' });
  });
});

describe('GitService against the fixture repo', () => {
  describe('findRoot', () => {
    it('resolves the repository root from a subfolder', async () => {
      const root = await GitService.findRoot(join(repo, 'src'), runner);
      expect(realpathSync.native(root)).toBe(realpathSync.native(repo));
    });

    it('throws NotARepository outside a repository', async () => {
      const plain = join(tmp, 'plain');
      mkdirSync(plain);
      await expect(GitService.findRoot(plain, runner)).rejects.toBeInstanceOf(NotARepository);
    });

    it('throws GitNotFound if the executable is missing', async () => {
      const missing = createExecRunner({ gitPath: join(tmp, 'no-such-git') });
      await expect(GitService.findRoot(repo, missing)).rejects.toBeInstanceOf(GitNotFound);
    });
  });

  describe('loadCommits', () => {
    it('loads the history of all branches (16 commits, 2 roots)', () => {
      expect(all).toHaveLength(16);
      expect(all.filter((c) => c.parents.length === 0)).toHaveLength(2);
    });

    it('loads only the current branch without the orphan docs branch', () => {
      expect(main).toHaveLength(14);
      expect(main[0]?.subject).toBe(HEAD_SUBJECT);
      expect(main.map((c) => c.subject)).not.toContain('Docs: own root');
    });

    it('maps fields of a commit (author, parents, refs)', () => {
      const head = main[0];
      expect(head?.author).toBe('Ada Lovelace');
      expect(head?.authorEmail).toBe('ada@example.com');
      expect(head?.parents).toHaveLength(1);
      expect(head?.refs).toEqual([{ kind: 'branch', name: 'main', isCurrent: true }]);
      const merge = find(main, "Merge branch 'feature'");
      expect(merge.parents).toHaveLength(2);
      expect(find(all, 'Docs: own root').refs).toEqual([]);
      expect(find(all, 'Octopus branch A').parents).toHaveLength(1);
    });

    it('pages with skip without overlaps', async () => {
      const rest = await service.loadCommits(3, true);
      expect(rest.map((c) => c.hash)).toEqual(all.slice(3).map((c) => c.hash));
    });

    it('filters by path', async () => {
      const commits = await service.loadCommits(0, false, 'src/app.txt');
      // The rename deletes src/app.txt, so it touches the path as well.
      expect(subjects(commits)).toEqual([
        'Rename app.txt to main.txt',
        'Extend app.txt',
        'Initial commit',
      ]);
    });

    it('searches the message case-insensitively and as fixed text', async () => {
      const octopus = await service.loadCommits(0, true, undefined, 'OCTOPUS');
      expect(subjects(octopus).sort()).toEqual([
        'Octopus branch A',
        'Octopus branch B',
        'Octopus merge of octo-a and octo-b',
      ]);
      const special = await service.loadCommits(0, true, undefined, '100%');
      expect(subjects(special)).toEqual([HEAD_SUBJECT]);
    });

    it('searches the author with author:', async () => {
      const grace = await service.loadCommits(0, true, undefined, 'author:Grace Hopper');
      expect(subjects(grace).sort()).toEqual(['Feature: extended', 'Feature: new file']);
    });

    it('returns no commits for a query without hits', async () => {
      expect(await service.loadCommits(0, true, undefined, 'no-such-text-xyz')).toEqual([]);
    });

    it('additionally finds a commit by hash prefix', async () => {
      const head = main[0];
      if (head === undefined) throw new Error('no HEAD commit');
      const prefix = head.hash.slice(0, 8);
      const hits = await service.loadCommits(0, false, undefined, prefix);
      expect(hits.map((c) => c.hash)).toEqual([head.hash]);
    });

    it('returns an empty list for a repository without commits', async () => {
      const empty = join(tmp, 'empty');
      execFileSync('git', ['init', '-q', empty], { stdio: 'ignore' });
      const emptyService = new GitService(empty, runner);
      expect(await emptyService.loadCommits(0, false)).toEqual([]);
      expect(await emptyService.loadCommits(0, true)).toEqual([]);
    });
  });

  describe('snapshot of the start commits', () => {
    const copyRepo = (name: string) => {
      const copy = join(tmp, name);
      execFileSync(SH, [MAKE_REPO, copy], { stdio: 'ignore' });
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          [
            '-C',
            copy,
            '-c',
            'user.name=T',
            '-c',
            'user.email=t@example.com',
            '-c',
            'commit.gpgsign=false',
            ...args,
          ],
          { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
        )
          .toString()
          .trim();
      return { git, service: new GitService(copy, runner) };
    };
    const block = (s: GitService, starts: string[], skip: number, maxCount: number) =>
      s.loadBlock({ skip, maxCount, allBranches: true, starts });

    it.each([true, false])('walks like the log itself (all branches: %s)', async (allBranches) => {
      const starts = await service.startPoints(allBranches);
      expect(await service.loadBlock({ skip: 0, allBranches, starts })).toEqual(
        await service.loadBlock({ skip: 0, allBranches }),
      );
    });

    it('rewrites the parents of a file log', async () => {
      const starts = await service.startPoints(true);
      const query = { skip: 0, allBranches: true, path: 'README.md' };
      expect(await service.loadBlock({ ...query, starts })).toEqual(await service.loadBlock(query));
    });

    it('keeps the blocks stable when commits are made meanwhile', async () => {
      const { git, service: moving } = copyRepo('moving');
      const starts = await moving.startPoints(true);
      const before = await block(moving, starts, 0, 500);
      const first = await block(moving, starts, 0, 3);
      git('commit', '-q', '--allow-empty', '-m', 'made while the view is open');
      const rest = await block(moving, starts, 3, 500);
      expect([...first, ...rest].map((c) => c.hash)).toEqual(before.map((c) => c.hash));
    });

    it('covers a detached HEAD, but not notes', async () => {
      const { git, service: detached } = copyRepo('detached');
      git('checkout', '-q', '--detach');
      git('commit', '-q', '--allow-empty', '-m', 'only on HEAD');
      git('notes', 'add', '-m', 'note');
      const head = git('rev-parse', 'HEAD');
      const starts = await detached.startPoints(true);
      expect(starts).toContain(head);
      expect(starts).not.toContain(git('rev-parse', 'refs/notes/commits'));
      const commits = await block(detached, starts, 0, 500);
      expect(commits[0]?.refs).toContainEqual({ kind: 'head', name: 'HEAD', isCurrent: true });
      expect(await detached.startPoints(false)).toEqual([head]);
    });

    it('is empty without commits, and then the log is not run at all', async () => {
      const empty = join(tmp, 'empty-snapshot');
      execFileSync('git', ['init', '-q', empty], { stdio: 'ignore' });
      const emptyService = new GitService(empty, runner);
      for (const allBranches of [true, false]) {
        const starts = await emptyService.startPoints(allBranches);
        expect(starts).toEqual([]);
        expect(await emptyService.loadBlock({ skip: 0, allBranches, starts })).toEqual([]);
      }
    });

    it('accepts only hashes as start commits', async () => {
      await expect(block(service, ['--all'], 0, 1)).rejects.toThrow('full commit hashes');
    });
  });

  describe('file lists', () => {
    it('reports a pure rename as R with old path and similarity', async () => {
      const rename = find(main, 'Rename app.txt to main.txt');
      expect(await service.filesOfCommit(rename.hash, rename.parents.length > 1)).toEqual([
        { status: 'R', path: 'src/main.txt', oldPath: 'src/app.txt', similarity: 100 },
      ]);
    });

    it('lists all files of the root commit as added', async () => {
      const root = find(all, 'Initial commit');
      const files = await service.filesOfCommit(root.hash, false);
      expect(files.every((f) => f.status === 'A')).toBe(true);
      expect(files.map((f) => f.path).sort()).toEqual(['README.md', 'obsolete.txt', 'src/app.txt']);
    });

    it('compares a merge against its first parent', async () => {
      const merge = find(main, "Merge branch 'feature'");
      expect(await service.filesOfCommit(merge.hash, true)).toEqual([
        { status: 'A', path: 'feature.txt' },
      ]);
    });

    it('lists deletions', async () => {
      const del = find(main, 'Delete obsolete.txt');
      expect(await service.filesOfCommit(del.hash, false)).toEqual([
        { status: 'D', path: 'obsolete.txt' },
      ]);
    });

    it('lists files between two revisions', async () => {
      const v01 = find(all, 'Files with spaces, tab and umlaut');
      const files = await service.filesBetween(v01.hash, main[0]?.hash ?? 'HEAD');
      expect(files).toContainEqual({ status: 'A', path: 'feature.txt' });
      expect(files).toContainEqual({ status: 'A', path: 'logo.bin', binary: true });
      expect(files).toContainEqual({
        status: 'R',
        path: 'src/main.txt',
        oldPath: 'src/app.txt',
        similarity: 100,
      });
    });
  });

  describe('commit details and content', () => {
    it('returns commit details including the full message', async () => {
      const details = await service.commitDetails(main[0]?.hash ?? 'HEAD');
      expect(details.author).toBe('Ada Lovelace');
      expect(details.committerEmail).toBe('ada@example.com');
      expect(details.body).toBe(HEAD_SUBJECT);
      expect(details.parents).toHaveLength(1);
    });

    it('returns the parents of a merge commit', async () => {
      const merge = find(main, "Merge branch 'feature'");
      const details = await service.commitDetails(merge.hash);
      expect(details.parents).toEqual(merge.parents);
    });

    it('reads a text file at a revision', async () => {
      const content = await service.showFile('v0.1', 'obsolete.txt');
      expect(content.toString('utf8')).toBe('to be deleted\n');
    });

    it('keeps binary content byte-exact', async () => {
      const bytes = await service.showFile('main', 'logo.bin');
      expect(
        bytes.equals(
          Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03, 0xff, 0xfe,
          ]),
        ),
      ).toBe(true);
    });

    it('rejects a path that does not exist at the revision', async () => {
      await expect(service.showFile('main', 'missing.txt')).rejects.toBeInstanceOf(GitFailed);
    });
  });

  describe('diff tool configuration', () => {
    it('returns undefined when diff.tool is not set', async () => {
      expect(await service.configuredDiffTool()).toBeUndefined();
    });

    it('returns the configured diff tool', async () => {
      const configured = join(tmp, 'configured');
      execFileSync('git', ['init', '-q', configured], { stdio: 'ignore' });
      appendFileSync(join(configured, '.git', 'config'), '[diff]\n\ttool = meld\n');
      expect(await new GitService(configured, runner).configuredDiffTool()).toBe('meld');
    });

    it.each([
      ['merge.tool only', '[merge]\ntool = kdiff3\n', 'kdiff3'],
      ['diff.tool before merge.tool', '[merge]\ntool = a\n[diff]\ntool = b\n', 'b'],
      ['a GUI tool without guiDefault', '[diff]\nguitool = gui\n', undefined],
      ['guiDefault', '[difftool]\nguiDefault = true\n[diff]\ntool = a\nguitool = gui\n', 'gui'],
    ])('follows the choice of difftool: %s', async (name, config, expected) => {
      const dir = join(tmp, `tool-${name.replace(/\W+/g, '-')}`);
      execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' });
      appendFileSync(join(dir, '.git', 'config'), config);
      expect(await new GitService(dir, runner).configuredDiffTool()).toBe(expected);
    });
  });

  describe('working tree comparison', () => {
    it('reports modified files against the working tree', async () => {
      const copy = join(tmp, 'worktree');
      execFileSync(SH, [MAKE_REPO, copy], { stdio: 'ignore' });
      writeFileSync(join(copy, 'README.md'), 'changed\n');
      const files = await new GitService(copy, runner).filesVsWorktree('HEAD');
      expect(files).toEqual([{ status: 'M', path: 'README.md' }]);
    });
  });

  describe('cancellation and timeout', () => {
    it('rejects immediately if the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        service.loadCommits(0, false, undefined, undefined, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('passes the timeout on to Git', async () => {
      const timeouts: (number | undefined)[] = [];
      const spy: Runner = {
        run: (args, options) => {
          timeouts.push(options?.timeoutMs);
          return runner.run(args, options);
        },
        stream: (args, options) => runner.stream(args, options),
      };
      await new GitService(repo, spy).loadCommits(0, true, undefined, undefined, {
        timeoutMs: 12_345,
      });
      expect(timeouts).not.toHaveLength(0);
      expect(timeouts.every((t) => t === 12_345)).toBe(true);
    });

    it('rejects with GitFailed when the timeout is exceeded', async () => {
      // A process that never ends by itself; a real Git can be faster than any timeout
      const hanging = createExecRunner({ gitPath: process.execPath });
      const call = hanging.run(['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 100 });
      await expect(call).rejects.toBeInstanceOf(GitFailed);
      await expect(call).rejects.toThrow('timed out');
    });
  });
});

describe('GitService.openLog (one walk, read in blocks)', () => {
  it('reads the same commits as the log blocks, block by block', async () => {
    const starts = await service.startPoints(true);
    const log = service.openLog({ skip: 0, allBranches: true, starts });
    const blocks = [await log.read(5), await log.read(5), await log.read(100)];
    log.close();
    expect(blocks.map((b) => b.length)).toEqual([5, 5, all.length - 10]);
    expect(blocks.flat()).toEqual(all);
    expect(await service.openLog({ skip: 14, allBranches: true }).read(100)).toEqual(all.slice(14));
  });

  it('returns nothing for an empty snapshot or an empty repository', async () => {
    const empty = join(tmp, 'empty-stream');
    execFileSync('git', ['init', '--quiet', empty]);
    expect(await service.openLog({ skip: 0, allBranches: true, starts: [] }).read(5)).toEqual([]);
    const other = new GitService(empty, runner);
    expect(await other.openLog({ skip: 0, allBranches: false }).read(5)).toEqual([]);
  });

  it('rejects like a normal call and after close or abort', async () => {
    const plain = join(tmp, 'plain-stream');
    mkdirSync(plain);
    const outside = new GitService(plain, runner).openLog({ skip: 0, allBranches: true });
    await expect(outside.read(1)).rejects.toBeInstanceOf(NotARepository);

    const missing = new GitService(repo, createExecRunner({ gitPath: join(tmp, 'no-git') }));
    await expect(missing.openLog({ skip: 0, allBranches: true }).read(1)).rejects.toBeInstanceOf(
      GitNotFound,
    );

    const closed = service.openLog({ skip: 0, allBranches: true });
    await closed.read(1);
    closed.close();
    await expect(closed.read(1)).rejects.toMatchObject({ name: 'AbortError' });

    const abort = new AbortController();
    const aborted = service.openLog({ skip: 0, allBranches: true }, { signal: abort.signal });
    const pending = aborted.read(5);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const late = service.openLog({ skip: 0, allBranches: true }, { signal: abort.signal });
    await expect(late.read(1)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('delivers a history larger than the pipe buffers', async () => {
    const big = join(tmp, 'long-stream');
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', big]);
    const stream = Array.from(
      { length: 2000 },
      (_, i) =>
        `commit refs/heads/main\ncommitter A <a@x> ${1_700_000_000 + i} +0000\ndata 120\n${'x'.repeat(119)}\n\n`,
    ).join('');
    execFileSync('git', ['-C', big, 'fast-import', '--quiet'], { input: stream });
    const log = new GitService(big, runner).openLog({ skip: 0, allBranches: true });
    let total = 0;
    for (let block = await log.read(300); block.length > 0; block = await log.read(300)) {
      total += block.length;
    }
    log.close();
    expect(total).toBe(2000);
  });
});
