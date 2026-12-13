// Workspace Trust per repository, and what restricted Git may do (real Git).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExecRunner, GitFailed } from '../../src/core/exec';
import { GitService } from '../../src/core/gitService';
import { createTrustRunner, isInWorkspace, isRepoTrusted } from '../../src/vscode/trust';

const ISOLATED = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

let tmp: string;

beforeAll(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'historian-trust-')));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('trust per repository', () => {
  it('needs a workspace folder that equals the repository, contains it or lies inside it', () => {
    expect(isInWorkspace(['/a/repo'], '/a/repo')).toBe(true);
    expect(isInWorkspace(['/x', '/a'], '/a/repo')).toBe(true);
    expect(isInWorkspace(['/a/repo/sub'], '/a/repo')).toBe(true);
    expect(isInWorkspace(['/a/repo'], '/a/repo2')).toBe(false);
    expect(isInWorkspace(['/a/repo2/sub'], '/a/repo')).toBe(false);
    expect(isInWorkspace([], '/a/repo')).toBe(false);
  });

  it('needs a trusted window as well, and compares real paths', () => {
    const repo = join(tmp, 'repo');
    const link = join(tmp, 'link');
    mkdirSync(repo);
    symlinkSync(repo, link, 'junction');
    const host = (trusted: boolean, folders: string[]) => ({
      isWorkspaceTrusted: () => trusted,
      workspaceFolders: () => folders,
    });
    expect(isRepoTrusted(host(true, [link]), repo)).toBe(true);
    expect(isRepoTrusted(host(false, [repo]), repo)).toBe(false);
    expect(isRepoTrusted(host(true, [join(tmp, 'other')]), repo)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('partial clone with a missing blob', () => {
  let clone: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], {
      env: { ...process.env, ...ISOLATED },
      stdio: ['ignore', 'pipe', 'ignore'],
    });

  beforeAll(() => {
    const origin = join(tmp, 'origin');
    clone = join(tmp, 'clone');
    execFileSync('git', ['init', '-q', origin]);
    writeFileSync(join(origin, 'a.txt'), 'content\n');
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    git(origin, 'add', '-A');
    git(
      origin,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'one',
    );
    git(
      tmp,
      'clone',
      '-q',
      '--no-checkout',
      '--filter=blob:none',
      pathToFileURL(origin).href,
      clone,
    );
    // A repository configuration that overrides the general `protocol.allow`.
    git(clone, 'config', 'protocol.file.allow', 'always');
  });

  it('fetches nothing for an untrusted repository, whatever its configuration allows', async () => {
    const restricted = createTrustRunner(() => false, { env: ISOLATED });
    await expect(new GitService(clone, restricted).showFile('HEAD', 'a.txt')).rejects.toThrow(
      GitFailed,
    );
  });

  it('forbids transports by default', async () => {
    git(clone, 'config', '--unset', 'protocol.file.allow');
    const plain = createExecRunner({ env: ISOLATED });
    await expect(new GitService(clone, plain).showFile('HEAD', 'a.txt')).rejects.toThrow(GitFailed);
  });
});
