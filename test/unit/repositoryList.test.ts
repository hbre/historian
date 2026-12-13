import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExecRunner, GitNotFound, type Runner } from '../../src/core/exec';
import { listRepositories } from '../../src/vscode/repositoryList';

const runner = createExecRunner({
  env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});

describe('listRepositories', () => {
  let root: string;
  let repo: string;

  beforeAll(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'historian-list-')));
    repo = join(root, 'repo');
    mkdirSync(join(repo, 'sub'), { recursive: true });
    mkdirSync(join(root, 'plain'));
    execFileSync('git', ['init', '-q', repo]);
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('returns each repository once and skips other folders', async () => {
    const folders = [join(root, 'plain'), join(repo, 'sub'), repo];
    expect(await listRepositories(folders, runner)).toEqual([repo]);
  });

  it('is empty without folders', async () => {
    expect(await listRepositories([], runner)).toEqual([]);
  });

  it('passes on other errors', async () => {
    const failing: Runner = { ...runner, run: () => Promise.reject(new GitNotFound()) };
    await expect(listRepositories([repo], failing)).rejects.toBeInstanceOf(GitNotFound);
  });
});
