// "Don't Trust" while logs are open (finding F-1; ACCEPTANCE iteration 1, section 5, and iteration
// 4, section 1, criterion 5). VS Code restarts the extension host when trust is revoked, which
// leaves the webviews of the old host without one; the new host has to put a working log in
// their place.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  checkActionMenus,
  commitOf,
  EXTERNAL_REFUSED,
  fakeDiffTool,
  fileMenu,
  historianNotifications,
  MANAGE_TRUST,
  openLogOfFile,
  selectCommit,
  started,
  startedIs,
  WORKTREE_REFUSED,
} from './helpers.mjs';

const sandbox = createSandbox();
let app;
const ui = (body) => withScreenshot(() => app, body);

after(() => sandbox.dispose());

const logTabs = async () =>
  (await app.workbench.texts('.tab')).filter((title) => title.startsWith('Log: '));

/** IDs of the log webviews that exist, shown or not. */
async function webviews() {
  const ids = (await app.targets())
    .filter((target) => target.type === 'iframe' && target.url.startsWith('vscode-webview:'))
    .map((target) => new URL(target.url).searchParams.get('id'))
    .filter(Boolean);
  return [...new Set(ids)];
}

const fetchDisabled = (log) => log.run((doc) => doc.getElementById('fetch').disabled);

/** The log that took the place of the webviews `old`; no key is pressed and no tab is opened. */
async function replacement(old, title) {
  const log = await until('a log with a host', async () => {
    const found = await app.findLog(title);
    return found !== undefined && !old.includes(found.id) && found;
  });
  await log.loaded();
  return log;
}

/** Launches an untrusted window, trusts it and opens the log, which then can write. */
async function trustedLog(repo) {
  app = await launch(sandbox, repo, { trusted: false });
  await until('Restricted Mode', () => app.restricted(), 30_000);
  await app.manageTrust('Trust');
  const log = await app.openLog();
  assert.equal(await fetchDisabled(log), false);
  return log;
}

/** A refused action: the warning with its button, and no other notification. */
async function refused(pattern) {
  await app.notification(pattern);
  const shown = await historianNotifications(app);
  assert.equal(shown.length, 1, shown.join('\n'));
  assert.ok(
    (await app.workbench.texts('.notification-toast .monaco-button')).includes(MANAGE_TRUST),
  );
}

describe('the log of the workspace is open when trust is revoked', () => {
  let repo;
  let log;
  let marker;
  let hash;

  before(async () => {
    repo = sandbox.repo('revoked');
    marker = join(sandbox.root, 'revoked.marker');
    fakeDiffTool(repo, marker, 'revoked');
    // Read with the list: the push of a tag needs a remote.
    git(repo, 'remote', 'add', 'origin', join(repo, '..', 'remote.git'));
    hash = commitOf(repo, 'Extend app.txt');
    log = await trustedLog(repo);
  });

  beforeEach(async () => {
    await app.dismiss();
    await app.clearNotifications();
  });

  after(() => app?.stop());

  test(
    'the open log works on in Restricted Mode: entries disabled, commits and "Refresh" load, no second tab',
    ui(async () => {
      // Control: the window is trusted, and the marker shows that the tool starts.
      await checkActionMenus(app, log, repo, { enabled: true });
      await log.openCommitMenu(hash);
      await log.chooseMenu('Compare entire commit externally');
      await startedIs(marker, ['revoked dir']);

      const old = await webviews();
      await app.manageTrust("Don't Trust");
      log = await replacement(old);
      assert.deepEqual(await logTabs(), ['Log: revoked']);
      assert.equal(await fetchDisabled(log), true);
      await checkActionMenus(app, log, repo, { enabled: false });
      await selectCommit(log, hash);
      await log.click('#refresh');
      await log.loaded();

      // The shortcut focuses this log.
      await app.press('Mod+Alt+L');
      await log.click('#refresh');
      await log.loaded();
      assert.deepEqual(await logTabs(), ['Log: revoked']);
      assert.deepEqual(await webviews(), [log.id]);
    }),
  );

  test(
    'the internal diff works',
    ui(async () => {
      await selectCommit(log, hash);
      await fileMenu(log, 'src/app.txt');
      await log.chooseMenu('Diff (internal)');
      const title = `app.txt (${hash.slice(0, 7)}^1 ↔ ${hash.slice(0, 7)})`;
      await until('the diff editor', async () =>
        (await app.workbench.texts('.tab.active .label-name')).includes(title),
      );
      await until('the added line', async () =>
        (await app.workbench.texts('.monaco-diff-editor .view-line')).some((l) => l === 'four'),
      );
    }),
  );

  test(
    'the external diff and both comparisons are refused with the button; nothing starts',
    ui(async () => {
      const before = started(marker);
      await selectCommit(log, hash);
      await fileMenu(log, 'src/app.txt');
      await log.chooseMenu('Diff (external)');
      await refused(EXTERNAL_REFUSED);
      await app.clearNotifications();
      await log.openCommitMenu(hash);
      await log.chooseMenu('Compare entire commit externally');
      await refused(EXTERNAL_REFUSED);
      await app.clearNotifications();
      await log.openCommitMenu(hash);
      await log.chooseMenu('Compare with working tree');
      await refused(WORKTREE_REFUSED);
      assert.deepEqual(await log.texts('.file-row'), []);
      assert.deepEqual(started(marker), before);
    }),
  );

  test(
    'trusting and revoking again: the log follows both times',
    ui(async () => {
      await app.manageTrust('Trust');
      await app.workbench.click('.tab', 'Log: revoked');
      await log.click('#refresh');
      await until('"Fetch" to be enabled', async () => !(await fetchDisabled(log)));
      const old = await webviews();
      await app.manageTrust("Don't Trust");
      log = await replacement(old);
      assert.equal(await fetchDisabled(log), true);
      assert.deepEqual(await logTabs(), ['Log: revoked']);
    }),
  );
});

describe('a cherry-pick is stopped when trust is revoked', () => {
  after(() => app?.stop());

  test(
    'the bar says so; "Continue", "Skip" and "Abort" are disabled, "Open Source Control" works',
    ui(async () => {
      const repo = sandbox.repo('stopped');
      git(repo, 'switch', '-q', '-c', 'work', 'v0.1');
      assert.throws(() => git(repo, 'cherry-pick', commitOf(repo, 'Feature: extended')));
      let log = await trustedLog(repo);
      const bar = () =>
        until('the bar', () =>
          log.run((doc) => {
            const element = doc.getElementById('operation-bar');
            return (
              !element.hidden && {
                text: element.firstElementChild.textContent,
                buttons: [...element.querySelectorAll('button')].map((button) => [
                  button.textContent,
                  button.disabled,
                ]),
              }
            );
          }),
        );
      assert.ok((await bar()).buttons.every(([, disabled]) => !disabled));

      const old = await webviews();
      await app.manageTrust("Don't Trust");
      log = await replacement(old);
      const { text, buttons } = await bar();
      assert.match(text, /Continue, Skip and Abort are not available in Restricted Mode\./);
      assert.deepEqual(buttons, [
        ['Open Source Control', false],
        ['Continue', true],
        ['Skip', true],
        ['Abort', true],
      ]);
      await log.click('#operation-bar button', 'Open Source Control');
      await until('the Source Control view', async () =>
        (await app.workbench.texts('.sidebar .composite.title .title-label')).some((title) =>
          /source control/i.test(title),
        ),
      );
    }),
  );
});

describe('two logs are open when trust is revoked', () => {
  after(() => app?.stop());

  test(
    'the log in the background is replaced when its tab is selected',
    ui(async () => {
      const repo = sandbox.repo('several');
      await trustedLog(repo);
      const other = sandbox.repo('elsewhere');
      await openLogOfFile(app, join(other, 'README.md'), /elsewhere/);
      await until('both logs', async () => (await logTabs()).length === 2);

      const old = await webviews();
      await app.manageTrust("Don't Trust");
      await replacement(old, /elsewhere/);
      await app.workbench.click('.tab', 'Log: several');
      const log = await replacement(old, /several/);
      await selectCommit(log, commitOf(repo, 'Extend app.txt'));
      assert.equal(await fetchDisabled(log), true);
      assert.deepEqual((await logTabs()).sort(), ['Log: elsewhere', 'Log: several']);
      assert.ok((await webviews()).every((id) => !old.includes(id)));
    }),
  );
});
