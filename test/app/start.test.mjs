// A start outside a repository: the start window offers the known ones.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, commit, remove } = createFolder('start');
const recentFile = join(folder, 'recent.json');

before(() => {
  commit('one', { 'a.txt': 'one\n' });
  writeFileSync(recentFile, JSON.stringify({ recent: [`${folder}/gone`, repo] }));
});
after(remove);

test('a known repository can be made a favorite and opened', async () => {
  const result = await runApp({
    folder,
    args: [],
    cwd: folder,
    script: 'startProbe.js',
    trust: 'no',
    env: { GIT_CEILING_DIRECTORIES: folder },
  });
  assert.deepEqual(result, { entries: 1, favorite: true, commits: '1 commit' });
  assert.equal(JSON.parse(readFileSync(recentFile, 'utf8')).favorites.length, 1);
});
