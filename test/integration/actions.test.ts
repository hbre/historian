// The message flow of the writing actions (SPEC iteration 2) in a real VS Code. Only the actions
// without a dialog: a test cannot answer a QuickPick or a modal warning. The dialog flows are
// covered by test/unit/actionController.test.ts.
import * as assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { Ref } from '../../src/shared/types';
import type { RecordedPanel, TestApi } from '../../src/vscode/testApi';
import {
  closeAllEditors,
  git,
  loadedHashes,
  outside,
  postedCommits,
  repo,
  testApi,
  waitFor,
} from './helpers';

const branch = (cwd: string) => git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim();

/** The delivered commit with this badge, the latest delivery first. */
function commitWith(panel: RecordedPanel, ref: Ref) {
  const commit = postedCommits(panel)
    .reverse()
    .find((c) => c.refs.some((r) => r.kind === ref.kind && r.name === ref.name));
  assert.ok(commit, `no commit with the badge ${ref.name}`);
  return commit;
}

suite('Git actions', () => {
  let api: TestApi;

  suiteSetup(async () => {
    api = await testApi();
  });

  suiteTeardown(async () => {
    await closeAllEditors();
    git(repo, 'switch', '-q', 'main');
  });

  setup(closeAllEditors);

  async function open(command: string, ...args: unknown[]): Promise<RecordedPanel> {
    const count = api.panels.length;
    await vscode.commands.executeCommand(command, ...args);
    const panel = api.panels[count];
    assert.ok(panel, 'no new panel');
    await loadedHashes(panel);
    return panel;
  }

  const canWrite = (panel: RecordedPanel) =>
    panel.posted.flatMap(({ message }) => (message.type === 'init' ? [message.canWrite] : []))[0];

  test('a view of the workspace allows writing and names the local branches', async () => {
    const panel = await open('historian.showLog');
    assert.equal(canWrite(panel), true);
    const state = await waitFor('the repository state', () =>
      panel.posted.map(({ message }) => message).find((m) => m.type === 'repoState'),
    );
    assert.ok(state.localBranches.includes('feature'));
  });

  test('switching to a branch badge switches and reloads the view', async () => {
    const panel = await open('historian.showLog');
    const ref: Ref = { kind: 'branch', name: 'feature' };
    const { hash } = commitWith(panel, ref);
    panel.send({ type: 'refAction', action: 'switch', hash, ref });

    await waitFor('the switched list', () =>
      postedCommits(panel).some((c) => c.refs.some((r) => r.name === 'feature' && r.isCurrent)),
    );
    assert.equal(branch(repo), 'feature');
    git(repo, 'switch', '-q', 'main');
  });

  test('fetch brings the branches of a remote into the view', async () => {
    const remote = join(repo, '..', 'fetch-remote.git');
    git(repo, 'clone', '-q', '--bare', repo, remote);
    git(remote, 'branch', 'only-remote', 'main');
    git(repo, 'remote', 'add', 'upstream', remote);
    try {
      const panel = await open('historian.showLog');
      panel.send({ type: 'fetch' });
      await waitFor('the fetched branch', () =>
        postedCommits(panel).some((c) => c.refs.some((r) => r.name === 'upstream/only-remote')),
      );
    } finally {
      git(repo, 'remote', 'remove', 'upstream');
      rmSync(remote, { recursive: true, force: true });
    }
  });

  test('a repository outside the workspace cannot be changed', async () => {
    const panel = await open('historian.showFileLog', vscode.Uri.file(outside));
    assert.equal(canWrite(panel), false);
    const ref: Ref = { kind: 'branch', name: 'feature' };
    const { hash } = commitWith(panel, ref);
    panel.send({ type: 'refAction', action: 'switch', hash, ref });
    // There is nothing to wait for; give a wrongly started switch the time to happen.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal(branch(outside), 'main');
  });
});
