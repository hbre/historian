// The "View" menu of the toolbar (ACCEPTANCE iteration 3, section 2; SPEC F10): the options change
// the list as the `git log` of the item does, the labels only change the badges, and the options
// are kept for the repository.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  chooseOption,
  chooseView,
  filterBarState,
  gitHashes,
  listIs,
  openViewMenu,
  readList,
  viewState,
} from './controls.mjs';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import { commitFile, commitOf, fileMenu, openLogOfFile, selectCommit } from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
let repo;
const ui = (body) => withScreenshot(() => app, body);

const DEFAULTS = {
  'First parent': false,
  'No merges': false,
  'Labeled commits only': false,
  'Follow renames': false,
  'Show local branches': true,
  'Show remote branches': true,
  'Show tags': true,
  // The entries for the columns (columns.test.mjs); they do not change the list.
  'Show graph': true,
  'Show author': true,
  'Show date': true,
  'Show hash': true,
  'Relative dates': false,
  'Gravatar images': false,
  'Reset columns': false,
};

describe('in the log of a repository with merges, branches and tags', () => {
  before(async () => {
    repo = sandbox.repo();
    app = await launch(sandbox, repo);
    log = await app.openLog();
  });

  beforeEach(async () => {
    await app.dismiss(log);
    const state = await viewState(log);
    for (const [label, wanted] of Object.entries(DEFAULTS)) {
      if (label !== 'Follow renames' && state[label] !== wanted) await chooseView(log, label);
    }
    if (!(await filterBarState(log)).clearDisabled) await log.click('#clear-filters');
    await listIs(log, gitHashes(repo, '--all', '--topo-order'), 'all branches');
  });

  after(async () => {
    await app?.stop();
  });

  describe('the options that change the commits', () => {
    test(
      '"First parent" and "No merges" show the commits of git log --first-parent and --no-merges; "No merges" hides the graph',
      ui(async () => {
        await chooseOption(log, 'scope', 'Cur', 'current');
        const full = await listIs(log, gitHashes(repo, '--topo-order'), 'the current branch');
        assert.equal(full.graph, true);

        await chooseView(log, 'First parent');
        assert.equal((await viewState(log))['First parent'], true);
        const firstParent = await listIs(
          log,
          gitHashes(repo, '--topo-order', '--first-parent'),
          '--first-parent',
        );
        assert.ok(firstParent.hashes.length < full.hashes.length);
        assert.equal(firstParent.graph, true, 'the graph stays with "First parent"');
        // The commits of the merged branch are gone, the merge itself stays.
        assert.ok(!firstParent.subjects.includes('Feature: new file'));
        assert.ok(firstParent.subjects.includes("Merge branch 'feature'"));

        // The same with all branches: Git walks the first parents of every branch.
        await chooseOption(log, 'scope', 'All', 'all');
        await listIs(
          log,
          gitHashes(repo, '--all', '--topo-order', '--first-parent'),
          'all, first parent',
        );

        await chooseView(log, 'First parent');
        await chooseOption(log, 'scope', 'Cur', 'current');
        await listIs(log, full.hashes, 'the current branch again');

        await chooseView(log, 'No merges');
        assert.equal((await viewState(log))['No merges'], true);
        const noMerges = await listIs(
          log,
          gitHashes(repo, '--topo-order', '--no-merges'),
          '--no-merges',
        );
        assert.equal(noMerges.graph, false, 'no graph with "No merges"');
        assert.ok(!noMerges.subjects.includes("Merge branch 'feature'"));
        assert.ok(!noMerges.subjects.includes('Octopus merge of octo-a and octo-b'));
      }),
    );

    test(
      '"Labeled commits only" keeps the commits that carry a branch or a tag',
      ui(async () => {
        await chooseView(log, 'Labeled commits only');
        assert.equal((await viewState(log))['Labeled commits only'], true);
        const labeled = await listIs(
          log,
          gitHashes(repo, '--all', '--topo-order', '--simplify-by-decoration'),
          '--simplify-by-decoration',
        );
        const everything = gitHashes(repo, '--all', '--topo-order');
        assert.ok(labeled.hashes.length < everything.length);
        // Every ref points at a commit of the list.
        const tips = git(
          repo,
          'for-each-ref',
          '--format=%(objectname)',
          'refs/heads',
          'refs/remotes',
          'refs/tags',
        )
          .split('\n')
          .map((sha) => git(repo, 'rev-parse', `${sha}^{commit}`));
        for (const tip of tips) assert.ok(labeled.hashes.includes(tip), tip);
        // A commit without any label is not there ("Extend app.txt" lies between two labeled ones).
        assert.ok(!labeled.hashes.includes(commitOf(repo, 'Extend app.txt')));
      }),
    );
  });

  describe('the labels', () => {
    /** Names of the refs of this kind in the repository, as the badges show them. */
    const names = (...patterns) =>
      git(repo, 'for-each-ref', '--format=%(refname:short)', ...patterns)
        .split('\n')
        .filter((name) => name !== '' && !name.endsWith('/HEAD'));

    /** The badges by commit without the names in `hidden`, in the order of the baseline. */
    const without = (badges, hidden) =>
      Object.fromEntries(
        Object.entries(badges)
          .map(([hash, texts]) => [hash, texts.filter((text) => !hidden.includes(text))])
          .filter(([, texts]) => texts.length > 0),
      );

    test(
      '"Show local branches", "Show remote branches" and "Show tags" hide only the badges; the current branch stays',
      ui(async () => {
        const base = await readList(log);
        const current = git(repo, 'branch', '--show-current');
        assert.equal(current, 'main');
        const everyBadge = Object.values(base.badges).flat();
        for (const name of [
          ...names('refs/heads'),
          ...names('refs/remotes'),
          ...names('refs/tags'),
        ]) {
          assert.ok(everyBadge.includes(name), `the badge ${name} before hiding`);
        }
        const local = names('refs/heads').filter((name) => name !== current);

        await chooseView(log, 'Show local branches');
        assert.equal((await viewState(log))['Show local branches'], false);
        let shown = await readList(log);
        assert.deepEqual(shown.badges, without(base.badges, local));
        assert.ok(Object.values(shown.badges).flat().includes(current), 'the current branch stays');
        assert.deepEqual(shown.hashes, base.hashes, 'the commits are the same');
        await chooseView(log, 'Show local branches');

        await chooseView(log, 'Show remote branches');
        shown = await readList(log);
        assert.deepEqual(shown.badges, without(base.badges, names('refs/remotes')));
        assert.ok(!Object.values(shown.badges).flat().includes('origin/main'));
        assert.deepEqual(shown.hashes, base.hashes);
        await chooseView(log, 'Show remote branches');

        await chooseView(log, 'Show tags');
        shown = await readList(log);
        assert.deepEqual(shown.badges, without(base.badges, names('refs/tags')));
        assert.ok(!Object.values(shown.badges).flat().includes('v1.0'));
        assert.deepEqual(shown.hashes, base.hashes);
        await chooseView(log, 'Show tags');

        // All three at once: only the current branch is left.
        for (const label of ['Show local branches', 'Show remote branches', 'Show tags']) {
          await chooseView(log, label);
        }
        shown = await readList(log);
        assert.deepEqual(Object.values(shown.badges).flat().sort(), [current]);
        assert.deepEqual(shown.hashes, base.hashes);
      }),
    );

    test(
      'HEAD stays when local branches are hidden, also on a detached HEAD',
      ui(async () => {
        try {
          git(repo, 'switch', '-q', '--detach', 'feature~1');
          await log.click('#refresh');
          const detached = git(repo, 'rev-parse', 'HEAD');
          const shown = await until('the badge HEAD', async () => {
            const list = await readList(log);
            return list.badges[detached]?.includes('HEAD') && list;
          });
          assert.ok(shown.badges[detached].includes('HEAD'));
          await chooseView(log, 'Show local branches');
          const hidden = await readList(log);
          assert.ok(
            hidden.badges[detached]?.includes('HEAD'),
            JSON.stringify(hidden.badges[detached]),
          );
          // `main` is a branch like the others now, and is hidden.
          assert.ok(!Object.values(hidden.badges).flat().includes('main'));
          assert.deepEqual(hidden.hashes, shown.hashes);
        } finally {
          git(repo, 'switch', '-q', 'main');
          await log.click('#refresh');
          await until('the current branch to be back', async () =>
            Object.values((await readList(log)).badges)
              .flat()
              .includes('main'),
          );
        }
      }),
    );
  });

  describe('follow renames', () => {
    test(
      'the option is disabled in the log of the whole repository',
      ui(async () => {
        const entries = await openViewMenu(log);
        const follow = entries.find((entry) => entry.label === 'Follow renames');
        assert.deepEqual(follow, { label: 'Follow renames', checked: false, disabled: true });
        await app.press('Escape');
        await until(
          'the menu to close',
          async () => (await log.texts('.context-menu')).length === 0,
        );
      }),
    );
  });
});

describe('the log of a renamed file, two commits to a page', () => {
  let follow;
  let fileRepo;
  let fileLog;
  const FILE = 'src/main.txt';

  before(async () => {
    fileRepo = sandbox.repo('renamed');
    // The rename is "Rename app.txt to main.txt"; four more commits on the new name give seven
    // commits of the file, which are four blocks of two.
    for (const [index, text] of ['five', 'six', 'seven', 'eight'].entries()) {
      commitFile(fileRepo, FILE, `one\ntwo\nthree\nfour\n${text}\n`, `Edit main.txt ${index + 1}`);
    }
    follow = await launch(sandbox, fileRepo, { settings: { 'historian.pageSize': 2 } });
    // As a user does: "Show log of this file" in the file list of the commit that renamed it.
    const repoLog = await follow.openLog();
    await selectCommit(repoLog, commitOf(fileRepo, 'Rename app.txt to main.txt'));
    await fileMenu(repoLog, FILE);
    await repoLog.chooseMenu('Show log of this file');
    fileLog = await until('the log of the file', () => follow.findLog(/· src\/main\.txt$/));
    await fileLog.loaded();
  });

  after(() => follow?.stop());

  test(
    '"Follow renames" continues the history under src/app.txt: all blocks, no gap, no duplicate',
    withScreenshot(
      () => follow,
      async () => {
        await follow.dismiss(fileLog);
        const without = gitHashes(fileRepo, '--topo-order', '--', FILE);
        const followed = gitHashes(fileRepo, '--topo-order', '--follow', '--', FILE);
        assert.ok(followed.length > without.length, 'the fixture has history under the old name');
        assert.ok(followed.length >= 7, 'more than three blocks of two');
        const before = await readList(fileLog);
        assert.deepEqual(
          before.hashes,
          without,
          'without the option the history ends at the rename',
        );
        assert.equal((await viewState(fileLog))['Follow renames'], false);

        await chooseView(fileLog, 'Follow renames');
        assert.equal((await viewState(fileLog))['Follow renames'], true);
        const all = await listIs(fileLog, followed, 'git log --follow');
        assert.equal(new Set(all.hashes).size, all.hashes.length, 'no duplicate');
        assert.deepEqual(all.subjects.slice(-2), ['Extend app.txt', 'Initial commit']);
        assert.equal(all.graph, false, 'no graph with "Follow renames"');
        // The page size is what makes the blocks: nothing came in one piece.
        assert.equal(
          await fileLog.run((doc) => doc.getElementById('status').textContent),
          `${followed.length} commits`,
        );
        await chooseView(fileLog, 'Follow renames');
        await listIs(fileLog, without, 'the log of the file without the option');
      },
    ),
  );
});

after(() => sandbox.dispose());

describe('remembering the options', () => {
  let remember;
  let first;
  let second;

  before(async () => {
    first = sandbox.repo('first');
    second = sandbox.repo('second');
    remember = await launch(sandbox, first);
  });

  after(() => remember?.stop());

  test(
    'the options of a repository survive a reload of the window, and another repository has its own',
    withScreenshot(
      () => remember,
      async () => {
        let current = await remember.openLog(/^first$/);
        await chooseView(current, 'First parent');
        await chooseView(current, 'Show tags');
        const expected = {
          ...DEFAULTS,
          'First parent': true,
          'Show tags': false,
        };
        assert.deepEqual(await viewState(current), expected);
        await listIs(
          current,
          gitHashes(first, '--all', '--topo-order', '--first-parent'),
          'first parent before the reload',
        );

        await remember.reload();
        current = await remember.openLog(/^first$/);
        assert.deepEqual(await viewState(current), expected, 'the options after the reload');
        await listIs(
          current,
          gitHashes(first, '--all', '--topo-order', '--first-parent'),
          'first parent after the reload',
        );
        const tags = Object.values((await readList(current)).badges).flat();
        assert.ok(!tags.includes('v1.0') && tags.includes('main'), JSON.stringify(tags));

        // Another repository, in the same window: nothing of this is set there.
        const other = await openLogOfFile(remember, join(second, 'README.md'), /^second$/);
        assert.deepEqual(await viewState(other), DEFAULTS, 'the options of the other repository');
        await listIs(other, gitHashes(second, '--all', '--topo-order'), 'the other repository');
        assert.ok(
          Object.values((await readList(other)).badges)
            .flat()
            .includes('v1.0'),
        );
      },
    ),
  );
});
