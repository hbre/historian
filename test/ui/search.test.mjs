// Search field, branch selector and "Refresh" (ACCEPTANCE iteration 1, section 4, "Search and
// scope").
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, launch, until, withScreenshot } from './driver.mjs';
import { commitFile, commitOf, selectCommit } from './helpers.mjs';
import { detailHash, gitLog, shownCommits, waitForCommits } from './viewHelpers.mjs';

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
  // What a failed test may have left.
  if (await log.run((doc) => !doc.getElementById('clear-filters').disabled)) {
    await log.click('#clear-filters');
  }
  await waitForCommits(log, 'the unfiltered list', gitLog(repo, '--all'));
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** Replaces the text of the search field with the keyboard. */
async function search(text) {
  await log.click('#search', undefined, { count: 3 });
  await app.press('Backspace');
  if (text !== '') await app.type(text);
  assert.equal(await log.run((doc) => doc.getElementById('search').value), text);
}

/** Number of rows with a drawn graph. */
const graphs = () => log.run((doc) => doc.querySelectorAll('.commit-row .graph .graph-dot').length);

/**
 * Chooses an entry of the branch selector with its first letter, because the open list is drawn
 * by the system. Letters within about a second count as one word, so the key is pressed again
 * after that time if it was added to the letter before.
 */
async function chooseScope(letter, value) {
  await log.run((doc) => doc.getElementById('scope').focus());
  let pressed = 0;
  await until(`the scope "${value}"`, async () => {
    if (await log.run((doc, wanted) => doc.getElementById('scope').value === wanted, value)) {
      return true;
    }
    if (Date.now() - pressed > 1_500) {
      pressed = Date.now();
      await app.press(letter);
    }
    return false;
  });
}

test(
  'author:grace and a hash prefix limit the list; clearing the field brings back the graph',
  ui(async () => {
    const all = gitLog(repo, '--all');
    await waitForCommits(log, 'all commits', all);
    assert.equal(await graphs(), all.length);

    await search('author:grace');
    const grace = gitLog(repo, '--all', '--author=grace', '-i');
    assert.equal(grace.length, 2);
    await waitForCommits(log, 'the commits of Grace', grace);
    assert.deepEqual(await log.texts('.commit-row .cell-author'), ['Grace Hopper', 'Grace Hopper']);
    assert.equal(await graphs(), 0);

    const wanted = commitOf(repo, 'Rename app.txt to main.txt');
    await search(wanted.slice(0, 7));
    await waitForCommits(log, 'the commit with the hash', [wanted]);
    assert.equal(await graphs(), 0);

    await search('');
    await waitForCommits(log, 'all commits again', all);
    assert.equal(await graphs(), all.length);
    const lines = await log.run((doc) => doc.querySelectorAll('.graph .graph-line').length);
    assert.ok(lines >= all.length - 1, `${lines} lines`);
  }),
);

test(
  '"Current branch" hides the "Docs" commits, "All branches" shows them again',
  ui(async () => {
    const all = gitLog(repo, '--all');
    const docs = gitLog(repo, 'docs');
    assert.equal(docs.length, 2);
    await waitForCommits(log, 'all commits', all);
    assert.ok(docs.every((hash) => all.includes(hash)));

    await chooseScope('C', 'current');
    const current = gitLog(repo, 'HEAD');
    await waitForCommits(log, 'the current branch', current);
    assert.ok(!(await log.texts('.commit-row .cell-message')).some((text) => /Docs: /.test(text)));

    await chooseScope('A', 'all');
    await waitForCommits(log, 'all branches', all);
  }),
);

test(
  '"Refresh" shows a new commit and keeps the selection',
  ui(async () => {
    const before = gitLog(repo, '--all');
    const selected = commitOf(repo, 'Delete obsolete.txt');
    await selectCommit(log, selected);
    await until('its details', async () => (await detailHash(log)) === selected);

    const added = commitFile(repo, 'new.txt', 'new\n', 'Made outside of VS Code');
    assert.deepEqual(await shownCommits(log), before);

    await log.click('#refresh');
    const after = gitLog(repo, '--all');
    assert.equal(after.length, before.length + 1);
    await waitForCommits(log, 'the new commit', after);
    const [subject] = await log.texts(`.commit-row[data-hash="${added}"] .cell-message`);
    assert.match(subject, /Made outside of VS Code$/);
    assert.deepEqual(await log.badges(added), ['main']);
    assert.deepEqual(await log.selected(), [selected]);
    await until('the details of the selection', async () => (await detailHash(log)) === selected);
    assert.deepEqual(await log.texts('.file-row .file-path'), ['obsolete.txt']);
  }),
);
