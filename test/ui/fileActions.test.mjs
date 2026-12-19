// The actions of the file list with the real menus (ACCEPTANCE iteration 3, section 4, and the
// path part of section 6; SPEC F12): "Show log of this file", "Save this version as…", "Compare
// with working file", "Open working file" and "Reveal in Explorer". The repository is in a folder
// with a space in its name, the files have spaces and a "ü", and the target of "Save this version
// as…" is typed with the separators of the system (backslashes on Windows).
//
// "Reveal in Explorer" opens a file manager window on the desktop of whoever runs the tests. The
// test checks that the entry is offered and enabled for a file that exists and does not click it;
// the case of a missing file, which only shows a message, is clicked.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { diffEditor, gitBlob, gitHashes, listIs, readList } from './controls.mjs';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  badgeSet,
  commitOf,
  historianNotifications,
  resetState,
  selectCommit,
  showLogTab,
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
  repo = spacedRepo(sandbox, 'hist file actions');
  app = await launch(sandbox, repo, {
    settings: {
      // Both sides of a diff are read from the page: no switch to one column, no wrapping.
      'diffEditor.renderSideBySide': true,
      'diffEditor.useInlineViewWhenSpaceIsLimited': false,
      'editor.wordWrap': 'off',
      'diffEditor.wordWrap': 'off',
    },
  });
  log = await app.openLog();
  await app.clearNotifications();
  state = { app, log, repo, snapshot: snapshotRefs(repo), badges: await badgeSet(log) };
});

beforeEach(async () => {
  await resetState(state);
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** The entry of a menu by its label. */
const entry = (entries, label) => entries.find((item) => item.label === label);

/** Closes the open menu. */
async function closeMenu() {
  await app.press('Escape');
  await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
}

/**
 * Opens the menu of the row of this file in the file list of the selected commit. The row reads
 * "<letter><path>", and "binary" after it for a binary file.
 */
async function fileMenu(path) {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await log.click('.file-row', new RegExp(`^.${escaped}(binary)?$`), { button: 'right' });
  return log.menu();
}

/** Opens the menu of a file of the selected commit and chooses the entry. */
async function chooseFileAction(path, label) {
  await fileMenu(path);
  await log.chooseMenu(label);
}

/**
 * Types the path into the dialog and accepts it until `done()`. The dialog completes the text
 * while it lists the folder, which may replace what was typed, and may not take the first
 * "Enter"; so the text is checked, typed again if it differs, and "Enter" is pressed again.
 */
async function acceptPath(target, done) {
  const normal = (path) => path.replace(/\\/g, '/');
  let accepted = 0;
  await until(
    `the path ${target} to be accepted`,
    async () => {
      if (await done()) return true;
      const { value } = await app.inputState();
      if (value === undefined || value === null) return false;
      if (normal(value) !== normal(target)) {
        await app.press('Mod+A');
        await app.type(target);
      } else if (Date.now() - accepted > 2_000) {
        accepted = Date.now();
        await app.press('Enter');
      }
      return false;
    },
    30_000,
  );
}

/** The files in the folder of the test, so that "and nothing else" can be checked. */
const listing = (folder) => readdirSync(folder, { recursive: true }).sort();

/** The text of the path field of the open dialog, once it shows the name that was proposed. */
async function waitForSaveDialog(name) {
  await until('the dialog "Save"', async () => {
    const { value } = await app.inputState();
    return value?.endsWith(name) === true;
  });
}

describe('"Show log of this file"', () => {
  test(
    'opens the log of the path with the commits of git log -- <path>',
    ui(async () => {
      await selectCommit(log, commitOf(repo, 'Extend app.txt'));
      const before = await app.workbench.texts('.tab');
      await chooseFileAction('src/app.txt', 'Show log of this file');
      const fileLog = await until('the log of the file', () => app.findLog(/· src\/app\.txt$/));
      await fileLog.loaded();
      await listIs(
        fileLog,
        gitHashes(repo, '--topo-order', '--', 'src/app.txt'),
        'git log -- src/app.txt',
      );
      assert.deepEqual(
        (await readList(fileLog)).subjects,
        ['Rename app.txt to main.txt', 'Extend app.txt', 'Initial commit'],
        'the commits that touched the path',
      );
      // A new tab; the other log is still there.
      const tabs = await app.workbench.texts('.tab');
      assert.equal(tabs.length, before.length + 1, tabs.join(', '));
      assert.ok(tabs.includes('Log: repo'), tabs.join(', '));
      await app.press('Mod+W');
      await until(
        'the log of the file to close',
        async () => (await app.workbench.texts('.tab')).length === before.length,
      );
      await showLogTab(app, /^Log: repo$/);
    }),
  );
});

describe('"Save this version as…"', () => {
  /** A folder for the targets, with a space in its name; created empty. */
  function targetFolder(name) {
    const folder = join(sandbox.root, name);
    mkdirSync(folder);
    return folder;
  }

  test(
    'writes the version of that commit to the chosen file, and nothing else',
    ui(async () => {
      const folder = targetFolder('saved versions');
      const worktree = listing(repo);
      const cases = [
        // [commit subject, path in the commit, file name to write]
        ['Files with spaces, tab and umlaut', 'Grüße.txt', 'Grüße copy.txt'],
        ['Files with spaces, tab and umlaut', 'file with spaces.txt', 'file with spaces copy.txt'],
        ['Extend app.txt', 'src/app.txt', 'app.txt'],
        // Bytes that are not text.
        ['Add binary file', 'logo.bin', 'logo copy.bin'],
      ];
      const written = [];
      for (const [subject, path, name] of cases) {
        const hash = commitOf(repo, subject);
        await selectCommit(log, hash);
        await chooseFileAction(path, 'Save this version as…');
        await waitForSaveDialog(path.split('/').pop());
        const target = join(folder, name);
        await acceptPath(target, async () => listing(folder).includes(name));
        // The file as it is in the commit, byte for byte.
        assert.equal(
          readFileSync(target).toString('hex'),
          gitBlob(repo, hash, path).toString('hex'),
          `${path} of ${subject}`,
        );
        written.push(name);
        assert.deepEqual(listing(folder), [...written].sort());
      }
      // The repository was not touched: the same files, clean.
      assert.deepEqual(listing(repo), worktree);
      assert.equal(git(repo, 'status', '--porcelain'), '');
    }),
  );

  test(
    'cancelling the dialog writes nothing',
    ui(async () => {
      const folder = targetFolder('cancelled versions');
      const worktree = listing(repo);
      await selectCommit(log, commitOf(repo, 'Extend app.txt'));
      await chooseFileAction('src/app.txt', 'Save this version as…');
      await waitForSaveDialog('app.txt');
      // A target is typed, so that it would be written if "Escape" did not stop it.
      await app.typeInput(join(folder, 'never.txt'));
      await app.press('Escape');
      await until(
        'the dialog to close',
        async () =>
          (await app.workbench.texts('.quick-input-widget .quick-input-box input')).length === 0,
      );
      // Nothing in the notifications either, and no write follows a moment later: another
      // action that ends is the barrier.
      await selectCommit(log, commitOf(repo, 'Initial commit'));
      assert.deepEqual(listing(folder), []);
      assert.deepEqual(listing(repo), worktree);
      assert.deepEqual(await historianNotifications(app), []);
    }),
  );

  test(
    'is disabled for a deleted file',
    ui(async () => {
      await selectCommit(log, commitOf(repo, 'Delete obsolete.txt'));
      const entries = await fileMenu('obsolete.txt');
      assert.deepEqual(entry(entries, 'Save this version as…'), {
        label: 'Save this version as…',
        disabled: true,
      });
      assert.deepEqual(entry(entries, 'Compare with working file'), {
        label: 'Compare with working file',
        disabled: true,
      });
      await closeMenu();
    }),
  );
});

describe('"Compare with working file"', () => {
  test(
    'shows the version of the commit on the left and the file as it is on disk on the right',
    ui(async () => {
      appendFileSync(join(repo, 'README.md'), 'edited line\n');
      appendFileSync(join(repo, 'Grüße.txt'), 'later\n');
      appendFileSync(join(repo, 'file with spaces.txt'), 'later\n');
      const lines = (text) => text.replace(/\r\n/g, '\n').split('\n');
      for (const [subject, path] of [
        ['README extended', 'README.md'],
        ['Files with spaces, tab and umlaut', 'Grüße.txt'],
        ['Files with spaces, tab and umlaut', 'file with spaces.txt'],
      ]) {
        const hash = commitOf(repo, subject);
        await selectCommit(log, hash);
        await chooseFileAction(path, 'Compare with working file');
        const shown = await until(`the diff of ${path}`, async () => {
          const diff = await diffEditor(app);
          return (
            diff.title === `${path} (${hash.slice(0, 7)} ↔ working tree)` &&
            diff.modified.length > 0 &&
            diff
          );
        });
        assert.deepEqual(shown.original, lines(gitBlob(repo, hash, path).toString('utf8')));
        assert.deepEqual(shown.modified, lines(readFileSync(join(repo, path), 'utf8')));
        assert.notDeepEqual(shown.original, shown.modified);
      }
    }),
  );
});

describe('"Open working file" and "Reveal in Explorer"', () => {
  const OPEN = 'Open working file';
  const REVEAL = 'Reveal in Explorer';

  test(
    'are offered for a file that exists, and "Open working file" opens it',
    ui(async () => {
      appendFileSync(join(repo, 'README.md'), 'edited line\n');
      await selectCommit(log, commitOf(repo, 'README extended'));
      const entries = await fileMenu('README.md');
      // Not clicked: it opens a window of the file manager on the desktop.
      assert.deepEqual(entry(entries, REVEAL), { label: REVEAL, disabled: false });
      assert.deepEqual(entry(entries, OPEN), { label: OPEN, disabled: false });
      await log.chooseMenu(OPEN);
      const editor = await until('the working file in an editor', async () => {
        const shown = await app.workbench.run((doc) => ({
          tab: doc.querySelector('.editor-group-container .tab.active')?.textContent,
          text: [
            ...doc.querySelectorAll('.editor-group-container.active .monaco-editor .view-line'),
          ].map((line) => line.textContent.replace(/\u00a0/g, ' ')),
        }));
        return shown.tab === 'README.md' && shown.text.includes('edited line') && shown;
      });
      assert.deepEqual(
        editor.text,
        readFileSync(join(repo, 'README.md'), 'utf8').replace(/\r\n/g, '\n').split('\n'),
      );
      await app.press('Mod+W');
      await showLogTab(app, /^Log: repo$/);
    }),
  );

  test(
    'for a file that is not in the working tree a message says so',
    ui(async () => {
      await selectCommit(log, commitOf(repo, 'Extend app.txt'));
      const tabs = await app.workbench.texts('.tab');
      // src/app.txt was renamed later: the menu cannot know, the host looks.
      for (const label of [OPEN, REVEAL]) {
        const entries = await fileMenu('src/app.txt');
        assert.equal(entry(entries, label)?.disabled, false, label);
        await log.chooseMenu(label);
        const message = await app.notification(/does not exist in the working tree/);
        assert.equal(message, 'Historian: "src/app.txt" does not exist in the working tree.');
        await app.clearNotifications();
      }
      // Nothing was opened.
      assert.deepEqual(await app.workbench.texts('.tab'), tabs);
    }),
  );

  test(
    'in the working tree list they are disabled for a deleted file',
    ui(async () => {
      rmSync(join(repo, 'src', 'main.txt'));
      appendFileSync(join(repo, 'README.md'), 'edited line\n');
      await log.click('#refresh');
      await until('the row', async () => (await readList(log)).working);
      await log.click('.working-row .cell-message');
      await until('the files', async () => (await log.texts('.file-row')).length > 0);
      const deleted = await fileMenu('src/main.txt');
      assert.deepEqual(entry(deleted, OPEN), { label: OPEN, disabled: true });
      assert.deepEqual(entry(deleted, REVEAL), { label: REVEAL, disabled: true });
      await closeMenu();
      const modified = await fileMenu('README.md');
      assert.deepEqual(entry(modified, OPEN), { label: OPEN, disabled: false });
      assert.deepEqual(entry(modified, REVEAL), { label: REVEAL, disabled: false });
      await closeMenu();
    }),
  );
});
