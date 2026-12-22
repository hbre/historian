// Windows and processes of the real app: a start that fails, one diff window, the end of the app.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmdirSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, git, commit, remove } = createFolder('windows');
const started = `${folder}/started`;

// In the shell of Git for Windows, `$$` is not the ID that the system knows.
const PRINT_ID = process.platform === 'win32' ? 'cat /proc/$$/winpid' : 'echo $$';

before(() => {
  commit('one', { 'a.txt': 'one\n', 'b.json': '{\n"a": 1\n}\n' });
  commit('two', { 'a.txt': 'two\n', 'b.json': '{\n  "a": 1\n}\n' });
});
after(remove);

test('a start that opens no window ends after its message', async () => {
  const outside = join(folder, 'no-repository');
  mkdirSync(outside);
  const result = await runApp({ folder, args: [outside], script: 'windowsProbe.js', trust: 'no' });
  assert.deepEqual(result, { message: `"${outside}" is not inside a Git repository.` });
});

test('the folder of the start is not locked', { skip: process.platform !== 'win32' }, async () => {
  const start = join(folder, 'start');
  mkdirSync(start);
  const running = runApp({
    folder,
    args: [repo],
    script: 'windowsProbe.js',
    trust: 'no',
    cwd: start,
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  rmdirSync(start);
  await running;
});

test('two quick requests share one diff window, which survives a reload', async () => {
  const result = await runApp({ folder, args: [repo], script: 'windowsProbe.js', trust: 'no' });
  assert.deepEqual(result, { loads: 2, path: 'b.json', changedLines: true, colors: true });
});

test('Git does not outlive the app', async () => {
  commit('attributes', { '.gitattributes': '*.txt filter=slow\n' });
  // Reading the working tree waits for this filter.
  git('config', 'filter.slow.clean', `${PRINT_ID} >>"${started}"; sleep 60; cat`);
  // Git has to compare the content again.
  utimesSync(join(repo, 'a.txt'), 1, 1);
  // The other tests answered "no".
  rmSync(join(folder, 'trust.json'));
  await runApp({ folder, args: [repo], script: 'windowsProbe.js', trust: 'yes' });
  const processes = readFileSync(started, 'utf8').trim().split('\n').map(Number);
  assert.ok(processes.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 500));
  for (const id of processes) {
    assert.throws(() => process.kill(id, 0), { code: 'ESRCH' });
  }
});
