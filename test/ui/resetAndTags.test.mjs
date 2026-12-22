// Reset and tags with the real pick lists, inputs, confirmations and notifications (ACCEPTANCE
// iteration 4, criteria 2 and 4, sections 4 and 5, and the Windows items of section 6).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  addRemote,
  badgeSet,
  chooseBadgeMenu,
  commitOf,
  labels,
  menuWhen,
  openBadgeMenu,
  reloadLog,
  remoteRefs,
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
const short = (hash) => hash.slice(0, 8);

/** Switches to a new branch and shows it in the log. */
async function switchTo(name, start) {
  git(repo, 'switch', '-q', '-c', name, start);
  await reloadLog(log);
  await until(`the badge ${name}`, async () => (await log.texts('.ref')).includes(name));
  await log.loaded();
}

/** Opens "Reset <branch> to this…" on a commit and waits for the pick. */
async function startReset(hash, branch) {
  await log.openCommitMenu(hash);
  await log.chooseMenu(`Reset ${branch} to this…`);
  await app.quickInput(new RegExp(`^Reset ${branch} to ${short(hash)}$`));
}

test(
  'a hard reset names an edited file and an untracked file that the target tracks; "Cancel" changes nothing',
  ui(async () => {
    // `work` lacks Grüße.txt, which "Files with spaces, tab and umlaut" (v0.1) tracks.
    await switchTo('work', commitOf(repo, 'Extend app.txt'));
    const head = rev('work');
    const target = rev('v0.1');
    writeFileSync(join(repo, 'README.md'), 'my edit\n');
    writeFileSync(join(repo, 'Grüße.txt'), 'mine\n');

    const ask = async () => {
      await startReset(target, 'work');
      await app.choose(/^Reset work to /, 'Hard');
      return app.dialog();
    };
    const dialog = await ask();
    assert.equal(dialog.message, `Reset work to ${short(target)} (hard)? This loses data.`);
    // The first paragraph counts the files and lists them.
    const [count, ...files] = dialog.detail.split('\n\n')[0].split('\n');
    assert.equal(count, '2 files will lose their contents:');
    assert.deepEqual(files.sort(), ['Grüße.txt', 'README.md']);
    assert.deepEqual(dialog.buttons, ['Reset', 'Stash, then Reset', 'Cancel']);
    await app.answerDialog('Cancel');

    // The same confirmation again: the first action has ended, and nothing has changed meanwhile.
    await ask();
    assert.equal(rev('work'), head);
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'my edit\n');
    assert.equal(readFileSync(join(repo, 'Grüße.txt'), 'utf8'), 'mine\n');
    assert.equal(git(repo, 'stash', 'list'), '');
    await app.answerDialog('Reset');
    await app.notification(
      new RegExp(`^Historian: Reset work \\(hard\\) from ${short(head)} to ${short(target)}\\.`),
    );
    assert.equal(rev('work'), target);
    assert.equal(readFileSync(join(repo, 'Grüße.txt'), 'utf8'), 'umlauts\n');
    assert.equal(git(repo, 'status', '--porcelain'), '');
  }),
);

test(
  'the pick lists "Mixed" first, then "Soft" and "Hard"; Escape resets nothing, Enter takes "Mixed"',
  ui(async () => {
    const target = commitOf(repo, 'Extend app.txt');
    const head = rev('main');
    await startReset(target, 'main');
    assert.deepEqual(
      (await app.pickRows()).map((row) => row.label),
      ['Mixed', 'Soft', 'Hard'],
    );
    await app.press('Escape');
    await until(
      'the pick to close',
      async () => (await app.workbench.texts('.quick-input-widget')).length === 0,
    );

    // The pick again: the first action has ended, and nothing has been reset.
    await startReset(target, 'main');
    await app.pickRows();
    assert.equal(rev('main'), head);
    await app.press('Enter');
    await app.notification(
      new RegExp(`^Historian: Reset main \\(mixed\\) from ${short(head)} to ${short(target)}\\.`),
    );
    assert.equal(rev('main'), target);
    // A mixed reset keeps the working tree: the files of the later commits are now untracked or changed.
    assert.notEqual(git(repo, 'status', '--porcelain'), '');
    assert.ok(existsSync(join(repo, 'src', 'main.txt')));
  }),
);

test(
  'only the current branch can be reset: the entry names it, and the badges have none',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    assert.deepEqual(labels(await log.openCommitMenu(hash)).slice(-2, -1), [
      ['Reset main to this…', false],
    ]);
    await app.press('Escape');
    await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
    await switchTo('other', 'v0.1');
    const entries = await menuWhen(
      app,
      log,
      'the entry for the new branch',
      () => log.openCommitMenu(hash),
      (menu) => menu.some((entry) => entry.label === 'Reset other to this…'),
    );
    assert.deepEqual(
      entries.map((entry) => entry.label).filter((label) => /^Reset/.test(label)),
      ['Reset other to this…'],
    );
    await app.press('Escape');
    for (const [name, at] of [
      ['main', rev('main')],
      ['feature', rev('feature')],
    ]) {
      const badge = await openBadgeMenu(log, at, name);
      assert.deepEqual(
        badge.filter((entry) => /Reset/.test(entry.label)),
        [],
        name,
      );
      await app.press('Escape');
      await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
    }
  }),
);

test(
  'on a case-insensitive file system an untracked readme.md in the way of README.md is named, and "Cancel" keeps it',
  { skip: process.platform === 'linux' },
  ui(async () => {
    // `docs` has no README.md; "Initial commit" tracks one.
    await switchTo('docs-reset', 'docs');
    writeFileSync(join(repo, 'readme.md'), 'mine\n');
    assert.ok(existsSync(join(repo, 'README.md')), 'the file system tells the two names apart');
    const head = rev('HEAD');
    const target = commitOf(repo, 'Initial commit');

    const ask = async () => {
      await startReset(target, 'docs-reset');
      await app.choose(/^Reset docs-reset to /, 'Hard');
      return app.dialog();
    };
    const dialog = await ask();
    assert.match(dialog.detail, /^(.*\n)*1 file will lose its contents:\nreadme\.md\b/i);
    await app.answerDialog('Cancel');

    // The same confirmation again: the first action has ended, and nothing has changed meanwhile.
    await ask();
    assert.equal(rev('HEAD'), head);
    assert.equal(readFileSync(join(repo, 'readme.md'), 'utf8'), 'mine\n');
    await app.answerDialog('Reset');
    await app.notification(/^Historian: Reset docs-reset \(hard\) from /);
    assert.equal(rev('HEAD'), target);
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), '# Fixture\n');
    assert.equal(git(repo, 'status', '--porcelain'), '');
  }),
);

let bareCount = 0;

/** A bare repository next to the others, added as remote `name` and fetched. */
function addBareRemote(name) {
  const folder = `${name}-${++bareCount}.git`;
  git(join(repo, '..'), 'clone', '-q', '--bare', 'repo', folder);
  git(repo, 'remote', 'add', name, `../${folder}`);
  git(repo, 'fetch', '-q', name);
  return join(repo, '..', folder);
}

/** Back to the one remote of the preparation. */
function onlyOrigin() {
  for (const name of git(repo, 'remote').split('\n').filter(Boolean)) {
    if (name !== 'origin') git(repo, 'remote', 'remove', name);
  }
}

/** Runs "New tag here…" on a commit and answers the name and the message. */
async function newTag(hash, name, message = '') {
  await log.openCommitMenu(hash);
  await log.chooseMenu('New tag here…');
  await app.answerInput(new RegExp(`^New tag at ${short(hash)}: name$`), name);
  await app.answerInput(
    new RegExp(`^Tag ${name}: message \\(leave empty for a lightweight tag\\)$`),
    message,
  );
}

test(
  '"New tag here…" without a message creates a lightweight tag; "Push to origin" pushes it',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    await newTag(hash, 'light-tag');
    await app.notification(
      new RegExp(`^Historian: Created the tag light-tag at ${short(hash)}\\.$`),
    );
    assert.equal(git(repo, 'cat-file', '-t', 'light-tag'), 'commit');
    assert.equal(rev('light-tag'), hash);
    assert.ok(!remoteRefs(repo).includes('tags/light-tag'));
    await until('the badge', async () => (await log.badges(hash)).includes('light-tag'));
    await app.clickNotification('Push to origin');
    await app.notification(/^Historian: Pushed light-tag to origin\.$/);
    assert.ok(remoteRefs(repo).includes('tags/light-tag'));
  }),
);

test(
  '"New tag here…" with a message creates an annotated tag; "Push to origin" pushes it',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    await newTag(hash, 'note-tag', 'A note');
    await app.notification(
      new RegExp(`^Historian: Created the annotated tag note-tag at ${short(hash)}\\.$`),
    );
    assert.equal(git(repo, 'cat-file', '-t', 'note-tag'), 'tag');
    assert.equal(git(repo, 'tag', '-l', '--format=%(contents)', 'note-tag'), 'A note');
    await until('the badge', async () => (await log.badges(hash)).includes('note-tag'));
    await app.clickNotification('Push to origin');
    await app.notification(/^Historian: Pushed note-tag to origin\.$/);
    assert.ok(remoteRefs(repo).includes('tags/note-tag'));
    assert.ok(remoteRefs(repo).includes('tags/note-tag^{}'));
  }),
);

test(
  '"Push tag to origin…" from the badge pushes the tag',
  ui(async () => {
    git(repo, 'tag', 'badge-tag', 'v1.0');
    await reloadLog(log);
    await until('the badge', async () => (await log.texts('.ref')).includes('badge-tag'));
    await chooseBadgeMenu(log, rev('badge-tag'), 'badge-tag', 'Push tag to origin…');
    await app.notification(/^Historian: Pushed badge-tag to origin\.$/);
    assert.ok(remoteRefs(repo).includes('tags/badge-tag'));
  }),
);

test(
  '"Delete tag…" with the local and the remote side: the badge goes and the remote agrees',
  ui(async () => {
    git(repo, 'tag', 'gone-tag', 'v1.0');
    git(repo, 'push', '-q', 'origin', 'gone-tag');
    await reloadLog(log);
    await until('the badge', async () => (await log.texts('.ref')).includes('gone-tag'));
    await chooseBadgeMenu(log, rev('gone-tag'), 'gone-tag', 'Delete tag…');
    await app.quickInput(/^Delete tag gone-tag$/);
    assert.deepEqual(
      (await app.pickRows()).map((row) => [row.label, row.checked]),
      [
        ['local gone-tag', true],
        ['gone-tag on origin', false],
      ],
    );
    await app.toggleRow('gone-tag on origin');
    await app.acceptPick();
    const dialog = await app.dialog();
    assert.equal(dialog.message, 'Delete the tag gone-tag locally and on origin?');
    assert.match(dialog.detail, /gone for everybody who uses that remote/);
    assert.deepEqual(dialog.buttons, ['Delete Tag', 'Cancel']);
    await app.answerDialog('Delete Tag');
    await app.notification(/^Historian: Deleted the tag gone-tag locally and on origin\.$/);
    await until('the badge to go', async () => !(await log.texts('.ref')).includes('gone-tag'));
    assert.equal(git(repo, 'tag', '-l', 'gone-tag'), '');
    assert.ok(!remoteRefs(repo).includes('tags/gone-tag'));
  }),
);

test(
  '"New tag here…" rejects an existing or invalid name while typing and moves no tag',
  ui(async () => {
    const hash = commitOf(repo, 'Extend app.txt');
    const moved = rev('v0.1');
    await log.openCommitMenu(hash);
    await log.chooseMenu('New tag here…');
    await app.quickInput(new RegExp(`^New tag at ${short(hash)}: name$`));
    for (const [name, why] of [
      ['v0.1', 'The tag "v0.1" exists already.'],
      ['v1.0', 'The tag "v1.0" exists already.'],
      ['bad..tag', '"bad..tag" is not a valid tag name.'],
    ]) {
      const shown = await app.typeInput(name, (message) => message === why);
      assert.equal(shown.message, why);
      await app.press('Enter');
      // Still the same box, not the one for the message.
      await app.quickInput(/: name$/);
      assert.equal((await app.inputState()).value, name);
    }
    await app.press('Escape');
    assert.equal(rev('v0.1'), moved);
    assert.equal(git(repo, 'tag', '-l', 'bad..tag'), '');
  }),
);

test(
  'with several remotes the push from the badge asks, "origin" first; the notification of a new tag offers "Push to origin"',
  ui(async () => {
    try {
      const alpha = addBareRemote('alpha');
      await reloadLog(log);
      // A new tag: the notification names origin, which is pushed without a further question.
      const hash = commitOf(repo, 'Extend app.txt');
      await newTag(hash, 'multi-new');
      await app.notification(/^Historian: Created the tag multi-new at /);
      await app.clickNotification('Push to origin');
      await app.notification(/^Historian: Pushed multi-new to origin\.$/);
      assert.ok(remoteRefs(repo).includes('tags/multi-new'));
      assert.ok(!remoteRefs(repo, 'alpha').includes('tags/multi-new'));

      // So many toasts in a short time would trip the spam protection of VS Code.
      await app.clearNotifications();

      // The badge asks: origin first although alpha sorts before it.
      git(repo, 'tag', 'multi-badge', 'v1.0');
      await reloadLog(log);
      await until('the badge', async () => (await log.texts('.ref')).includes('multi-badge'));
      await chooseBadgeMenu(log, rev('multi-badge'), 'multi-badge', 'Push tag to origin…');
      await app.quickInput(/^Push tag multi-badge to$/);
      assert.deepEqual(
        (await app.pickRows()).map((row) => row.label),
        ['origin', 'alpha'],
      );
      await app.choose(/^Push tag multi-badge to$/, 'alpha');
      await app.notification(/^Historian: Pushed multi-badge to alpha\.$/);
      assert.ok(remoteRefs(repo, 'alpha').includes('tags/multi-badge'));
      assert.ok(!remoteRefs(repo).includes('tags/multi-badge'));
      assert.ok(existsSync(alpha));
    } finally {
      onlyOrigin();
    }
  }),
);

test(
  'with several remotes and none named origin the notification of a new tag asks which one',
  ui(async () => {
    try {
      git(repo, 'remote', 'rename', 'origin', 'beta');
      addBareRemote('alpha');
      await reloadLog(log);
      const hash = commitOf(repo, 'Extend app.txt');
      await newTag(hash, 'multi-ask');
      await app.notification(/^Historian: Created the tag multi-ask at /);
      await app.clickNotification('Push Tag…');
      await app.quickInput(/^Push tag multi-ask to$/);
      assert.deepEqual(
        (await app.pickRows()).map((row) => row.label),
        ['alpha', 'beta'],
      );
      await app.choose(/^Push tag multi-ask to$/, 'beta');
      await app.notification(/^Historian: Pushed multi-ask to beta\.$/);
      assert.ok(remoteRefs(repo, 'beta').includes('tags/multi-ask'));
      assert.ok(!remoteRefs(repo, 'alpha').includes('tags/multi-ask'));
    } finally {
      for (const name of git(repo, 'remote').split('\n').filter(Boolean)) {
        git(repo, 'remote', 'remove', name);
      }
      git(repo, 'remote', 'add', 'origin', '../remote.git');
      git(repo, 'fetch', '-q');
    }
  }),
);
