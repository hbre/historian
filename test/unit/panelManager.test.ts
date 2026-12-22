// PanelManager with fake panels; config and the GitService connection.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitFailed, NotARepository, type Runner } from '../../src/core/exec';
import { GitService } from '../../src/core/gitService';
import { setLanguage } from '../../src/shared/l10n';
import type { ToWebview } from '../../src/shared/protocol';
import { readConfig, type HistorianConfig } from '../../src/vscode/config';
import { PREVIEW_DELAY_MS } from '../../src/vscode/logPanel';
import {
  createCommitSource,
  PanelManager,
  panelTitle,
  type PanelHandle,
  type PanelManagerDeps,
} from '../../src/vscode/panelManager';

const HASH = 'a'.repeat(40);
const record = `${HASH}\n\nAda\nada@example.com\n1700000000\n\nfirst\0`;

function fakeRunner(reply: (args: readonly string[]) => string | Error): {
  runner: Runner;
  calls: string[][];
} {
  const calls: string[][] = [];
  return {
    calls,
    runner: {
      async run(args) {
        calls.push([...args]);
        const result = reply(args);
        if (result instanceof Error) {
          throw result;
        }
        return Buffer.from(result);
      },
      stream(args) {
        calls.push([...args]);
        let done = false;
        return {
          async read() {
            const result = done ? '' : reply(args);
            done = true;
            if (result instanceof Error) {
              throw result;
            }
            return Buffer.from(result);
          },
          close() {},
        };
      },
    },
  };
}

const gitReply = (args: readonly string[]): string =>
  args.includes('--no-walk=unsorted') ? `${HASH}\n` : record;

function setup(
  config: Partial<HistorianConfig> = {},
  git = fakeRunner(gitReply),
  extra: Partial<PanelManagerDeps> = {},
  inPlace?: boolean,
) {
  const { runner, calls } = git;
  const panels: {
    title: string;
    revealed: number;
    moved: number;
    active: boolean;
    readonly html: string;
    posted: ToWebview[];
    send(message: unknown): void;
    close(): void;
  }[] = [];
  const unhandled: unknown[] = [];
  const manager = new PanelManager({
    createPanel(title) {
      let receive: (message: unknown) => void = () => undefined;
      let disposed: () => void = () => undefined;
      const fake = {
        title,
        revealed: 0,
        moved: 0,
        active: false,
        get html() {
          return handle.webview.html;
        },
        posted: [] as ToWebview[],
        send: (message: unknown) => receive(message),
        close: () => disposed(),
      };
      panels.push(fake);
      const handle: PanelHandle = {
        webview: {
          html: '',
          cspSource: 'csp',
          async postMessage(message: unknown) {
            fake.posted.push(message as ToWebview);
            return true;
          },
          onDidReceiveMessage(listener) {
            receive = listener;
            return { dispose: () => undefined };
          },
        },
        assets: { scriptUri: 's', styleUri: 'c' },
        reveal: () => fake.revealed++,
        get active() {
          return fake.active;
        },
        moveToNewWindow: async () => fake.moved++,
        onDidDispose: (listener) => (disposed = listener),
        dispose: () => fake.close(),
        inPlace,
      };
      return handle;
    },
    createService: (repo) => new GitService(repo, runner),
    config: () => ({ ...readConfig({ get: () => undefined }), ...config }),
    onUnhandled: (message, session) => unhandled.push([message.type, session.repo]),
    ...extra,
  });
  return { manager, panels, calls, unhandled };
}

const displaysOf = (panel: { posted: ToWebview[] }) =>
  panel.posted.flatMap((m) => (m.type === 'display' ? [m.display] : []));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('PanelManager', () => {
  it('titles the panel after the repository or the file', () => {
    expect(panelTitle({ repo: '/x/repo' })).toBe('Log: repo');
    expect(panelTitle({ repo: '/x/repo', path: 'src/a.txt' })).toBe('Log: a.txt');
  });

  it('sends history keys only to the active view', async () => {
    const { manager, panels } = setup();
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/repo', path: 'a' });
    manager.navigateHistory('back');
    expect(panels.flatMap((p) => p.posted.filter((m) => m.type === 'navigateHistory'))).toEqual([]);
    panels[1]!.active = true;
    manager.navigateHistory('forward');
    expect(panels[0]?.posted.some((m) => m.type === 'navigateHistory')).toBe(false);
    expect(panels[1]?.posted.at(-1)).toEqual({ type: 'navigateHistory', direction: 'forward' });
    manager.dispose();
  });

  it('keeps one panel per repository and path until it is closed', async () => {
    const { manager, panels } = setup();
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/repo', path: 'a' });
    expect(panels).toHaveLength(2);
    expect(panels[0]?.revealed).toBe(1);
    expect(panels[0]?.moved).toBe(0);

    panels[0]?.close();
    await manager.show({ repo: '/x/repo' });
    expect(panels).toHaveLength(3);
    manager.dispose();
    await manager.show({ repo: '/x/repo', path: 'a' });
    expect(panels).toHaveLength(4);
  });

  it('reports the open views, but not that all are closed with the extension host', async () => {
    const reported: unknown[] = [];
    const { manager, panels } = setup({}, undefined, {
      onOpenChanged: (open) => reported.push(open),
    });
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/repo', path: 'a' });
    panels[0]?.close();
    const file = { repo: '/x/repo', path: 'a' };
    expect(reported).toEqual([[{ repo: '/x/repo' }], [{ repo: '/x/repo' }, file], [file]]);
    manager.dispose();
    expect(reported).toHaveLength(3);
  });

  it('does not move a view that took the place of another one', async () => {
    const { manager, panels } = setup({ openInNewWindow: true }, undefined, {}, true);
    await manager.show({ repo: '/x/repo' });
    panels[0]?.send({ type: 'ready' });
    await flush();
    expect(panels[0]?.posted.some((m) => m.type === 'commits')).toBe(true);
    expect(panels[0]?.moved).toBe(0);
    manager.dispose();
  });

  it('knows the repositories that have an open view', async () => {
    const { manager, panels } = setup();
    expect(manager.hasRepo('/x/repo')).toBe(false);
    await manager.show({ repo: '/x/repo', path: 'a' });
    expect(manager.hasRepo('/x/repo')).toBe(true);
    expect(manager.hasRepo('/x/rep')).toBe(false);
    panels[0]?.close();
    expect(manager.hasRepo('/x/repo')).toBe(false);
  });

  it('feeds the view from Git with the configured page size', async () => {
    const { manager, panels, calls, unhandled } = setup({ pageSize: 1, openInNewWindow: true });
    await manager.show({ repo: '/x/repo' });
    // A webview that is moved before it runs stays blank.
    expect(panels[0]?.moved).toBe(0);
    panels[0]?.send({ type: 'ready' });
    await flush();
    // The move reloads the webview; that must not move it again.
    panels[0]?.send({ type: 'ready' });
    await flush();
    panels[0]?.send({ type: 'copy', text: 'x' });
    await flush();

    expect(panels[0]?.moved).toBe(1);
    expect(panels[0]?.revealed).toBe(1);
    expect(calls[0]).toContain('--no-walk=unsorted');
    expect(calls[1]).toContain('--stdin');
    expect(panels[0]?.posted[3]).toMatchObject({ type: 'commits', hasMore: true });
    expect(unhandled).toEqual([['copy', '/x/repo']]);
  });

  it('loads and stores the view options per repository', async () => {
    const stored: unknown[] = [];
    const { manager, panels } = setup({}, fakeRunner(gitReply), {
      loadView: (repo) =>
        repo === '/x/repo' ? { noMerges: true, hiddenLabels: ['x' as never] } : {},
      storeView: (repo, view) => stored.push([repo, view]),
    });
    await manager.show({ repo: '/x/repo' });
    panels[0]?.send({ type: 'ready' });
    await flush();
    expect(panels[0]?.posted[2]).toMatchObject({
      type: 'filter',
      view: { noMerges: true, hiddenLabels: [] },
      graph: false,
    });
    const view = {
      firstParent: true,
      noMerges: false,
      labeledOnly: false,
      followRenames: false,
      hiddenLabels: [],
    };
    panels[0]?.send({ type: 'setView', view });
    await flush();
    expect(stored).toEqual([['/x/repo', view]]);
    manager.dispose();
  });

  it('shares the display options between the views of the window', async () => {
    let stored: unknown = { widths: { date: 5 }, hiddenColumns: ['hash', 'x'], gravatar: 'yes' };
    const { manager, panels } = setup({}, undefined, {
      loadDisplay: () => stored,
      storeDisplay: (display) => (stored = display),
    });
    const displays = (i: number) => displaysOf(panels[i]!);
    const loaded = {
      widths: { date: 24 },
      hiddenColumns: ['hash'],
      relativeDates: false,
      gravatar: false,
    };
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/other' });
    // Its page is not ready: it gets the options with its `ready`.
    await manager.show({ repo: '/x/repo', path: 'a' });
    panels[0]?.send({ type: 'ready' });
    panels[1]?.send({ type: 'ready' });
    await flush();
    expect(displays(0)).toEqual([loaded]);
    expect(displays(1)).toEqual([loaded]);

    panels[0]?.send({
      type: 'setDisplay',
      change: { widths: { author: 300, date: null }, hidden: { hash: false }, gravatar: true },
    });
    await flush();
    const changed = { ...loaded, widths: { author: 300 }, hiddenColumns: [], gravatar: true };
    expect(stored).toMatchObject(changed);
    expect(displays(0)).toEqual([loaded]);
    expect(displays(1)).toEqual([loaded, changed]);
    expect(displays(2)).toEqual([]);

    panels[2]?.send({ type: 'ready' });
    await manager.show({ repo: '/x/third' });
    panels[3]?.send({ type: 'ready' });
    await flush();
    expect(displays(1)).toEqual([loaded, changed]);
    expect(displays(2)).toEqual([changed]);
    expect(displays(3)).toEqual([changed]);

    // A closed view gets nothing any more.
    panels[1]?.close();
    panels[0]?.send({ type: 'setDisplay', change: { gravatar: false } });
    await flush();
    expect(displays(1)).toEqual([loaded, changed]);
    expect(displays(2)).toEqual([changed, { ...changed, gravatar: false }]);
    manager.dispose();
  });

  it('keeps and takes over the display options that another window changed', async () => {
    let stored: unknown;
    const store: Partial<PanelManagerDeps> = {
      loadDisplay: () => stored,
      storeDisplay: (display) => (stored = display),
    };
    const a = setup({}, undefined, store);
    const b = setup({}, undefined, store);
    const defaults = { widths: {}, hiddenColumns: [], relativeDates: false, gravatar: false };
    await a.manager.show({ repo: '/x/a' });
    await b.manager.show({ repo: '/x/b' });
    a.panels[0]?.send({ type: 'ready' });
    b.panels[0]?.send({ type: 'ready' });
    await flush();

    // A new log in the second window has the options of the first one, and the open one follows.
    a.panels[0]?.send({
      type: 'setDisplay',
      change: { widths: { author: 300 }, hidden: { hash: true } },
    });
    await b.manager.show({ repo: '/x/b2' });
    b.panels[1]?.send({ type: 'ready' });
    await flush();
    const wide = { ...defaults, widths: { author: 300 }, hiddenColumns: ['hash'] };
    expect(displaysOf(b.panels[1]!)).toEqual([wide]);
    expect(displaysOf(b.panels[0]!)).toEqual([defaults, wide]);

    // A change in the first window, which is outdated now, keeps the one of the second window; the
    // sender learns of it.
    b.panels[0]?.send({ type: 'setDisplay', change: { relativeDates: true } });
    await flush();
    expect(displaysOf(b.panels[0]!)).toHaveLength(2);
    a.panels[0]?.send({ type: 'setDisplay', change: { widths: { date: 90 } } });
    await flush();
    const both = { ...wide, widths: { author: 300, date: 90 }, relativeDates: true };
    expect(stored).toMatchObject(both);
    expect(displaysOf(a.panels[0]!)).toEqual([defaults, both]);
    a.manager.dispose();
    b.manager.dispose();
  });

  it('does not take its own older write for a change of another window', async () => {
    const writes: unknown[] = [];
    let stored: unknown;
    const { manager, panels } = setup({}, undefined, {
      loadDisplay: () => stored,
      storeDisplay: (display) => writes.push((stored = display)),
    });
    await manager.show({ repo: '/x/repo' });
    const send = (hidden: Partial<Record<'graph' | 'author', boolean>>): void =>
      panels[0]!.send({ type: 'setDisplay', change: { hidden } });
    panels[0]!.send({ type: 'ready' });
    send({ graph: true });
    send({ graph: false });
    await flush();
    // VS Code reports the first write back only now, after the second one.
    stored = writes[0];
    send({ author: true });
    await flush();
    expect(stored).toMatchObject({ hiddenColumns: ['author'] });
    expect(displaysOf(panels[0]!)).toHaveLength(1);

    stored = writes[0];
    await manager.show({ repo: '/x/other' });
    panels[1]!.send({ type: 'ready' });
    await flush();
    expect(displaysOf(panels[1]!)).toMatchObject([{ hiddenColumns: ['author'] }]);
    expect(displaysOf(panels[0]!)).toHaveLength(1);
    manager.dispose();
  });

  it('moves after the preview and restarts the walk that the reload interrupts', async () => {
    // Streams that deliver only when the test says so, like a walk through a huge history.
    const walks: { closed: boolean; finish(): void }[] = [];
    const git = fakeRunner(gitReply);
    git.runner.stream = () => {
      let settle: (result: Buffer | Error) => void = () => undefined;
      const output = new Promise<Buffer | Error>((resolve) => (settle = resolve));
      const walk = { closed: false, finish: () => settle(Buffer.from(record)) };
      walks.push(walk);
      return {
        async read() {
          const result = await output;
          if (result instanceof Error) {
            throw result;
          }
          return result;
        },
        close() {
          walk.closed = true;
          settle(new Error('Git call aborted'));
        },
      };
    };
    const { manager, panels } = setup({ openInNewWindow: true }, git);
    vi.useFakeTimers();
    try {
      await manager.show({ repo: '/x/repo' });
      panels[0]?.send({ type: 'ready' });
      await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
      expect(panels[0]?.moved).toBe(1);

      panels[0]?.send({ type: 'ready' });
      await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS);
      expect(walks.map((w) => w.closed)).toEqual([true, false]);
      walks[1]?.finish();
      await vi.advanceTimersByTimeAsync(0);

      expect(panels[0]?.moved).toBe(1);
      expect(panels[0]?.posted.map((m) => m.type)).not.toContain('error');
      const last = panels[0]?.posted.at(-1);
      expect(last).toMatchObject({ type: 'commits', skip: 0 });
      expect(last).not.toHaveProperty('preliminary');
    } finally {
      vi.useRealTimers();
      manager.dispose();
    }
  });
});

describe('createCommitSource', () => {
  it('words Git errors for the user', async () => {
    const { runner } = fakeRunner(() => new NotARepository('fatal: not a git repository'));
    const source = createCommitSource(new GitService('/x/repo', runner));
    await expect(source.loadCommits({ skip: 0, maxCount: 1, allBranches: true })).rejects.toThrow(
      '"/x/repo" is not inside a Git repository.',
    );
  });

  it('returns no hit for an unknown hash', async () => {
    const { runner } = fakeRunner(() => new GitFailed('unknown', [], 1, ''));
    const source = createCommitSource(new GitService('/x/repo', runner));
    expect(await source.findCommit?.('abcd')).toBeUndefined();
  });

  it('returns a hit only if the commit itself touches the path', async () => {
    const other = 'b'.repeat(40);
    const { runner } = fakeRunner((args) => (args.includes('rev-parse') ? `${other}\n` : record));
    const source = createCommitSource(new GitService('/x/repo', runner));
    expect(await source.findCommit?.('bbbb', 'a.txt')).toBeUndefined();
  });
});

describe('language (SPEC F21)', () => {
  afterEach(() => setLanguage('en'));

  const datesOf = (panel: { posted: ToWebview[] }) =>
    panel.posted.flatMap((m) => (m.type === 'init' ? [m.dates] : []));

  it('names the language of the dates only if one was chosen, as of every start of a page', async () => {
    const config: Partial<HistorianConfig> = {};
    const { manager, panels } = setup({}, undefined, {
      config: () => ({ ...readConfig({ get: () => undefined }), ...config }),
    });
    await manager.show({ repo: '/x/repo' });
    panels[0]!.send({ type: 'ready' });
    config.language = 'de';
    panels[0]!.send({ type: 'ready' });
    await flush();
    expect(datesOf(panels[0]!)).toEqual([undefined, 'de']);
  });

  it('loads the pages of all open views again', async () => {
    const { manager, panels } = setup();
    await manager.show({ repo: '/x/repo' });
    await manager.show({ repo: '/x/repo', path: 'a' });
    await manager.show({ repo: '/x/other' });
    panels[2]!.close();
    expect(panels.map((panel) => /<html lang="(.*)">/.exec(panel.html)?.[1])).toEqual([
      'en',
      'en',
      'en',
    ]);
    setLanguage('de');
    manager.reloadPages();
    expect(panels.map((panel) => /<html lang="(.*)">/.exec(panel.html)?.[1])).toEqual([
      'de',
      'de',
      'en',
    ]);
  });
});

describe('readConfig', () => {
  it('reads the settings', () => {
    const values: Record<string, unknown> = {
      defaultDiff: 'external',
      externalDiffTool: ' bc ',
      openInNewWindow: true,
      pageSize: 50,
      worktreeLocation: 'sibling',
      openWorktreeAfterCreate: 'never',
      language: 'de',
    };
    expect(readConfig({ get: (key) => values[key] })).toEqual({
      defaultDiff: 'external',
      externalDiffTool: 'bc',
      openInNewWindow: true,
      pageSize: 50,
      worktreeLocation: 'sibling',
      openWorktreeAfterCreate: 'never',
      language: 'de',
    });
  });

  it('falls back to the defaults for missing or invalid values', () => {
    const defaults = {
      defaultDiff: 'internal',
      externalDiffTool: '',
      openInNewWindow: false,
      pageSize: 500,
      worktreeLocation: 'inside',
      openWorktreeAfterCreate: 'ask',
      language: 'auto',
    };
    expect(readConfig({ get: () => undefined })).toEqual(defaults);
    for (const pageSize of [0, 1.5, -3, '10']) {
      expect(readConfig({ get: (key) => (key === 'pageSize' ? pageSize : 7) })).toEqual(defaults);
    }
  });
});

describe('createCommitSource: one git log per list', () => {
  const query = { skip: 0, maxCount: 2, allBranches: true };

  function walking(total = 10) {
    const opened: { skip: string; closed: boolean }[] = [];
    const runner: Runner = {
      run: async () => Buffer.from(''),
      stream(args) {
        const skip = args.find((a) => a.startsWith('--skip='))?.slice(7) ?? '';
        const state = { skip, closed: false };
        opened.push(state);
        let next = Number(skip);
        return {
          async read(count) {
            const records = Array.from({ length: Math.min(count, total - next) }, () => record);
            next += records.length;
            return Buffer.from(records.join(''));
          },
          close() {
            state.closed = true;
          },
        };
      },
    };
    return { opened, service: new GitService('/x/repo', runner) };
  }

  it('continues the walk for the next block and restarts it otherwise', async () => {
    const { opened, service } = walking();
    const source = createCommitSource(service);
    await source.loadCommits(query);
    await source.loadCommits({ ...query, skip: 2 });
    expect(opened).toHaveLength(1);
    await source.loadCommits({ ...query, skip: 6 });
    await source.loadCommits({ ...query, skip: 8, view: { noMerges: true } });
    await source.loadCommits(query);
    expect(opened.map((o) => o.skip)).toEqual(['0', '6', '8', '0']);
    expect(opened.map((o) => o.closed)).toEqual([true, true, true, false]);
  });

  it('stops Git at the end of the history, on close of the view and when idle', async () => {
    const { opened, service } = walking(3);
    await createCommitSource(service).loadCommits({ ...query, maxCount: 5 });
    expect(opened[0]?.closed).toBe(true);

    const abort = new AbortController();
    await createCommitSource(service, abort.signal).loadCommits(query);
    abort.abort();
    expect(opened[1]?.closed).toBe(true);

    vi.useFakeTimers();
    try {
      const idle = createCommitSource(service, undefined, 1000);
      await idle.loadCommits(query);
      expect(opened[2]?.closed).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(opened[2]?.closed).toBe(true);
      await idle.loadCommits({ ...query, skip: 2 });
      expect(opened[3]?.skip).toBe('2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the walk on cancel; the next block starts a new one', async () => {
    const { opened, service } = walking();
    const source = createCommitSource(service);
    await source.loadCommits(query);
    source.cancel?.();
    expect(opened[0]?.closed).toBe(true);
    await source.loadCommits({ ...query, skip: 2 });
    expect(opened.map((o) => o.skip)).toEqual(['0', '2']);
  });

  it('uses --since only with a Git older than 2.37, asking once', async () => {
    for (const [version, flag] of [
      ['git version 2.36.1\n', '--since=@100'],
      ['git version 2.45.0 (Apple Git-154)\n', '--since-as-filter=@100'],
    ] as const) {
      const { runner, calls } = fakeRunner((args) => (args.includes('version') ? version : record));
      const source = createCommitSource(new GitService('/x/repo', runner));
      const since = { ...query, view: { since: 100, sinceAsFilter: true } };
      await source.preview?.(since);
      await source.preview?.(since);
      expect(calls.filter((c) => c.includes('version'))).toHaveLength(1);
      expect(calls.at(-1)).toContain(flag);
    }
  });

  it('resolves the scope of a filter for the snapshot', async () => {
    const tip = 'c'.repeat(40);
    const { runner, calls } = fakeRunner(() => `${tip}\n`);
    const source = createCommitSource(new GitService('/x/repo', runner));
    const refs = ['refs/heads/a', 'refs/heads/b'];
    expect(await source.snapshot?.({ scope: { kind: 'refs', refs, range: 'exclude' } })).toEqual([
      tip,
      `^${tip}`,
    ]);
    expect(calls.some((c) => c.includes('refs/heads/a^{commit}'))).toBe(true);
  });

  it('asks for the preview in date order', async () => {
    const { runner, calls } = fakeRunner(() => record);
    await createCommitSource(new GitService('/x/repo', runner)).preview?.(query);
    expect(calls[0]).not.toContain('--topo-order');
    expect(calls[0]).toContain('--max-count=2');
  });
});
