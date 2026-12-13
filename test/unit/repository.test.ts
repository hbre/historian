// Path → repository resolution against real Git in a temporary directory.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExecRunner, GitFailed, GitNotFound, NotARepository } from '../../src/core/exec';
import {
  describeError,
  locateTarget,
  OutsideRepository,
  PathNotFound,
  realPath,
  resolveRequest,
} from '../../src/core/repository';

const runner = createExecRunner({
  env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});

// Windows allows file symlinks only with developer mode or administrator rights
const canLinkFiles = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'historian-symlink-'));
  try {
    symlinkSync(join(dir, 'target'), join(dir, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

let tmp: string;
let repo: string;
let plain: string;

beforeAll(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'historian-repo-')));
  repo = join(tmp, 'repo');
  plain = join(tmp, 'plain');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(plain);
  writeFileSync(join(repo, 'src', 'a b.txt'), 'a');
  writeFileSync(join(plain, 'file.txt'), 'x');
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
  symlinkSync(repo, join(tmp, 'link'), 'junction');
  if (canLinkFiles) {
    symlinkSync(join(plain, 'file.txt'), join(repo, 'pointer'));
  }
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('locateTarget', () => {
  it('splits a file into repository root and relative path', async () => {
    expect(await locateTarget(join(repo, 'src', 'a b.txt'), runner)).toEqual({
      repo,
      path: 'src/a b.txt',
    });
    expect(await locateTarget(join(repo, 'src'), runner)).toEqual({ repo, path: 'src' });
    expect(await locateTarget(repo, runner)).toEqual({ repo });
  });

  it('resolves symlinked folders to the real repository', async () => {
    expect(await locateTarget(join(tmp, 'link'), runner)).toEqual({ repo });
    expect(await locateTarget(join(tmp, 'link', 'src', 'a b.txt'), runner)).toEqual({
      repo,
      path: 'src/a b.txt',
    });
  });

  it.skipIf(!canLinkFiles)('keeps a symlinked file as the link itself', async () => {
    expect(await locateTarget(join(repo, 'pointer'), runner)).toEqual({ repo, path: 'pointer' });
  });

  it('handles deleted files and folders', async () => {
    expect(await locateTarget(join(repo, 'gone', 'x.txt'), runner)).toEqual({
      repo,
      path: 'gone/x.txt',
    });
  });

  it('rejects paths without a repository', async () => {
    await expect(locateTarget(join(plain, 'file.txt'), runner)).rejects.toBeInstanceOf(
      NotARepository,
    );
    await expect(locateTarget(plain, runner)).rejects.toBeInstanceOf(NotARepository);
    await expect(locateTarget(join(repo, '.git', 'config'), runner)).rejects.toBeInstanceOf(
      NotARepository,
    );
  });
});

describe('resolveRequest', () => {
  it('returns the real root', async () => {
    expect(await resolveRequest({ repo: join(tmp, 'link') }, runner)).toEqual({ repo });
    expect(await resolveRequest({ repo, path: 'src/a b.txt' }, runner)).toEqual({
      repo,
      path: 'src/a b.txt',
    });
  });

  it('rebases the path if repo is a subfolder', async () => {
    expect(await resolveRequest({ repo: join(repo, 'src'), path: 'a b.txt' }, runner)).toEqual({
      repo,
      path: 'src/a b.txt',
    });
  });

  it('rejects a missing folder, a file, a non-repository and an escaping path', async () => {
    await expect(resolveRequest({ repo: join(tmp, 'nope') }, runner)).rejects.toBeInstanceOf(
      PathNotFound,
    );
    await expect(resolveRequest({ repo: join(plain, 'file.txt') }, runner)).rejects.toBeInstanceOf(
      PathNotFound,
    );
    await expect(resolveRequest({ repo: plain }, runner)).rejects.toBeInstanceOf(NotARepository);
    await expect(resolveRequest({ repo, path: '../plain' }, runner)).rejects.toBeInstanceOf(
      OutsideRepository,
    );
  });

  it('reports a missing git executable', async () => {
    const missing = createExecRunner({ gitPath: join(tmp, 'no-git') });
    await expect(resolveRequest({ repo }, missing)).rejects.toBeInstanceOf(GitNotFound);
  });
});

describe('realPath and describeError', () => {
  it('resolves the existing part of a missing path', () => {
    expect(realPath(join(tmp, 'link', 'no', 'such'))).toBe(join(repo, 'no', 'such'));
  });

  it('words the errors for the user', () => {
    expect(describeError(new GitNotFound(), '/x')).toContain('Git was not found');
    expect(describeError(new NotARepository('fatal: …'), '/x')).toBe(
      '"/x" is not inside a Git repository.',
    );
    expect(describeError(new GitFailed('boom', [], 1, ''), '/x')).toBe('boom');
    expect(describeError('text', '/x')).toBe('text');
  });
});
