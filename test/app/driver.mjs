// Starts the test build of the app (`npm run app:test`) with a script in its pages.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TIMEOUT = 60_000;
const LINUX = process.platform === 'linux';
const WINDOWS = process.platform === 'win32';
const NAME = LINUX ? 'historian-app' : `historian${WINDOWS ? '.exe' : ''}`;
export const APP = resolve('src-tauri/target/debug', NAME);

/** The output of the app. At the timeout everything it started ends too (`xvfb-run` is a script). */
function run({ file, args, cwd, env }, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd,
      env,
      // Its own process group; Windows has none and would open a console.
      detached: !WINDOWS,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8').on('data', (text) => (output[name] += text));
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (WINDOWS) {
        child.kill();
      } else {
        process.kill(-child.pid, 'SIGTERM');
      }
    }, timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) {
        resolve(output.stdout);
      } else {
        const reason = timedOut ? 'did not end in time' : `ended with ${code}`;
        reject(new Error(`The app ${reason}\n${output.stdout}${output.stderr}`));
      }
    });
  });
}

/** An empty folder with a repository `repo` in it. */
export function createFolder(name) {
  // With `/` also on Windows, for the shell commands of the tests.
  const folder = mkdtempSync(join(tmpdir(), `historian-${name}-`)).replaceAll('\\', '/');
  const repo = join(folder, 'repo');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { env });
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', repo], { env });
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  return {
    folder,
    repo,
    git,
    commit(message, files) {
      for (const [path, text] of Object.entries(files)) {
        writeFileSync(join(repo, path), text);
      }
      git('add', '.');
      git('commit', '--quiet', '-m', message);
    },
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

/** The variables for a language of the system. WebKit takes English if the locale is not installed. */
function localeOf(system) {
  const name = system.replace('-', '_');
  return { LANG: `${name}.UTF-8`, LC_ALL: `${name}.UTF-8`, LANGUAGE: name };
}

/**
 * On Linux every start has a display of its own: nothing covers the windows, the tests can run at
 * the same time, and they do not disturb the desktop. The pages keep their storage in `folder`.
 * `system` is the language of the system for this start (Linux).
 */
export function inDisplay({ folder, file, args, cwd, system = 'en', env }) {
  const all = { ...process.env, HISTORIAN_PROBE_CONFIG: folder, ...env };
  if (!LINUX) {
    return run({ file, args, cwd, env: all }, TIMEOUT);
  }
  // Some versions of `xvfb-run` mix stderr into stdout, so it goes to a file.
  const errors = join(folder, 'stderr.log');
  const start = ['sh', '-c', 'exec "$0" "$@" 2>"$HISTORIAN_TEST_STDERR"', file, ...args];
  return run(
    {
      file: 'xvfb-run',
      args: ['--auto-servernum', '--server-args=-screen 0 1600x1000x24', ...start],
      cwd,
      env: {
        ...all,
        GDK_BACKEND: 'x11',
        HISTORIAN_TEST_STDERR: errors,
        ...localeOf(system),
        WAYLAND_DISPLAY: undefined,
        XDG_CACHE_HOME: join(folder, 'cache'),
        XDG_DATA_HOME: join(folder, 'data'),
      },
    },
    TIMEOUT,
  ).catch((error) => {
    error.message += existsSync(errors) ? readFileSync(errors, 'utf8') : '';
    throw error;
  });
}

/**
 * Runs the app until the probe script reports its result; returns all reports in one object.
 * `trust` answers the question. `system` is the language of the system for this start (macOS and
 * Linux), so that the tests are the same on every computer.
 */
export async function runApp({ folder, args, script, trust, cwd, system = 'en', env = {} }) {
  const page = join(folder, 'probe.js');
  writeFileSync(
    page,
    ['pageTools.js', script].map((name) => readFileSync(resolve('test/app', name))).join('\n'),
  );
  const language = process.platform === 'darwin' ? ['-AppleLanguages', `(${system})`] : [];
  const stdout = await inDisplay({
    folder,
    file: APP,
    system,
    args: [...args, ...language],
    cwd,
    env: { HISTORIAN_PROBE: page, HISTORIAN_PROBE_TRUST: trust, ...env },
  });
  const reports = stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  for (const { error } of reports) {
    assert.equal(error, undefined);
  }
  return Object.assign({}, ...reports);
}
