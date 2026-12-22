// The real app with a repository whose configuration runs commands (needs the build of
// `npm run app:test`). Without trust none of them may run.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';

const APP = resolve('src-tauri/target/debug/historian');
const folder = mkdtempSync(join(tmpdir(), 'historian-trust-'));
const repo = join(folder, 'repo');
const filterRan = join(folder, 'filter-ran');
const toolRan = join(folder, 'tool-ran');
const trustFile = join(folder, 'trust.json');

function git(...args) {
  execFileSync('git', ['-C', repo, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
}

before(() => {
  execFileSync('git', ['init', '--quiet', repo]);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  for (const text of ['one', 'two']) {
    writeFileSync(join(repo, 'a.txt'), `${text}\n`);
    git('add', '.');
    git('commit', '--quiet', '-m', text);
  }
  writeFileSync(join(repo, '.gitattributes'), '*.txt filter=probe\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'three');
  writeFileSync(join(repo, 'a.txt'), 'changed\n');
  git('config', 'filter.probe.clean', `sh -c 'touch "${filterRan}"; cat'`);
  git('config', 'diff.tool', 'probe');
  git('config', 'difftool.prompt', 'false');
  git('config', 'difftool.probe.cmd', `touch "${toolRan}"`);
});
after(() => rmSync(folder, { recursive: true, force: true }));

async function start(answer) {
  rmSync(filterRan, { force: true });
  rmSync(toolRan, { force: true });
  const { stdout } = await promisify(execFile)(APP, [repo], {
    timeout: 40_000,
    env: {
      ...process.env,
      HISTORIAN_PROBE: resolve('test/app/trustProbe.js'),
      HISTORIAN_PROBE_TRUST: answer,
      HISTORIAN_PROBE_TRUST_FILE: trustFile,
    },
  });
  const result = JSON.parse(stdout.trim().split('\n').at(-1));
  assert.equal(result.error, undefined);
  return { ...result, filterRan: existsSync(filterRan), toolRan: existsSync(toolRan) };
}

const answers = () => Object.values(JSON.parse(readFileSync(trustFile, 'utf8')));

test('without trust nothing configured in the repository runs', async () => {
  const result = await start('no');
  assert.equal(result.workingRow, false);
  assert.equal(result.filterRan, false);
  assert.equal(result.toolRan, false);
  assert.deepEqual(answers(), [false]);
});

test('with trust the working tree and the external diff are available', async () => {
  // Asked again by the first action, because the stored answer is "no".
  const asked = await start('yes');
  assert.equal(asked.toolRan, true);
  assert.deepEqual(answers(), [true]);
  // The stored answer is enough: a question would be answered with "no".
  const stored = await start('no');
  assert.equal(stored.workingRow, true);
  assert.equal(stored.filterRan, true);
  assert.equal(stored.toolRan, true);
});
