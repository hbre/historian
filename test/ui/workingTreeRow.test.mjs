// The row "Working tree changes" with the real list (ACCEPTANCE iteration 3, section 3, and the
// Windows item of section 6; SPEC F11): when it shows, what it lists, the diff of a file, when it
// is hidden, and that viewing it leaves `.git/index` alone.
//
// The Git extension of VS Code is switched off (`git.enabled`) in this file: it runs `git status`
// itself and may rewrite the index, which would be mistaken for a write of this extension.
import assert from 'node:assert/strict';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  chooseOption,
  diffEditor,
  fileRows,
  fileRowsAre,
  filterBarState,
  gitRaw,
  gitHashes,
  listIs,
  openRefPicker,
  readList,
  staysFalse,
  typeDay,
  typeSearch,
} from './controls.mjs';
import { createSandbox, git, gitFails, launch, until, withScreenshot } from './driver.mjs';
import { badgeSet, resetState, snapshotRefs, spacedRepo } from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
let repo;
let state;
const ui = (body) => withScreenshot(() => app, body);
const SETTINGS = {
  'git.enabled': false,
  // Both sides are read from the page: no switch to one column in a narrow editor, no wrapping.
  'diffEditor.renderSideBySide': true,
  'diffEditor.useInlineViewWhenSpaceIsLimited': false,
  'editor.wordWrap': 'off',
  'diffEditor.wordWrap': 'off',
};

after(() => sandbox.dispose());

/** The row "Working tree changes" is the first row of the list. */
const rowShown = () =>
  log.run((doc) => {
    doc.getElementById('list').scrollTop = 0;
    return doc.querySelector('.commit-row.working-row') !== null;
  });

const waitForRow = (what) => until(`the row ${what}`, rowShown);
const waitForNoRow = (what) => until(`the row to go ${what}`, async () => !(await rowShown()));

/** Selects the row and waits for its file list. */
async function selectRow() {
  await log.click('.working-row .cell-message');
  await until('the files of the working tree', async () => (await fileRows(log)).length > 0);
}

/** Opens the menu of the file row whose status and path match. */
async function rowMenu(pattern) {
  await log.click('.file-row', pattern, { button: 'right' });
  return log.menu();
}

/**
 * Waits until the host has no request for the row in flight. After a "Refresh" it asks Git for
 * the status in the background, and a change of the tree made meanwhile may or may not be seen by
 * it. A file that appears and disappears with its row is the proof: the row is only reported
 * when the answer for the list of the last "Refresh" is in.
 */
async function settleWorkingTree() {
  const file = join(repo, 'settle.txt');
  writeFileSync(file, 'settle\n');
  await log.click('#refresh');
  await waitForRow('for the file that settles the host');
  rmSync(file);
  await log.click('#refresh');
  await waitForNoRow('after the file that settles the host is gone');
}

/**
 * Edits README.md, creates the untracked new.txt and stages a change of another file: the three
 * kinds of change the item names.
 */
function dirty() {
  appendFileSync(join(repo, 'README.md'), 'edited line\n');
  writeFileSync(join(repo, 'new.txt'), 'new\n');
  appendFileSync(join(repo, 'file with spaces.txt'), 'staged change\n');
  git(repo, 'add', '--', 'file with spaces.txt');
}

/**
 * The file list `git status` shows, as the row shows it: the letter of the status against HEAD
 * and the path (`old → new` for a rename), sorted by path. Ignored files are not listed.
 */
function expectedFiles() {
  const records = gitRaw(
    repo,
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  )
    .split('\0')
    .filter(Boolean);
  const files = [];
  for (let i = 0; i < records.length; i++) {
    const code = records[i].slice(0, 2);
    const path = records[i].slice(3);
    let label = path;
    if (code[0] === 'R' || code[0] === 'C') label = `${records[++i]} → ${path}`;
    let status = 'M';
    if (code.includes('U') || code === 'AA' || code === 'DD') status = 'U';
    else if (code === '??') status = 'A';
    else if (code[0] === 'R' || code[0] === 'C') status = code[0];
    else if (code.includes('D')) status = 'D';
    else if (code[0] === 'A') status = 'A';
    files.push({ status, path: label, sort: path });
  }
  return files
    .sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0))
    .map(({ status, path }) => ({ status, path }));
}

describe('in a folder with a space in its name', () => {
  before(async () => {
    repo = spacedRepo(sandbox, 'hist working tree');
    app = await launch(sandbox, repo, { settings: SETTINGS });
    log = await app.openLog();
    state = { app, log, repo, snapshot: snapshotRefs(repo), badges: await badgeSet(log) };
  });

  beforeEach(async () => {
    // Without its .gitignore the ignored file of an earlier test would be an untracked one.
    rmSync(join(repo, 'ignored.log'), { force: true });
    if (!(await filterBarState(log)).clearDisabled) await log.click('#clear-filters');
    await until('the filters to be cleared', async () => (await filterBarState(log)).clearDisabled);
    return resetState(state);
  });

  after(() => app?.stop());

  test(
    'a clean tree has no row; after edits and "Refresh" the row is the first of the list, and it is gone when the tree is clean again',
    ui(async () => {
      const commits = (await readList(log)).hashes;
      assert.equal(await rowShown(), false, 'the row of a clean tree');

      dirty();
      await log.click('#refresh');
      await waitForRow('to appear');
      const withRow = await readList(log);
      assert.equal(withRow.working, true);
      assert.deepEqual(withRow.hashes, commits, 'the commits are the same');
      // First in the list: the row is at position 0, the commits follow.
      const firstRow = await log.run((doc) => {
        const rows = [...doc.querySelectorAll('.commit-row')].sort(
          (a, b) => Number(a.dataset.index) - Number(b.dataset.index),
        );
        return [rows[0].classList.contains('working-row'), rows[0].textContent.trim()];
      });
      assert.deepEqual(firstRow, [true, 'Working tree changes']);

      git(repo, 'checkout', '-q', '--', 'README.md');
      git(repo, 'reset', '-q');
      rmSync(join(repo, 'new.txt'));
      git(repo, 'checkout', '-q', '--', 'file with spaces.txt');
      assert.equal(git(repo, 'status', '--porcelain'), '');
      await log.click('#refresh');
      await waitForNoRow('after the tree is clean');
      assert.equal((await readList(log)).working, false);
    }),
  );

  test(
    'the row appears after the commits and does not delay them',
    ui(async () => {
      await settleWorkingTree();
      dirty();
      // The messages of the host, in the order they reach the view: the commits first, then the
      // row. (A host that waited for `git status` before it sent the commits would turn this
      // around, and so would a status that is fast.)
      await log.run((doc) => {
        const seen = [];
        doc.defaultView.__historianMessages = seen;
        doc.defaultView.addEventListener('message', (event) => {
          if (typeof event.data?.type === 'string') {
            seen.push(
              event.data.type === 'workingTree'
                ? `workingTree:${event.data.present}`
                : event.data.type,
            );
          }
        });
      });
      await log.click('#refresh');
      await waitForRow('to appear');
      const seen = await log.run((doc) => doc.defaultView.__historianMessages);
      const commits = seen.indexOf('commits');
      const row = seen.indexOf('workingTree:true');
      assert.ok(commits >= 0 && row >= 0, seen.join(', '));
      assert.ok(commits < row, `the commits come before the row: ${seen.join(', ')}`);
      // The commits were on screen when the row came, and they are the same as without it.
      const shown = await readList(log);
      assert.equal(shown.working, true);
      assert.deepEqual(shown.hashes, gitHashes(repo, '--all', '--topo-order'));
    }),
  );

  test(
    'the row lists the staged and unstaged changes against HEAD as git status does; an untracked file is marked, ignored files are not listed',
    ui(async () => {
      dirty();
      writeFileSync(join(repo, 'staged-new.txt'), 'staged\n');
      git(repo, 'add', '--', 'staged-new.txt');
      git(repo, 'mv', 'logo.bin', 'logo-renamed.bin');
      rmSync(join(repo, 'src', 'main.txt'));
      writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
      writeFileSync(join(repo, 'ignored.log'), 'ignored\n');
      await log.click('#refresh');
      await waitForRow('to appear');
      await selectRow();

      const expected = expectedFiles();
      assert.ok(!expected.some((file) => file.path === 'ignored.log'));
      assert.deepEqual(
        expected.map((file) => `${file.status} ${file.path}`),
        [
          'A .gitignore',
          'M README.md',
          'M file with spaces.txt',
          'R logo.bin → logo-renamed.bin',
          'A new.txt',
          'D src/main.txt',
          'A staged-new.txt',
        ],
      );
      await fileRowsAre(log, expected, 'git status');
      assert.equal(
        await log.run((doc) => doc.querySelector('.file-header').textContent),
        `${expected.length} changed files`,
      );

      // "A" is both an untracked and a staged new file; the menu tells them apart.
      const untracked = await rowMenu(/^Anew\.txt$/);
      assert.deepEqual(
        untracked.find((entry) => entry.label.startsWith('Diff (external)')),
        { label: 'Diff (external): not available for untracked files', disabled: true },
      );
      await app.press('Escape');
      await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
      const staged = await rowMenu(/^Astaged-new\.txt$/);
      assert.deepEqual(
        staged.find((entry) => entry.label.startsWith('Diff (external)')),
        { label: 'Diff (external)', disabled: false },
      );
    }),
  );

  test(
    'a merge conflict shows U',
    ui(async () => {
      git(repo, 'switch', '-q', '-c', 'side');
      writeFileSync(join(repo, 'README.md'), 'side\n');
      git(repo, 'commit', '-q', '-a', '-m', 'Change on side');
      git(repo, 'switch', '-q', 'main');
      writeFileSync(join(repo, 'README.md'), 'main\n');
      git(repo, 'commit', '-q', '-a', '-m', 'Change on main');
      assert.match(gitFails(repo, 'merge', 'side'), /CONFLICT/);
      await log.click('#refresh');
      await waitForRow('to appear');
      await selectRow();
      const expected = expectedFiles();
      assert.deepEqual(expected, [{ status: 'U', path: 'README.md' }]);
      await fileRowsAre(log, expected, 'the conflict');
    }),
  );

  test(
    'a double-click shows HEAD on the left and the working file on the right; the path has a space and a "ü"',
    ui(async () => {
      dirty();
      appendFileSync(join(repo, 'Grüße.txt'), 'more umlauts\n');
      await log.click('#refresh');
      await waitForRow('to appear');
      await selectRow();
      await fileRowsAre(log, expectedFiles(), 'the changes');

      const head = git(repo, 'rev-parse', 'HEAD');
      const lines = (text) => text.replace(/\r\n/g, '\n').split('\n');
      for (const [path, name] of [
        ['README.md', 'README.md'],
        ['Grüße.txt', 'Grüße.txt'],
        ['file with spaces.txt', 'file with spaces.txt'],
      ]) {
        await log.click('.file-row', new RegExp(`${path.replace('.', '\\.')}$`), { count: 2 });
        const shown = await until(`the diff of ${path}`, async () => {
          const diff = await diffEditor(app);
          return (
            diff.title === `${name} (${head.slice(0, 7)} ↔ working tree)` &&
            diff.modified.length > 0 &&
            diff
          );
        });
        // The left side is the file in HEAD, the right side the file as it is on disk.
        assert.deepEqual(shown.original, lines(git(repo, 'show', `HEAD:${path}`) + '\n'));
        assert.deepEqual(shown.modified, lines(readFileSync(join(repo, path), 'utf8')));
        assert.notDeepEqual(shown.original, shown.modified);
      }
    }),
  );

  test(
    'the row is gone with a date range, a search and a branch filter without the current branch; it stays for the current branch',
    ui(async () => {
      dirty();
      await log.click('#refresh');
      await waitForRow('to appear');
      const clear = async () => {
        await log.click('#clear-filters');
        await waitForRow('to come back after "Clear"');
      };

      await typeDay(log, 'since', '2020-01-01');
      await waitForNoRow('with a date range');
      await clear();

      await typeSearch(log, 'Umlauts');
      await waitForNoRow('with a search');
      await clear();

      await openRefPicker(log);
      await app.toggleRow('feature');
      await app.acceptPick();
      await waitForNoRow('with a branch filter that leaves the current branch out');
      await listIs(log, gitHashes(repo, '--topo-order', 'feature'), 'feature');
      assert.equal(await rowShown(), false);
      await clear();

      // The current branch is among the refs: the row is there.
      await openRefPicker(log);
      await app.toggleRow('feature');
      await app.toggleRow('main');
      await app.acceptPick();
      await listIs(log, gitHashes(repo, '--topo-order', 'feature', 'main'), 'feature and main');
      await waitForRow('with the current branch among the refs');
      await clear();

      await chooseOption(log, 'scope', 'Cur', 'current');
      await listIs(log, gitHashes(repo, '--topo-order'), 'the current branch');
      await waitForRow('with "Current branch"');
    }),
  );

  test(
    'viewing the row does not rewrite .git/index',
    ui(async () => {
      const readIndex = (folder) => {
        const file = join(folder, '.git', 'index');
        return { bytes: readFileSync(file), mtime: statSync(file).mtimeMs };
      };
      /** The same bytes with a new time stamp: Git refreshes its entry when it looks at the file. */
      const touch = (folder, name) =>
        writeFileSync(join(folder, name), readFileSync(join(folder, name)));

      dirty();
      touch(repo, 'src/main.txt');
      const index = readIndex(repo);

      // What Git says about this state is asked on a copy: `git diff` rewrites the index with the
      // refreshed time stamps (also with --no-optional-locks), so it cannot be asked here before
      // the row is viewed. The copy is also the control: in this very state, a plain Git command
      // does rewrite the index, so an index that stays the same below means something.
      const copy = join(sandbox.root, 'copy of the repository');
      cpSync(repo, copy, { recursive: true });
      const status = git(copy, 'status');
      const stat = git(copy, 'diff', '--stat');
      assert.match(stat, /README\.md/);
      assert.ok(!readIndex(copy).bytes.equals(index.bytes), 'git wrote the index of the copy');

      await log.click('#refresh');
      await waitForRow('to appear');
      await selectRow();
      await fileRowsAre(log, expectedFiles(), 'the changes');
      const head = git(repo, 'rev-parse', 'HEAD');
      await log.click('.file-row', /README\.md$/, { count: 2 });
      await until('the diff', async () => {
        const diff = await diffEditor(app);
        return (
          diff.title === `README.md (${head.slice(0, 7)} ↔ working tree)` &&
          diff.modified.length > 0
        );
      });

      // Not the bytes, not the time stamp, and Git says the same as before.
      const after = readIndex(repo);
      assert.ok(after.bytes.equals(index.bytes), '.git/index has the same bytes');
      assert.equal(after.mtime, index.mtime, '.git/index has the same time stamp');
      assert.equal(git(repo, 'status'), status);
      assert.equal(git(repo, 'diff', '--stat'), stat);
    }),
  );
});

describe('where the row is not shown', () => {
  test(
    'in an empty repository',
    withScreenshot(
      () => app,
      async () => {
        const folder = join(sandbox.root, 'empty repository');
        mkdirSync(folder);
        git(folder, 'init', '-q');
        writeFileSync(join(folder, 'note.txt'), 'an untracked file\n');
        app = await launch(sandbox, folder, { settings: SETTINGS });
        try {
          log = await app.pressUntil('Mod+Alt+L', 'the log view', () => app.findLog());
          await until('the message', () =>
            log.run((doc) => doc.getElementById('error').textContent.length > 0),
          );
          // Whatever Git would say about the file, the row has nothing to follow.
          await staysFalse('the row', rowShown);
        } finally {
          await app.stop();
        }
      },
    ),
  );

  test(
    'in a window that is not trusted; trusting the window and "Refresh" bring it',
    withScreenshot(
      () => app,
      async () => {
        const folder = sandbox.repo('untrusted repository');
        appendFileSync(join(folder, 'README.md'), 'edited line\n');
        app = await launch(sandbox, folder, { settings: SETTINGS, trusted: false });
        try {
          await until('Restricted Mode', () => app.restricted(), 30_000);
          log = await app.openLog();
          await staysFalse('the row', rowShown);

          await app.manageTrust('Trust');
          await log.click('#refresh');
          await waitForRow('after the window is trusted');
        } finally {
          await app.stop();
        }
      },
    ),
  );
});
