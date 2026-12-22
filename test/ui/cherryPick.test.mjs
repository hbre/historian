// Cherry-pick, revert and the stopped operations with the real menus, dialogs, bar and Source
// Control view (ACCEPTANCE iteration 4, sections 1 to 3).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, gitFails, launch, until, withScreenshot } from './driver.mjs';
import {
  addRemote,
  badgeSet,
  commitFile,
  commitOf,
  openMenuOfCommits,
  operationBar,
  operationInGit,
  reloadLog,
  resetState,
  showLogTab,
  snapshotRefs,
  spacedRepo,
  waitForBar,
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

const subject = (ref) => git(repo, 'log', '-1', '--format=%s', ref);

/** `git switch -c <name> <start>` and a log that shows it as the current branch. */
async function switchTo(name, start) {
  git(repo, 'switch', '-q', '-c', name, start);
  await reloadLog(log);
  await until(`the badge ${name}`, async () => (await log.texts('.ref')).includes(name));
  await log.loaded();
}

/** Starts the cherry-pick of commits (by subject) from their menu and picks the mode. */
async function cherryPick(subjects, mode = 'Commit') {
  const hashes = subjects.map((text) => commitOf(repo, text));
  const branch = git(repo, 'branch', '--show-current');
  const many = hashes.length > 1 ? `${hashes.length} commits ` : '';
  await openMenuOfCommits(log, ...hashes);
  await log.chooseMenu(`Cherry-pick ${many}onto ${branch}…`);
  await app.choose(/^Cherry-pick /, mode);
}

/** "Feature: extended" onto `work` (v0.1) stops with a conflict in feature.txt (preparation). */
async function stoppedCherryPick() {
  await switchTo('work', 'v0.1');
  const head = git(repo, 'rev-parse', 'HEAD');
  await cherryPick(['Feature: extended']);
  await waitForBar(log);
  return head;
}

/** Everything that says that nothing is in progress and nothing is changed. */
function assertClean(head) {
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.ok(!operationInGit(repo, 'CHERRY_PICK_HEAD'));
  assert.ok(!operationInGit(repo, 'sequencer'));
}

test(
  'a conflicting cherry-pick is resolved in Source Control and continued from the log',
  ui(async () => {
    const head = await stoppedCherryPick();
    const bar = await operationBar(log);
    assert.match(bar.text, /^A cherry-pick is in progress\. 1 file has unresolved conflicts\./);
    assert.deepEqual(
      bar.buttons.map((button) => [button.label, button.disabled]),
      [
        ['Open Source Control', false],
        ['Continue', false],
        ['Skip', false],
        ['Abort', false],
      ],
    );
    await app.clearNotifications();

    await log.click('#operation-bar button', 'Open Source Control');
    await until('the file in Merge Changes', async () =>
      (await app.scmFiles()).some((f) => f.group === 'Merge Changes' && f.file === 'feature.txt'),
    );
    // Resolved by writing the file; staged with the "+" of the Source Control view.
    writeFileSync(join(repo, 'feature.txt'), 'resolved\n');
    await app.scmStage('feature.txt');
    // The file is deleted on this branch and changed by the pick: VS Code asks which side to keep.
    const dialog = await app.dialog();
    assert.deepEqual(dialog.buttons, ['Keep Their Version', 'Delete File', 'Cancel']);
    await app.answerDialog('Keep Their Version');
    await until('the file to be staged', async () =>
      (await app.scmFiles()).some((f) => f.group === 'Staged Changes' && f.file === 'feature.txt'),
    );
    assert.equal(git(repo, 'show', ':feature.txt'), 'resolved');

    await showLogTab(app);
    // A pending update of the bar can replace the button between locating and clicking it.
    await reloadLog(log);
    await log.click('#operation-bar button', 'Continue');
    await waitForBar(log, false);
    await app.notification(/^Historian: The cherry-pick is complete\.$/);
    assert.equal(git(repo, 'log', '-1', '--format=%B'), 'Feature: extended');
    assert.equal(git(repo, 'rev-parse', 'HEAD~1'), head);
    assert.equal(readFileSync(join(repo, 'feature.txt'), 'utf8'), 'resolved\n');
    assert.equal(git(repo, 'status', '--porcelain'), '');
    assert.ok(!operationInGit(repo, 'CHERRY_PICK_HEAD'));
  }),
);

test(
  '"Abort" names the files in a confirmation; "Cancel" keeps the pick, "Abort Cherry-pick" restores HEAD and the tree',
  ui(async () => {
    const head = await stoppedCherryPick();
    await app.clearNotifications();
    await log.click('#operation-bar button', 'Abort');
    const dialog = await app.dialog();
    assert.equal(dialog.message, 'Abort the cherry-pick?');
    assert.match(dialog.detail, /^This returns to the state before the cherry-pick started\./);
    assert.match(dialog.detail, /including your conflict resolutions:\nfeature\.txt$/);
    assert.deepEqual(dialog.buttons, ['Abort Cherry-pick', 'Cancel']);
    await app.answerDialog('Cancel');

    // The same confirmation again: the first action has ended, and the pick is still in progress.
    await log.click('#operation-bar button', 'Abort');
    await app.dialog();
    assert.ok(operationInGit(repo, 'CHERRY_PICK_HEAD'));
    assert.notEqual(await operationBar(log), undefined);
    await app.answerDialog('Abort Cherry-pick');
    await waitForBar(log, false);
    await app.notification(/^Historian: The cherry-pick was aborted\.$/);
    assertClean(head);
  }),
);

test(
  '"Abort" also names the commits that the pick has made so far',
  ui(async () => {
    // Two commits: the first is picked, the second conflicts in feature.txt.
    git(repo, 'switch', '-q', '-c', 'source', 'v0.1');
    commitFile(repo, 'a.txt', 'A\n', 'Source A');
    commitFile(repo, 'feature.txt', 'source\n', 'Source B');
    await switchTo('work', 'v0.1');
    commitFile(repo, 'feature.txt', 'work\n', 'Work');
    const head = git(repo, 'rev-parse', 'HEAD');
    await reloadLog(log);
    await until('the commits of source', async () => {
      const rows = await log.texts(`.commit-row[data-hash="${commitOf(repo, 'Source B')}"]`);
      return rows.length > 0;
    });
    await cherryPick(['Source A', 'Source B']);
    await waitForBar(log);
    assert.equal(subject('HEAD'), 'Source A');
    await app.clearNotifications();

    await log.click('#operation-bar button', 'Abort');
    const dialog = await app.dialog();
    assert.match(dialog.detail, /\n\n1 commit that the cherry-pick has made so far is discarded\./);
    assert.match(dialog.detail, /including your conflict resolutions:\n(.*\n)*feature\.txt/);
    await app.answerDialog('Abort Cherry-pick');
    await waitForBar(log, false);
    assertClean(head);
  }),
);

test(
  '"Apply without committing" with a conflict: the message offers "Open Source Control" and "Undo", no bar',
  ui(async () => {
    await switchTo('work', 'v0.1');
    const head = git(repo, 'rev-parse', 'HEAD');
    await cherryPick(['Feature: extended'], 'Apply without committing');
    const message = await app.notification(/Resolve the conflicts in Source Control, or undo:/);
    assert.match(
      message,
      /^Historian: The cherry-pick has conflicts\. Nothing is left to continue or abort; undo it instead\./,
    );
    assert.match(message, /feature\.txt$/);
    assert.deepEqual(
      (await app.workbench.texts('.notification-toast .monaco-button')).filter((text) =>
        ['Open Source Control', 'Undo', 'Continue', 'Skip', 'Abort'].includes(text),
      ),
      ['Open Source Control', 'Undo'],
    );
    // The view was reloaded before the message, so a bar would show by now.
    assert.equal(await operationBar(log), undefined);
    assert.ok(!operationInGit(repo, 'CHERRY_PICK_HEAD'));
    assert.ok(!operationInGit(repo, 'sequencer'));
    assert.equal(git(repo, 'rev-parse', 'HEAD'), head);

    await app.clickNotification('Open Source Control');
    await until('the file in Merge Changes', async () =>
      (await app.scmFiles()).some((f) => f.group === 'Merge Changes' && f.file === 'feature.txt'),
    );
  }),
);

test(
  '"Undo" after "Apply without committing" restores the state after a confirmation',
  ui(async () => {
    await switchTo('work', 'v0.1');
    const head = git(repo, 'rev-parse', 'HEAD');
    await cherryPick(['Feature: extended'], 'Apply without committing');
    await app.notification(/Resolve the conflicts in Source Control, or undo:/);
    await app.clickNotification('Undo');
    const dialog = await app.dialog();
    assert.equal(dialog.message, 'Undo the cherry-pick?');
    assert.match(dialog.detail, /including your conflict resolutions:\nfeature\.txt$/);
    await app.answerDialog('Undo');
    await app.notification(/^Historian: The cherry-pick was undone\.$/);
    assertClean(head);
    assert.equal(await operationBar(log), undefined);
  }),
);

test(
  'a cherry-pick started in a terminal shows in the bar after "Refresh"',
  ui(async () => {
    await switchTo('work', 'v0.1');
    gitFails(repo, 'cherry-pick', commitOf(repo, 'Feature: extended'));
    assert.ok(operationInGit(repo, 'CHERRY_PICK_HEAD'));
    assert.equal(await operationBar(log), undefined);
    await reloadLog(log);
    const bar = await waitForBar(log);
    assert.match(bar.text, /^A cherry-pick is in progress\. 1 file has unresolved conflicts\./);
    assert.deepEqual(
      bar.buttons.map((button) => button.label),
      ['Open Source Control', 'Continue', 'Skip', 'Abort'],
    );
  }),
);

/** Two branches that change feature.txt differently; `left` is checked out. */
function twoSides() {
  git(repo, 'switch', '-q', '-c', 'right', 'v0.1');
  commitFile(repo, 'feature.txt', 'right\n', 'Right');
  git(repo, 'switch', '-q', '-c', 'left', 'v0.1');
  commitFile(repo, 'feature.txt', 'left\n', 'Left');
}

for (const kind of ['merge', 'rebase']) {
  test(
    `during a ${kind} the bar says so with only "Open Source Control"; cherry-pick, revert and reset are refused`,
    ui(async () => {
      twoSides();
      gitFails(repo, kind, 'right');
      await reloadLog(log);
      const bar = await waitForBar(log);
      assert.equal(
        bar.text,
        `A ${kind} is in progress. 1 file has unresolved conflicts. ` +
          'Cherry-pick, revert and reset are not available until it is finished.',
      );
      assert.deepEqual(bar.buttons, [{ label: 'Open Source Control', disabled: false }]);

      // During a rebase `left` is detached, during a merge it is the current branch.
      const target = kind === 'merge' ? 'left' : 'HEAD';
      const hash = commitOf(repo, 'Extend app.txt');
      const head = git(repo, 'rev-parse', 'HEAD');
      for (const entry of [`Cherry-pick onto ${target}…`, 'Revert…', `Reset ${target} to this…`]) {
        await app.clearNotifications();
        await log.openCommitMenu(hash);
        await log.chooseMenu(entry);
        const message = await app.notification(/in progress/);
        assert.equal(message, `Historian: A ${kind} is in progress. Finish or abort it first.`);
        assert.deepEqual(await app.workbench.texts('.quick-input-widget .quick-input-title'), []);
        assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
      }
    }),
  );
}

/** Two independent commits on `source`, which starts at v0.1. */
function sourceCommits() {
  git(repo, 'switch', '-q', '-c', 'source', 'v0.1');
  commitFile(repo, 'a.txt', 'A\n', 'Source A');
  commitFile(repo, 'b.txt', 'B\n', 'Source B');
}

const subjects = (range) => git(repo, 'log', '--format=%s', range).split('\n');

/** Refreshes the log until the commit is listed. */
async function showsCommit(text) {
  await reloadLog(log);
  await until(`the commit ${text}`, async () => {
    return (await log.texts(`.commit-row[data-hash="${commitOf(repo, text)}"]`)).length > 0;
  });
  await log.loaded();
}

test(
  'two commits are cherry-picked, the older one first, whatever the order of the clicks',
  ui(async () => {
    sourceCommits();
    await switchTo('work', 'v0.1');
    await showsCommit('Source B');
    // The newer commit is clicked first.
    await cherryPick(['Source B', 'Source A']);
    await until('both commits', () => subjects('v0.1..work').length === 2);
    assert.deepEqual(subjects('v0.1..work'), ['Source B', 'Source A']);
    await app.notification(/^Historian: Cherry-picked .{8} and .{8} onto work\.$/);
    assert.equal(git(repo, 'status', '--porcelain'), '');
  }),
);

test(
  'two commits are reverted, the newer one first, whatever the order of the clicks',
  ui(async () => {
    sourceCommits();
    const before = git(repo, 'rev-parse', 'HEAD');
    await showsCommit('Source B');
    // The older commit is clicked first.
    await openMenuOfCommits(log, commitOf(repo, 'Source A'), commitOf(repo, 'Source B'));
    await log.chooseMenu('Revert 2 commits…');
    await app.choose(/^Revert 2 commits on source$/, 'Commit');
    await until('both reverts', () => subjects(`${before}..HEAD`).length === 2);
    // The newer commit was reverted first, so its revert is the older of the two.
    assert.deepEqual(subjects(`${before}..HEAD`), ['Revert "Source A"', 'Revert "Source B"']);
    await app.notification(/^Historian: Reverted .{8} and .{8} on source\.$/);
    assert.equal(git(repo, 'status', '--porcelain'), '');
  }),
);
