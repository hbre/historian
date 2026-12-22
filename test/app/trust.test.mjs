// The real app with a repository whose configuration runs commands. Without trust none may run.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, git, commit, remove } = createFolder('trust');
const filterRan = join(folder, 'filter-ran');
const toolRan = join(folder, 'tool-ran');
const textconvRan = join(folder, 'textconv-ran');

before(() => {
  commit('one', { 'a.txt': 'one\n' });
  commit('two', { 'a.txt': 'two\n' });
  writeFileSync(join(repo, '.gitattributes'), '*.txt filter=probe diff=probe\n');
  git('add', '.gitattributes');
  // A submodule entry, whose commit would be shown with textconv.
  const target = String(git('rev-parse', 'HEAD')).trim();
  git('update-index', '--add', '--cacheinfo', `160000,${target},sub`);
  git('commit', '--quiet', '-m', 'three');
  // As in the middle of a merge: the unresolved files are read.
  writeFileSync(join(repo, '.git/MERGE_HEAD'), String(git('rev-parse', 'HEAD~1')));
  writeFileSync(join(repo, 'a.txt'), 'changed\n');
  git('config', 'filter.probe.clean', `sh -c 'touch "${filterRan}"; cat'`);
  git('config', 'diff.probe.textconv', `touch "${textconvRan}"; cat`);
  git('config', 'diff.tool', 'probe');
  git('config', 'difftool.prompt', 'false');
  git('config', 'difftool.probe.cmd', `touch "${toolRan}"`);
});
after(remove);

async function start(trust) {
  rmSync(filterRan, { force: true });
  rmSync(toolRan, { force: true });
  rmSync(textconvRan, { force: true });
  const { message, ...result } = await runApp({
    folder,
    args: [repo],
    script: 'trustProbe.js',
    trust,
  });
  assert.match(message, /:sub: bad file/);
  return {
    ...result,
    filterRan: existsSync(filterRan),
    toolRan: existsSync(toolRan),
    textconvRan: existsSync(textconvRan),
  };
}

const answers = () => Object.values(JSON.parse(readFileSync(join(folder, 'trust.json'), 'utf8')));

test('without trust nothing configured in the repository runs', async () => {
  const result = await start('no');
  assert.deepEqual(result, {
    workingRow: false,
    filterRan: false,
    toolRan: false,
    textconvRan: false,
  });
  assert.deepEqual(answers(), [false]);
});

test('with trust the working tree and the external diff are available', async () => {
  // Asked again by the first action, because the stored answer is "no".
  const asked = await start('yes');
  assert.equal(asked.toolRan, true);
  assert.deepEqual(answers(), [true]);
  // The stored answer is enough: a question would be answered with "no".
  assert.deepEqual(await start('no'), {
    workingRow: true,
    filterRan: true,
    toolRan: true,
    textconvRan: false,
  });
});
