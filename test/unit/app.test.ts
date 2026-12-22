// The app side of the Git runner and of the start (src/app/host), with a fake of the Rust commands.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../src/shared/l10n';

type Handler = (args: Record<string, unknown>) => unknown;
const commands = new Map<string, Handler>();
const calls: [string, Record<string, unknown>][] = [];

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    calls.push([command, args]);
    return commands.get(command)?.(args);
  },
}));

// As in the bundle of the host (esbuild.app.mjs): `/` on every platform
vi.mock('node:path', () => import('../../src/app/shims/path'));

const { GitFailed, GitNotFound, NotARepository } = await import('../../src/core/exec');
const { gitRunner } = await import('../../src/app/host/gitRunner');
const { needsTrust, RepoTrust } = await import('../../src/app/host/trust');
const { DiffWindow } = await import('../../src/app/host/diffWindow');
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
afterEach(() => setLanguage('en'));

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

  it.each([
    [{ kind: 'notFound' }, 'Git wurde nicht gefunden.'],
    [{ kind: 'missingDirectory' }, 'Der Arbeitsordner existiert nicht: /repo'],
    [{ kind: 'timeout' }, 'Zeitüberschreitung beim Git-Aufruf: git log -1'],
    [{ kind: 'limit' }, 'Die Ausgabe von Git ist größer als 67108864 Bytes: git log -1'],
    [{ kind: 'readFailed', reason: 'x' }, 'Die Ausgabe von Git konnte nicht gelesen werden: x'],
    [{ kind: 'untrusted' }, 'Das Repository ist nicht vertrauenswürdig: /repo'],
  ])('words %j in the current language', async (error, message) => {
    setLanguage('de');
    commands.set('git_run', reject(error));
    await expect(gitRunner.run(['log', '-1'], { cwd: '/repo' })).rejects.toThrow(message);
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

describe('RepoTrust', () => {
  it('asks once per repository and remembers the answer', async () => {
    commands.set('trust_get', () => null);
    commands.set('trust_ask', () => false);
    const changed = vi.fn();
    const trust = new RepoTrust(changed);
    await trust.load('/repo');
    expect(trust.isTrusted('/repo')).toBe(false);
    await trust.askOnce('/repo');
    await trust.askOnce('/repo');
    expect(called('trust_ask')).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('does not ask again after a stored answer, unless it is told to', async () => {
    commands.set('trust_get', () => true);
    commands.set('trust_ask', () => false);
    const changed = vi.fn();
    const trust = new RepoTrust(changed);
    await trust.load('/repo');
    await trust.askOnce('/repo');
    expect(trust.isTrusted('/repo')).toBe(true);
    expect(trust.isTrusted('/other')).toBe(false);
    expect(await trust.ask('/repo')).toBe(false);
    expect(trust.isTrusted('/repo')).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith('/repo');
  });

  it('does not trust if the answer could not be stored', async () => {
    commands.set('trust_get', () => true);
    commands.set('trust_ask', reject('The answer could not be stored'));
    const changed = vi.fn();
    const trust = new RepoTrust(changed);
    await trust.load('/repo');
    await expect(trust.ask('/repo')).rejects.toBe('The answer could not be stored');
    expect(trust.isTrusted('/repo')).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith('/repo');
  });

  it('shows one question at a time', async () => {
    commands.set('trust_ask', () => true);
    const trust = new RepoTrust(() => undefined);
    expect(await Promise.all([trust.ask('/repo'), trust.ask('/repo')])).toEqual([true, true]);
    expect(called('trust_ask')).toHaveLength(1);
  });

  it('knows which messages can run configured commands', () => {
    const file = { status: 'M' as const, path: 'a' };
    const diff = (mode: 'internal' | 'external') =>
      needsTrust({ type: 'openDiff', mode, left: 'a', right: 'b', file });
    expect([diff('external'), diff('internal')]).toEqual([true, false]);
    expect(needsTrust({ type: 'selectWorkingTree' })).toBe(true);
    expect(needsTrust({ type: 'refresh' })).toBe(false);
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

  it('takes a link as itself, unless only its destination is in a repository', async () => {
    const found: Record<string, unknown> = {
      '/home/link': { dir: '/home', path: '/home/link', linked: '/real/repo/src' },
      '/home/.zshrc': { dir: '/home', path: '/home/.zshrc', linked: '/real/repo/zshrc' },
      '/real/repo/tracked': { dir: '/real/repo', path: '/real/repo/tracked', linked: '/other' },
      '/real/repo/src': { dir: '/real/repo/src', path: '/real/repo/src' },
      '/real/repo/zshrc': { dir: '/real/repo', path: '/real/repo/zshrc' },
      '/real/repo': { dir: '/real/repo', path: '/real/repo' },
    };
    commands.set('fs_locate', ({ target }) => found[target as string]);
    expect(await resolveTarget('/', '/home/link')).toEqual({ repo: '/real/repo', path: 'src' });
    expect(await resolveTarget('/', '/home/.zshrc')).toEqual({ repo: '/real/repo', path: 'zshrc' });
    expect(await resolveTarget('/', '/real/repo/tracked')).toEqual({
      repo: '/real/repo',
      path: 'tracked',
    });
  });

  it('asks for a folder only if it was started without a path outside a repository', async () => {
    const none = () => Promise.resolve(false);
    commands.set('pick_folder', () => '/link');
    expect(await requestedLog('/', [], none)).toEqual({ repo: '/real/repo' });
    await expect(requestedLog('/', ['/other'], none)).rejects.toBeInstanceOf(NotARepository);
    expect(called('pick_folder')).toHaveLength(1);
    // The error names the chosen folder, not the one of the start.
    commands.set('pick_folder', () => '/other');
    await expect(requestedLog('/', [], none)).rejects.toThrow(
      '"/other" is not inside a Git repository.',
    );
    commands.set('pick_folder', () => null);
    expect(await requestedLog('/', [], none)).toBeUndefined();
    // With known repositories the start window takes the place of the dialog.
    const asked = called('pick_folder').length;
    expect(await requestedLog('/', [], () => Promise.resolve(true))).toBeUndefined();
    expect(called('pick_folder')).toHaveLength(asked);
  });
});

describe('DiffWindow', () => {
  const appearance = {
    type: 'appearance' as const,
    appearance: { fontFamily: '', fontSize: 13, editorFontFamily: '', editorFontSize: 12 },
  };
  const content = (path: string) => ({
    title: path,
    repo: `/repo/${path}`,
    message: { type: 'document' as const, document: { path, text: '' } },
  });
  const posted = () =>
    called('view_post').map(([, { message }]) => {
      const { type, document } = message as { type: string; document?: { path: string } };
      return document?.path ?? type;
    });

  it('waits for the page, also after it was loaded again', async () => {
    const window = new DiffWindow(() => appearance);
    await window.show(async () => content('a'));
    expect(posted()).toEqual([]);
    await window.loaded();
    expect(posted()).toEqual(['appearance', 'a']);
    await window.show(async () => content('b'));
    expect(posted()).toEqual(['appearance', 'a', 'b']);
    await window.loaded();
    expect(posted().slice(3)).toEqual(['appearance', 'b']);
    window.closed();
    await window.show(async () => content('c'));
    expect(posted()).toHaveLength(5);
    expect(window.repo).toBe('/repo/c');
  });

  it('keeps the newest request if an older one takes longer', async () => {
    const window = new DiffWindow(() => appearance);
    await window.loaded();
    let finish: (value: ReturnType<typeof content>) => void = () => undefined;
    const slow = window.show(() => new Promise((resolve) => (finish = resolve)));
    await window.show(async () => content('new'));
    finish(content('old'));
    await slow;
    expect(posted()).toEqual(['appearance', 'new']);
    expect(called('view_open').map(([, { title }]) => title)).toEqual(['new']);
  });

  it('shows its content again in the page of another language', async () => {
    const window = new DiffWindow(() => appearance);
    setLanguage('de');
    await window.reloadPage();
    expect(called('view_load')).toEqual([]);
    setLanguage('en');
    await window.show(async () => content('a'));
    await window.loaded();
    setLanguage('de');
    await window.reloadPage();
    expect(called('view_open').map(([, args]) => args.page)).toEqual(['diff.html']);
    expect(called('view_load').map(([, args]) => args)).toEqual([
      { label: 'diff', page: 'diff.de.html', title: 'a' },
    ]);
    // Until the page is there, the old one gets nothing.
    await window.show(async () => content('b'));
    expect(posted()).toEqual(['appearance', 'a']);
    await window.loaded();
    expect(posted().slice(2)).toEqual(['appearance', 'b']);
  });
});
