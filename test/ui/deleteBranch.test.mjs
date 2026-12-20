// "Delete branch…" with the real multi-select, confirmations and notifications (ACCEPTANCE
// iteration 2, section 3).
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  addActionsRemote,
  badgeSet,
  chooseBadgeMenu,
  commitFile,
  reloadLog,
  remoteRefs,
  resetState,
  samePath,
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
const branches = () => git(repo, 'branch', '-a', '--format=%(refname:short)').split('\n');
const noDialog = async () =>
  assert.equal((await app.workbench.texts('.monaco-dialog-box')).length, 0, 'a dialog is open');

/** A branch with `count` commits of its own, pushed to origin with `-u`; main stays checked out. */
function pushedBranch(name, count) {
  git(repo, 'switch', '-q', '-c', name, 'main');
  for (let i = 1; i <= count; i++) commitFile(repo, `${name}-${i}.txt`, `${i}\n`, `${name} ${i}`);
  git(repo, 'push', '-q', '-u', 'origin', name);
  git(repo, 'switch', '-q', 'main');
}

/** Refreshes the log until the badge shows, then opens "Delete branch…" on it. */
async function startDelete(badge) {
  const hash = rev(badge);
  await reloadLog(log);
  await until(`the badge ${badge}`, async () => (await log.texts('.ref')).includes(badge));
  await chooseBadgeMenu(log, hash, badge, 'Delete branch…');
  await app.quickInput(/^Delete branch/);
}

test(
  'a pushed, merged branch is deleted on both sides without a further question',
  ui(async () => {
    git(repo, 'branch', 'merged-topic', 'main');
    git(repo, 'push', '-q', '-u', 'origin', 'merged-topic');
    await startDelete('merged-topic');
    assert.deepEqual(await app.pickRows(), [
      { label: 'local merged-topic', description: '', checked: true },
      { label: 'remote origin/merged-topic', description: '', checked: true },
    ]);
    await app.acceptPick();
    await until('both sides to be gone', () => {
      return (
        !branches().includes('merged-topic') && !remoteRefs(repo).includes('heads/merged-topic')
      );
    });
    assert.ok(!branches().includes('origin/merged-topic'));
    await noDialog();
    await until('the badges to go', async () => {
      const shown = await log.texts('.ref');
      return !shown.includes('merged-topic') && !shown.includes('origin/merged-topic');
    });
  }),
);

test(
  'an unmerged branch: one warning with the number of lost commits; "Cancel" keeps both sides',
  ui(async () => {
    pushedBranch('unmerged', 2);
    const tip = rev('unmerged');
    await startDelete('unmerged');
    assert.deepEqual(
      (await app.pickRows()).map((row) => [row.label, row.checked]),
      [
        ['local unmerged', true],
        ['remote origin/unmerged', true],
      ],
    );
    await app.acceptPick();
    const dialog = await app.dialog();
    assert.equal(
      dialog.message,
      '"unmerged" and "origin/unmerged" are not fully merged. Delete anyway?',
    );
    assert.equal(dialog.detail, '2 commits would become unreachable.');
    assert.deepEqual(dialog.buttons, ['Delete Anyway', 'Cancel']);
    await app.answerDialog('Cancel');

    // The same warning again: the first action has ended, and both sides are still there.
    await startDelete('unmerged');
    await app.acceptPick();
    await app.dialog();
    assert.equal(rev('unmerged'), tip);
    assert.equal(rev('origin/unmerged'), tip);
    assert.ok(remoteRefs(repo).includes('heads/unmerged'));

    // Confirming deletes both sides after this one warning, and no other question follows.
    await app.answerDialog('Delete Anyway');
    await until('both sides to be gone', () => {
      return !branches().includes('unmerged') && !remoteRefs(repo).includes('heads/unmerged');
    });
    await noDialog();
  }),
);

test(
  'origin/main is not preselected and needs its own confirmation',
  ui(async () => {
    await startDelete('origin/main');
    const rows = await app.pickRows();
    assert.equal(await app.quickInput(/./), 'Delete branch ("main" is the current branch.)');
    const remote = rows.find((row) => row.label === 'remote origin/main');
    assert.equal(remote?.checked, false);
    assert.equal(remote?.description, 'default branch');
    await app.toggleRow('remote origin/main');
    await app.acceptPick();
    const dialog = await app.dialog();
    assert.equal(dialog.text, '"main" is the default branch of "origin". Delete it on the remote?');
    assert.deepEqual(dialog.buttons, ['Delete Default Branch', 'Cancel']);
    await app.answerDialog('Cancel');

    // The pick again: the first action has ended, and the branch is still on the remote.
    await startDelete('origin/main');
    assert.ok(remoteRefs(repo).includes('heads/main'));
    assert.equal(git(repo, 'branch', '--show-current'), 'main');
  }),
);

/** A branch checked out in a linked worktree next to the repository. */
function linkedBranch(name) {
  const folder = join(repo, '..', `${name} worktree`);
  git(repo, 'worktree', 'add', '-q', '-b', name, folder, 'main');
  return folder;
}

test(
  'a branch checked out in a clean worktree: the worktree is removed after a confirmation',
  ui(async () => {
    const folder = linkedBranch('wt-clean');
    await startDelete('wt-clean');
    assert.deepEqual(await app.pickRows(), [
      { label: 'local wt-clean', description: '', checked: true },
    ]);
    await app.acceptPick();
    const dialog = await app.dialog();
    assert.match(
      dialog.text,
      /^"wt-clean" is checked out in ".*wt-clean worktree"\. Remove this worktree\?$/,
    );
    assert.ok(samePath(dialog.text.match(/in "(.*)"\./)[1], folder), dialog.text);
    assert.deepEqual(dialog.buttons, ['Remove Worktree', 'Cancel']);
    await app.answerDialog('Cancel');

    // The same confirmation again: the first action has ended, and nothing is removed.
    await startDelete('wt-clean');
    await app.acceptPick();
    await app.dialog();
    assert.ok(existsSync(folder));
    assert.ok(branches().includes('wt-clean'));
    await app.answerDialog('Remove Worktree');
    await until('the branch and the worktree to be gone', () => {
      return !branches().includes('wt-clean') && !existsSync(folder);
    });
    assert.equal(git(repo, 'worktree', 'list', '--porcelain').split('\n\n').length, 1);
    await noDialog();
  }),
);

test(
  'a branch checked out in a worktree with an uncommitted file is refused',
  ui(async () => {
    const folder = linkedBranch('wt-dirty');
    for (const [file, content] of [
      ['README.md', 'changed\n'],
      ['new file.txt', 'untracked\n'],
    ]) {
      writeFileSync(join(folder, file), content);
      await startDelete('wt-dirty');
      await app.acceptPick();
      const message = await app.notification(/has changes and is not removed/);
      assert.match(
        message,
        /^Historian: The worktree ".*wt-dirty worktree" has changes and is not removed:/,
      );
      assert.ok(message.includes(file), message);
      await noDialog();
      assert.ok(existsSync(folder));
      assert.ok(branches().includes('wt-dirty'));
      await app.clearNotifications();
      git(folder, 'checkout', '-q', '--', '.');
      git(folder, 'clean', '-fdq');
    }
  }),
);
