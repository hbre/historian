// Shared by the integration tests. They run inside the extension host of a real VS Code; the
// fixture repos come from .vscode-test.mjs.
import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import type { Commit } from '../../src/shared/types';
import type { RecordedPanel, TestApi } from '../../src/vscode/testApi';

export const EXTENSION_ID = 'hbre.historian-for-git';

function env(name: string): string {
  const value = process.env[name];
  assert.ok(value, `${name} is not set; run the tests with "npm run test:integration".`);
  return value;
}

export const repo = env('HISTORIAN_TEST_REPO');
export const outside = env('HISTORIAN_TEST_OUTSIDE');

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function hashes(...args: string[]): string[] {
  return git(repo, 'log', '--format=%H', ...args)
    .split('\n')
    .filter((line) => line !== '');
}

export async function testApi(): Promise<TestApi> {
  const extension = vscode.extensions.getExtension<TestApi | undefined>(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not installed`);
  const api = await extension.activate();
  assert.ok(api, 'the extension did not return the test API');
  return api;
}

export async function waitFor<T>(
  what: string,
  probe: () => T | undefined | false,
  timeoutMs = 15_000,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const result = probe();
    if (result !== undefined && result !== false) {
      return result;
    }
    if (Date.now() > end) {
      assert.fail(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Editor tabs of log views. */
export function logTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('historian.log'),
    );
}

export async function closeAllEditors(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await waitFor('all log tabs to close', () => logTabs().length === 0);
}

/** The commits of all blocks that were posted to the view. */
export function postedCommits(panel: RecordedPanel): Commit[] {
  return panel.posted.flatMap(({ message }) => (message.type === 'commits' ? message.commits : []));
}

/**
 * Waits until the view has all commits, and checks that they went to a live webview. Returns
 * their hashes.
 */
export async function loadedHashes(panel: RecordedPanel): Promise<string[]> {
  await waitFor(`all commits of "${panel.title}"`, () => {
    const errors = panel.posted.filter(({ message }) => message.type === 'error');
    assert.deepEqual(errors, []);
    return panel.posted.some(
      ({ message, delivered }) =>
        message.type === 'commits' && !message.hasMore && delivered === true,
    );
  });
  return postedCommits(panel).map((commit) => commit.hash);
}

/** Selects a commit and returns the file list that was posted for it. */
export async function select(panel: RecordedPanel, hash: string) {
  panel.send({ type: 'selectCommits', hashes: [hash] });
  return waitFor('the file list', () => {
    for (const { message } of panel.posted) {
      assert.notEqual(message.type, 'detailError');
      if (message.type === 'files' && message.right === hash) {
        return message;
      }
    }
    return undefined;
  });
}
