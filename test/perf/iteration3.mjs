#!/usr/bin/env node
// Measurements for iteration 3 (TASKS T28), without VS Code:
//
//   node test/perf/iteration3.mjs <repo> [--write-commit-graph]
//
// The real LogPanel + GitService on a fake webview, driven by the messages of the webview:
// first view with filters (date range, search, A..B, first parent, no merges), the working tree
// check (`git status`) and "Go to…" of an old commit, including how fast "Cancel" ends it.
// Run on the generated repository (`make-big-repo.mjs <target> 100000`). The working tree
// measurement creates and removes one untracked file in the repository.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const [repo, ...flags] = process.argv.slice(2);
if (repo === undefined) {
  console.error('usage: iteration3.mjs <repo> [--write-commit-graph]');
  process.exit(2);
}
const RUNS = Number(process.env.RUNS ?? 3);

const out = mkdtempSync(join(tmpdir(), 'historian-perf-'));
process.on('exit', () => rmSync(out, { recursive: true, force: true }));
await esbuild.build({
  stdin: {
    contents: `export * from './src/core/gitService';
      export * from './src/vscode/logPanel';
      export * from './src/vscode/panelManager';`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: join(out, 'host.mjs'),
  logLevel: 'error',
});
const app = await import(pathToFileURL(join(out, 'host.mjs')).href);

const git = (...args) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
if (flags.includes('--write-commit-graph')) {
  git('commit-graph', 'write', '--reachable', '--changed-paths');
}

const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const ms = (value) => `${Math.round(value)} ms`;
const gitLogs = () =>
  execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes('--topo-order') && line.includes('--stdin')).length;
const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));

/** A LogPanel on a fake webview. `wait(predicate)` resolves with the first matching message. */
function openPanel(extra = {}) {
  const posted = [];
  const waiting = new Set();
  let listener;
  const webview = {
    html: '',
    cspSource: 'x',
    postMessage: async (message) => {
      const entry = { message, at: performance.now() };
      posted.push(entry);
      for (const w of [...waiting]) {
        if (w.test(message)) {
          waiting.delete(w);
          w.resolve(entry);
        }
      }
      return true;
    },
    onDidReceiveMessage: (l) => ((listener = l), { dispose() {} }),
  };
  const abort = new AbortController();
  const service = new app.GitService(repo);
  const panel = new app.LogPanel({
    webview,
    source: app.createCommitSource(service, abort.signal),
    repoName: 'perf',
    pageSize: 500,
    assets: { scriptUri: '', styleUri: '' },
    ...extra,
  });
  return {
    panel,
    service,
    posted,
    wait: (test) => new Promise((resolve) => waiting.add({ test, resolve })),
    send: (message) => listener(message),
    close() {
      panel.dispose();
      abort.abort();
    },
  };
}

const isList = (m) => m.type === 'commits' && m.skip === 0;
const isFinal = (m) => isList(m) && !m.preliminary;

/** Time from the filter message to the first shown block (preview counts) and the final one. */
async function filtered(label, filter, view) {
  const first = [];
  const final = [];
  let count = 0;
  for (let i = 0; i < RUNS; i++) {
    const p = openPanel();
    p.send({ type: 'ready' });
    await p.wait(isFinal);
    const start = performance.now();
    const shown = p.wait(isList);
    const done = p.wait(isFinal);
    p.send(filter ? { type: 'setFilter', filter } : { type: 'setView', view });
    const a = await shown;
    const b = await done;
    first.push(a.at - start);
    final.push(b.at - start);
    count = b.message.commits.length;
    p.close();
    await sleep(50);
  }
  console.log(`| ${label} | ${ms(median(first))} | ${ms(median(final))} | ${count} |`);
}

function table(title, head) {
  console.log(`\n### ${title}\n\n${head}\n| --- | --- | --- | --- |`);
}

const NO_VIEW = {
  firstParent: false,
  noMerges: false,
  labeledOnly: false,
  followRenames: false,
  hiddenLabels: [],
};
const ALL = { scope: { kind: 'all' } };

const times = git('log', '--all', '--format=%ct')
  .split('\n')
  .map(Number)
  .sort((a, b) => a - b);
const at = (fraction) => times[Math.floor((times.length - 1) * fraction)];
const graphFile = join(repo, '.git/objects/info/commit-graph');
const variants = [['without commit-graph', 'false']];
if (existsSync(graphFile)) variants.push(['with commit-graph', 'true']);

// An old commit: the one 95 % of the way back in the default list (`--all --topo-order`).
const old = git('log', '--all', '--topo-order', '--format=%H').split('\n')[95_000 - 1];
const rare = git('log', '--all', '--format=%s', '-1', old);

for (const [name, value] of variants) {
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.commitGraph',
    GIT_CONFIG_VALUE_0: value,
  });
  console.log(`\n## ${name}`);

  table('First view with a filter', '| filter | first rows | final list | commits in block |');
  await filtered('(none) first view, for comparison', { scope: { kind: 'all' } }, undefined);
  await filtered('date range, last 10 % of the time', { ...ALL, since: at(0.9) });
  await filtered('date range, middle 1 %', { ...ALL, since: at(0.5), until: at(0.51) });
  await filtered('search "refcount" (message, frequent)', {
    ...ALL,
    search: { text: 'refcount', field: 'message', regex: false, matchCase: false },
  });
  await filtered('search "memory leak" (two words)', {
    ...ALL,
    search: { text: 'memory leak', field: 'message', regex: false, matchCase: false },
  });
  await filtered('search author "Developer 399"', {
    ...ALL,
    search: { text: 'Developer 399', field: 'author', regex: false, matchCase: false },
  });
  await filtered('search, rare term (no match, whole history)', {
    ...ALL,
    search: { text: 'zzz-no-such-text', field: 'message', regex: false, matchCase: false },
  });
  await filtered('A..B (origin/master..subsystem-0)', {
    scope: {
      kind: 'refs',
      refs: ['refs/remotes/origin/subsystem-0', 'refs/remotes/origin/master'],
      range: 'exclude',
    },
  });
  await filtered('A...B (symmetric)', {
    scope: {
      kind: 'refs',
      refs: ['refs/remotes/origin/subsystem-0', 'refs/remotes/origin/master'],
      range: 'symmetric',
    },
  });
  await filtered('first parent', undefined, { ...NO_VIEW, firstParent: true });
  await filtered('no merges', undefined, { ...NO_VIEW, noMerges: true });

  // Working tree: the status call, and the row as the panel reports it.
  const service = new app.GitService(repo);
  const clean = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    await service.workingTreeFiles();
    clean.push(performance.now() - start);
  }
  const extra = join(repo, 'perf-untracked.txt');
  const dirty = [];
  const row = [];
  try {
    writeFileSync(extra, 'x\n');
    for (let i = 0; i < RUNS; i++) {
      const start = performance.now();
      await service.workingTreeFiles();
      dirty.push(performance.now() - start);
    }
    for (let i = 0; i < RUNS; i++) {
      const p = openPanel({
        workingTree: {
          trusted: () => true,
          head: () => p.service.headState(),
          hasChanges: async (path) => (await p.service.workingTreeFiles(path)).length > 0,
        },
      });
      p.send({ type: 'ready' });
      const list = await p.wait(isFinal);
      const present = await p.wait((m) => m.type === 'workingTree');
      row.push(present.at - list.at);
      p.close();
    }
  } finally {
    rmSync(extra, { force: true });
  }
  console.log(
    `\nWorking tree: \`git status\` clean ${ms(median(clean))}, with one untracked file ` +
      `${ms(median(dirty))}; the row arrives ${ms(median(row))} after the first block.`,
  );

  // "Go to…" of an old commit, and "Cancel".
  console.log(`\n"Go to…" of the commit at position 95,000 (of 100,000):`);
  const goTo = async (cancelAfter) => {
    const p = openPanel({
      goTo: {
        ask: async () => undefined,
        info: () => undefined,
        progress: async (_title, run) => {
          const abort = new AbortController();
          if (cancelAfter !== undefined) {
            setTimeout(() => {
              cancelled = performance.now();
              abort.abort();
            }, cancelAfter);
          }
          return run(abort.signal);
        },
      },
    });
    let cancelled;
    p.send({ type: 'ready' });
    await p.wait(isFinal);
    const start = performance.now();
    const ended = p.wait((m) => m.type === 'goToProgress' && !m.active);
    p.send({ type: 'goTo', hash: old });
    const end = await ended;
    const reveal = p.posted.find((e) => e.message.type === 'reveal');
    // Git processes left behind: the paused walk of the list itself is not one of them.
    await sleep(200);
    const left = gitLogs();
    p.close();
    return {
      total: end.at - start,
      reveal: reveal === undefined ? undefined : reveal.at - start,
      cancel: cancelled === undefined ? undefined : end.at - cancelled,
      left,
    };
  };
  const full = [];
  for (let i = 0; i < RUNS; i++) full.push(await goTo());
  console.log(
    `- until the commit is revealed: ${ms(median(full.map((r) => r.reveal)))} ` +
      `(whole "Go to…" ${ms(median(full.map((r) => r.total)))})`,
  );
  for (const after of [100, 250]) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await goTo(after));
    console.log(
      `- Cancel ${after} ms after the start: progress ends ${ms(median(runs.map((r) => r.cancel)))} ` +
        `after the click, ${Math.max(...runs.map((r) => r.left))} walking git log processes 200 ms later, ` +
        `revealed: ${runs.some((r) => r.reveal !== undefined)}`,
    );
  }
}
console.log(`\nrare subject of the old commit: ${rare}`);
