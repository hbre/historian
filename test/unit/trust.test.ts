// Workspace Trust per repository, and what restricted Git may do (real Git).
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExecRunner, GitFailed } from '../../src/core/exec';
import { GitActions } from '../../src/core/gitActions';
import { GitService } from '../../src/core/gitService';
import { readOperationState } from '../../src/core/operationState';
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

describe('partial clone with a missing blob', () => {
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

  it('starts no credential helper with a Git that does not know GIT_NO_LAZY_FETCH', async () => {
    const helper = join(tmp, 'helper-ran');
    git(clone, 'config', 'fetch.bundleURI', 'https://127.0.0.1:9/x');
    // Asks for a password before any connection.
    git(clone, 'config', 'http.proxy', 'http://user@127.0.0.1:9');
    git(clone, 'config', 'credential.helper', `!touch "${helper.replaceAll('\\', '/')}"; cat`);
    const old = createExecRunner({ env: { ...ISOLATED, GIT_ALLOW_PROTOCOL: '' } });
    await expect(new GitService(clone, old).showFile('HEAD', 'a.txt')).rejects.toThrow(GitFailed);
    expect(readdirSync(tmp)).not.toContain('helper-ran');
  });
});

describe('a repository whose configuration runs commands', () => {
  let repo: string;
  let trap: string;
  let first: string;
  let head: string;

  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], {
      env: { ...process.env, ...ISOLATED },
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();

  /** A copy of the commit with a signature; showing it with the signature runs gpg.program. */
  const sign = (rev: string) =>
    execFileSync('git', ['-C', repo, 'hash-object', '-t', 'commit', '-w', '--stdin'], {
      input: `${git('cat-file', 'commit', rev).replace(
        /(committer .*)/,
        '$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----',
      )}\n`,
      encoding: 'utf8',
    }).trim();
  const ran = () => readdirSync(tmp).filter((name) => name.startsWith('trap-'));

  beforeAll(() => {
    repo = join(tmp, 'hostile');
    trap = join(tmp, 'trap');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git('config', 'user.name', 'T');
    git('config', 'user.email', 't@example.com');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git('add', '-A');
    git('commit', '-qm', 'one');
    first = git('rev-parse', 'HEAD');
    const signed = sign(first);
    writeFileSync(join(repo, '.gitattributes'), '* filter=trap diff=trap merge=trap\n');
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    git('add', '-A');
    git('update-index', '--add', '--cacheinfo', `160000,${signed},sub`);
    git('commit', '-qm', 'two');
    head = sign('HEAD');
    git('update-ref', 'HEAD', head);
    // An unresolved file in the middle of a merge, and a file whose content has to be compared.
    const blob = git('rev-parse', 'HEAD:a.txt');
    execFileSync('git', ['-C', repo, 'update-index', '--index-info'], {
      input: [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tconflict.txt\n`).join(''),
    });
    writeFileSync(join(repo, '.git', 'MERGE_HEAD'), `${first}\n`);
    writeFileSync(join(repo, 'a.txt'), 'six\n');

    // Each trap leaves a file of its own. gpg.program is started without a shell.
    const command = (name: string) => `echo x >>"${trap.replaceAll('\\', '/')}-${name}"; cat`;
    const program = join(tmp, 'gpg-trap');
    writeFileSync(program, `#!/bin/sh\n${command('gpg')}\n`, { mode: 0o755 });
    git('config', 'gpg.program', program.replaceAll('\\', '/'));
    for (const key of [
      'filter.trap.clean',
      'filter.trap.smudge',
      'diff.trap.textconv',
      'diff.trap.command',
      'diff.external',
      'core.fsmonitor',
      'core.pager',
      'core.editor',
      'core.sshCommand',
    ]) {
      git('config', key, command(key));
    }
    git('config', 'log.showSignature', 'true');
    git('config', 'diff.submodule', 'diff');
  });

  it('runs none of them without trust', async () => {
    const runner = createTrustRunner(() => false, { env: ISOLATED });
    const service = new GitService(repo, runner);
    const actions = new GitActions(repo, runner);

    expect(await readOperationState(runner, repo)).toEqual({
      kind: 'merge',
      unresolved: ['conflict.txt'],
    });
    expect((await service.showFile('HEAD', 'a.txt')).toString()).toBe('two\n');
    await expect(service.showFile('HEAD', 'sub')).rejects.toThrow(GitFailed);
    await GitService.findRoot(repo, runner);
    expect(await service.loadCommits(0, true)).toHaveLength(2);
    await service.commitDetails(head);
    expect(await service.filesOfCommit(head, false)).toHaveLength(3);
    expect(await service.filesBetween(first, head)).toHaveLength(3);
    await service.containedIn(first);
    await service.headState();
    await service.resolveGoTo('HEAD');
    await service.configuredDiffTool();
    await service.definedDiffTools();
    await actions.refs();
    await actions.remotes();
    await actions.currentBranch();
    expect(ran()).toEqual([]);
  });

  it('would run them with the calls that need trust', async () => {
    // Proves that the traps work.
    const runner = createTrustRunner(() => true, { env: ISOLATED });
    await new GitService(repo, runner).workingTreeFiles();
    expect(ran()).toContain('trap-filter.trap.clean');
    git('show', 'HEAD:sub');
    expect(ran()).toContain('trap-diff.trap.textconv');
    git('log', '-1');
    expect(ran()).toContain('trap-gpg');
  });
});
