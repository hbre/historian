// The settings window in the real app: opened by a missing diff tool, applied in all windows.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, commit, remove } = createFolder('settings');
const toolRan = `${folder}/tool-ran`;
const settingsFile = join(folder, 'settings.json');
const env = {
  PATH: `${join(folder, 'bin')}${delimiter}${process.env.PATH}`,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

before(() => {
  commit('one', { 'a.txt': 'one\n' });
  commit('two', { 'a.txt': 'two\n' });
  mkdirSync(join(folder, 'bin'));
  writeFileSync(join(folder, 'bin/bcomp'), `#!/bin/sh\ncat "$1" "$2" >"${toolRan}"\n`, {
    mode: 0o755,
  });
});
after(remove);

test('without a diff tool the settings open, and what is chosen counts everywhere', async () => {
  const { darkAtStart, ...result } = await runApp({
    folder,
    args: [repo],
    script: 'settingsProbe.js',
    trust: 'yes',
    env,
  });
  assert.deepEqual(result, {
    refused: true,
    notice: 'No external diff tool is configured. Choose one below, then open the diff again.',
    focus: 'externalDiffTool',
    gitTool: 'From the Git configuration (none)',
    theme: 'system',
    badFont: false,
    badSize: false,
    refusedByHost: true,
    tool: 'bc',
    logFont: '15px',
    logScheme: !darkAtStart,
    diffFont: 'Courier New',
    diffSize: '17px',
    diffDark: !darkAtStart,
  });
  assert.equal(readFileSync(toolRan, 'utf8'), 'one\ntwo\n');
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), {
    language: 'auto',
    theme: darkAtStart ? 'light' : 'dark',
    fontFamily: '',
    fontSize: 15,
    editorFontFamily: 'Courier New',
    editorFontSize: 17,
    defaultDiff: 'internal',
    externalDiffTool: 'bc',
    pageSize: 500,
  });
});

for (const theme of ['light', 'dark']) {
  test(`stored settings count from the start (${theme})`, async () => {
    writeFileSync(join(folder, 'trust.json'), '{}');
    writeFileSync(toolRan, '');
    writeFileSync(
      settingsFile,
      JSON.stringify({ theme, fontSize: 16, defaultDiff: 'external', externalDiffTool: 'bc' }),
    );
    const result = await runApp({
      folder,
      args: [repo],
      script: 'settingsRestartProbe.js',
      trust: 'no',
      env,
    });
    // Without trust a double-click shows the internal diff.
    assert.deepEqual(result, {
      darkAtStart: theme === 'dark',
      button: '16px',
      fits: true,
      internalDiff: true,
    });
    assert.ok(existsSync(toolRan));
    assert.equal(readFileSync(toolRan, 'utf8'), '');
  });
}
