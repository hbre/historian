// Starts the test build of the app (`npm run app:test`) with a script in its pages.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const APP = resolve(
  `src-tauri/target/debug/historian${process.platform === 'win32' ? '.exe' : ''}`,
);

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

/**
 * Runs the app until the probe script reports its result; returns all reports in one object.
 * `trust` answers the question. `system` is the language of the system for this start (macOS), so
 * that the tests are the same on every computer.
 */
export async function runApp({ folder, args, script, trust, cwd, system = 'en', env = {} }) {
  const page = join(folder, 'probe.js');
  writeFileSync(
    page,
    ['pageTools.js', script].map((name) => readFileSync(resolve('test/app', name))).join('\n'),
  );
  const language = process.platform === 'darwin' ? ['-AppleLanguages', `(${system})`] : [];
  const { stdout } = await promisify(execFile)(APP, [...args, ...language], {
    timeout: 60_000,
    cwd,
    env: {
      ...process.env,
      HISTORIAN_PROBE: page,
      HISTORIAN_PROBE_TRUST: trust,
      HISTORIAN_PROBE_CONFIG: folder,
      ...env,
    },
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
