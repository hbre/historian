// The app side of the Git runner and of the start (src/app/host), with a fake of the Rust commands.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (args: Record<string, unknown>) => unknown;
const commands = new Map<string, Handler>();
const calls: [string, Record<string, unknown>][] = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    calls.push([command, args]);
    return commands.get(command)?.(args);
  },
}));

const { GitFailed, GitNotFound, NotARepository } = await import('../../src/core/exec');
const { gitRunner } = await import('../../src/app/host/gitRunner');
const { requestedLog, resolveTarget } = await import('../../src/app/host/launch');

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const reject = (error: unknown) => (): never => {
  throw error;
};
const called = (command: string) => calls.filter(([name]) => name === command);

beforeEach(() => {
  commands.clear();
  calls.length = 0;
});

describe('gitRunner', () => {
  it('returns output that decodes like a Buffer', async () => {
    commands.set('git_run', () => bytes('\ufeffä\0'));
    const out = await gitRunner.run(['log'], { cwd: '/repo', input: 'x' });
    expect(out.toString('utf8')).toBe('\ufeffä\0');
    expect(called('git_run')[0]?.[1]).toMatchObject({ args: ['log'], cwd: '/repo', input: 'x' });
  });

  it.each([
    [{ kind: 'notFound' }, GitNotFound],
    [{ kind: 'timeout' }, GitFailed],
    [{ kind: 'failed', code: 1, stderr: 'bad' }, GitFailed],
    [{ kind: 'failed', code: 128, stderr: 'fatal: not a git repository' }, NotARepository],
  ])('maps %j', async (error, type) => {
    commands.set('git_run', reject(error));
    await expect(gitRunner.run(['log'], { cwd: '/repo' })).rejects.toBeInstanceOf(type);
  });

  it('keeps the exit code', async () => {
    commands.set('git_run', reject({ kind: 'failed', code: 1, stderr: '' }));
    await expect(gitRunner.run(['log'], { cwd: '/repo' })).rejects.toMatchObject({ exitCode: 1 });
  });

  it('stops Git when the call is aborted', async () => {
    const abort = new AbortController();
    commands.set('git_run', () => {
      abort.abort();
      throw { kind: 'aborted' };
    });
    await expect(
      gitRunner.run(['log'], { cwd: '/repo', signal: abort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(called('git_stop')[0]?.[1].id).toBe(called('git_run')[0]?.[1].id);
  });

  it('refuses an environment, which Rust would not apply', async () => {
    await expect(gitRunner.run(['log'], { cwd: '/repo', env: { A: 'b' } })).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('reads a stream until it is closed', async () => {
    commands.set('git_read', ({ count }) => bytes('r\0'.repeat(count as number)));
    const stream = gitRunner.stream(['log'], { cwd: '/repo' });
    expect((await stream.read(2)).toString('utf8')).toBe('r\0r\0');
    stream.close();
    stream.close();
    expect(called('git_stop')).toHaveLength(1);
    await expect(stream.read(1)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports a failed start of a stream with the first read', async () => {
    commands.set('git_open', reject({ kind: 'notFound' }));
    const stream = gitRunner.stream(['log'], { cwd: '/repo' });
    await expect(stream.read(1)).rejects.toBeInstanceOf(GitNotFound);
  });
});

describe('launch', () => {
  /** `/link` is a symlink to `/real/repo`, the repository. */
  const real = (path: string): string => path.replace(/^\/link/, '/real/repo').replace(/\/\.$/, '');
  beforeEach(() => {
    commands.set('fs_locate', ({ cwd, target }) => {
      const path = real(
        (target as string).startsWith('/') ? (target as string) : `${cwd}/${target}`,
      );
      return { dir: path.endsWith('.txt') ? path.replace(/\/[^/]*$/, '') : path, path };
    });
    commands.set('git_run', ({ cwd }) => {
      if (!(cwd as string).startsWith('/real/repo')) {
        throw { kind: 'failed', code: 128, stderr: 'fatal: not a git repository' };
      }
      return bytes('/real/repo\n');
    });
  });

  it('finds the repository and the path in it', async () => {
    expect(await resolveTarget('/link', '.')).toEqual({ repo: '/real/repo' });
    expect(await resolveTarget('/link/src', 'a.txt')).toEqual({
      repo: '/real/repo',
      path: 'src/a.txt',
    });
  });

  it('asks for a folder only if it was started without a path outside a repository', async () => {
    commands.set('pick_folder', () => '/link');
    expect(await requestedLog('/', [])).toEqual({ repo: '/real/repo' });
    await expect(requestedLog('/', ['/other'])).rejects.toBeInstanceOf(NotARepository);
    expect(called('pick_folder')).toHaveLength(1);
    commands.set('pick_folder', () => null);
    expect(await requestedLog('/', [])).toBeUndefined();
  });
});
