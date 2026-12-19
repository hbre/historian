// The message flow of iteration 3 (SPEC F9 to F13) in a real VS Code, on the fixture repo: view
// options, search, date range, follow renames, the working tree row, file actions, copy. What
// logView.test.ts covers (range scope, "Go to…", working tree list) is not repeated here.
import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import type { ToHost } from '../../src/shared/protocol';
import type { LogFilter, ViewOptions } from '../../src/shared/types';
import type { RecordedPanel, TestApi } from '../../src/vscode/testApi';
import {
  closeAllEditors,
  git,
  hashes,
  loadedHashes,
  repo,
  select,
  testApi,
  waitFor,
} from './helpers';

/** Smaller than the fixture repo, so that the webview has to ask for more blocks. */
const PAGE_SIZE = 3;

const NO_VIEW: ViewOptions = {
  firstParent: false,
  noMerges: false,
  labeledOnly: false,
  followRenames: false,
  hiddenLabels: [],
};
const ALL: LogFilter = { scope: { kind: 'all' } };

function setPageSize(value: number | undefined): Thenable<void> {
  return vscode.workspace
    .getConfiguration('historian')
    .update('pageSize', value, vscode.ConfigurationTarget.Global);
}

/** Commits of `git log` as `[hash, committer timestamp]`, newest first. */
function dated(...args: string[]): [string, number][] {
  return git(repo, 'log', '--format=%H %ct', ...args)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [hash, time] = line.split(' ') as [string, string];
      return [hash, Number(time)];
    });
}

suite('Filters, view options and file actions', () => {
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

  async function open(command: string, ...args: unknown[]): Promise<RecordedPanel> {
    const count = api.panels.length;
    await vscode.commands.executeCommand(command, ...args);
    const panel = api.panels[count];
    assert.ok(panel, 'no new panel');
    await loadedHashes(panel);
    return panel;
  }

  /**
   * Sends a message that reloads the list and returns the hashes of the new list once it is
   * complete (the pages are asked for by the real webview).
   */
  async function reload(panel: RecordedPanel, message: ToHost) {
    const start = panel.posted.length;
    panel.send(message);
    const after = () => panel.posted.slice(start);
    await waitFor('the new list', () => {
      const entries = after();
      const first = entries.findIndex(({ message: m }) => m.type === 'filter');
      return (
        first >= 0 &&
        entries
          .slice(first)
          .some(
            ({ message: m, delivered }) => m.type === 'commits' && !m.hasMore && delivered === true,
          )
      );
    });
    const entries = after();
    const filter = entries.find(({ message: m }) => m.type === 'filter')?.message;
    assert.equal(filter?.type, 'filter');
    const shown = entries.flatMap(({ message: m }) =>
      m.type === 'commits' && !m.preliminary ? m.commits.map((c) => c.hash) : [],
    );
    return { shown, filter: filter as Extract<typeof filter, { type: 'filter' }> };
  }

  test('"First parent" and "No merges" show what git log shows (SPEC F10.1, F10.2)', async () => {
    const panel = await open('historian.showLog');

    // On the current branch: with "All branches" the merged branch is a start point of its own.
    await reload(panel, { type: 'setFilter', filter: { scope: { kind: 'current' } } });
    const first = await reload(panel, { type: 'setView', view: { ...NO_VIEW, firstParent: true } });
    assert.deepEqual(first.shown, hashes('--topo-order', '--first-parent'));
    assert.ok(first.shown.length < hashes('HEAD').length, 'first parent hides commits');
    assert.equal(first.filter.view.firstParent, true);

    const flat = await reload(panel, { type: 'setView', view: { ...NO_VIEW, noMerges: true } });
    assert.deepEqual(flat.shown, hashes('--topo-order', '--no-merges'));
    assert.ok(flat.shown.length < hashes('HEAD').length, 'merges are hidden');
    // F10.6: no graph while the merges are hidden.
    assert.equal(flat.filter.graph, false);

    await reload(panel, { type: 'setFilter', filter: ALL });
    const back = await reload(panel, { type: 'setView', view: NO_VIEW });
    assert.deepEqual([...back.shown].sort(), hashes('--all').sort());
    assert.equal(back.filter.graph, true);
  });

  test('a search with several words needs all of them, quotes make one term (SPEC F9.5)', async () => {
    const panel = await open('historian.showLog');
    const search = (text: string, extra: Partial<LogFilter['search'] & object> = {}) =>
      reload(panel, {
        type: 'setFilter',
        filter: {
          ...ALL,
          search: { text, field: 'message', regex: false, matchCase: false, ...extra },
        },
      });
    const grep = (...terms: string[]) =>
      hashes('--all', '--topo-order', '--all-match', '-i', ...terms.map((t) => `--grep=${t}`));

    // Both words must occur, in any order, in any case.
    const words = await search('EXTENDED feature');
    assert.deepEqual(words.shown, grep('extended', 'feature'));
    assert.equal(words.shown.length, 1);

    // One of the words alone matches more commits.
    assert.ok(grep('feature').length > words.shown.length);

    const quoted = await search('"Feature: new" file');
    assert.deepEqual(quoted.shown, grep('Feature: new', 'file'));
    assert.equal(quoted.shown.length, 1);

    // "Match case" makes the same words match nothing.
    const cased = await search('EXTENDED feature', { matchCase: true });
    assert.deepEqual(cased.shown, []);
    assert.equal(cased.filter.graph, false);

    const author = await reload(panel, {
      type: 'setFilter',
      filter: {
        ...ALL,
        search: { text: 'Grace', field: 'author', regex: false, matchCase: false },
      },
    });
    assert.deepEqual(author.shown, hashes('--all', '--topo-order', '--author=Grace', '-i'));
    assert.ok(author.shown.length >= 2);
  });

  test('a date range keeps the commits from both days inclusive (SPEC F9.4)', async () => {
    const panel = await open('historian.showLog');
    const all = dated('--all', '--topo-order');
    assert.ok(all.length > 8);
    const times = all.map(([, time]) => time).sort((a, b) => a - b);
    const since = times[3] as number;
    const until = times[times.length - 4] as number;

    const range = await reload(panel, { type: 'setFilter', filter: { ...ALL, since, until } });
    const expected = all.filter(([, time]) => time >= since && time <= until).map(([h]) => h);
    assert.ok(expected.length > 0 && expected.length < all.length);
    assert.deepEqual([...range.shown].sort(), [...expected].sort());
    assert.equal(range.filter.graph, false);

    const open1 = await reload(panel, { type: 'setFilter', filter: { ...ALL, since } });
    assert.deepEqual(
      [...open1.shown].sort(),
      all
        .filter(([, time]) => time >= since)
        .map(([h]) => h)
        .sort(),
    );
  });

  test('"Follow renames" continues the file log under earlier names, also across pages (SPEC F10.4)', async () => {
    const small = 2;
    await setPageSize(small);
    const panel = await open('historian.showFileLog', vscode.Uri.file(join(repo, 'src/main.txt')));
    const plain = hashes('--all', '--topo-order', '--', 'src/main.txt');
    assert.deepEqual(await loadedHashes(panel), plain);

    try {
      const followed = await reload(panel, {
        type: 'setView',
        view: { ...NO_VIEW, followRenames: true },
      });
      const expected = hashes('--all', '--follow', '--', 'src/main.txt');
      assert.ok(expected.length > plain.length, 'the renamed file has an earlier history');
      assert.ok(expected.length > small, 'more than one page');
      assert.deepEqual([...followed.shown].sort(), [...expected].sort());
      assert.equal(followed.filter.view.followRenames, true);
      assert.equal(new Set(followed.shown).size, followed.shown.length, 'no commit twice');
    } finally {
      await setPageSize(PAGE_SIZE);
      // The view options are stored per repository; the other tests expect the default.
      await reload(panel, { type: 'setView', view: NO_VIEW });
    }
  });

  test('refresh updates the row "Working tree changes" (SPEC F11.1, F11.5)', async () => {
    const readme = join(repo, 'README.md');
    const before = readFileSync(readme, 'utf8');
    const rows = (panel: RecordedPanel) =>
      panel.posted.flatMap((p) => (p.message.type === 'workingTree' ? [p.message.present] : []));
    try {
      const panel = await open('historian.showLog');
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(rows(panel).at(-1) ?? false, false, 'a clean tree has no row');

      writeFileSync(readme, `${before}changed\n`);
      const seen = rows(panel).length;
      panel.send({ type: 'refresh' });
      await waitFor('the row', () => rows(panel).length > seen && rows(panel).at(-1) === true);

      // F11.4: not while a date range is active; the filter asks again by itself.
      const filtered = rows(panel).length;
      panel.send({ type: 'setFilter', filter: { ...ALL, since: 1 } });
      await waitFor('the row to go', () => rows(panel).length > filtered && !rows(panel).at(-1));
      panel.send({ type: 'setFilter', filter: ALL });
      await waitFor('the row again', () => rows(panel).at(-1) === true);

      writeFileSync(readme, before);
      const again = rows(panel).length;
      panel.send({ type: 'refresh' });
      await waitFor(
        'the row to go',
        () => rows(panel).length > again && rows(panel).at(-1) === false,
      );
    } finally {
      writeFileSync(readme, before);
    }
  });

  test('file actions: compare with the working file, "Save as…" writes only the chosen target (SPEC F12)', async () => {
    const panel = await open('historian.showLog');
    const commit = hashes('-1', '--all', '--grep=README extended')[0] as string;
    const list = await select(panel, commit);
    const file = list.files.find((f) => f.path === 'README.md');
    assert.ok(file);
    const status = git(repo, 'status', '--porcelain=v2', '--untracked-files=all');
    const index = readFileSync(join(repo, '.git', 'index'));
    const readme = join(repo, 'README.md');

    // F12.3: the version of the commit against the working file, in the internal diff.
    // Compare real paths: on Windows a Uri's `fsPath` has a lower-case drive letter, and the
    // runner's temp folder may be given as a short (8.3) name.
    const canonical = (path: string): string => {
      const real = existsSync(path) ? realpathSync.native(path) : path;
      return process.platform === 'win32' ? real.toLowerCase() : real;
    };
    const wanted = canonical(readme);
    const openTabs = (): string[] =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .map((tab) =>
          tab.input instanceof vscode.TabInputTextDiff
            ? `diff ${tab.input.original.toString()} <-> ${tab.input.modified.toString()}`
            : `${tab.label} (${tab.input?.constructor.name ?? 'unknown'})`,
        );
    panel.send({ type: 'fileAction', action: 'compareWorking', hash: list.right, path: file.path });
    const input = await waitFor('the diff editor', () => {
      for (const tab of vscode.window.tabGroups.all.flatMap((group) => group.tabs)) {
        if (
          tab.input instanceof vscode.TabInputTextDiff &&
          canonical(tab.input.modified.fsPath) === wanted
        ) {
          return tab.input;
        }
      }
      return undefined;
    }).catch((error: unknown) => {
      // Name what was open, so that a failure on another platform can be read from the log.
      const detail = `wanted ${wanted}; open tabs: ${JSON.stringify(openTabs())}`;
      throw new Error(`${String(error)} (${detail})`);
    });
    const text = async (uri: vscode.Uri) =>
      (await vscode.workspace.openTextDocument(uri)).getText();
    assert.equal(await text(input.original), git(repo, 'show', `${commit}:README.md`));
    assert.equal(await text(input.modified), readFileSync(readme, 'utf8'));

    // F12.2: only the chosen file is written.
    const target = join(dirname(repo), 'saved-readme.txt');
    const sibling = join(dirname(repo), 'untouched.txt');
    rmSync(target, { force: true });
    try {
      api.saveDialog.target = target;
      panel.send({ type: 'fileAction', action: 'saveAs', hash: list.right, path: file.path });
      await waitFor('the saved file', () => existsSync(target) || undefined);
      await waitFor('the content', () => {
        const content = readFileSync(target, 'utf8');
        return content !== '' ? content : undefined;
      });
      assert.equal(readFileSync(target, 'utf8'), git(repo, 'show', `${commit}:README.md`));
      assert.equal(api.saveDialog.asked.at(-1), 'README.md');
      assert.equal(existsSync(sibling), false);

      // A cancelled dialog writes nothing.
      rmSync(target);
      api.saveDialog.target = undefined;
      const asked = api.saveDialog.asked.length;
      panel.send({ type: 'fileAction', action: 'saveAs', hash: list.right, path: file.path });
      await waitFor('the dialog', () => api.saveDialog.asked.length > asked);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(existsSync(target), false);
    } finally {
      rmSync(target, { force: true });
    }

    // Neither action touched the repository or the working file.
    assert.equal(git(repo, 'status', '--porcelain=v2', '--untracked-files=all'), status);
    assert.deepEqual(readFileSync(join(repo, '.git', 'index')), index);
  });

  test('"Copy message" copies one message, or both of two commits (SPEC F13.5)', async () => {
    const panel = await open('historian.showLog');
    const [newer, older] = hashes('-2', '--all', '--topo-order') as [string, string];
    const message = (hash: string) => git(repo, 'log', '-1', '--format=%B', hash).trimEnd();
    const copied = async (expected: string) => {
      let text = '';
      for (let i = 0; i < 100 && text !== expected; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        text = await vscode.env.clipboard.readText();
      }
      assert.equal(text, expected);
    };

    await vscode.env.clipboard.writeText('');
    panel.send({ type: 'copyCommitInfo', hashes: [newer], what: 'message' });
    await copied(message(newer));

    await vscode.env.clipboard.writeText('');
    panel.send({ type: 'copyCommitInfo', hashes: [newer, older], what: 'message' });
    await copied(`${message(newer)}\n\n${message(older)}`);

    // A commit that is not in the list is ignored.
    await vscode.env.clipboard.writeText('unchanged');
    panel.send({ type: 'copyCommitInfo', hashes: ['0'.repeat(40)], what: 'message' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await vscode.env.clipboard.readText(), 'unchanged');
  });
});
