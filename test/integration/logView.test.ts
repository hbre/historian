import * as assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { FileChange } from '../../src/shared/types';
import type { RecordedPanel, TestApi } from '../../src/vscode/testApi';
import {
  closeAllEditors,
  git,
  hashes,
  loadedHashes,
  logTabs,
  repo,
  testApi,
  waitFor,
} from './helpers';

/** Smaller than the fixture repo, so that the webview has to ask for more blocks. */
const PAGE_SIZE = 3;

function setPageSize(value: number | undefined): Thenable<void> {
  return vscode.workspace
    .getConfiguration('historian')
    .update('pageSize', value, vscode.ConfigurationTarget.Global);
}

/** Selects a commit and returns the file list that was posted for it. */
async function select(panel: RecordedPanel, hash: string) {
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

/** Opens the internal diff as a double-click would and returns the texts of both sides. */
async function openDiff(
  panel: RecordedPanel,
  left: string,
  right: string,
  file: FileChange,
): Promise<{ original: vscode.Uri; before: string; after: string }> {
  panel.send({ type: 'openDiff', mode: 'default', left, right, file });
  const input = await waitFor('the diff editor', () => {
    for (const tab of vscode.window.tabGroups.all.flatMap((group) => group.tabs)) {
      if (
        tab.input instanceof vscode.TabInputTextDiff &&
        tab.input.modified.path.endsWith(`/${file.path}`)
      ) {
        return tab.input;
      }
    }
    return undefined;
  });
  const text = async (uri: vscode.Uri) => (await vscode.workspace.openTextDocument(uri)).getText();
  return {
    original: input.original,
    before: await text(input.original),
    after: await text(input.modified),
  };
}

suite('Log view', () => {
  let api: TestApi;

  suiteSetup(async () => {
    api = await testApi();
    await setPageSize(PAGE_SIZE);
  });

  suiteTeardown(async () => {
    await closeAllEditors();
    await setPageSize(undefined);
  });

  setup(closeAllEditors);

  /** Runs a command that opens a new view and returns its record. */
  async function open(command: string, ...args: unknown[]): Promise<RecordedPanel> {
    const count = api.panels.length;
    await vscode.commands.executeCommand(command, ...args);
    assert.equal(api.panels.length, count + 1, 'no new panel');
    return api.panels[count] as RecordedPanel;
  }

  test('showLog opens the panel, and the webview loads all commits', async () => {
    const panel = await open('historian.showLog');
    await waitFor('the log tab', () => logTabs().length === 1);
    assert.equal(logTabs()[0]?.label, 'Log: repo');

    const loaded = await loadedHashes(panel);
    assert.deepEqual([...loaded].sort(), hashes('--all').sort());

    // The script of the webview runs: it said `ready`, got `init` and the commits, and after
    // rendering a block it asked for the next one by itself.
    assert.equal(panel.received[0]?.type, 'ready');
    assert.equal(panel.posted[0]?.message.type, 'init');
    assert.equal(panel.posted[0]?.delivered, true);
    const skips = panel.received.flatMap((m) => (m.type === 'loadMore' ? [m.skip] : []));
    assert.equal(skips[0], PAGE_SIZE);
    assert.equal(skips.length, Math.floor(loaded.length / PAGE_SIZE));
  });

  test('showLog a second time focuses the existing panel', async () => {
    const panel = await open('historian.showLog');
    await loadedHashes(panel);
    const count = api.panels.length;
    await vscode.commands.executeCommand('historian.showLog');
    assert.equal(api.panels.length, count);
    assert.equal(logTabs().length, 1);
  });

  test('showFileLog shows only the commits of the file', async () => {
    const panel = await open('historian.showFileLog', vscode.Uri.file(join(repo, 'README.md')));
    await waitFor('the log tab', () => logTabs()[0]?.label === 'Log: README.md');
    const loaded = await loadedHashes(panel);
    assert.deepEqual(loaded, hashes('--all', '--topo-order', '--', 'README.md'));
    assert.ok(loaded.length < hashes('--all').length);
  });

  test('a range filter shows the same commits as git log (SPEC F9.2)', async () => {
    const panel = await open('historian.showLog');
    await loadedHashes(panel);
    const start = panel.posted.length;
    const refs = ['refs/heads/feature', 'refs/heads/main'];
    panel.send({ type: 'setFilter', filter: { scope: { kind: 'refs', refs, range: 'exclude' } } });
    const after = () => panel.posted.slice(start);
    await waitFor('the filtered list', () =>
      after().some(
        ({ message, delivered }) =>
          message.type === 'commits' && !message.hasMore && delivered === true,
      ),
    );
    assert.deepEqual(after().find(({ message }) => message.type === 'filter')?.message, {
      type: 'filter',
      filter: { scope: { kind: 'refs', refs, range: 'exclude' } },
      view: {
        firstParent: false,
        noMerges: false,
        labeledOnly: false,
        followRenames: false,
        hiddenLabels: [],
      },
      graph: false,
    });
    const shown = after().flatMap(({ message }) =>
      message.type === 'commits' ? message.commits.map((c) => c.hash) : [],
    );
    const expected = hashes('--topo-order', 'feature..main');
    assert.ok(expected.length > PAGE_SIZE);
    assert.deepEqual(shown, expected);
  });

  test('double-click on a changed file opens the internal diff', async () => {
    const panel = await open('historian.showLog');
    await loadedHashes(panel);
    const commit = hashes('-1', '--all', '--grep=Extend app.txt')[0] as string;
    const list = await select(panel, commit);
    const file = list.files.find((f) => f.path === 'src/app.txt');
    assert.ok(file);

    const diff = await openDiff(panel, list.left, list.right, file);
    assert.equal(diff.original.scheme, 'historian-git');
    assert.equal(diff.before, git(repo, 'show', `${commit}^:src/app.txt`));
    assert.equal(diff.after, git(repo, 'show', `${commit}:src/app.txt`));
  });

  test('the diff of an added file has an empty left side', async () => {
    const panel = await open('historian.showLog');
    await loadedHashes(panel);
    const commit = hashes('-1', '--all', '--grep=Feature: new file')[0] as string;
    const list = await select(panel, commit);
    const file = list.files.find((f) => f.status === 'A');
    assert.ok(file);

    const diff = await openDiff(panel, list.left, list.right, file);
    assert.equal(diff.before, '');
    assert.equal(diff.after, 'Feature\n');
  });
  test('the working tree row lists the changes, shows their diff and leaves the repository alone (SPEC F11)', async () => {
    const readme = join(repo, 'README.md');
    const before = readFileSync(readme, 'utf8');
    const extra = join(repo, 'untracked-extra.txt');
    try {
      writeFileSync(readme, `${before}changed\n`);
      writeFileSync(extra, 'extra\n');
      const status = git(repo, 'status', '--porcelain');
      const panel = await open('historian.showLog');
      await loadedHashes(panel);
      await waitFor('the working tree row', () =>
        panel.posted.some((p) => p.message.type === 'workingTree' && p.message.present),
      );

      panel.send({ type: 'selectWorkingTree' });
      const list = await waitFor(
        'the working tree file list',
        () =>
          panel.posted.flatMap((p) =>
            p.message.type === 'files' && p.message.right === 'WORKTREE' ? [p.message] : [],
          )[0],
      );
      assert.deepEqual(
        list.files.map((f) => [f.status, f.path, f.untracked ?? false]),
        [
          ['M', 'README.md', false],
          ['A', 'untracked-extra.txt', true],
        ],
      );
      const file = list.files[0] as FileChange;
      const diff = await openDiff(panel, list.left, list.right, file);
      assert.equal(diff.before, git(repo, 'show', 'HEAD:README.md'));
      assert.equal(diff.after, `${before}changed\n`);

      // F12: "Show log of this file" opens a second view for the path.
      const count = api.panels.length;
      panel.send({ type: 'fileAction', action: 'log', hash: list.right, path: 'README.md' });
      await waitFor('the file log', () => api.panels.length === count + 1);
      assert.equal(api.panels[count]?.title, 'Log: README.md');
      assert.equal(git(repo, 'status', '--porcelain'), status);
    } finally {
      writeFileSync(readme, before);
      rmSync(extra, { force: true });
    }
  });

  test('navigation: "Go to…", "contained in" and copy (SPEC F13)', async () => {
    const panel = await open('historian.showLog');
    const loaded = await loadedHashes(panel);
    const target = loaded[loaded.length - 1] as string;

    // F13.3: a branch name is resolved; the webview selects the commit and asks for its files.
    const revealed = (hash: string) =>
      panel.posted.some((p) => p.message.type === 'reveal' && p.message.hash === hash);
    const received = panel.received.length;
    panel.send({ type: 'goTo', hash: 'v0.1' });
    const tagged = git(repo, 'rev-parse', 'v0.1^{commit}').trim();
    await waitFor('the reveal of the tag', () => revealed(tagged));
    await waitFor('the selection of the revealed commit', () =>
      panel.received
        .slice(received)
        .some((m) => m.type === 'selectCommits' && m.hashes[0] === tagged),
    );

    // F13.3: a commit that the filter leaves out is not revealed, and the list stays usable.
    panel.send({
      type: 'setFilter',
      filter: { scope: { kind: 'refs', refs: ['refs/heads/feature'] } },
    });
    await waitFor('the list of the feature branch', () =>
      panel.posted.some(
        (p) => p.message.type === 'filter' && p.message.filter.scope.kind === 'refs',
      ),
    );
    const outside = git(repo, 'rev-parse', 'main').trim();
    assert.notEqual(outside, target);
    const before = panel.posted.length;
    panel.send({ type: 'goTo', hash: outside });
    await waitFor('the end of "Go to…"', () =>
      panel.posted
        .slice(before)
        .some((p) => p.message.type === 'goToProgress' && !p.message.active),
    );
    assert.equal(revealed(outside), false);

    // F13.4 and F13.5 for a commit of the (filtered) list.
    panel.send({ type: 'containedIn', hash: tagged });
    const contained = await waitFor(
      'the "contained in" answer',
      () =>
        panel.posted.flatMap((p) =>
          p.message.type === 'containedIn' && p.message.hash === tagged ? [p.message] : [],
        )[0],
    );
    assert.deepEqual(
      contained.branches,
      git(repo, 'branch', '--contains', tagged, '--format=%(refname:short)')
        .split('\n')
        .filter((name) => name !== '')
        .sort(),
    );
    assert.ok(contained.tags.includes('v0.1'));

    panel.send({ type: 'copyCommitInfo', hashes: [tagged], what: 'all' });
    let text = '';
    for (let i = 0; i < 100 && !text.startsWith(`commit ${tagged}`); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      text = await vscode.env.clipboard.readText();
    }
    assert.ok(text.startsWith(`commit ${tagged}`), text);
    assert.match(text, /changed files?:/);
  });
});
