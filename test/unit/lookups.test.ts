// Working tree list, "contained in" and "Go to…" against real Git in temporary repositories.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitService } from '../../src/core/gitService';
import { loadUntil, parseContainedIn } from '../../src/core/lookups';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mergeWorkingTree } from '../../src/core/workingTree';
import { commit, git, makeRepos, runner, write, type Repos } from './actionRepo';

let repos: Repos;
let service: GitService;

beforeEach(() => {
  repos = makeRepos();
  service = new GitService(repos.repo, runner);
});

afterEach(() => {
  repos.cleanup();
});

/** `git status --porcelain=v1 -z --untracked-files=all` reduced to the sorted paths. */
function statusPaths(): string[] {
  const out = git(repos.repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all');
  const paths: string[] = [];
  const entries = out.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? '';
    if (entry.length < 4) {
      continue;
    }
    paths.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') {
      i++; // the old path follows as its own entry
    }
  }
  return paths.sort();
}

describe('workingTreeFiles', () => {
  it('is empty for a clean tree', async () => {
    expect(await service.workingTreeFiles()).toEqual([]);
  });

  it('lists staged, unstaged and untracked files like git status, without ignored ones', async () => {
    commit(repos.repo, 'keep.txt', 'k\n');
    commit(repos.repo, 'gone.txt', 'g\n');
    commit(repos.repo, 'old name.txt', 'some longer content\nfor the rename\nto be found\n');
    write(repos.repo, '.gitignore', 'ignored.log\nbuild/\n');
    git(repos.repo, 'add', '.gitignore');
    git(repos.repo, 'commit', '-q', '-m', 'ignore');
    write(repos.repo, 'file.txt', 'changed\n'); // unstaged
    write(repos.repo, 'keep.txt', 'staged\n');
    git(repos.repo, 'add', 'keep.txt'); // staged
    git(repos.repo, 'rm', '-q', 'gone.txt'); // staged delete
    git(repos.repo, 'mv', 'old name.txt', 'new name.txt'); // staged rename
    write(repos.repo, 'new.txt', 'n\n');
    git(repos.repo, 'add', 'new.txt'); // staged add
    write(repos.repo, 'sub/untracked ü.txt', 'u\n');
    write(repos.repo, 'ignored.log', 'x\n');
    write(repos.repo, 'build/out.bin', 'x\n');

    const files = await service.workingTreeFiles();
    expect(files.map((f) => f.path)).toEqual(
      statusPaths().filter((p) => p !== 'ignored.log' && p !== 'build/out.bin'),
    );
    const byPath = new Map(files.map((f) => [f.path, f]));
    expect(byPath.get('file.txt')?.status).toBe('M');
    expect(byPath.get('keep.txt')?.status).toBe('M');
    expect(byPath.get('gone.txt')?.status).toBe('D');
    expect(byPath.get('new.txt')).toEqual({ status: 'A', path: 'new.txt' });
    expect(byPath.get('new name.txt')).toMatchObject({ status: 'R', oldPath: 'old name.txt' });
    expect(byPath.get('sub/untracked ü.txt')).toEqual({
      status: 'A',
      path: 'sub/untracked ü.txt',
      untracked: true,
    });
    expect(byPath.has('ignored.log')).toBe(false);
    expect(byPath.has('build/out.bin')).toBe(false);
  });

  it('limits the list to a path', async () => {
    write(repos.repo, 'file.txt', 'changed\n');
    write(repos.repo, 'dir/a.txt', 'a\n');
    write(repos.repo, 'other/b.txt', 'b\n');
    expect((await service.workingTreeFiles('dir')).map((f) => f.path)).toEqual(['dir/a.txt']);
  });

  it('marks conflicted files as U', async () => {
    git(repos.repo, 'checkout', '-q', '-b', 'topic');
    commit(repos.repo, 'file.txt', 'topic\n');
    git(repos.repo, 'checkout', '-q', 'main');
    commit(repos.repo, 'file.txt', 'main\n');
    expect(() => git(repos.repo, 'merge', 'topic')).toThrow();
    write(repos.repo, 'extra.txt', 'e\n');
    const files = await service.workingTreeFiles();
    expect(files).toEqual(
      [
        { status: 'U', path: 'file.txt' },
        { status: 'A', path: 'extra.txt', untracked: true },
      ].sort((a, b) => (a.path < b.path ? -1 : 1)),
    );
  });

  it('keeps both entries for a file removed from the index but still on disk', async () => {
    commit(repos.repo, 'keep.txt', 'k\n');
    git(repos.repo, 'rm', '-q', '--cached', 'keep.txt');
    const files = await service.workingTreeFiles();
    expect(files).toEqual([
      { status: 'D', path: 'keep.txt' },
      { status: 'A', path: 'keep.txt', untracked: true },
    ]);
  });

  it('skips an untracked nested repository', async () => {
    const nested = join(repos.repo, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q');
    write(repos.repo, 'nested/a.txt', 'a\n');
    git(nested, 'add', 'a.txt');
    git(nested, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
    write(repos.repo, 'plain.txt', 'p\n');
    expect((await service.workingTreeFiles()).map((f) => f.path)).toEqual(['plain.txt']);
    expect(mergeWorkingTree('', '', 'nested/\0')).toEqual([]);
  });

  it('mergeWorkingTree adds a conflicted path missing from the HEAD diff', () => {
    expect(mergeWorkingTree('', 'x.txt\0', '')).toEqual([{ status: 'U', path: 'x.txt' }]);
  });
});

describe('containedIn', () => {
  it('lists branches, remotes and tags that contain the commit', async () => {
    const base = git(repos.repo, 'rev-parse', 'HEAD');
    git(repos.repo, 'tag', 'v1');
    git(repos.repo, 'tag', '-a', '-m', 'annotated', 'v1-annotated');
    commit(repos.repo, 'more.txt', 'm\n');
    git(repos.repo, 'branch', 'feature');
    const tip = git(repos.repo, 'rev-parse', 'HEAD');
    expect(await service.containedIn(base)).toEqual({
      branches: ['feature', 'main'],
      remotes: ['origin/main'],
      tags: ['v1', 'v1-annotated'],
    });
    expect(await service.containedIn(tip)).toEqual({
      branches: ['feature', 'main'],
      remotes: [],
      tags: [],
    });
  });

  it('skips the symbolic remote HEAD', () => {
    expect(
      parseContainedIn('refs/remotes/origin/HEAD\nrefs/remotes/origin/main\nrefs/heads/a'),
    ).toEqual({ branches: ['a'], remotes: ['origin/main'], tags: [] });
  });
});

describe('resolveGoTo', () => {
  it('resolves hash, prefix, branch, tag and HEAD', async () => {
    const first = git(repos.repo, 'rev-parse', 'HEAD');
    git(repos.repo, 'tag', '-a', '-m', 't', 'v1');
    const second = commit(repos.repo, 'two.txt', '2\n');
    git(repos.repo, 'branch', 'feature', first);
    expect(await service.resolveGoTo(second)).toBe(second);
    expect(await service.resolveGoTo(first.slice(0, 8))).toBe(first);
    expect(await service.resolveGoTo('feature')).toBe(first);
    expect(await service.resolveGoTo('v1')).toBe(first); // annotated tag peeled to the commit
    expect(await service.resolveGoTo(' HEAD ')).toBe(second);
  });

  it('rejects unknown input and options', async () => {
    expect(await service.resolveGoTo('nope')).toBeUndefined();
    expect(await service.resolveGoTo('')).toBeUndefined();
    expect(await service.resolveGoTo('--all')).toBeUndefined();
    expect(await service.resolveGoTo('-h')).toBeUndefined();
  });
});

describe('loadUntil', () => {
  async function history(): Promise<string[]> {
    const hashes = [git(repos.repo, 'rev-parse', 'HEAD')];
    for (let i = 0; i < 9; i++) {
      hashes.push(commit(repos.repo, `f${i}.txt`, `${i}\n`));
    }
    return hashes;
  }

  it('reads blocks up to the commit and reports them', async () => {
    const hashes = await history();
    const stream = service.openLog({ skip: 0, allBranches: false });
    let closed = 0;
    const close = stream.close.bind(stream);
    stream.close = () => {
      closed++;
      close();
    };
    const blocks: number[] = [];
    const result = await loadUntil(stream, hashes[0] ?? '', {
      blockSize: 4,
      onBlock: (block) => blocks.push(block.length),
    });
    expect(result.status).toBe('found');
    expect(closed).toBe(0);
    stream.close();
    expect(result.commits).toHaveLength(10);
    expect(blocks).toEqual([4, 4, 2]);
  });

  it('stops at the block that holds the hash', async () => {
    const hashes = await history();
    const stream = service.openLog({ skip: 0, allBranches: false });
    const result = await loadUntil(stream, hashes[7] ?? '', { blockSize: 4 });
    expect(result.status).toBe('found');
    expect(result.commits).toHaveLength(4);
  });

  it('reports a commit that is not in the filtered list', async () => {
    const hashes = await history();
    const stream = service.openLog({ skip: 0, allBranches: false, path: 'f3.txt' });
    const result = await loadUntil(stream, hashes[5] ?? '', { blockSize: 4 });
    expect(result.status).toBe('notInList');
    expect(result.commits).toHaveLength(1);
  });

  it('can be cancelled', async () => {
    const hashes = await history();
    const controller = new AbortController();
    const stream = service.openLog({ skip: 0, allBranches: false });
    let closed = 0;
    const close = stream.close.bind(stream);
    stream.close = () => {
      closed++;
      close();
    };
    const result = await loadUntil(stream, hashes[0] ?? '', {
      blockSize: 2,
      signal: controller.signal,
      onBlock: () => controller.abort(),
    });
    expect(result.status).toBe('cancelled');
    expect(result.commits).toHaveLength(2);
    expect(closed).toBeGreaterThan(0);
  });
});
