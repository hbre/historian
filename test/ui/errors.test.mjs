// Error cases of "Show Log" with the real window (ACCEPTANCE iteration 1, section 7, SPEC F5):
// a folder without a repository, a fresh `git init` folder, and Git missing from the PATH. Every
// test starts its own VS Code, because the folder or the PATH is fixed at the start.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';

const sandbox = createSandbox();
let app;
const ui = (body) => withScreenshot(() => app, body);

afterEach(async () => {
  await app?.stop();
  app = undefined;
});

after(() => sandbox.dispose());

function folderWithFile(name) {
  const folder = join(sandbox.root, name);
  mkdirSync(folder);
  writeFileSync(join(folder, 'note.txt'), 'not a repository\n');
  return folder;
}

const historianMessage = async () =>
  (await app.notifications()).find((text) => text.startsWith('Historian:'));

/** Presses `Ctrl+Alt+L` until the extension has answered with a message of its own. */
const showLogMessage = () =>
  app.pressUntil('Mod+Alt+L', 'the message of Historian', historianMessage);

const openTabs = () => app.workbench.texts('.tab');

test(
  'a folder without a repository: the message names the folder, and no view opens',
  ui(async () => {
    const folder = folderWithFile('no-repository');
    app = await launch(sandbox, folder);
    const message = await showLogMessage();
    // VS Code writes the drive letter of the path in lower case.
    assert.equal(
      message.toLowerCase(),
      `historian: "${folder}" is not inside a git repository.`.toLowerCase(),
    );
    assert.equal(await app.findLog(), undefined);
    assert.deepEqual(await openTabs(), []);
  }),
);

test(
  'a fresh "git init" folder: the log says that there are no commits yet',
  ui(async () => {
    const folder = folderWithFile('fresh-init');
    git(folder, 'init', '-q');
    app = await launch(sandbox, folder);
    const log = await app.pressUntil('Mod+Alt+L', 'the log view', () => app.findLog());
    await until('the message', () =>
      log.run((doc) => doc.getElementById('error').textContent.length > 0),
    );
    const view = await log.run((doc) => ({
      error: doc.getElementById('error').textContent,
      errorShown: !doc.getElementById('error').hidden,
      status: doc.getElementById('status').textContent,
      rows: doc.querySelectorAll('.commit-row').length,
      detail: doc.getElementById('detail').textContent.trim(),
    }));
    assert.deepEqual(view, {
      error: 'This repository has no commits yet.',
      errorShown: true,
      status: 'No commits',
      rows: 0,
      detail: 'Select a commit to see its details.',
    });
    assert.equal(await historianMessage(), undefined);
    assert.deepEqual(await openTabs(), ['Log: fresh-init']);
  }),
);

test(
  'Git is not on the PATH: the message says that Git was not found, and no view opens',
  ui(async () => {
    // A real repository, so that only the PATH differs from the other runs of the UI tests.
    const repo = sandbox.repo('without-git');
    const empty = join(sandbox.root, 'empty-path');
    mkdirSync(empty);
    // On Windows the variable may be spelled `Path`; two spellings would both reach the child.
    const name = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    app = await launch(sandbox, repo, { env: { [name]: empty } });
    const message = await showLogMessage();
    assert.equal(
      message,
      'Historian: Git was not found. Install Git and make sure it is on the PATH.',
    );
    assert.equal(await app.findLog(), undefined);
    assert.deepEqual(await openTabs(), []);
  }),
);
