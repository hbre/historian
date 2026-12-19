// The ways to open the log (ACCEPTANCE iteration 1, section 4, "Entry points"). Each test starts
// without a log.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, launch, until, withScreenshot } from './driver.mjs';
import { closeTab, focusExplorer, gitLog, tabs, waitForCommits } from './viewHelpers.mjs';

const EXPLORER_ROW = '.explorer-folders-view .monaco-list-row .label-name';
/** An entry of a context menu of VS Code; the driver has them drawn in the page. */
const MENU_ENTRY = '.monaco-menu .action-label';

const sandbox = createSandbox();
let app;
let repo;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = sandbox.repo();
  app = await launch(sandbox, repo);
  // The extension has activated once its log has opened.
  await app.openLog();
});

beforeEach(async () => {
  await app.dismiss();
  for (const title of await tabs(app)) {
    await closeTab(app, new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  }
  await until('no log view', async () => (await app.findLog()) === undefined);
  await focusExplorer(app);
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/**
 * Clicks an entry of the open context menu. VS Code ignores a click right after the menu has
 * opened, and then the menu stays; so it is clicked again until the menu has closed. The
 * entry has to rest first, so that no click goes to a menu that is still being placed.
 */
async function chooseEntry(label) {
  const open = async () => (await app.workbench.texts(MENU_ENTRY)).includes(label);
  await until('the context menu', open);
  let last;
  let since = Date.now();
  await until('the menu to rest', async () => {
    const now = await app.workbench.point(MENU_ENTRY, label);
    if (last?.x !== now.x || last?.y !== now.y) since = Date.now();
    last = now;
    return Date.now() - since >= 500;
  });
  await until('the menu to take the click', async () => {
    if (await open()) await app.workbench.click(MENU_ENTRY, label);
    return until('the menu to close', async () => !(await open()), 1_000);
  });
}

/** Waits for the only log: title of its tab, heading, and the commits that it has to list. */
async function checkLog(tab, heading, commits) {
  const log = await until('the log', () => app.findLog());
  assert.deepEqual(
    (await tabs(app)).filter((text) => text.startsWith('Log: ')),
    [tab],
  );
  await until('the heading', async () => (await log.texts('#title'))[0] === heading);
  await waitForCommits(log, `the commits of ${tab}`, commits);
}

test(
  'the shortcut opens the log of the repository',
  ui(async () => {
    await app.press('Mod+Alt+L');
    await checkLog('Log: repo', 'repo', gitLog(repo, '--all'));
  }),
);

test(
  '"Historian: Show Log" in the command palette opens the log of the repository',
  ui(async () => {
    await app.command('Historian: Show Log');
    await checkLog('Log: repo', 'repo', gitLog(repo, '--all'));
  }),
);

test(
  '"Show Log" in the context menu of a file in the Explorer opens the log of the file',
  ui(async () => {
    await app.workbench.click(EXPLORER_ROW, 'README.md', { button: 'right' });
    await chooseEntry('Show Log');
    const commits = gitLog(repo, '--all', '--', 'README.md');
    assert.equal(commits.length, 3);
    await checkLog('Log: README.md', 'repo · README.md', commits);
  }),
);

test(
  '"Show Log" in the context menu of an editor tab opens the log of its file',
  ui(async () => {
    await app.workbench.click(EXPLORER_ROW, 'feature.txt', { count: 2 });
    await until('the editor', async () => (await tabs(app)).includes('feature.txt'));
    await app.workbench.click('.tab', 'feature.txt', { button: 'right' });
    await chooseEntry('Show Log');
    const commits = gitLog(repo, '--all', '--', 'feature.txt');
    assert.equal(commits.length, 2);
    await checkLog('Log: feature.txt', 'repo · feature.txt', commits);
  }),
);
