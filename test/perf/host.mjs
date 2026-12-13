#!/usr/bin/env node
// Host side of the path to the first view (TASKS T13), without VS Code:
//
//   node test/perf/host.mjs <repo> [--write-commit-graph]
//
// Times the git calls with the argument lists of src/core/gitArgs.ts, and the real LogPanel with
// GitService (snapshot, git, parser, graph layout, message size), and the streamed log. Each case runs without and with
// the commit-graph (`core.commitGraph`); `--write-commit-graph` writes the file first, into the
// given test repository (the extension itself never does that).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const [repo, ...flags] = process.argv.slice(2);
if (repo === undefined) {
  console.error('usage: host.mjs <repo> [--write-commit-graph]');
  process.exit(2);
}
const RUNS = Number(process.env.RUNS ?? 3);

const out = mkdtempSync(join(tmpdir(), 'historian-perf-'));
process.on('exit', () => rmSync(out, { recursive: true, force: true }));
await esbuild.build({
  stdin: {
    contents: `export * as args from './src/core/gitArgs';
      export * from './src/core/gitService';
      export * from './src/core/graphLayout';
      export * from './src/core/logParser';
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

if (flags.includes('--write-commit-graph')) {
  execFileSync('git', ['-C', repo, 'commit-graph', 'write', '--reachable', '--changed-paths']);
}

/** Runs git, returns time to the first byte and to the end, and the output. */
function time(args, input) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    let first;
    const chunks = [];
    const git = spawn('git', args, { cwd: repo, stdio: ['pipe', 'pipe', 'inherit'] });
    git.stdout.on('data', (chunk) => {
      first ??= performance.now() - start;
      chunks.push(chunk);
    });
    git.on('error', reject);
    git.on('close', (code) => {
      if (code !== 0) reject(new Error(`git ${args.join(' ')}: ${code}`));
      else
        resolve({
          first,
          total: performance.now() - start,
          out: Buffer.concat(chunks).toString(),
        });
    });
    git.stdin.end(input);
  });
}

const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const ms = (value) => `${Math.round(value)} ms`;

async function measure(label, args, input) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await time(args, input));
  console.log(
    `| ${label} | ${ms(median(runs.map((r) => r.first)))} | ${ms(median(runs.map((r) => r.total)))} |`,
  );
  return runs[0].out;
}

/** The real LogPanel on a fake webview: ms until the first `commits` message and its size. */
async function firstView() {
  let listener;
  let start;
  let resolve;
  let preview;
  const done = new Promise((r) => (resolve = r));
  const webview = {
    html: '',
    cspSource: 'x',
    postMessage: async (message) => {
      const elapsed = performance.now() - start;
      if (message.preliminary) preview = elapsed;
      else if (message.type === 'commits' || message.type === 'error') {
        resolve({ elapsed, preview, bytes: JSON.stringify(message).length });
      }
      return true;
    },
    onDidReceiveMessage: (l) => ((listener = l), { dispose() {} }),
  };
  const abort = new AbortController();
  new app.LogPanel({
    webview,
    source: app.createCommitSource(new app.GitService(repo), abort.signal),
    repoName: 'perf',
    pageSize: 500,
    assets: { scriptUri: '', styleUri: '' },
  });
  start = performance.now();
  listener({ type: 'ready' });
  const view = await done;
  abort.abort();
  return view;
}

const graphFile = join(repo, '.git/objects/info/commit-graph');
const variants = [['without commit-graph', 'false']];
if (existsSync(graphFile)) variants.push(['with commit-graph', 'true']);

for (const [name, value] of variants) {
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.commitGraph',
    GIT_CONFIG_VALUE_0: value,
  });
  console.log(`\n### ${name}\n\n| call | first output | total |\n| --- | --- | --- |`);
  const starts = await measure('startPoints (all)', app.args.startPoints(true));
  console.log(`start commits: ${starts.trim().split('\n').length}`);
  let block;
  for (const skip of [0, 500, 10_000, 100_000]) {
    const result = await measure(
      `log block, all, skip ${skip}`,
      app.args.logBlock({ allBranches: true, stdin: true, skip }),
      starts,
    );
    if (skip === 0) block = result;
  }
  await measure('log block, HEAD, skip 0', app.args.logBlock({ allBranches: false }));
  await measure(
    'log block, file log',
    app.args.logBlock({ allBranches: true, path: 'kernel/sub0/file0.c' }),
  );
  await measure(
    'preview (date order), all',
    app.args.logBlock({ allBranches: true, stdin: true, topoOrder: false }),
    starts,
  );

  // One running `git log` (GitService.openLog), read in blocks as the view does.
  const service = new app.GitService(repo);
  const log = service.openLog({
    skip: 0,
    allBranches: true,
    starts: starts.trim().split('\n'),
  });
  const reads = [];
  for (let i = 0; i < 40; i++) {
    const begin = performance.now();
    await log.read(500);
    reads.push(performance.now() - begin);
  }
  const rss = execFileSync('ps', ['-o', 'rss=,command=', '-ax'], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes('--stdin') && line.includes('--topo-order'))
    .map((line) => Number.parseInt(line, 10));
  log.close();
  console.log(
    `| stream: first block | | ${ms(reads[0])} |\n` +
      `| stream: next 39 blocks, median / max | | ${ms(median(reads.slice(1)))} / ${ms(Math.max(...reads.slice(1)))} |\n` +
      `resident memory of the paused git: ${Math.round(Math.max(0, ...rss) / 1024)} MB`,
  );

  let t = performance.now();
  const commits = app.parseLog(block);
  const parse = performance.now() - t;
  t = performance.now();
  const { rows } = app.layoutBlock(app.createLayout(), commits);
  const layout = performance.now() - t;
  const view = await firstView();
  console.log(
    `parse ${parse.toFixed(1)} ms, layout ${layout.toFixed(1)} ms, lanes ${app.laneCount(rows)}, ` +
      `first view (LogPanel) ${ms(view.preview ?? view.elapsed)}, ` +
      `topological list ${ms(view.elapsed)}, message ${Math.round(view.bytes / 1024)} KiB`,
  );
}
