// The handler is called directly: opening a vscode:// URI through the operating system would
// reach the user's VS Code. Only repositories of the workspace are used, because any other one
// would be opened in a new window.
import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { buildLaunchUri } from '../../src/core/launchRequest';
import type { RecordedPanel, TestApi } from '../../src/vscode/testApi';
import {
  closeAllEditors,
  EXTENSION_ID,
  hashes,
  loadedHashes,
  logTabs,
  repo,
  testApi,
  waitFor,
} from './helpers';

suite('URI handler', () => {
  let api: TestApi;

  suiteSetup(async () => {
    api = await testApi();
  });

  setup(closeAllEditors);
  suiteTeardown(closeAllEditors);

  async function handle(request: { repo: string; path?: string }): Promise<void> {
    // `Uri.parse` decodes the query once, as VS Code does for an incoming URI.
    await api.uriHandler.handleUri(vscode.Uri.parse(buildLaunchUri(EXTENSION_ID, request)));
  }

  async function opened(request: { repo: string; path?: string }, title: string) {
    const count = api.panels.length;
    await handle(request);
    assert.equal(api.panels.length, count + 1, 'no new panel');
    await waitFor(`the tab "${title}"`, () => logTabs().some((tab) => tab.label === title));
    return loadedHashes(api.panels[count] as RecordedPanel);
  }

  test('opens the log of the repository', async () => {
    const loaded = await opened({ repo }, 'Log: repo');
    assert.equal(loaded.length, hashes('--all').length);
  });

  test('opens a file log for a path with spaces', async () => {
    const path = 'file with spaces.txt';
    const loaded = await opened({ repo, path }, `Log: ${path}`);
    assert.deepEqual(loaded, hashes('--all', '--topo-order', '--', path));
  });

  test('rebases a path relative to a subfolder onto the repository root', async () => {
    const loaded = await opened({ repo: join(repo, 'src'), path: 'main.txt' }, 'Log: main.txt');
    assert.deepEqual(loaded, hashes('--all', '--topo-order', '--', 'src/main.txt'));
  });

  test('opens nothing for a folder that does not exist', async () => {
    const count = api.panels.length;
    await handle({ repo: join(repo, 'missing') });
    assert.equal(api.panels.length, count);
    assert.equal(logTabs().length, 0);
  });
});
