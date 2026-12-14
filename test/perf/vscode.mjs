#!/usr/bin/env node
// End-to-end measurement in a real VS Code (TASKS T13): time to the first view, loading more and
// scrolling in the webview, driven over the Chrome DevTools Protocol (no extra dependency).
//
//   npm run build
//   VSCODE_PATH=<executable> node test/perf/vscode.mjs <repo> [--no-commit-graph] [--load=N]
//
// VS Code starts with a fresh profile (user data, extensions, HOME) in a temporary directory and
// with this extension as development extension; it is stopped by its process ID afterwards.
// `--load=N` keeps scrolling to the end until at least N commits are loaded (default 10000).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const repoArg = args.find((a) => !a.startsWith('--'));
const vscode = process.env.VSCODE_PATH;
if (repoArg === undefined || !vscode) {
  console.error('usage: VSCODE_PATH=<executable> vscode.mjs <repo> [--no-commit-graph] [--load=N]');
  process.exit(2);
}
const repo = realpathSync(resolve(repoArg));
const load = Number(args.find((a) => a.startsWith('--load='))?.slice(7) ?? 10_000);
const noCommitGraph = args.includes('--no-commit-graph');
const project = fileURLToPath(new URL('../..', import.meta.url));

// /tmp: VS Code puts a socket into the user data dir, and macOS limits its path.
const root = realpathSync(mkdtempSync('/tmp/hperf-'));
const home = join(root, 'home');
mkdirSync(home);
mkdirSync(join(root, 'u', 'User'), { recursive: true });
writeFileSync(
  join(root, 'u', 'User', 'settings.json'),
  JSON.stringify({ 'git.enabled': false, 'workbench.startupEditor': 'none' }),
);

const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

const env = {
  ...process.env,
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  ...(noCommitGraph && {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.commitGraph',
    GIT_CONFIG_VALUE_0: 'false',
  }),
};
delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (key.startsWith('VSCODE_')) delete env[key];

const code = spawn(
  vscode,
  [
    repo,
    `--extensionDevelopmentPath=${project}`,
    `--user-data-dir=${join(root, 'u')}`,
    `--extensions-dir=${join(root, 'x')}`,
    `--shared-data-dir=${join(root, 's')}`,
    `--remote-debugging-port=${port}`,
    '--disable-extensions',
    '--disable-workspace-trust',
    '--disable-telemetry',
    '--disable-crash-reporter',
    '--use-inmemory-secretstorage',
    '--skip-welcome',
    '--skip-release-notes',
    // Frames must not be throttled if the window is covered by another one.
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
  ],
  { env, stdio: 'ignore' },
);
const exited = new Promise((done) => code.on('exit', done));

async function stop() {
  if (code.exitCode === null && code.signalCode === null) {
    code.kill('SIGTERM');
    const timer = setTimeout(() => code.kill('SIGKILL'), 10_000);
    await exited;
    clearTimeout(timer);
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.on('SIGINT', () => void stop().then(() => process.exit(130)));

const sleep = (time) => new Promise((done) => setTimeout(done, time));

async function until(what, probe, timeout = 120_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const result = await probe().catch(() => undefined);
    if (result) return result;
    if (Date.now() > end) throw new Error(`Timeout waiting for ${what}`);
    await sleep(10);
  }
}

const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const messageId =
      typeof message === 'object' && message !== null && Number.isFinite(message.id)
        ? message.id
        : undefined;
    if (messageId === undefined) return;
    const callback = pending.get(messageId);
    if (typeof callback === 'function') {
      callback(message);
    }
    pending.delete(messageId);
  };
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      pending.set(++id, (m) => (m.error ? fail(new Error(m.error.message)) : done(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  /** Runs an expression; `frame` is bound to the window of the extension's webview. */
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.result.value;
  };
  return { send, evaluate };
}

/** Code that runs inside the webview document (`w` = window of the content frame). */
const inFrame = (body) => `(() => {
  const w = document.getElementById('active-frame')?.contentWindow;
  const d = w?.document;
  if (!d?.getElementById('toolbar')) return undefined;
  ${body}
})()`;

/**
 * Scrolls the list to its end and waits until the next block is rendered; returns the time from
 * the scroll to the frame after the new block and the number of loaded commits.
 */
const loadNext = inFrame(`
  const list = d.querySelector('.commit-list');
  const status = d.querySelector('#toolbar span:last-child');
  const count = () => parseInt(status.textContent, 10) || 0;
  const before = count();
  return new Promise((done, fail) => {
    const start = w.performance.now();
    const observer = new w.MutationObserver(() => {
      if (count() > before && !status.textContent.includes('loading')) {
        observer.disconnect();
        w.requestAnimationFrame(() =>
          w.setTimeout(() => done({ time: w.performance.now() - start, count: count() })));
      }
    });
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    w.setTimeout(() => { observer.disconnect(); fail(new Error('no further block')); }, 60000);
    list.scrollTop = list.scrollHeight;
  });`);

/** Scrolls by `step` pixels in each of `frames` animation frames and collects the frame times. */
const scroll = (step, frames) =>
  inFrame(`
  const list = d.querySelector('.commit-list');
  list.scrollTop = 0;
  return new Promise((done) => {
    const times = [];
    let last;
    let n = 0;
    const tick = (now) => {
      if (last !== undefined) times.push(now - last);
      last = now;
      if (n++ >= ${frames}) {
        const q = (values, p) => values.slice().sort((a, b) => a - b)[Math.floor(p * (values.length - 1))];
        done({
          median: q(times, 0.5), p95: q(times, 0.95), max: q(times, 1),
          slow: times.filter((t) => t > 34).length,
          rows: d.querySelectorAll('.commit-row').length, top: list.scrollTop,
        });
        return;
      }
      list.scrollTop += ${step};
      w.requestAnimationFrame(tick);
    };
    w.requestAnimationFrame(tick);
  });`);

try {
  const page = await until('the workbench', async () =>
    (await targets()).find((t) => t.type === 'page' && t.url.includes('workbench')),
  );
  const workbench = await connect(page);
  await until('the workbench to be ready', () =>
    workbench.evaluate(`!!document.querySelector('.monaco-workbench .statusbar')`),
  );
  // Let the extension activate (onStartupFinished) and the start-up work settle.
  await sleep(5_000);

  const key = {
    modifiers: 1 | (process.platform === 'darwin' ? 4 : 2),
    key: 'l',
    code: 'KeyL',
    windowsVirtualKeyCode: 76,
  };
  const start = performance.now();
  await workbench.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
  await workbench.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  const webview = await until('the webview', async () => {
    for (const target of await targets()) {
      if (target.type !== 'iframe' || !target.url.startsWith('vscode-webview:')) continue;
      const session = await connect(target);
      if (await session.evaluate(inFrame('return true;'))) return session;
    }
    return undefined;
  });
  const opened = performance.now() - start;
  const count = await until('the first rows', () =>
    webview.evaluate(
      inFrame(`return d.querySelectorAll('.commit-row').length > 0
        ? parseInt(d.querySelector('#toolbar span:last-child').textContent, 10) : undefined;`),
    ),
  );
  console.log(
    `first view: ${Math.round(performance.now() - start)} ms ` +
      `(webview document after ${Math.round(opened)} ms, ${count} commits)`,
  );
  // Without a commit-graph the first rows are a preview; wait for the topological list.
  await until('the final list', () =>
    webview.evaluate(
      inFrame(
        `return !d.querySelector('#toolbar span:last-child').textContent.includes('loading');`,
      ),
    ),
  );
  console.log(`topological list: ${Math.round(performance.now() - start)} ms`);

  const blocks = [];
  let loaded = count;
  while (loaded < load) {
    const block = await webview.evaluate(loadNext);
    loaded = block.count;
    blocks.push(block);
  }
  const marks = [1_000, 5_000, 10_000, 50_000, 100_000].filter((m) => m <= load);
  console.log('load more (scroll to the end until the next block is shown):');
  for (const mark of marks) {
    const near = blocks.filter((b) => b.count <= mark).slice(-5);
    if (near.length === 0) continue;
    const times = near.map((b) => b.time).sort((a, b) => a - b);
    console.log(`  at ${mark} commits: ${Math.round(times[Math.floor(times.length / 2)])} ms`);
  }
  console.log(`  slowest block: ${Math.round(Math.max(...blocks.map((b) => b.time)))} ms`);

  for (const [name, step] of [
    ['3 rows per frame', 72],
    ['one page per frame', 600],
  ]) {
    const s = await webview.evaluate(scroll(step, 240));
    console.log(
      `scroll ${name} (${loaded} loaded, ${s.rows} rows in the DOM): frame median ` +
        `${s.median.toFixed(1)} ms, p95 ${s.p95.toFixed(1)} ms, max ${s.max.toFixed(1)} ms, ` +
        `${s.slow}/240 frames over 34 ms`,
    );
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await stop();
}
