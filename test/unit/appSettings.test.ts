// Settings of the app and its external diff tools; the tools are started by real Git.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KNOWN_TOOLS, toolOptions, type KnownTool } from '../../src/core/diffTools';
import { difftoolFile } from '../../src/core/gitArgs';
import { GitService } from '../../src/core/gitService';
import { DEFAULTS, parseSettings } from '../../src/app/settings';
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

const { launchOptions, toolChoices } = await import('../../src/app/host/diffTools');
const { SettingsStore } = await import('../../src/app/host/settingsStore');
const { SettingsWindow } = await import('../../src/app/host/settingsWindow');
const { withoutTrust } = await import('../../src/app/host/trust');

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const called = (command: string) =>
  calls.filter(([name]) => name === command).map(([, args]) => args);

/** `git config` finds these tools; `diff.tool` is `configured`. */
function gitConfig(defined: string[], configured?: string): void {
  commands.set('git_run', ({ args }) => {
    const out = (args as string[]).includes('--name-only')
      ? defined.map((name) => `difftool.${name}.cmd\0`).join('')
      : configured === undefined
        ? ''
        : `diff.tool\n${configured}\0`;
    if (out === '') {
      throw { kind: 'failed', code: 1, stderr: '' };
    }
    return bytes(out);
  });
}

function installed(...programs: string[]): void {
  commands.set('fs_programs', ({ names }) =>
    (names as string[]).map((name) => (programs.includes(name) ? `/found/${name}` : null)),
  );
}

beforeEach(() => {
  commands.clear();
  calls.length = 0;
});
afterEach(() => setLanguage('en'));

describe('parseSettings', () => {
  it('has a default for everything', () => {
    expect(parseSettings(null)).toEqual(DEFAULTS);
    expect(parseSettings({ theme: 1, fontSize: '13', unknown: true })).toEqual(DEFAULTS);
  });

  it('takes valid values and keeps the others', () => {
    const before = parseSettings({ theme: 'dark', fontSize: 14, externalDiffTool: 'bc' });
    expect(before).toEqual({ ...DEFAULTS, theme: 'dark', fontSize: 14, externalDiffTool: 'bc' });
    const after = parseSettings(
      { theme: 'pink', fontSize: 17, editorFontFamily: " 'Fira Code', Menlo ", pageSize: 100 },
      before,
    );
    expect(after).toEqual({ ...before, editorFontFamily: "'Fira Code', Menlo", pageSize: 100 });
  });

  it('takes only a known language', () => {
    const before = parseSettings({ language: 'de' });
    expect(before).toEqual({ ...DEFAULTS, language: 'de' });
    expect(parseSettings({ language: 'xx' }, before).language).toBe('de');
    expect(parseSettings({ language: 'auto' }, before).language).toBe('auto');
    expect(parseSettings({ language: 'constructor' }).language).toBe('auto');
  });

  it('can go back to the Git configuration and the default font', () => {
    const before = parseSettings({ externalDiffTool: 'bc', fontFamily: 'Arial' });
    expect(parseSettings({ externalDiffTool: '', fontFamily: '' }, before)).toEqual(DEFAULTS);
  });

  it.each(['../x', 'a b', '-c', 'a/b', "x'"])('refuses the tool name %j', (externalDiffTool) => {
    expect(parseSettings({ externalDiffTool }).externalDiffTool).toBe('');
  });

  it.each(["'Fira Code', Menlo", "'M+ 1m'", '"Foo (Bar)"', 'Ubuntu Mono'])(
    'takes the font %j',
    (font) => {
      expect(parseSettings({ fontFamily: font }).fontFamily).toBe(font);
    },
  );

  it.each(['url(x)', 'a; color: red', 'a}', 'x'.repeat(201), "'Menlo", 'x"', 'Menlo,'])(
    'refuses the font %j',
    (font) => {
      expect(parseSettings({ fontFamily: font }).fontFamily).toBe('');
    },
  );
});

describe('SettingsStore', () => {
  it('stores all settings after a change, one after the other', async () => {
    commands.set('settings_get', () => ({ theme: 'light', pageSize: -1 }));
    const store = new SettingsStore();
    await store.load();
    expect(store.current).toEqual({ ...DEFAULTS, theme: 'light' });
    await Promise.all([store.update({ fontSize: 15 }), store.update({ theme: 'dark' })]);
    expect(called('settings_set')).toEqual([
      { settings: { ...DEFAULTS, theme: 'light', fontSize: 15 } },
      { settings: { ...DEFAULTS, theme: 'dark', fontSize: 15 } },
    ]);
  });

  it('ignores values that are not valid', async () => {
    const store = new SettingsStore();
    await store.update({ fontSize: 99, externalDiffTool: '../x', theme: 'dark' });
    expect(store.current).toEqual({ ...DEFAULTS, theme: 'dark' });
    expect(called('settings_set')).toEqual([{ settings: { ...DEFAULTS, theme: 'dark' } }]);
  });

  it('reports a failure and stores the next change', async () => {
    const store = new SettingsStore();
    commands.set('settings_set', () => {
      throw 'disk full';
    });
    await expect(store.update({ fontSize: 15 })).rejects.toBe('disk full');
    commands.delete('settings_set');
    await store.update({ theme: 'dark' });
    expect(called('settings_set').at(-1)).toEqual({
      settings: { ...DEFAULTS, theme: 'dark', fontSize: 15 },
    });
  });
});

describe('SettingsWindow', () => {
  it('shows the notice until a tool is chosen', async () => {
    gitConfig([]);
    installed('code');
    const store = new SettingsStore();
    const window = new SettingsWindow({
      current: () => store.current,
      change: (changes) => void store.update(changes),
      onError: (error) => expect.unreachable(String(error)),
    });
    const posted = () => called('view_post').map(({ message }) => message);
    const notice = expect.stringContaining('No external diff tool is configured.') as string;
    await window.open('settings.noTool');
    expect(posted()).toMatchObject([
      { type: 'settings', notice, settings: DEFAULTS },
      { type: 'tools', tools: [{ name: 'vscode', filesOnly: true }] },
    ]);
    window.receive({ type: 'change', settings: { fontSize: 14 } });
    window.receive({ type: 'change', settings: { externalDiffTool: 'vscode' } });
    window.receive({ type: 'other', settings: { fontSize: 11 } });
    await vi.waitFor(() => expect(posted()).toHaveLength(4));
    expect(posted().slice(2)).toMatchObject([
      { notice, settings: { fontSize: 14 } },
      { notice: undefined, settings: { fontSize: 14, externalDiffTool: 'vscode' } },
    ]);
  });

  it('shows the texts of the host in the language of its page', async () => {
    gitConfig(['mine']);
    installed();
    const window = new SettingsWindow({
      current: () => DEFAULTS,
      change: () => undefined,
      onError: (error) => expect.unreachable(String(error)),
    });
    await window.open('settings.noTool');
    calls.length = 0;
    setLanguage('de');
    await window.reloadPage();
    expect(called('view_load')).toEqual([
      { label: 'settings', page: 'settings.de.html', title: 'Einstellungen' },
    ]);
    window.receive({ type: 'ready' });
    await vi.waitFor(() => expect(called('view_post')).toHaveLength(2));
    expect(called('view_post').map(({ message }) => message)).toMatchObject([
      { notice: expect.stringContaining('Es ist kein externes Diff-Tool konfiguriert.') },
      { tools: [{ name: 'mine', label: 'mine (in Git definiert)' }] },
    ]);
  });
});

describe('diff tools of the app', () => {
  it('offers what is installed and what Git defines, once each', async () => {
    gitConfig(['mine', 'bc', 'not a name'], 'mine');
    installed('bcomp', 'bcompare', '/Applications/kdiff3.app/Contents/MacOS/kdiff3');
    const { tools, configured } = await toolChoices();
    expect(tools.map(({ name }) => name)).toEqual(['bc', 'kdiff3', 'mine']);
    expect(configured).toBe('mine');
  });

  it('offers nothing if there is nothing', async () => {
    gitConfig([]);
    installed();
    expect(await toolChoices()).toEqual({ tools: [], configured: undefined });
  });

  it('tells Git where the chosen tool is', async () => {
    gitConfig([]);
    installed('bcompare');
    expect(await launchOptions('bc', '/repo')).toEqual(['-c', 'difftool.bc.path=/found/bcompare']);
    expect(await launchOptions('meld', '/repo')).toEqual([]);
    expect(await launchOptions('', '/repo')).toEqual([]);
  });

  it('leaves a tool that Git defines as it is', async () => {
    gitConfig(['bc']);
    installed('bcomp');
    expect(await launchOptions('bc', '/repo')).toEqual([]);
  });

  it('shows the internal diff on a double-click without trust', () => {
    const file = { status: 'M' as const, path: 'a' };
    const diff = (mode: 'external' | 'default') =>
      ({ type: 'openDiff', mode, left: 'a', right: 'b', file }) as const;
    expect(withoutTrust(diff('default'))).toEqual({ ...diff('default'), mode: 'internal' });
    expect(withoutTrust(diff('external'))).toEqual(diff('external'));
    expect(withoutTrust({ type: 'refresh' })).toEqual({ type: 'refresh' });
  });
});

// A fake tool is a shell script.
describe.skipIf(process.platform === 'win32')('git difftool', () => {
  const folder = mkdtempSync(join(tmpdir(), "historian it's a tool-"));
  const repo = join(folder, 'repo');
  const program = join(folder, 'my $HOME "tool"');
  const seen = join(folder, 'seen');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

  beforeAll(() => {
    mkdirSync(repo);
    git('init', '--quiet');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    for (const text of ['old', 'new']) {
      writeFileSync(join(repo, 'a.txt'), text);
      git('add', '.');
      git('commit', '--quiet', '-m', text);
    }
    // Writes its options and the contents of the two files.
    writeFileSync(
      program,
      `#!/bin/sh\nfor arg; do if [ -f "$arg" ]; then cat "$arg"; else printf %s "$arg"; fi; echo; done >"${seen}"\n`,
    );
    chmodSync(program, 0o755);
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  const known = (name: string) => KNOWN_TOOLS.find((tool) => tool.name === name) as KnownTool;

  it.each([
    ['bc', ['old', 'new']],
    ['vscode', ['--wait', '--diff', 'old', 'new']],
    ['kaleidoscope', ['--partial-changeset', '--path', 'new', '--', 'old', 'new']],
    ['p4merge', ['old', 'new']],
    ['meld', ['old', 'new']],
    ['opendiff', ['old', 'new']],
  ])('starts %s', (name, expected) => {
    rmSync(seen, { force: true });
    const [from, to] = [git('rev-parse', 'HEAD^'), git('rev-parse', 'HEAD')];
    git(...toolOptions(known(name), program), ...difftoolFile(from, to, 'a.txt', { tool: name }));
    expect(readFileSync(seen, 'utf8').trim().split('\n')).toEqual(expected);
  });

  it('does not hand the restrictions of the app on to an editor', () => {
    const environment = join(folder, 'environment');
    const printer = join(folder, 'printer');
    writeFileSync(printer, `#!/bin/sh\nenv | grep ^GIT_ >"${environment}"\n`);
    chmodSync(printer, 0o755);
    const options = toolOptions(known('vscode'), printer);
    git(...options, ...difftoolFile('HEAD^1', 'HEAD', 'a.txt', { tool: 'vscode' }));
    const names = readFileSync(environment, 'utf8')
      .split('\n')
      .map((line) => line.split('=')[0]);
    expect(names).toContain('GIT_CONFIG_GLOBAL');
    for (const name of [
      'GIT_CONFIG_PARAMETERS',
      'GIT_LITERAL_PATHSPECS',
      'GIT_DIR',
      'GIT_EXTERNAL_DIFF',
    ]) {
      expect(names).not.toContain(name);
    }
  });

  it('reads the tools that the configuration defines', async () => {
    const service = new GitService(repo);
    git('config', 'difftool.My.Tool.cmd', 'x');
    git('config', 'difftool.My.Tool.path', 'y');
    git('config', 'mergetool.other.cmd', 'x');
    git('config', 'difftool.prompt', 'false');
    const names = await service.definedDiffTools();
    // The configuration of the user can define more.
    expect(names).toEqual(expect.arrayContaining(['My.Tool', 'other']));
    expect(names).not.toContain('prompt');
  });
});
