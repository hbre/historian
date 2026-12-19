// Restricted Mode with the real dialogs (ACCEPTANCE iteration 1, section 5): a window that is not
// trusted, a repository outside the workspace, and a trusted subfolder. The external diff tool is
// a fake that writes a line into a marker file, so "nothing starts" is checked on a file, and a
// trusted window proves that the marker works.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createSandbox, launch, until, withScreenshot } from './driver.mjs';
import {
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

/** Asserts the warning, its button, and that it is the only notification of this action. */
async function refused(pattern) {
  await app.notification(pattern);
  const shown = await historianNotifications(app);
  assert.equal(shown.length, 1, shown.join('\n'));
  assert.ok(
    (await app.workbench.texts('.notification-toast .monaco-button')).includes(MANAGE_TRUST),
  );
}

const stop = () => app?.stop();

/** The three actions of the acceptance item, each from its own menu entry. */
const actions = {
  async diffExternal(log, hash) {
    await selectCommit(log, hash);
    await fileMenu(log, 'src/app.txt');
    await log.chooseMenu('Diff (external)');
  },
  async compareCommit(log, hash) {
    await log.openCommitMenu(hash);
    await log.chooseMenu('Compare entire commit externally');
  },
  async compareWorkingTree(log, hash) {
    await log.openCommitMenu(hash);
    await log.chooseMenu('Compare with working tree');
  },
};

/** The detail area after "Compare with working tree" shows the files that differ. */
const workingTreeFiles = (log) => log.texts('.file-row');

describe('the window is not trusted', () => {
  let repo;
  let log;
  let marker;
  let hash;

  before(async () => {
    repo = sandbox.repo('untrusted');
    marker = join(sandbox.root, 'untrusted.marker');
    fakeDiffTool(repo, marker, 'untrusted');
    hash = commitOf(repo, 'Extend app.txt');
    app = await launch(sandbox, repo, { trusted: false });
    await until('Restricted Mode', () => app.restricted(), 30_000);
    log = await app.openLog();
  });

  beforeEach(async () => {
    await app.dismiss(log);
    await app.clearNotifications();
  });

  after(stop);

  test(
    'the window is in Restricted Mode; the log and the internal diff work',
    ui(async () => {
      assert.ok(await app.restricted());
      assert.ok((await log.texts('.commit-row')).length > 5);
      await selectCommit(log, hash);
      await fileMenu(log, 'src/app.txt');
      await log.chooseMenu('Diff (internal)');
      const title = `app.txt (${hash.slice(0, 7)}^1 ↔ ${hash.slice(0, 7)})`;
      await until('the diff editor', async () =>
        (await app.workbench.texts('.tab.active .label-name')).includes(title),
      );
      // The added line is shown, so the content was read from the commit.
      await until('the added line', async () =>
        (await app.workbench.texts('.monaco-diff-editor .view-line')).some((l) => l === 'four'),
      );
    }),
  );

  test(
    '"Diff (external)" is refused with the button "Manage Workspace Trust"; nothing starts',
    ui(async () => {
      await actions.diffExternal(log, hash);
      await refused(EXTERNAL_REFUSED);
      assert.deepEqual(started(marker), []);
    }),
  );

  test(
    '"Compare entire commit externally" is refused with the button; nothing starts',
    ui(async () => {
      await actions.compareCommit(log, hash);
      await refused(EXTERNAL_REFUSED);
      assert.deepEqual(started(marker), []);
    }),
  );

  test(
    '"Compare with working tree" is refused with the button and shows no files',
    ui(async () => {
      await actions.compareWorkingTree(log, hash);
      await refused(WORKTREE_REFUSED);
      await until('the message in the detail area', async () =>
        /not available in Restricted Mode/.test((await log.texts('#detail')).join('\n')),
      );
      assert.deepEqual(await workingTreeFiles(log), []);
      assert.deepEqual(started(marker), []);
    }),
  );

  test(
    'the button "Manage Workspace Trust" opens the Workspace Trust editor',
    ui(async () => {
      await actions.compareCommit(log, hash);
      await refused(EXTERNAL_REFUSED);
      await app.clickNotification(MANAGE_TRUST);
      await until(
        'the Workspace Trust editor',
        async () => (await app.workbench.texts('.workspace-trust-editor')).length > 0,
      );
    }),
  );
});

describe('the repository is outside the workspace', () => {
  let demo;
  let other;
  let marker;

  before(async () => {
    demo = sandbox.repo('hist-demo');
    other = sandbox.repo('hist-other');
    marker = join(sandbox.root, 'outside.marker');
    fakeDiffTool(demo, marker, 'demo');
    fakeDiffTool(other, marker, 'other');
    app = await launch(sandbox, demo);
    await app.openLog(/hist-demo/);
  });

  beforeEach(async () => {
    await app.dismiss();
    await app.clearNotifications();
  });

  after(stop);

  test(
    'in the workspace repository the three actions start the tool (control)',
    ui(async () => {
      await app.workbench.click('.tab', 'Log: hist-demo');
      const log = await app.openLog(/hist-demo/);
      const hash = commitOf(demo, 'Extend app.txt');
      await actions.diffExternal(log, hash);
      await startedIs(marker, ['demo file']);
      await app.dismiss(log);
      await actions.compareCommit(log, hash);
      await startedIs(marker, ['demo file', 'demo dir']);
      await actions.compareWorkingTree(log, hash);
      await until(
        'the files of the comparison',
        async () => (await workingTreeFiles(log)).length > 0,
      );
      assert.deepEqual(await historianNotifications(app), []);
    }),
  );

  test(
    'the log of the other repository shows, and the three actions are blocked',
    ui(async () => {
      const before = started(marker);
      const log = await openLogOfFile(app, join(other, 'README.md'), /hist-other/);
      assert.ok((await log.texts('.commit-row')).length > 5);
      const hash = commitOf(other, 'Extend app.txt');
      await actions.diffExternal(log, hash);
      await refused(EXTERNAL_REFUSED);
      await app.clearNotifications();
      await actions.compareCommit(log, hash);
      await refused(EXTERNAL_REFUSED);
      await app.clearNotifications();
      await actions.compareWorkingTree(log, hash);
      await refused(WORKTREE_REFUSED);
      assert.deepEqual(await workingTreeFiles(log), []);
      assert.deepEqual(started(marker), before);
    }),
  );
});

describe('only a subfolder is open', () => {
  let repo;
  let marker;

  before(async () => {
    repo = sandbox.repo('subfolder');
    marker = join(sandbox.root, 'subfolder.marker');
    fakeDiffTool(repo, marker, 'sub');
    app = await launch(sandbox, join(repo, 'src'), { trusted: false });
    await until('Restricted Mode', () => app.restricted(), 30_000);
  });

  after(stop);

  test(
    'after trusting the subfolder the three actions work; before, they are refused',
    ui(async () => {
      const log = await app.openLog();
      const hash = commitOf(repo, 'Extend app.txt');
      await actions.diffExternal(log, hash);
      await refused(EXTERNAL_REFUSED);
      assert.deepEqual(started(marker), []);

      await app.manageTrust('Trust');
      await until('the window to be trusted', async () => !(await app.restricted()));
      await app.clearNotifications();
      await app.dismiss(log);

      await actions.diffExternal(log, hash);
      await startedIs(marker, ['sub file']);
      await actions.compareCommit(log, hash);
      await startedIs(marker, ['sub file', 'sub dir']);
      await actions.compareWorkingTree(log, hash);
      await until(
        'the files of the comparison',
        async () => (await workingTreeFiles(log)).length > 0,
      );
      assert.deepEqual(await historianNotifications(app), []);
    }),
  );
});
