// "Go to…" and "Select…" in the real app, with two windows of the same repository.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, git, commit, remove } = createFolder('dialogs');

before(() => {
  commit('one', { 'a.txt': 'one\n' });
  git('tag', 'v1');
  git('switch', '--quiet', '-c', 'topic');
  commit('on topic', { 'b.txt': 'b\n' });
  git('switch', '--quiet', 'main');
  commit('two', { 'a.txt': 'two\n' });
});
after(remove);

test('the dialogs answer the window that asked', async () => {
  const result = await runApp({
    folder,
    args: [repo],
    script: 'dialogProbe.js',
    trust: 'no',
    env: { HISTORIAN_PROBE_SECOND: `${repo}/a.txt` },
  });
  assert.deepEqual(result, {
    watching: true,
    focus: true,
    entries: ['HEAD', 'main', 'topic', 'v1'],
    afterEscape: '',
    tag: true,
    typed: true,
    okDisabled: true,
    count: '2 selected',
    scope: result.scope,
    noMatch: 'No matching entries',
    preselected: '2 selected',
    scopeAfterCancel: result.scope,
  });
  assert.match(result.scope, /main.*topic|2/);
});
