// "New worktree here…" with the real menus, dialogs and notifications (ACCEPTANCE iteration 2,
// section 2).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  badgeSet,
  chooseBadgeMenu,
  commitOf,
  resetState,
  samePath,
  snapshotRefs,
  spacedRepo,
} from './helpers.mjs';

const sandbox = createSandbox();
let app;
const ui = (body) => withScreenshot(() => app, body);

after(() => sandbox.dispose());

/** The linked worktrees of Git: `{ path, branch }` without the main one. */
function linkedWorktrees(repo) {
  return git(repo, 'worktree', 'list', '--porcelain')
    .split('\n\n')
    .slice(1)
    .map((block) => ({
      path: block.match(/^worktree (.*)$/m)[1],
      branch: block.match(/^branch refs\/heads\/(.*)$/m)?.[1],
      head: block.match(/^HEAD (.*)$/m)[1],
    }));
}

/** Starts "New worktree here…" on a commit and returns the title of the pick of the branch. */
async function startWorktree(log, hash) {
  await log.openCommitMenu(hash);
  await log.chooseMenu('New worktree here…');
  return app.quickInput(new RegExp(`^New worktree at ${hash.slice(0, 8)}: branch$`));
}

/** The buttons of the notifications that are shown. */
const toastButtons = () => app.workbench.texts('.notification-toast .monaco-button');

describe('with the default location', () => {
  let repo;
  let log;
  let state;

  before(async () => {
    repo = spacedRepo(sandbox, 'hist worktrees');
    app = await launch(sandbox, repo);
    log = await app.openLog();
    await app.clearNotifications();
    state = { app, log, repo, snapshot: snapshotRefs(repo), badges: await badgeSet(log) };
  });

  beforeEach(() => resetState(state));

  after(() => app?.stop());

  test(
    'a new branch in an edited folder: the proposal is <repo>/.worktrees/<branch>, the notification offers both buttons',
    ui(async () => {
      const hash = commitOf(repo, 'Extend app.txt');
      await startWorktree(log, hash);
      const rows = await app.pickRows();
      assert.equal(rows.at(-1).label, 'New branch…');
      await app.choose(/^New worktree at /, 'New branch…');
      await app.answerInput(/^New worktree: name of the new branch$/, 'wt-new');

      await app.quickInput(/^New worktree for wt-new: folder$/);
      const proposed = (await app.inputState()).value;
      assert.ok(samePath(proposed, join(repo, '.worktrees', 'wt-new')), proposed);

      const edited = join(repo, '..', 'my edited worktree');
      await app.typeInput(edited, (message) => message === '');
      await app.press('Enter');
      await app.notification(/^Historian: Worktree created at /);
      assert.deepEqual(
        (await toastButtons()).filter((text) => /Window|Path/.test(text)),
        ['Open in New Window', 'Copy Path'],
      );
      const [worktree] = linkedWorktrees(repo);
      assert.ok(samePath(worktree.path, edited), worktree.path);
      assert.equal(worktree.branch, 'wt-new');
      assert.equal(worktree.head, hash);
      assert.ok(existsSync(join(edited, 'README.md')));
      assert.equal(git(repo, 'status', '--porcelain'), '');
    }),
  );

  test(
    'an existing branch with the proposed folder; the main repository stays clean',
    ui(async () => {
      const hash = commitOf(repo, 'Feature: extended');
      await startWorktree(log, hash);
      assert.deepEqual(
        (await app.pickRows()).map((row) => row.label),
        ['feature', 'New branch…'],
      );
      await app.choose(/^New worktree at /, 'feature');
      await app.quickInput(/^New worktree for feature: folder$/);
      const proposed = (await app.inputState()).value;
      assert.ok(samePath(proposed, join(repo, '.worktrees', 'feature')), proposed);
      await app.answerInput(/^New worktree for feature: folder$/, '');
      await app.notification(/^Historian: Worktree created at /);
      const [worktree] = linkedWorktrees(repo);
      assert.ok(samePath(worktree.path, join(repo, '.worktrees', 'feature')), worktree.path);
      assert.equal(worktree.branch, 'feature');
      assert.equal(git(repo, 'status', '--porcelain'), '');
    }),
  );

  test(
    'an existing folder that is not empty is rejected while typing',
    ui(async () => {
      const hash = commitOf(repo, 'Feature: extended');
      await startWorktree(log, hash);
      await app.choose(/^New worktree at /, 'feature');
      await app.quickInput(/^New worktree for feature: folder$/);
      const shown = await app.typeInput(repo, (message) => message.endsWith('is not empty.'));
      assert.equal(shown.message, `The folder "${repo}" is not empty.`);
      await app.press('Enter');
      await app.quickInput(/^New worktree for feature: folder$/);
      assert.deepEqual(linkedWorktrees(repo), []);
    }),
  );

  test(
    '"Copy Path" puts the folder of the worktree on the clipboard',
    ui(async () => {
      const hash = commitOf(repo, 'Feature: extended');
      await startWorktree(log, hash);
      await app.choose(/^New worktree at /, 'feature');
      await app.answerInput(/^New worktree for feature: folder$/, '');
      await app.notification(/^Historian: Worktree created at /);
      await app.clickNotification('Copy Path');
      const [worktree] = linkedWorktrees(repo);
      // The clipboard belongs to the whole system and is written asynchronously after the
      // click, so read until it holds the path (an older value may still be there at first).
      let copied;
      await until('the path of the worktree on the clipboard', async () => {
        copied = await app.clipboardText();
        return samePath(copied, worktree.path);
      });
      assert.ok(samePath(copied, worktree.path), `${copied} is not ${worktree.path}`);
    }),
  );
});

describe('opening a worktree in a new window', () => {
  let repo;
  let log;
  let state;

  before(async () => {
    repo = spacedRepo(sandbox, 'hist windows');
    app = await launch(sandbox, repo);
    log = await app.openLog();
    await app.clearNotifications();
    state = { app, log, repo, snapshot: snapshotRefs(repo), badges: await badgeSet(log) };
  });

  beforeEach(() => resetState(state));

  after(() => app?.stop());

  test(
    '"Open in New Window" opens the worktree in another window of this VS Code',
    ui(async () => {
      const hash = commitOf(repo, 'Feature: extended');
      await startWorktree(log, hash);
      await app.choose(/^New worktree at /, 'feature');
      await app.answerInput(/^New worktree for feature: folder$/, '');
      await app.notification(/^Historian: Worktree created at /);
      const before = (await app.windows()).length;
      await app.clickNotification('Open in New Window');
      const titles = await until('the second window to show the worktree', async () => {
        const shown = await app.windows();
        return (
          shown.length === before + 1 && shown.some((title) => title.includes('feature')) && shown
        );
      });
      assert.equal(titles.length, before + 1);
    }),
  );

  test(
    'a branch that is checked out in a worktree: "Switch to" reports it and "Open Worktree" opens it',
    ui(async () => {
      const folder = join(repo, '..', 'feature-wt');
      git(repo, 'worktree', 'add', '-q', folder, 'feature');
      const hash = git(repo, 'rev-parse', 'feature');
      const before = (await app.windows()).length;
      await chooseBadgeMenu(log, hash, 'feature', 'Switch to feature');
      const message = await app.notification(/checked out/);
      assert.match(message, /^Historian: /);
      assert.match(message, /feature/);
      assert.ok(message.replace(/\\/g, '/').includes(folder.replace(/\\/g, '/')), message);
      assert.equal(git(repo, 'branch', '--show-current'), 'main');
      await app.clickNotification('Open Worktree');
      await until('the window of the worktree', async () => {
        const shown = await app.windows();
        return shown.length === before + 1 && shown.some((title) => title.includes('feature-wt'));
      });
    }),
  );
});

describe('with historian.worktreeLocation = sibling', () => {
  let repo;
  let log;
  let state;

  /** Opens "New worktree here…" for a new branch and returns the proposed folder. */
  async function proposedFolder(name) {
    const hash = commitOf(repo, 'Extend app.txt');
    await startWorktree(log, hash);
    await app.choose(/^New worktree at /, 'New branch…');
    await app.answerInput(/^New worktree: name of the new branch$/, name);
    await app.quickInput(new RegExp(`^New worktree for ${name}: folder$`));
    return (await app.inputState()).value;
  }

  describe('from the log of the main worktree', () => {
    before(async () => {
      repo = spacedRepo(sandbox, 'hist sibling');
      app = await launch(sandbox, repo, { settings: { 'historian.worktreeLocation': 'sibling' } });
      log = await app.openLog();
      await app.clearNotifications();
      state = { app, log, repo, snapshot: snapshotRefs(repo), badges: await badgeSet(log) };
    });

    beforeEach(() => resetState(state));

    after(() => app?.stop());

    test(
      'the proposed folder is ../repo--<branch>, with "/" of the branch as "-"',
      ui(async () => {
        const proposed = await proposedFolder('topic/sibling');
        assert.ok(samePath(proposed, join(repo, '..', 'repo--topic-sibling')), proposed);
        await app.answerInput(/^New worktree for .*: folder$/, '');
        await app.notification(/^Historian: Worktree created at /);
        const [worktree] = linkedWorktrees(repo);
        assert.ok(samePath(worktree.path, join(repo, '..', 'repo--topic-sibling')), worktree.path);
        assert.equal(git(repo, 'status', '--porcelain'), '');
      }),
    );
  });

  describe('from the log of a linked worktree', () => {
    let linked;

    before(async () => {
      repo = spacedRepo(sandbox, 'hist linked');
      linked = join(repo, '..', 'a linked worktree');
      git(repo, 'worktree', 'add', '-q', '-b', 'linked', linked);
      app = await launch(sandbox, linked, {
        settings: { 'historian.worktreeLocation': 'sibling' },
      });
      log = await app.openLog();
      await app.clearNotifications();
    });

    after(() => app?.stop());

    test(
      'the folder is still next to the main worktree, named after it: ../repo--<branch>',
      ui(async () => {
        await app.dismiss(log);
        assert.equal(
          git(linked, 'rev-parse', '--show-toplevel').replace(/\\/g, '/').split('/').pop(),
          'a linked worktree',
        );
        const proposed = await proposedFolder('from-linked');
        assert.ok(samePath(proposed, join(repo, '..', 'repo--from-linked')), proposed);
        await app.answerInput(/^New worktree for .*: folder$/, '');
        await app.notification(/^Historian: Worktree created at /);
        assert.ok(
          linkedWorktrees(repo).some((worktree) =>
            samePath(worktree.path, join(repo, '..', 'repo--from-linked')),
          ),
        );
      }),
    );
  });
});
