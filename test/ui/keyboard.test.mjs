// Keys in the commit list and the file list, and closing the context menu (ACCEPTANCE iteration 1,
// section 4, "Keyboard").
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import { fileMenu, selectCommit } from './helpers.mjs';
import { detailHash, diffText, gitLog, tabs } from './viewHelpers.mjs';

const FILES = 30;
const fileName = (i) => `file${String(i).padStart(2, '0')}.txt`;

const sandbox = createSandbox();
let app;
let log;
let repo;
/** All commits in the order of the list. */
let order;
/** Changes all files of the folder "many". */
let wide;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = sandbox.repo();
  mkdirSync(join(repo, 'many'));
  const writeAll = (text) => {
    for (let i = 0; i < FILES; i++) writeFileSync(join(repo, 'many', fileName(i)), `${text}${i}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `Many files: ${text}`);
  };
  writeAll('old');
  writeAll('new');
  wide = git(repo, 'rev-parse', 'HEAD');
  // More rows than fit, so that the keys also have to scroll.
  for (let i = 0; i < 30; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `Empty ${i}`);
  order = gitLog(repo, '--all');
  app = await launch(sandbox, repo);
  log = await app.openLog();
});

beforeEach(() => app.dismiss(log));

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** Scrolls the commit list (which renders only the rows in view) so that the commit is in it. */
const scrollTo = (hash) =>
  until('the row of the commit', () =>
    log.run(
      (doc, wanted, index) => {
        doc.getElementById('list').scrollTop = Math.max(0, index - 3) * 24;
        return doc.querySelector(`.commit-row[data-hash="${wanted}"]`) !== null;
      },
      hash,
      order.indexOf(hash),
    ),
  );

/** Whether the only selected row is completely inside its list. */
const selectedInView = (list, row) =>
  log.run(
    (doc, listQuery, rowQuery) => {
      const rows = doc.querySelectorAll(`${listQuery} ${rowQuery}.selected`);
      if (rows.length !== 1) return false;
      const outer = doc.querySelector(listQuery).getBoundingClientRect();
      const inner = rows[0].getBoundingClientRect();
      return inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
    },
    list,
    row,
  );

/**
 * Presses keys and checks the position after each step. At an end two keys are pressed: the
 * first one must not move, which shows in where the second one leads.
 */
async function walk(count, atPosition) {
  const last = count - 1;
  for (const [keys, position] of [
    ['ArrowDown', 1],
    ['ArrowDown', 2],
    ['ArrowUp', 1],
    ['PageDown', 11],
    ['PageDown', 21],
    ['PageUp', 11],
    ['End', last],
    ['ArrowDown ArrowUp', last - 1],
    ['PageDown ArrowUp', last - 1],
    ['Home', 0],
    ['ArrowUp ArrowDown', 1],
    ['PageUp ArrowDown', 1],
    ['Home', 0],
  ]) {
    for (const key of keys.split(' ')) await app.press(key);
    await until(`row ${position} after ${keys}`, () => atPosition(position));
  }
}

test(
  'arrows, Home, End and the page keys move the selection in the commit list',
  ui(async () => {
    await log.clickCommit(order[0]);
    await walk(order.length, async (position) => {
      const selected = await log.selected();
      return (
        selected.length === 1 &&
        selected[0] === order[position] &&
        (await selectedInView('#list', '.commit-row')) &&
        (await detailHash(log)) === order[position]
      );
    });
  }),
);

test(
  'the same keys move the selection in the file list, and Enter opens the diff of the file',
  ui(async () => {
    await scrollTo(wide);
    await log.clickCommit(wide);
    await until('the commit with many files', async () => (await detailHash(log)) === wide);
    await until('its files', async () =>
      (await log.texts('.file-header')).includes(`${FILES} changed files`),
    );

    await log.click('.file-row', /file00\.txt$/);
    const selectedFile = () => log.texts('.file-row.selected .file-path');
    await walk(FILES, async (position) => {
      const selected = await selectedFile();
      return (
        selected.length === 1 &&
        selected[0] === `many/${fileName(position)}` &&
        (await selectedInView('.file-scroller', '.file-row'))
      );
    });
    // The keys of the file list leave the commit list alone.
    assert.deepEqual(await log.selected(), [wide]);

    await app.press('PageDown');
    await app.press('ArrowDown');
    await until('file 11', async () => (await selectedFile())[0] === `many/${fileName(11)}`);
    assert.ok(!(await tabs(app)).some((text) => text.includes('↔')));
    await app.press('Enter');
    const short = wide.slice(0, 7);
    await until('the diff', async () =>
      (await tabs(app)).includes(`${fileName(11)} (${short}^1 ↔ ${short})`),
    );
    await until('both sides of the diff', async () => {
      const { left, right } = await diffText(app);
      return left.includes('old11') && right.includes('new11');
    });
    assert.equal((await tabs(app)).filter((text) => text.includes('↔')).length, 1);
  }),
);

const menuOpen = async () => (await log.texts('.context-menu')).length > 0;

/**
 * Closes the menu that `open` shows in each way; the selection stays. The menu also closes when
 * the view loses the focus, which happens once while VS Code starts. That proves nothing about a
 * key or a click in the view, so then it is done again.
 */
async function closeEachWay(open, selection) {
  await log.run((doc) => {
    const view = doc.defaultView;
    view.testBlurs = 0;
    view.addEventListener('blur', () => view.testBlurs++);
  });
  const blurs = () => log.run((doc) => doc.defaultView.testBlurs);
  for (const [name, close, inView] of [
    ['Escape', () => app.press('Escape'), true],
    ['a click elsewhere in the view', () => log.click('#title'), true],
    [
      'a click elsewhere in VS Code',
      // A folder, so that no editor opens over the log.
      () => app.workbench.click('.explorer-folders-view .monaco-list-row .label-name', 'src'),
      false,
    ],
  ]) {
    await until(`the menu to close with ${name}`, async () => {
      await app.dismiss(log);
      await open();
      const before = await selection();
      const blursBefore = await blurs();
      await close();
      await until('the menu to close', async () => !(await menuOpen()), 3_000);
      assert.deepEqual(await selection(), before);
      return !inView || (await blurs()) === blursBefore;
    });
  }
}

test(
  'the menu of a commit closes with Escape and with a click elsewhere',
  ui(async () => {
    await scrollTo(order[1]);
    await closeEachWay(
      () => log.openCommitMenu(order[1]),
      () => log.selected(),
    );
  }),
);

test(
  'the menu of a file closes with Escape and with a click elsewhere',
  ui(async () => {
    await scrollTo(wide);
    await selectCommit(log, wide);
    await until('its files', async () => (await detailHash(log)) === wide);
    const [first] = await log.texts('.file-path');
    await closeEachWay(
      () => fileMenu(log, first),
      () => log.texts('.file-row.selected .file-path'),
    );
  }),
);
