import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../src/shared/l10n';
import type { ToHost, ToWebview } from '../../src/shared/protocol';
import type {
  Commit,
  DisplayChange,
  DisplayOptions,
  LogFilter,
  ViewOptions,
} from '../../src/shared/types';
import {
  LogPanel,
  buildHtml,
  parseToHost,
  type CommitQuery,
  type CommitSource,
  type PanelWebview,
} from '../../src/vscode/logPanel';

const HASH_LEN = 40;

function setFilter(filter: Partial<LogFilter>) {
  return { type: 'setFilter', filter: { scope: { kind: 'all' }, ...filter } };
}

function search(text: string) {
  return setFilter({ search: { text, field: 'message', regex: false, matchCase: false } });
}

const CURRENT = setFilter({ scope: { kind: 'current' } });

const VIEW: ViewOptions = {
  firstParent: false,
  noMerges: false,
  labeledOnly: false,
  followRenames: false,
  hiddenLabels: [],
};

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
      `content="default-src 'none'; script-src 'nonce-abc123'; style-src https://csp.example 'unsafe-inline'; img-src https://www.gravatar.com"`,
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

  it('has its texts and the language tag in the current language (SPEC F21)', () => {
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('title="Reload the log">Refresh</button>');
    setLanguage('de');
    try {
      const german = buildHtml({ cspSource: 'x', nonce: 'n', scriptUri: 's', styleUri: 'c' });
      expect(german).toContain('<html lang="de">');
      expect(german).toContain('title="Log neu laden">Aktualisieren</button>');
      // Every text of the page comes from the catalog: none is the same in both, except these.
      const texts = (page: string) =>
        [...page.matchAll(/(?:title|aria-label|placeholder)="([^"]*)"|>([^<>]+)</g)]
          .map(([, attribute, content]) => (attribute ?? content ?? '').trim())
          .filter((text) => text !== '');
      const same = texts(german).filter((text) => texts(html).includes(text));
      expect(new Set(same)).toEqual(
        new Set(['Historian', 'Branches', 'Committer', 'Fetch', '⇄', '.*', 'Aa', '←', '→']),
      );
    } finally {
      setLanguage('en');
    }
  });
});

describe('parseToHost (validation of webview messages)', () => {
  it('accepts valid messages', () => {
    expect(parseToHost({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseToHost({ type: 'refresh' })).toEqual({ type: 'refresh' });
    expect(parseToHost({ type: 'loadMore', skip: 500 })).toEqual({ type: 'loadMore', skip: 500 });
    expect(parseToHost(CURRENT)).toEqual(CURRENT);
    expect(parseToHost(search('x'))).toEqual(search('x'));
    expect(parseToHost({ type: 'setView', view: VIEW })).toEqual({ type: 'setView', view: VIEW });
    expect(parseToHost({ type: 'pickRefs' })).toEqual({ type: 'pickRefs' });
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
    expect(parseToHost({ type: 'setFilter' })).toBeUndefined();
    expect(parseToHost(setFilter({ scope: { kind: 'some' } as never }))).toBeUndefined();
    expect(parseToHost(setFilter({ since: '1' as never }))).toBeUndefined();
    expect(
      parseToHost(setFilter({ scope: { kind: 'refs', refs: ['a', 'b', 'c'], range: 'exclude' } })),
    ).toBeUndefined();
    expect(parseToHost(setFilter({ scope: { kind: 'refs', refs: ['--all'] } }))).toBeUndefined();
    expect(parseToHost({ type: 'setView', view: { ...VIEW, noMerges: 1 } })).toBeUndefined();
    expect(
      parseToHost({ type: 'setView', view: { ...VIEW, hiddenLabels: ['x'] } }),
    ).toBeUndefined();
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
      canWrite: false,
    });
    expect(fake.posted[1]).toEqual({
      type: 'display',
      display: { widths: {}, hiddenColumns: [], relativeDates: false, gravatar: false },
    });
    expect(fake.posted[2]).toEqual({
      type: 'filter',
      filter: { scope: { kind: 'all' } },
      view: VIEW,
      graph: true,
    });
    expect(calls[0]).toMatchObject({ skip: 0, maxCount: 2, allBranches: true, path: 'src' });
    const block = fake.posted[3];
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
    const block = fake.posted[3];
    expect(block?.type === 'commits' && block.rows).toHaveLength(2);
  });

  it('keeps the filter when the webview is reloaded and sends it again', async () => {
    const { source, calls } = pageSource(3);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(search('fix'));
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted.filter((m) => m.type === 'init')).toHaveLength(2);
    expect(fake.posted.at(-2)).toMatchObject({ type: 'filter', filter: search('fix').filter });
    expect(calls[2]).toMatchObject({ skip: 0, view: { search: { terms: ['fix'] } } });
  });

  it('loads the page again on request and starts anew with its `ready` (SPEC F21.4)', async () => {
    const reads: Deferred<Commit[]>[] = [];
    const cancel = vi.fn();
    const source: CommitSource = {
      loadCommits: () => {
        const read = deferred<Commit[]>();
        reads.push(read);
        return read.promise;
      },
      cancel,
    };
    const { fake, panel } = makePanel(source);
    void panel.handleMessage({ type: 'ready' });
    await flush();
    void panel.handleMessage(CURRENT);
    await flush();
    const before = fake.posted.length;
    fake.webview.html = '';

    panel.reloadPage();

    expect(fake.webview.html).toContain('<!DOCTYPE html>');
    expect(cancel).toHaveBeenCalledOnce();
    // The block that was still read belongs to the old page, and so do changes of the display.
    reads.forEach((read) => read.resolve(chain(1)));
    panel.showDisplay({ widths: {}, hiddenColumns: [], relativeDates: true, gravatar: false });
    await flush();
    expect(fake.posted).toHaveLength(before);

    void panel.handleMessage({ type: 'ready' });
    await flush();
    reads.at(-1)?.resolve(chain(1));
    await flush();
    expect(fake.posted.slice(before).map(({ type }) => type)).toEqual([
      'init',
      'display',
      'filter',
      'commits',
    ]);
    expect(fake.posted[before + 2]).toMatchObject({ filter: CURRENT.filter });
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
    await panel.handleMessage(search('abcd'));
    await panel.handleMessage({ type: 'loadMore', skip: 3 });
    await panel.handleMessage({ type: 'loadMore', skip: 4 });

    expect(calls.slice(1).map((q) => q.skip)).toEqual([0, 2, 4]);
    const shown = fake.posted
      .slice(5)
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
    await panel.handleMessage(search('fix'));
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

    await panel.handleMessage(CURRENT);
    expect(fake.posted[fake.posted.length - 1]).toEqual({
      type: 'error',
      message: 'The current branch has no commits yet.',
    });

    await panel.handleMessage(search('fix'));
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

  it('passes the scope to the source and replaces the list on a new scope', async () => {
    const { source, calls } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(CURRENT);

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

  it('turns a search into search options and skips the graph rows', async () => {
    const { source, calls } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });

    await panel.handleMessage(search('fix'));
    expect(calls[1]).toMatchObject({
      skip: 0,
      view: { search: { field: 'message', terms: ['fix'], regex: false, matchCase: false } },
    });
    const grepBlock = fake.posted[fake.posted.length - 1];
    expect(grepBlock?.type === 'commits' && grepBlock.rows).toEqual([]);

    await panel.handleMessage(search('author:ada'));
    expect(calls[2]).toMatchObject({ view: { search: { field: 'author', terms: ['ada'] } } });
  });

  it('restores the graph rows when the search is cleared', async () => {
    const { source } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(search('fix'));
    await panel.handleMessage(search(''));
    const last = fake.posted[fake.posted.length - 1];
    expect(last?.type === 'commits' && last.rows).toHaveLength(2);
  });

  it('drops a slow response of a superseded search', async () => {
    const slow = deferred<Commit[]>();
    const source: CommitSource = {
      loadCommits(query) {
        if (query.view?.search?.terms[0] === 'slow') {
          return slow.promise;
        }
        return Promise.resolve(chain(5).slice(0, 1));
      },
    };
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });

    const pendingSlow = panel.handleMessage(search('slow'));
    await panel.handleMessage(search('fast'));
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
    expect(fake.posted.map((m) => m.type)).toEqual(['init', 'display', 'filter', 'commits']);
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
    await panel.handleMessage(CURRENT);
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
    const scopes: string[] = [];
    source.snapshot = async (filter) => {
      scopes.push(filter.scope.kind);
      return [hash(scopes.length)];
    };
    const { panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    await panel.handleMessage({ type: 'refresh' });
    await panel.handleMessage(CURRENT);
    await panel.handleMessage(search('fix'));
    await panel.handleMessage({ type: 'loadMore', skip: 2 });

    expect(scopes).toEqual(['all', 'all', 'current', 'all']);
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
    panel(slow.source).receive(search('x'));
    await vi.advanceTimersByTimeAsync(100);
    expect(slow.previews).toEqual([]);
  });

  it('drops the preview of a superseded request', async () => {
    const { source, previews } = slowSource(2);
    const fake = panel(source);
    fake.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    fake.receive(search('x'));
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
      'display',
      'filter',
      'commits',
      'init',
      'display',
      'filter',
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

describe('actions of iteration 4 (SPEC F14 to F18)', () => {
  it('validates commitAction', () => {
    const one = { type: 'commitAction', action: 'cherryPick', hashes: [hash(1)] };
    const two = { ...one, hashes: [hash(1), hash(2)] };
    expect(parseToHost(one)).toEqual(one);
    expect(parseToHost(two)).toEqual(two);
    expect(parseToHost({ ...two, extra: 1 })).toEqual(two);
    expect(parseToHost({ ...one, action: 'revert' })).toEqual({ ...one, action: 'revert' });
    expect(parseToHost({ ...one, action: 'merge' })).toBeUndefined();
    expect(parseToHost({ ...one, hashes: [] })).toBeUndefined();
    expect(parseToHost({ ...one, hashes: [hash(1), hash(2), hash(3)] })).toBeUndefined();
    expect(parseToHost({ ...one, hashes: ['--all'] })).toBeUndefined();
    expect(parseToHost({ ...one, hashes: hash(1) })).toBeUndefined();
    expect(parseToHost({ ...one, hashes: [hash(1), 'HEAD'] })).toBeUndefined();
    expect(parseToHost({ ...one, hashes: [hash(1), hash(1)] })).toBeUndefined();
  });

  it('takes one commit only for reset and a new tag', () => {
    for (const action of ['reset', 'newTag']) {
      const one = { type: 'commitAction', action, hashes: [hash(1)] };
      expect(parseToHost(one)).toEqual(one);
      expect(parseToHost({ ...one, hashes: [hash(1), hash(2)] })).toBeUndefined();
    }
  });

  it('validates tagAction: a tag badge of a commit', () => {
    const message = {
      type: 'tagAction',
      action: 'push',
      hash: hash(1),
      ref: { kind: 'tag', name: 'v1' },
    };
    expect(parseToHost(message)).toEqual(message);
    expect(parseToHost({ ...message, action: 'delete' })).toEqual({ ...message, action: 'delete' });
    expect(parseToHost({ ...message, ref: { kind: 'tag', name: 'v1', isCurrent: true } })).toEqual(
      message,
    );
    expect(parseToHost({ ...message, action: 'move' })).toBeUndefined();
    expect(parseToHost({ ...message, hash: 'v1' })).toBeUndefined();
    expect(parseToHost({ ...message, ref: { kind: 'branch', name: 'v1' } })).toBeUndefined();
    expect(parseToHost({ ...message, ref: undefined })).toBeUndefined();
    expect(parseToHost({ ...message, ref: { kind: 'tag' } })).toBeUndefined();
  });

  it('validates operationAction', () => {
    for (const action of ['continue', 'skip', 'abort', 'openScm']) {
      expect(parseToHost({ type: 'operationAction', action })).toEqual({
        type: 'operationAction',
        action,
      });
    }
    expect(parseToHost({ type: 'operationAction', action: 'quit' })).toBeUndefined();
    expect(parseToHost({ type: 'operationAction' })).toBeUndefined();
  });

  it('sends the operation and the current branch with every new list', async () => {
    const { source } = pageSource(3);
    const fake = fakeWebview();
    let operation: { kind: 'revert'; unresolved: number } | undefined = {
      kind: 'revert',
      unresolved: 2,
    };
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      nonce: 'n',
      canWrite: () => true,
      repoState: async () => ({
        localBranches: ['main'],
        remotes: [],
        currentBranch: 'main',
        operation,
      }),
    });
    await panel.handleMessage({ type: 'ready' });
    await flush();
    expect(fake.posted.filter((m) => m.type === 'repoState')).toEqual([
      {
        type: 'repoState',
        canWrite: true,
        localBranches: ['main'],
        remotes: [],
        currentBranch: 'main',
      },
    ]);
    expect(fake.posted.filter((m) => m.type === 'operation')).toEqual([
      { type: 'operation', operation: { kind: 'revert', unresolved: 2 } },
    ]);
    // After an action the host reloads; the bar is cleared when the operation is gone.
    operation = undefined;
    await panel.reload();
    await flush();
    expect(fake.posted.filter((m) => m.type === 'operation').at(-1)).toEqual({
      type: 'operation',
      operation: undefined,
    });
  });
});

describe('filter and view options (SPEC F9, F10)', () => {
  function viewPanel(options: {
    view?: ViewOptions;
    path?: string;
    pickRefs?: (selected: readonly string[]) => Promise<string[] | undefined>;
  }) {
    const { source, calls } = pageSource(5);
    const fake = fakeWebview();
    const stored: ViewOptions[] = [];
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      path: options.path,
      pageSize: 2,
      assets: { scriptUri: 's', styleUri: 'c' },
      view: options.view,
      onViewChanged: (view) => stored.push(view),
      pickRefs: options.pickRefs,
    });
    return { fake, panel, calls, stored };
  }

  const filters = (fake: Fake) =>
    fake.posted.filter((m): m is Extract<ToWebview, { type: 'filter' }> => m.type === 'filter');

  it('starts with the stored view options and maps them to the log options', async () => {
    const { fake, panel, calls } = viewPanel({ view: { ...VIEW, firstParent: true } });
    await panel.handleMessage({ type: 'ready' });
    expect(filters(fake)[0]).toMatchObject({ view: { firstParent: true }, graph: true });
    expect(calls[0]?.view).toEqual({ firstParent: true });
  });

  it('stores changed view options and reloads only if the commits change', async () => {
    const { fake, panel, calls, stored } = viewPanel({});
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'setView', view: { ...VIEW, hiddenLabels: ['tag'] } });
    expect(calls).toHaveLength(1);
    await panel.handleMessage({ type: 'setView', view: { ...VIEW, noMerges: true } });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.view).toEqual({ noMerges: true });
    expect(stored).toEqual([
      { ...VIEW, hiddenLabels: ['tag'] },
      { ...VIEW, noMerges: true },
    ]);
    expect(filters(fake).at(-1)).toMatchObject({ graph: false });
    expect(fake.posted.at(-1)).toMatchObject({ type: 'commits', rows: [] });
  });

  it('passes the date range and hides the graph', async () => {
    const { fake, panel, calls } = viewPanel({});
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(setFilter({ since: 100, until: 200 }));
    expect(calls[1]?.view).toMatchObject({ since: 100, until: 200 });
    expect(filters(fake).at(-1)).toMatchObject({
      filter: { since: 100, until: 200 },
      graph: false,
    });
    expect(fake.posted.at(-1)).toMatchObject({ type: 'commits', rows: [] });
  });

  it('hides the graph for a range scope but not for a selection of refs', async () => {
    const { fake, panel } = viewPanel({});
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(setFilter({ scope: { kind: 'refs', refs: ['refs/heads/a'] } }));
    expect(filters(fake).at(-1)).toMatchObject({ graph: true });
    const refs = ['refs/heads/a', 'refs/heads/b'];
    await panel.handleMessage(setFilter({ scope: { kind: 'refs', refs, range: 'exclude' } }));
    expect(filters(fake).at(-1)).toMatchObject({ graph: false });
    expect(fake.posted.at(-1)).toMatchObject({ type: 'commits', rows: [] });
  });

  it('does not explain an empty list of selected refs (the webview names the filters)', async () => {
    const fake = fakeWebview();
    const panel = new LogPanel({
      webview: fake.webview,
      source: { loadCommits: async () => [] },
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 's', styleUri: 'c' },
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(setFilter({ scope: { kind: 'refs', refs: ['refs/tags/v1'] } }));
    expect(fake.posted.at(-1)).toMatchObject({ type: 'commits', commits: [] });
  });

  it('asks for refs on pickRefs, keeping the other filters', async () => {
    const asked: (readonly string[])[] = [];
    const { fake, panel, calls } = viewPanel({
      pickRefs: async (selected) => {
        asked.push(selected);
        return ['refs/heads/a', 'refs/tags/v1'];
      },
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage(setFilter({ since: 100 }));
    await panel.handleMessage({ type: 'pickRefs' });
    expect(asked).toEqual([[]]);
    expect(filters(fake).at(-1)?.filter).toEqual({
      scope: { kind: 'refs', refs: ['refs/heads/a', 'refs/tags/v1'] },
      since: 100,
    });
    expect(calls).toHaveLength(3);
    await panel.handleMessage({ type: 'pickRefs' });
    expect(asked[1]).toEqual(['refs/heads/a', 'refs/tags/v1']);
  });

  it('changes nothing when the ref picker is cancelled or fails', async () => {
    let fail = false;
    const { fake, panel, calls } = viewPanel({
      pickRefs: async () => {
        if (fail) {
          throw new Error('no refs');
        }
        return undefined;
      },
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'pickRefs' });
    expect(calls).toHaveLength(1);
    expect(filters(fake)).toHaveLength(1);
    fail = true;
    await panel.handleMessage({ type: 'pickRefs' });
    expect(fake.posted.at(-1)).toEqual({ type: 'error', message: 'no refs' });
  });

  it('follows renames only in the log of a file', async () => {
    const view = { ...VIEW, followRenames: true };
    const repoLog = viewPanel({ view });
    await repoLog.panel.handleMessage({ type: 'ready' });
    expect(repoLog.calls[0]?.view).toEqual({});
    const fileLog = viewPanel({ view, path: 'a.txt' });
    await fileLog.panel.handleMessage({ type: 'ready' });
    expect(fileLog.calls[0]?.view).toEqual({ follow: true });
    expect(filters(fileLog.fake)[0]).toMatchObject({ graph: false });
  });
});

describe('parseToHost for navigation (SPEC F13)', () => {
  it('accepts goTo with and without input and drops malformed input', () => {
    expect(parseToHost({ type: 'goTo' })).toEqual({ type: 'goTo' });
    expect(parseToHost({ type: 'goTo', hash: 'main' })).toEqual({ type: 'goTo', hash: 'main' });
    expect(parseToHost({ type: 'goTo', hash: 5 })).toBeUndefined();
    expect(parseToHost({ type: 'goTo', hash: 'a\nb' })).toBeUndefined();
    expect(parseToHost({ type: 'goTo', hash: 'x'.repeat(300) })).toBeUndefined();
    expect(parseToHost({ type: 'cancelGoTo' })).toEqual({ type: 'cancelGoTo' });
  });

  it('validates containedIn and copyCommitInfo', () => {
    expect(parseToHost({ type: 'containedIn', hash: hash(1) })).toEqual({
      type: 'containedIn',
      hash: hash(1),
    });
    expect(parseToHost({ type: 'containedIn', hash: 'HEAD' })).toBeUndefined();
    expect(
      parseToHost({ type: 'copyCommitInfo', hashes: [hash(1), hash(2)], what: 'all' }),
    ).toEqual({ type: 'copyCommitInfo', hashes: [hash(1), hash(2)], what: 'all' });
    expect(parseToHost({ type: 'copyCommitInfo', hashes: [hash(1)], what: 'x' })).toBeUndefined();
    expect(parseToHost({ type: 'copyCommitInfo', hashes: [], what: 'all' })).toBeUndefined();
    expect(
      parseToHost({ type: 'copyCommitInfo', hashes: [hash(1), hash(2), hash(3)], what: 'all' }),
    ).toBeUndefined();
    expect(parseToHost({ type: 'copyCommitInfo', hashes: ['HEAD'], what: 'all' })).toBeUndefined();
  });
});

describe('Go to… (SPEC F13.3)', () => {
  /** `total` commits are listed; `hidden` more exist but are not part of the list (filtered). */
  function goToPanel(total: number, options: { hidden?: number; onRead?: () => void } = {}) {
    const all = chain(total + (options.hidden ?? 0));
    const infos: string[] = [];
    const reads: number[] = [];
    const fake = fakeWebview();
    const state = { asked: 0, answer: {} as { input?: string } };
    const source: CommitSource = {
      async loadCommits(query) {
        reads.push(query.skip);
        options.onRead?.();
        return all.slice(query.skip, Math.min(total, query.skip + query.maxCount));
      },
      async resolve(input) {
        return input.startsWith('commit-') ? all[Number(input.slice(7))]?.hash : undefined;
      },
    };
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      nonce: 'n',
      goTo: {
        ask: async () => {
          state.asked++;
          return state.answer.input;
        },
        progress: async (_title, run) => run(new AbortController().signal),
        info: (message) => void infos.push(message),
      },
    });
    return { fake, panel, infos, reads, state };
  }

  const reveals = (fake: Fake) => fake.posted.filter((m) => m.type === 'reveal');
  const loadedCount = (fake: Fake) =>
    fake.posted.reduce((n, m) => n + (m.type === 'commits' ? m.commits.length : 0), 0);

  it('reveals a commit that is loaded without reading more', async () => {
    const { fake, panel, reads } = goToPanel(5000);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: 'commit-1' });
    expect(reveals(fake)).toEqual([{ type: 'reveal', hash: hash(1) }]);
    expect(reads).toEqual([0]);
  });

  it('loads blocks until the commit is in the list, then reveals it', async () => {
    const { fake, panel, reads } = goToPanel(5000);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: 'commit-2500' });
    expect(reads).toEqual([0, 2, 1002, 2002]);
    expect(reveals(fake)).toEqual([{ type: 'reveal', hash: hash(2500) }]);
    expect(fake.posted.filter((m) => m.type === 'goToProgress')).toEqual([
      { type: 'goToProgress', active: true },
      { type: 'goToProgress', active: false },
    ]);
    // The blocks were posted as they came, and the next `loadMore` continues after them.
    expect(fake.posted.filter((m) => m.type === 'commits').at(-1)).toMatchObject({
      skip: 2002,
      hasMore: true,
    });
    await panel.handleMessage({ type: 'loadMore', skip: 3002 });
    expect(reads.at(-1)).toBe(3002);
  });

  it('asks without input and does nothing when cancelled or empty', async () => {
    const { fake, panel, state } = goToPanel(10);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo' });
    state.answer.input = '   ';
    await panel.handleMessage({ type: 'goTo' });
    expect(state.asked).toBe(2);
    expect(reveals(fake)).toEqual([]);
    state.answer.input = 'commit-4';
    await panel.handleMessage({ type: 'goTo' });
    expect(reveals(fake)).toEqual([{ type: 'reveal', hash: hash(4) }]);
  });

  it('says so when the revision is unknown', async () => {
    const { fake, panel, infos } = goToPanel(10);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: 'nonsense' });
    expect(infos).toEqual(['"nonsense" is not a commit of this repository.']);
    expect(reveals(fake)).toEqual([]);
  });

  it('says so when the commit is not part of the filtered list, after reading all of it', async () => {
    const { fake, panel, infos } = goToPanel(5, { hidden: 3 });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: 'commit-6' });
    expect(infos).toEqual([
      `Commit ${hash(6).slice(0, 7)} is not part of the list with the current filter and view options.`,
    ]);
    expect(reveals(fake)).toEqual([]);
    expect(loadedCount(fake)).toBe(5);
  });

  it('stops at "Cancel" and keeps the blocks that were loaded before', async () => {
    const ref: { panel?: LogPanel } = {};
    const { fake, panel, reads } = goToPanel(5000, {
      onRead: () => {
        if (reads.length === 3) {
          void ref.panel?.handleMessage({ type: 'cancelGoTo' });
        }
      },
    });
    const reads_ = reads;
    ref.panel = panel;
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: 'commit-4000' });
    expect(reads_).toEqual([0, 2, 1002]);
    expect(reveals(fake)).toEqual([]);
    expect(fake.posted.at(-1)).toEqual({ type: 'goToProgress', active: false });
    // The block in flight at the cancel is dropped; the next one continues after the others.
    const skip = loadedCount(fake);
    expect(skip).toBe(1002);
    await panel.handleMessage({ type: 'loadMore', skip });
    expect(reads_.at(-1)).toBe(skip);
  });

  it('cancels at once while a block is still being read', async () => {
    const all = chain(5000);
    const reads: number[] = [];
    const hanging = deferred<Commit[]>();
    let cancelled = 0;
    const fake = fakeWebview();
    const source: CommitSource = {
      async loadCommits(query) {
        reads.push(query.skip);
        return query.skip === 2 && cancelled === 0
          ? hanging.promise
          : all.slice(query.skip, query.skip + query.maxCount);
      },
      resolve: async () => hash(4000),
      cancel: () => void cancelled++,
    };
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      nonce: 'n',
      goTo: {
        ask: async () => undefined,
        progress: async (_title, run) => run(new AbortController().signal),
        info: () => undefined,
      },
    });
    await panel.handleMessage({ type: 'ready' });
    let done = false;
    const running = panel.handleMessage({ type: 'goTo', hash: 'x' }).then(() => (done = true));
    await flush();
    expect(reads).toEqual([0, 2]);
    await panel.handleMessage({ type: 'cancelGoTo' });
    expect(cancelled).toBe(1);
    expect(fake.posted.at(-1)).toEqual({ type: 'goToProgress', active: false });
    await flush();
    expect(done).toBe(true);
    await running;
    // The list is free again; the late answer of the dropped block is not posted.
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    expect(reads.at(-1)).toBe(2);
    hanging.resolve(all.slice(2, 1002));
    await flush();
    const blocks = fake.posted.flatMap((m) => (m.type === 'commits' ? [m.skip] : []));
    expect(blocks).toEqual([0, 2]);
    expect(fake.posted.filter((m) => m.type === 'commits').at(-1)).toMatchObject({
      commits: all.slice(2, 4),
    });
  });

  it('ignores loadMore while it runs', async () => {
    const { fake, panel, reads } = goToPanel(5000);
    await panel.handleMessage({ type: 'ready' });
    const running = panel.handleMessage({ type: 'goTo', hash: 'commit-4000' });
    await flush();
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    await running;
    expect(reads.filter((skip) => skip === 2)).toHaveLength(1);
    expect(reveals(fake)).toHaveLength(1);
  });

  it('ends when the page is loaded again, and works in the new page', async () => {
    const { fake, panel, reads, infos } = goToPanel(5000, {
      onRead: () => {
        if (reads.length === 3) {
          panel.reloadPage();
        }
      },
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: 'commit-4999' });
    expect(reads).toHaveLength(3);
    expect(reveals(fake)).toEqual([]);

    await panel.handleMessage({ type: 'ready' });
    expect(reads.at(-1)).toBe(0);
    await panel.handleMessage({ type: 'goTo', hash: 'commit-1200' });
    expect(reveals(fake)).toHaveLength(1);
    expect(infos).toEqual([]);
  });

  it('does nothing without a host', async () => {
    const { source } = pageSource(5);
    const { fake, panel } = makePanel(source);
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'goTo', hash: hash(1) });
    expect(reveals(fake)).toEqual([]);
  });
});

describe('repoState', () => {
  it('is posted for the current list even when a block of it is loaded meanwhile', async () => {
    const { source } = pageSource(10);
    const fake = fakeWebview();
    const state = deferred<{ localBranches: string[]; remotes: string[] }>();
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      nonce: 'n',
      repoState: () => state.promise,
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'loadMore', skip: 2 });
    state.resolve({ localBranches: ['main'], remotes: [] });
    await flush();
    expect(fake.posted.filter((m) => m.type === 'repoState')).toHaveLength(1);
  });

  it('is dropped when a newer list was started', async () => {
    const { source } = pageSource(10);
    const fake = fakeWebview();
    const answers: Deferred<{ localBranches: string[]; remotes: string[] }>[] = [];
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 'x', styleUri: 'y' },
      nonce: 'n',
      repoState: () => {
        const next = deferred<{ localBranches: string[]; remotes: string[] }>();
        answers.push(next);
        return next.promise;
      },
    });
    await panel.handleMessage({ type: 'ready' });
    await panel.handleMessage({ type: 'refresh' });
    answers[0]!.resolve({ localBranches: ['old'], remotes: [] });
    await flush();
    expect(fake.posted.filter((m) => m.type === 'repoState')).toEqual([]);
  });
});

describe('display options (SPEC F19, F20)', () => {
  const DISPLAY: DisplayOptions = {
    widths: { author: 200 },
    hiddenColumns: ['hash'],
    relativeDates: true,
    gravatar: false,
  };

  function displayPanel() {
    const { source, calls } = pageSource(5);
    const fake = fakeWebview();
    const changed: DisplayChange[] = [];
    let current = DISPLAY;
    const panel = new LogPanel({
      webview: fake.webview,
      source,
      repoName: 'r',
      pageSize: 2,
      assets: { scriptUri: 's', styleUri: 'c' },
      display: () => current,
      onDisplayChanged: (change) => changed.push(change),
    });
    const displays = () => fake.posted.flatMap((m) => (m.type === 'display' ? [m.display] : []));
    const change = (display: DisplayOptions) => (current = display);
    return { fake, panel, calls, changed, displays, change };
  }

  it('validates setDisplay', () => {
    const message = { type: 'setDisplay', change: { widths: { author: null }, gravatar: true } };
    expect(parseToHost(message)).toEqual(message);
    expect(parseToHost({ type: 'setDisplay' })).toBeUndefined();
    expect(parseToHost({ type: 'setDisplay', change: { gravatar: 'yes' } })).toBeUndefined();
  });

  it('sends the current options after init on every ready', async () => {
    const { fake, panel, displays, change } = displayPanel();
    await panel.handleMessage({ type: 'ready' });
    expect(fake.posted[1]).toEqual({ type: 'display', display: DISPLAY });
    change({ ...DISPLAY, gravatar: true });
    await panel.handleMessage({ type: 'ready' });
    expect(displays()).toEqual([DISPLAY, { ...DISPLAY, gravatar: true }]);
  });

  it('reports setDisplay without reading or answering', async () => {
    const { fake, panel, calls, changed } = displayPanel();
    await panel.handleMessage({ type: 'ready' });
    const posted = fake.posted.length;
    await panel.handleMessage({ type: 'setDisplay', change: { gravatar: true } });
    await panel.handleMessage({ type: 'setDisplay', change: null });
    expect(changed).toEqual([{ gravatar: true }]);
    expect(fake.posted).toHaveLength(posted);
    expect(calls).toHaveLength(1);
  });

  it('passes options of another view on only once the page is ready', async () => {
    const { panel, displays } = displayPanel();
    const other = { ...DISPLAY, relativeDates: false };
    panel.showDisplay(other);
    expect(displays()).toEqual([]);
    await panel.handleMessage({ type: 'ready' });
    panel.showDisplay(other);
    expect(displays()).toEqual([DISPLAY, other]);
    panel.dispose();
    panel.showDisplay(DISPLAY);
    expect(displays()).toHaveLength(2);
  });
});
