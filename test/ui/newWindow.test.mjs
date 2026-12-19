// The setting `historian.openInNewWindow` (ACCEPTANCE iteration 1, section 4).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { captureFailure, createSandbox, launch, until, withScreenshot } from './driver.mjs';
import { commitOf, selectCommit } from './helpers.mjs';
import { closeTab, diffText, focusExplorer, gitLog, tabs, waitForCommits } from './viewHelpers.mjs';

const CHECKBOX = '.settings-editor [role=checkbox][aria-label="historian.openInNewWindow"]';

const sandbox = createSandbox();
let app;
let repo;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = sandbox.repo();
  app = await launch(sandbox, repo);
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** Further windows of VS Code: their page is created by the main window and has no address. */
const otherWindows = async () =>
  (await app.targets()).filter((target) => target.type === 'page' && target.url === 'about:blank');

/**
 * The only further window as an app of its own: the driver looks for a page with the address of
 * the workbench, so it is shown this one in its place. `findLog()` finds the views of all windows.
 */
async function otherWindow() {
  const [page] = await until('the new window', async () => {
    const pages = await otherWindows();
    return pages.length === 1 && pages;
  });
  const other = Object.create(app);
  other.targets = async () => [
    { ...page, url: 'workbench' },
    ...(await app.targets()).filter((target) => target.type !== 'page'),
  ];
  await other.start();
  return other;
}

/** Sets the check box in the settings editor and waits until VS Code has stored it. */
async function setOpenInNewWindow(on) {
  const [profile] = readdirSync(sandbox.root).filter((name) => name.startsWith('vscode-'));
  const file = join(sandbox.root, profile, 'u', 'User', 'settings.json');
  const search = '.settings-editor .suggest-input-container';
  await app.command('Preferences: Open Settings (UI)');
  await app.workbench.click(search);
  await app.type('historian.openInNewWindow');
  const checked = () =>
    app.workbench.run((doc, query) => doc.querySelector(query)?.ariaChecked, CHECKBOX);
  await until('the setting', async () => (await checked()) === String(!on));
  await app.workbench.click(CHECKBOX);
  await until('the setting to be stored', async () => {
    const stored = /"historian\.openInNewWindow":\s*true/.test(readFileSync(file, 'utf8'));
    return stored === on && (await checked()) === String(on);
  });
  await app.press('Escape');
  await until('the settings to close', async () => {
    return (await app.workbench.texts('.settings-editor')).length === 0;
  });
}

test(
  'the log moves into its own window, shows the commits, and a double-click opens the diff there',
  ui(async () => {
    // Off by default: the log stays in this window.
    await app.openLog();
    assert.deepEqual(await tabs(app), ['Log: repo']);
    assert.equal((await otherWindows()).length, 0);
    await closeTab(app, /^Log: repo$/);
    await focusExplorer(app);

    await setOpenInNewWindow(true);
    await app.press('Mod+Alt+L');
    const other = await otherWindow();
    try {
      await until('the log in the new window', async () => {
        return (await tabs(other)).join() === 'Log: repo' && (await tabs(app)).length === 0;
      });
      const log = await until('the log view', () => other.findLog());
      await waitForCommits(log, 'the commits in the new window', gitLog(repo, '--all'));

      const hash = commitOf(repo, 'Extend app.txt');
      const short = hash.slice(0, 7);
      await selectCommit(log, hash);
      await log.click('.file-row', /app\.txt$/, { count: 2 });
      await until('the diff in the new window', async () =>
        (await tabs(other)).includes(`app.txt (${short}^1 ↔ ${short})`),
      );
      await until('both sides of the diff', async () => {
        const { left, right } = await diffText(other);
        return left.join() === 'one,two,three' && right.join() === 'one,two,three,four';
      });
      assert.deepEqual(await tabs(app), []);
      assert.ok((await tabs(other)).includes('Log: repo'));

      await closeTab(other, /^app\.txt /);
      await closeTab(other, /^Log: repo$/).catch(async (error) => {
        // The window closes with its last tab, and then it no longer answers.
        if ((await otherWindows()).length > 0) throw error;
      });
      await until('the new window to close', async () => (await otherWindows()).length === 0);
    } catch (error) {
      await captureFailure(other, 'new window');
      throw error;
    }

    // Disabled again: the next log opens in this window.
    await focusExplorer(app);
    await setOpenInNewWindow(false);
    const log = await app.openLog();
    assert.deepEqual(await tabs(app), ['Log: repo']);
    await waitForCommits(log, 'the commits in this window', gitLog(repo, '--all'));
    assert.equal((await otherWindows()).length, 0);
  }),
);
