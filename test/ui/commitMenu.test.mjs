// The commit menu with the real dialogs: context menu, input box, quick pick, modal confirmation
// and notification (ACCEPTANCE iteration 4, sections 1, 2, 4 and 5).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';

const sandbox = createSandbox();
let app;
let log;
let repo;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = sandbox.repo();
  app = await launch(sandbox, repo);
  log = await app.openLog();
});

beforeEach(async () => {
  await app.dismiss(log);
  // Else VS Code shows no toast for the fourth message in a short time.
  await app.clearNotifications();
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

const commit = (subject) => git(repo, 'log', '--all', '--format=%H', `--grep=^${subject}$`);

test(
  'the menu of a commit has the entries of iteration 4 and closes with Escape',
  ui(async () => {
    const hash = commit('Extend app.txt');
    const menu = await log.openCommitMenu(hash);
    assert.deepEqual(
      menu.slice(-4),
      ['Cherry-pick onto main…', 'Revert…', 'Reset main to this…', 'New tag here…'].map(
        (label) => ({ label, disabled: false }),
      ),
    );
    assert.deepEqual(await log.selected(), [hash]);
    await app.press('Escape');
    await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
  }),
);

test(
  '"New tag here…" asks for name and message, and the badge appears',
  ui(async () => {
    const hash = commit('Extend app.txt');
    await log.openCommitMenu(hash);
    await log.chooseMenu('New tag here…');
    await app.answerInput(/^New tag at .*: name$/, 'ui-tag');
    await app.answerInput(/^Tag ui-tag: message/, 'From the UI test');
    await app.notification(/Created the annotated tag ui-tag at /);
    assert.equal(git(repo, 'rev-parse', 'ui-tag^{commit}'), hash);
    assert.equal(git(repo, 'tag', '-l', '--format=%(contents)', 'ui-tag'), 'From the UI test');
    await until('the badge', async () => (await log.badges(hash)).includes('ui-tag'));
  }),
);

test(
  'a hard reset names the file it overwrites; "Cancel" changes nothing, "Reset" resets',
  ui(async () => {
    const target = commit('Extend app.txt');
    const head = git(repo, 'rev-parse', 'HEAD');
    const readme = join(repo, 'README.md');
    writeFileSync(readme, 'my edit\n');

    const ask = async () => {
      await log.openCommitMenu(target);
      await log.chooseMenu('Reset main to this…');
      await app.quickInput(/^Reset main to /);
      assert.deepEqual(await app.quickPickLabels(), ['Mixed', 'Soft', 'Hard']);
      await app.choose(/^Reset main to /, 'Hard');
      const dialog = await app.dialog();
      assert.match(`${dialog.message}\n${dialog.detail}`, /README\.md/);
      return dialog;
    };

    const dialog = await ask();
    assert.ok(dialog.buttons.includes('Cancel'), dialog.buttons.join());
    await app.answerDialog('Cancel');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
    assert.equal(readFileSync(readme, 'utf8'), 'my edit\n');

    await ask();
    await app.answerDialog('Reset');
    await app.notification(/Reset main \(hard\) from /);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), target);
    assert.equal(git(repo, 'status', '--porcelain'), '');
  }),
);
