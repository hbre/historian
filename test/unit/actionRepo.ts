// Temporary repositories with a bare remote for the tests of the writing actions (no network).
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createExecRunner } from '../../src/core/exec';

// Isolated from user and system configuration, fixed identity.
const ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Ada Lovelace',
  GIT_AUTHOR_EMAIL: 'ada@example.com',
  GIT_COMMITTER_NAME: 'Ada Lovelace',
  GIT_COMMITTER_EMAIL: 'ada@example.com',
};

export const runner = createExecRunner({ env: ENV });

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, ...ENV },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\n$/, '');
}

export function write(repo: string, file: string, content: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), content);
}

export function read(repo: string, file: string): string | undefined {
  const path = join(repo, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** Writes `file` and commits it; returns the hash. */
export function commit(repo: string, file: string, content: string, message = file): string {
  write(repo, file, content);
  git(repo, 'add', '--', file);
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

export interface Repos {
  dir: string;
  /** Work tree on `main`, pushed to `remote` as `origin`, with `origin/HEAD`. */
  repo: string;
  /** Bare repository. */
  remote: string;
  cleanup(): void;
}

export function makeRepos(): Repos {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'historian-actions-')));
  const repo = join(dir, 'repo');
  const remote = join(dir, 'remote.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'commit.gpgsign', 'false');
  commit(repo, 'file.txt', 'one\n', 'Initial');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  // On Windows a Git process that was just stopped can still hold its working directory.
  const cleanup = (): void =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return { dir, repo, remote, cleanup };
}
