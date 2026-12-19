// "Fetch" and "Switch" with the real menus and dialogs (ACCEPTANCE iteration 2, section 1).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  addActionsRemote,
  badgeSet,
  chooseBadgeMenu,
  commitOf,
  openBadgeMenu,
  reloadLog,
  resetState,
  snapshotRefs,
  spacedRepo,
} from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
let repo;
let state;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = spacedRepo(sandbox);
  const remote = addActionsRemote(repo);
  app = await launch(sandbox, repo);
  log = await app.openLog();
  await app.clearNotifications();
  state = {
    app,
    log,
    repo,
    remote,
    snapshot: snapshotRefs(repo),
    remoteSnapshot: snapshotRefs(remote),
    badges: await badgeSet(log),
  };
});

beforeEach(() => resetState(state));

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

const rev = (ref) => git(repo, 'rev-parse', `${ref}^{commit}`);
const refs = () => log.texts('.ref');

test(
  '"Fetch" shows a progress notification and the badge origin/only-remote appears',
  ui(async () => {
    assert.ok(!(await refs()).includes('origin/only-remote'));
    assert.ok(!git(repo, 'branch', '-r').includes('only-remote'));
    const seen = await app.recordNotifications();
    await log.click('#fetch');
    await seen.seen(/^Historian: Fetching all remotes…$/);
    await until('the badge', async () => (await refs()).includes('origin/only-remote'));
    assert.match(git(repo, 'branch', '-r'), /origin\/only-remote/);
  }),
);

test(
  'the badge origin/only-remote offers to switch with a tracking branch',
  ui(async () => {
    git(repo, 'fetch', '-q');
    await reloadLog(log);
    await until('the badge', async () => (await refs()).includes('origin/only-remote'));
    const hash = rev('origin/only-remote');
    const menu = await openBadgeMenu(log, hash, 'origin/only-remote');
    assert.deepEqual(
      menu.map((entry) => entry.label),
      [
        'Show log of origin/only-remote',
        'Switch to only-remote (tracking origin/only-remote)',
        'New worktree here…',
        'Delete branch…',
      ],
    );
    await log.chooseMenu('Switch to only-remote (tracking origin/only-remote)');
    await until('the switch', () => git(repo, 'branch', '--show-current') === 'only-remote');
    assert.equal(git(repo, 'status', '-sb').split('\n')[0], '## only-remote...origin/only-remote');
  }),
);

test(
  'the current branch has "Switch to" and "Delete branch…" disabled',
  ui(async () => {
    const menu = await openBadgeMenu(log, rev('main'), 'main');
    const state = (label) => menu.find((entry) => entry.label === label)?.disabled;
    assert.equal(state('Switch to main'), true, JSON.stringify(menu));
    assert.equal(state('Delete branch…'), true, JSON.stringify(menu));
    assert.equal(state('New worktree here…'), false, JSON.stringify(menu));
    await app.press('Escape');
    // Another branch is not the current one.
    const other = await openBadgeMenu(log, rev('feature'), 'feature');
    assert.deepEqual(
      other.map((entry) => [entry.label, entry.disabled]),
      [
        ['Show log of feature', false],
        ['Switch to feature', false],
        ['New worktree here…', false],
        ['Delete branch…', false],
      ],
    );
  }),
);

test(
  'local changes in the way: "Cancel" changes nothing, "Stash, Switch and Restore" switches',
  ui(async () => {
    const file = join(repo, 'src', 'main.txt');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, `${original}my edit\n`);

    const ask = async () => {
      await chooseBadgeMenu(log, rev('feature'), 'feature', 'Switch to feature');
      const dialog = await app.dialog();
      assert.equal(dialog.message, 'Local changes would be overwritten by switching to feature.');
      assert.match(dialog.detail, /src\/main\.txt/);
      assert.deepEqual(dialog.buttons, ['Stash, Switch and Restore', 'Cancel']);
    };

    await ask();
    await app.answerDialog('Cancel');
    // The same dialog again: the first action has ended, and nothing has changed meanwhile.
    await ask();
    assert.equal(git(repo, 'branch', '--show-current'), 'main');
    assert.equal(readFileSync(file, 'utf8'), `${original}my edit\n`);
    assert.equal(git(repo, 'stash', 'list'), '');
    assert.equal(git(repo, 'status', '--porcelain'), 'M src/main.txt');

    const seen = await app.recordNotifications();
    await app.answerDialog('Stash, Switch and Restore');
    await until('the switch', () => git(repo, 'branch', '--show-current') === 'feature');
    await until(
      'the progress notification to close',
      async () =>
        !(await app.notifications()).some((text) => /^Historian: Switching to/.test(text)),
    );
    // Git follows the rename of src/app.txt, so the edit may come back under the old name.
    const edit = git(repo, 'diff', 'HEAD').includes('+my edit');
    if (edit) {
      assert.equal(git(repo, 'stash', 'list'), '');
    } else {
      // The edit could not be restored: the stash keeps it, and a message says so.
      assert.match(git(repo, 'stash', 'list'), /^stash@\{0\}:/);
      await seen.seen(/not completely restored. They are kept in the stash/);
    }
  }),
);

test(
  '"Check out (detached)" on a tag badge detaches HEAD at the tag',
  ui(async () => {
    await chooseBadgeMenu(log, rev('v0.1'), 'v0.1', 'Check out (detached)');
    await until('HEAD to be detached', () => git(repo, 'branch', '--show-current') === '');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), rev('v0.1'));
  }),
);

test(
  '"Check out (detached)" on a commit detaches HEAD at the commit',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    await log.openCommitMenu(hash);
    await log.chooseMenu('Check out (detached)');
    await until('HEAD to be detached', () => git(repo, 'branch', '--show-current') === '');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), hash);
  }),
);

/** Types names into "New branch here…" and checks that the box rejects the bad ones as typed. */
async function rejectedNames(hash) {
  await log.openCommitMenu(hash);
  await log.chooseMenu('New branch here…');
  await app.quickInput(new RegExp(`^New branch at ${hash.slice(0, 8)}$`));
  for (const [name, why] of [
    ['main', 'A branch named "main" already exists.'],
    ['feature', 'A branch named "feature" already exists.'],
    ['bad..name', '"bad..name" is not a valid branch name.'],
    ['with space', '"with space" is not a valid branch name.'],
  ]) {
    const shown = await app.typeInput(name, (message) => message === why);
    assert.equal(shown.message, why);
    // The box does not accept it.
    await app.press('Enter');
    await app.quickInput(/^New branch at /);
    assert.equal((await app.inputState()).value, name);
  }
}

test(
  '"New branch here…" rejects existing and invalid names while typing, then creates and switches',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    await rejectedNames(hash);
    assert.deepEqual(
      git(repo, 'branch', '--format=%(refname:short)', '--list', 'bad*', 'with*'),
      '',
    );
    const shown = await app.typeInput('topic-switch', (message) => message === '');
    assert.equal(shown.message, '');
    await app.press('Enter');
    assert.deepEqual(await app.quickPickLabels(), [
      'Create and switch to it',
      'Create without switching',
    ]);
    await app.choose(/^Create branch topic-switch$/, 'Create and switch to it');
    await until('the switch', () => git(repo, 'branch', '--show-current') === 'topic-switch');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), hash);
  }),
);

test(
  '"New branch here…" can create the branch without switching to it',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    await log.openCommitMenu(hash);
    await log.chooseMenu('New branch here…');
    await app.quickInput(/^New branch at /);
    await app.typeInput('topic-keep', (message) => message === '');
    await app.press('Enter');
    await app.choose(/^Create branch topic-keep$/, 'Create without switching');
    await until('the branch', () => git(repo, 'branch', '--list', 'topic-keep') !== '');
    assert.equal(git(repo, 'rev-parse', 'topic-keep'), hash);
    assert.equal(git(repo, 'branch', '--show-current'), 'main');
    await until('the badge', async () => (await log.badges(hash)).includes('topic-keep'));
  }),
);
