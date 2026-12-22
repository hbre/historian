// The entries of the commit and badge menus of iteration 4, also for two selected commits and a
// detached HEAD (ACCEPTANCE iteration 4, section 2).
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  addRemote,
  badgeSet,
  commitOf,
  labels,
  menuWhen,
  openBadgeMenu,
  openMenuOfCommits,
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
  repo = spacedRepo(sandbox, 'hist iter4');
  const remote = addRemote(repo);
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
const iteration4 = /^(Cherry-pick|Revert|Reset|New tag)/;
const last4 = (entries) => labels(entries.slice(-4));

async function closeMenu() {
  await app.press('Escape');
  await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
}

test(
  'the commit menu has the four entries, and the badge menus have none of them',
  ui(async () => {
    const entries = await log.openCommitMenu(commitOf(repo, 'Extend app.txt'));
    assert.deepEqual(last4(entries), [
      ['Cherry-pick onto main…', false],
      ['Revert…', false],
      ['Reset main to this…', false],
      ['New tag here…', false],
    ]);
    await closeMenu();
    for (const [name, hash] of [
      ['feature', rev('feature')],
      ['origin/main', rev('origin/main')],
      ['v1.0', rev('v1.0')],
    ]) {
      const badge = await openBadgeMenu(log, hash, name);
      assert.ok(badge.length > 0, name);
      assert.deepEqual(
        badge.filter((entry) => iteration4.test(entry.label)),
        [],
        `the menu of ${name}`,
      );
      await closeMenu();
    }
  }),
);

test(
  'with a detached HEAD the entries say "onto HEAD…" and "Reset HEAD to this…"',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    git(repo, 'checkout', '-q', '--detach', 'v0.1');
    await reloadLog(log);
    const entries = await menuWhen(
      app,
      log,
      'the entries of a detached HEAD',
      () => log.openCommitMenu(hash),
      (menu) => menu.some((entry) => entry.label === 'Reset HEAD to this…'),
    );
    assert.deepEqual(last4(entries), [
      ['Cherry-pick onto HEAD…', false],
      ['Revert…', false],
      ['Reset HEAD to this…', false],
      ['New tag here…', false],
    ]);
  }),
);

test(
  'with two selected commits the first two entries say "2 commits" and the last two are disabled',
  ui(async () => {
    const entries = await openMenuOfCommits(
      log,
      commitOf(repo, 'Extend app.txt'),
      commitOf(repo, 'README extended'),
    );
    assert.deepEqual(last4(entries), [
      ['Cherry-pick 2 commits onto main…', false],
      ['Revert 2 commits…', false],
      ['Reset main to this…', true],
      ['New tag here…', true],
    ]);
  }),
);

test(
  'the tag badge menu pushes to origin, else to the only remote, and is disabled without a remote',
  ui(async () => {
    const hash = rev('v1.0');
    const pushEntry = async (what, expected) => {
      await reloadLog(log);
      const entries = await menuWhen(
        app,
        log,
        what,
        () => openBadgeMenu(log, hash, 'v1.0'),
        (menu) =>
          menu.some((entry) => entry.label === expected[0] && entry.disabled === expected[1]),
      );
      const push = entries.find((entry) => /^Push tag to/.test(entry.label));
      assert.equal(push.disabled, expected[1], what);
      assert.deepEqual(
        entries.filter((entry) => entry.label === 'Delete tag…').map((entry) => entry.disabled),
        [false],
      );
      await closeMenu();
    };
    try {
      await pushEntry('origin', ['Push tag to origin…', false]);
      // Every step changes the entry, so a menu of the previous state cannot pass for the new one.
      git(repo, 'remote', 'remove', 'origin');
      git(repo, 'remote', 'add', 'other', '../remote.git');
      await pushEntry('only the remote "other"', ['Push tag to other…', false]);
      git(repo, 'remote', 'add', 'origin', '../remote.git');
      await pushEntry('origin next to another remote', ['Push tag to origin…', false]);
      git(repo, 'remote', 'remove', 'origin');
      git(repo, 'remote', 'add', 'second', '../remote.git');
      await pushEntry('two remotes, none is origin', ['Push tag to…', false]);
      git(repo, 'remote', 'remove', 'other');
      git(repo, 'remote', 'remove', 'second');
      await pushEntry('no remote', ['Push tag to…', true]);
    } finally {
      for (const name of git(repo, 'remote').split('\n').filter(Boolean)) {
        git(repo, 'remote', 'remove', name);
      }
      git(repo, 'remote', 'add', 'origin', '../remote.git');
      git(repo, 'fetch', '-q');
    }
  }),
);
