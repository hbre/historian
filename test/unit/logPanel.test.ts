import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToHost, ToWebview } from '../../src/shared/protocol';
import type { Commit } from '../../src/shared/types';
import {
  LogPanel,
  buildHtml,
  parseToHost,
  type CommitQuery,
  type CommitSource,
  type PanelWebview,
} from '../../src/vscode/logPanel';

const HASH_LEN = 40;

function hash(i: number): string {
  return i.toString(16).padStart(HASH_LEN, '0');
}

/** Linear history: commit i has commit i+1 as parent. */
function chain(total: number): Commit[] {
  return Array.from({ length: total }, (_, i) => ({
    hash: hash(i),
    parents: i + 1 < total ? [hash(i + 1)] : [],
    author: 'Ada',
    authorEmail: 'ada@example.com',
    authorDate: 1_700_000_000 + i,
    subject: `commit ${i}`,
    refs: [],
  }));
}

interface Fake {
  webview: PanelWebview;
  posted: ToWebview[];
  /** Sends a raw message as if the webview had posted it. */
  receive(raw: unknown): void;
}

function fakeWebview(): Fake {
  const posted: ToWebview[] = [];
  let listener: ((message: unknown) => void) | undefined;
  const webview: PanelWebview = {
    html: '',
    cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
    postMessage(message: unknown) {
      posted.push(message as ToWebview);
      return Promise.resolve(true);
    },
    onDidReceiveMessage(next) {
      listener = next;
      return {
        dispose() {
          listener = undefined;
        },
      };
    },
  };
  return {
    webview,
    posted,
    receive: (raw) => listener?.(raw),
  };
}

function pageSource(total: number): { source: CommitSource; calls: CommitQuery[] } {
  const calls: CommitQuery[] = [];
  const all = chain(total);
  return {
    calls,
    source: {
      async loadCommits(query) {
        calls.push({ ...query });
        return all.slice(query.skip, query.skip + query.maxCount);
      },
    },
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets pending promise continuations run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
}

function makePanel(
  source: CommitSource,
  overrides: { pageSize?: number; path?: string; onUnhandled?: (m: ToHost) => void } = {},
): { fake: Fake; panel: LogPanel } {
  const fake = fakeWebview();
  const panel = new LogPanel({
    webview: fake.webview,
    source,
    repoName: 'historian',
    path: overrides.path,
    pageSize: overrides.pageSize ?? 2,
    assets: { scriptUri: 'https://x/main.js', styleUri: 'https://x/main.css' },
    onUnhandled: overrides.onUnhandled,
    nonce: 'testnonce',
  });
  return { fake, panel };
}

describe('buildHtml (CSP)', () => {
  const html = buildHtml({
    cspSource: 'https://csp.example',
    nonce: 'abc123',
    scriptUri: 'https://x/main.js',
    styleUri: 'https://x/main.css',
  });

  it('sets the content security policy from DESIGN', () => {
    expect(html).toContain(
      `content="default-src 'none'; script-src 'nonce-abc123'; style-src https://csp.example 'unsafe-inline'"`,
    );
  });

  it('uses the nonce on the script and no inline script', () => {
    expect(html).toContain('<script nonce="abc123" src="https://x/main.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*src=)/);
  });

  it('links the stylesheet and contains the toolbar elements', () => {
    expect(html).toContain('<link rel="stylesheet" href="https://x/main.css">');
    for (const id of ['toolbar', 'search', 'scope', 'refresh', 'status', 'error', 'list']) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  it('escapes quotes in attribute values', () => {
    const escaped = buildHtml({
      cspSource: 'x',
      nonce: 'n',
      scriptUri: 'a"b',
      styleUri: 'c',
    });
    expect(escaped).toContain('src="a&quot;b"');
  });
});

describe('parseToHost (validation of webview messages)', () => {
  it('accepts valid messages', () => {
    expect(parseToHost({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseToHost({ type: 'refresh' })).toEqual({ type: 'refresh' });
    expect(parseToHost({ type: 'loadMore', skip: 500 })).toEqual({ type: 'loadMore', skip: 500 });
    expect(parseToHost({ type: 'setScope', allBranches: false })).toEqual({
      type: 'setScope',
      allBranches: false,
    });
    expect(parseToHost({ type: 'search', query: 'x' })).toEqual({ type: 'search', query: 'x' });
    expect(parseToHost({ type: 'selectCommits', hashes: [hash(1)] })).toEqual({
      type: 'selectCommits',
      hashes: [hash(1)],
    });
  });

  it('rejects non-objects and unknown types', () => {
    expect(parseToHost(undefined)).toBeUndefined();
    expect(parseToHost('ready')).toBeUndefined();
    expect(parseToHost({})).toBeUndefined();
    expect(parseToHost({ type: 'deleteEverything' })).toBeUndefined();
  });

  it('rejects malformed fields', () => {
    expect(parseToHost({ type: 'loadMore', skip: -1 })).toBeUndefined();
    expect(parseToHost({ type: 'loadMore', skip: 1.5 })).toBeUndefined();
    expect(parseToHost({ type: 'loadMore', skip: '3' })).toBeUndefined();
    expect(parseToHost({ type: 'setScope', allBranches: 'yes' })).toBeUndefined();
    expect(parseToHost({ type: 'search' })).toBeUndefined();
    expect(parseToHost({ type: 'selectCommits', hashes: [] })).toBeUndefined();
    expect(parseToHost({ type: 'selectCommits', hashes: ['--output=/etc/x'] })).toBeUndefined();
    expect(parseToHost({ type: 'copy' })).toBeUndefined();
    expect(parseToHost({ type: 'compareWorkingTree', hash: 'HEAD' })).toBeUndefined();
  });

  it('validates the file of openDiff', () => {
    const file = { status: 'M', path: 'a.ts' };
    expect(
      parseToHost({ type: 'openDiff', mode: 'internal', left: 'a', right: 'b', file }),
    ).toEqual({ type: 'openDiff', mode: 'internal', left: 'a', right: 'b', file });
    expect(
      parseToHost({
        type: 'openDiff',
        mode: 'internal',
        left: 'a',
        right: 'b',
        file: { status: 'X', path: 'a.ts' },
      }),
    ).toBeUndefined();
    expect(
      parseToHost({ type: 'openDiff', mode: 'shell', left: 'a', right: 'b', file }),
    ).toBeUndefined();
  });
});

describe('LogPanel', () => {
  it('sends init and the first block on ready', async () => {
    const { source, calls } = pageSource(5);
    const { fake, panel } = makePanel(source, { path: 'src' });

    await panel.handleMessage({ type: 'ready' });

    expect(fake.posted[0]).toEqual({
      type: 'init',
      repoName: 'historian',
      path: 'src',
      allBranches: true,
      canWrite: false,
    });
    expect(calls[0]).toMatchObject({ skip: 0, maxCount: 2, allBranches: true, path: 'src' });
    const block = fake.posted[1];
    expect(block).toMatchObject({ type: 'commits', skip: 0, hasMore: true });
    expect(block?.type === 'commits' && block.commits.map((c) => c.hash)).toEqual([
      hash(0),
      hash(1),
    ]);
  });

  it('sends rows for every loaded commit', async () => {
    const { source } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    const block = fake.posted[1];
    expect(block?.type === 'commits' && block.rows).toHaveLength(2);
  });

  it('starts over with an empty search when the webview is reloaded', async () => {
    const { source, calls } = pageSource(3);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'search', query: 'fix' });
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted.filter((m) => m.type === 'init')).toHaveLength(2);
    expect(calls[2]).toMatchObject({ skip: 0, grep: undefined });
  });

  it('puts a commit found by hash first and pages without counting it', async () => {
    const all = chain(6);
    const calls: CommitQuery[] = [];
    const source: CommitSource = {
      async loadCommits(query) {
        calls.push({ ...query });
        return all.slice(query.skip, query.skip + query.maxCount);
      },
      findCommit: async () => all[3],
    };
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'search', query: 'abcd' });
    await panel.handleMessage({ type: 'loadMore', skip: 3 });
    await panel.handleMessage({ type: 'loadMore', skip: 4 });

    expect(calls.slice(1).map((q) => q.skip)).toEqual([0, 2, 4]);
    const shown = fake.posted
      .slice(2)
      .flatMap((m) => (m.type === 'commits' ? m.commits.map((c) => c.hash) : []));
    expect(shown).toEqual([3, 0, 1, 2, 4, 5].map(hash));
  });

  it('does not look up a revision for a plain text search', async () => {
    let lookups = 0;
    const source: CommitSource = {
      loadCommits: async () => [],
      findCommit: async () => {
        lookups++;
        return undefined;
      },
    };
    const { panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'search', query: 'fix' });
    expect(lookups).toBe(0);
  });

  it('explains an empty log, but not an empty search result', async () => {
    const source: CommitSource = { loadCommits: async () => [] };
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted[fake.posted.length - 1]).toEqual({
      type: 'error',
      message: 'This repository has no commits yet.',
    });

    await panel.handleMessage({ type: 'setScope', allBranches: false });
    expect(fake.posted[fake.posted.length - 1]).toEqual({
      type: 'error',
      message: 'The current branch has no commits yet.',
    });

    await panel.handleMessage({ type: 'search', query: 'fix' });
    expect(fake.posted[fake.posted.length - 1]).toMatchObject({ type: 'commits' });
  });

  it('names the path of an empty file log', async () => {
    const source: CommitSource = { loadCommits: async () => [] };
    const { fake, panel } = makePanel(source, { path: 'new.txt' });
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted[fake.posted.length - 1]).toEqual({
      type: 'error',
      message: 'No commits found for "new.txt".',
    });
  });

  it('loads the next block on loadMore with the loaded count as skip', async () => {
    const { source, calls } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    await panel.handleMessage({ type: 'loadMore', skip: 4 });

    expect(calls.map((q) => q.skip)).toEqual([0, 2, 4]);
    const last = fake.posted[fake.posted.length - 1];
    expect(last).toMatchObject({ type: 'commits', skip: 4, hasMore: false });
    expect(last?.type === 'commits' && last.commits).toHaveLength(1);
  });

  it('ignores loadMore with a skip that does not match the loaded count', async () => {
    const { source, calls } = pageSource(5);
    const { panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 10 });
    expect(calls.map((q) => q.skip)).toEqual([0]);
  });

  it('ignores loadMore while a block is in flight', async () => {
    const pending = deferred<Commit[]>();
    const calls: CommitQuery[] = [];
    const source: CommitSource = {
      loadCommits(query) {
        calls.push({ ...query });
        return calls.length === 1 ? Promise.resolve(chain(5).slice(0, 2)) : pending.promise;
      },
    };
    const { panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });

    const first = panel.handleMessage({ type: 'loadMore', skip: 2 });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    expect(calls).toHaveLength(2);
    pending.resolve(chain(5).slice(2, 4));
    await first;
  });

  it('passes the scope to the source and replaces the list on setScope', async () => {
    const { source, calls } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'setScope', allBranches: false });

    expect(calls[1]).toMatchObject({ skip: 0, allBranches: false });
    expect(fake.posted[fake.posted.length - 1]).toMatchObject({ type: 'commits', skip: 0 });
  });

  it('reloads from the top on refresh', async () => {
    const { source, calls } = pageSource(5);
    const { panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    await panel.handleMessage({ type: 'refresh' });
    expect(calls.map((q) => q.skip)).toEqual([0, 2, 0]);
  });

  it('turns a search into grep or author options and skips the graph rows', async () => {
    const { source, calls } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });

    await panel.handleMessage({ type: 'search', query: 'fix' });
    expect(calls[1]).toMatchObject({ skip: 0, grep: 'fix', author: undefined });
    const grepBlock = fake.posted[fake.posted.length - 1];
    expect(grepBlock?.type === 'commits' && grepBlock.rows).toEqual([]);

    await panel.handleMessage({ type: 'search', query: 'author:ada' });
    expect(calls[2]).toMatchObject({ author: 'ada', grep: undefined });
  });

  it('restores the graph rows when the search is cleared', async () => {
    const { source } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'search', query: 'fix' });
    await panel.handleMessage({ type: 'search', query: '' });
    const last = fake.posted[fake.posted.length - 1];
    expect(last?.type === 'commits' && last.rows).toHaveLength(2);
  });

  it('drops a slow response of a superseded search', async () => {
    const slow = deferred<Commit[]>();
    const source: CommitSource = {
      loadCommits(query) {
        if (query.grep === 'slow') {
          return slow.promise;
        }
        return Promise.resolve(chain(5).slice(0, 1));
      },
    };
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });

    const pendingSlow = panel.handleMessage({ type: 'search', query: 'slow' });
    await panel.handleMessage({ type: 'search', query: 'fast' });
    slow.resolve(chain(5).slice(0, 2));
    await pendingSlow;
    await flush();

    const blocks = fake.posted.filter((m) => m.type === 'commits');
    // ready, then only the "fast" search result; the slow response is dropped.
    expect(blocks).toHaveLength(2);
  });

  it('reports a source error and accepts a retry', async () => {
    let fail = true;
    const source: CommitSource = {
      loadCommits: async (query) => {
        if (fail) {
          throw new Error('git log failed');
        }
        return chain(5).slice(query.skip, query.skip + query.maxCount);
      },
    };
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted[fake.posted.length - 1]).toEqual({
      type: 'error',
      message: 'git log failed',
    });

    fail = false;
    await panel.handleMessage({ type: 'refresh' });
    expect(fake.posted[fake.posted.length - 1]).toMatchObject({ type: 'commits', skip: 0 });
  });

  it('forwards messages that are not handled yet', async () => {
    const seen: ToHost[] = [];
    const { source } = pageSource(1);
    const { panel } = makePanel(source, { onUnhandled: (m) => seen.push(m) });
    await panel.handleMessage({ type: 'selectCommits', hashes: [hash(0)] });
    expect(seen).toEqual([{ type: 'selectCommits', hashes: [hash(0)] }]);
  });

  it('ignores invalid messages without calling the source', async () => {
    const { source, calls } = pageSource(5);
    const { fake } = makePanel(source);
    fake.receive({ type: 'loadMore', skip: -1 });
    fake.receive('garbage');
    fake.receive(null);
    await flush();
    expect(calls).toHaveLength(0);
    expect(fake.posted).toHaveLength(0);
  });

  it('routes messages received through the webview listener', async () => {
    const { source } = pageSource(3);
    const { fake } = makePanel(source);
    fake.receive({ type: 'ready' });
    await flush();
    expect(fake.posted.map((m) => m.type)).toEqual(['init', 'commits']);
  });

  it('stops posting after dispose', async () => {
    const { source } = pageSource(5);
    const { fake, panel } = makePanel(source);
    panel.dispose();
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted).toHaveLength(0);
  });
});

describe('delivered commits', () => {
  it('knows only the commits of the current list', async () => {
    const fake = fakeWebview();
    const { source } = pageSource(5);
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'repo',
      pageSize: 2,
      assets: { scriptUri: 's', styleUri: 'c' },
    });
    expect(panel.commit(hash(0))).toBeUndefined();
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    expect(panel.commit(hash(3))).toEqual({ index: 3, pinned: false, refs: [] });
    await panel.handleMessage({ type: 'setScope', allBranches: false });
    expect(panel.commit(hash(3))).toBeUndefined();
    expect(panel.commit(hash(1))).toEqual({ index: 1, pinned: false, refs: [] });
  });
});

describe('parseToHost for the detail area', () => {
  it('accepts the working tree as revision of a file and a commit comparison', () => {
    const open = { type: 'openFileAtRevision', hash: 'WORKTREE', path: 'a' };
    expect(parseToHost(open)).toEqual(open);
    expect(parseToHost({ type: 'compareCommit', hash: hash(1) })).toBeDefined();
    expect(parseToHost({ type: 'compareCommit', hash: 'HEAD' })).toBeUndefined();
  });
});

describe('refresh', () => {
  it('loads as many commits as before in one block, then pages on (SPEC F2.6)', async () => {
    const { source, calls } = pageSource(10);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    await panel.handleMessage({ type: 'loadMore', skip: 4 });
    await panel.handleMessage({ type: 'refresh' });

    expect(calls.at(-1)).toMatchObject({ skip: 0, maxCount: 6 });
    expect(fake.posted.at(-1)).toMatchObject({ type: 'commits', skip: 0, hasMore: true });
    expect(panel.commit(hash(5))).toBeDefined();

    await panel.handleMessage({ type: 'loadMore', skip: 6 });
    expect(calls.at(-1)).toMatchObject({ skip: 6, maxCount: 2 });
  });

  it('reports no more commits if the larger block is not full', async () => {
    let total = 4;
    const { fake, panel } = makePanel({
      loadCommits: async (query) => chain(total).slice(query.skip, query.skip + query.maxCount),
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    total = 3;
    await panel.handleMessage({ type: 'refresh' });
    expect(fake.posted.at(-1)).toMatchObject({ type: 'commits', hasMore: false });
  });
});

describe('snapshot of the start commits', () => {
  it('is taken for every new list and used by its later blocks', async () => {
    const { source, calls } = pageSource(10);
    const scopes: boolean[] = [];
    source.snapshot = async (allBranches) => {
      scopes.push(allBranches);
      return [hash(scopes.length)];
    };
    const { panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    await panel.handleMessage({ type: 'refresh' });
    await panel.handleMessage({ type: 'setScope', allBranches: false });
    await panel.handleMessage({ type: 'search', query: 'fix' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });

    expect(scopes).toEqual([true, true, false, false]);
    expect(calls.map((q) => q.starts?.[0])).toEqual([1, 1, 2, 3, 4, 4].map(hash));
  });
});

describe('LogPanel preview while the topological list is computed', () => {
  function slowSource(total: number) {
    const all = chain(total);
    const real = deferred<Commit[]>();
    const previews: CommitQuery[] = [];
    const source: CommitSource = {
      loadCommits: () => real.promise,
      preview: async (query) => {
        previews.push(query);
        return all.slice(0, query.maxCount).reverse();
      },
    };
    return { all, real, previews, source };
  }

  function panel(source: CommitSource, path?: string) {
    const fake = fakeWebview();
    new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'historian',
      path,
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      previewDelayMs: 100,
    });
    return fake;
  }

  const commitsOf = (fake: Fake) =>
    fake.posted.filter((m): m is Extract<ToWebview, { type: 'commits' }> => m.type === 'commits');

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows the preview after the delay and replaces it with the list', async () => {
    const { all, real, source } = slowSource(2);
    const fake = panel(source);
    fake.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(100);
    expect(commitsOf(fake)).toMatchObject([{ skip: 0, preliminary: true, hasMore: false }]);
    expect(commitsOf(fake)[0]?.commits.map((c) => c.hash)).toEqual([hash(1), hash(0)]);
    fake.receive({ type: 'loadMore', skip: 2 });
    real.resolve(all);
    await vi.advanceTimersByTimeAsync(0);
    expect(commitsOf(fake)).toHaveLength(2);
    expect(commitsOf(fake)[1]).toMatchObject({ skip: 0, hasMore: true, commits: all });
    expect(commitsOf(fake)[1]?.preliminary).toBeUndefined();
  });

  it('shows no preview for a fast list, a path, a search or a refresh', async () => {
    const fast = slowSource(2);
    const first = panel(fast.source);
    fast.real.resolve(fast.all);
    first.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(100);
    first.receive({ type: 'refresh' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fast.previews).toEqual([]);

    const slow = slowSource(2);
    panel(slow.source, 'a.txt').receive({ type: 'ready' });
    panel(slow.source).receive({ type: 'search', query: 'x' });
    await vi.advanceTimersByTimeAsync(100);
    expect(slow.previews).toEqual([]);
  });

  it('drops the preview of a superseded request', async () => {
    const { source, previews } = slowSource(2);
    const fake = panel(source);
    fake.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    fake.receive({ type: 'search', query: 'x' });
    await vi.advanceTimersByTimeAsync(100);
    expect(previews).toHaveLength(1);
    expect(commitsOf(fake)).toEqual([]);
  });

  it('is ready after the preview, once, also across a reload while the list is computed', async () => {
    const all = chain(2);
    const reads: Deferred<Commit[]>[] = [];
    const source: CommitSource = {
      loadCommits: () => {
        reads.push(deferred<Commit[]>());
        return reads[reads.length - 1]?.promise ?? Promise.resolve([]);
      },
      preview: async () => all,
    };
    const fake = fakeWebview();
    const onReady = vi.fn();
    new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'historian',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      previewDelayMs: 100,
      onReady,
    });
    fake.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(onReady).toHaveBeenCalledTimes(1);

    // Moving the panel reloads the webview while the first read is still running.
    fake.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(100);
    reads[0]?.reject(new Error('aborted'));
    reads[1]?.resolve(all);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.posted.map((m) => m.type)).toEqual([
      'init',
      'commits',
      'init',
      'commits',
      'commits',
    ]);
    expect(commitsOf(fake)[2]?.preliminary).toBeUndefined();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('is ready with the error if the first list fails', async () => {
    const fake = fakeWebview();
    const onReady = vi.fn();
    new LogPanel({
      webview: fake.webview,
      source: { loadCommits: () => Promise.reject(new Error('boom')) },
      repoName: 'historian',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      onReady,
    });
    fake.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.posted.at(-1)).toEqual({ type: 'error', message: 'boom' });
    expect(onReady).toHaveBeenCalledTimes(1);
  });
});

describe('writing actions', () => {
  it('validates refAction and fetch', () => {
    const message = { type: 'refAction', action: 'delete', hash: hash(1) };
    expect(parseToHost({ type: 'fetch' })).toEqual({ type: 'fetch' });
    expect(parseToHost(message)).toEqual(message);
    expect(parseToHost({ ...message, ref: { kind: 'branch', name: 'x', extra: 1 } })).toEqual({
      ...message,
      ref: { kind: 'branch', name: 'x' },
    });
    expect(parseToHost({ ...message, action: 'reset' })).toBeUndefined();
    expect(parseToHost({ ...message, hash: '--all' })).toBeUndefined();
    expect(parseToHost({ ...message, ref: { kind: 'note', name: 'x' } })).toBeUndefined();
  });
});
