// The writing actions in Restricted Mode with the real menus (ACCEPTANCE iteration 2, section 4,
// and iteration 4, section 1, criterion 5): "Fetch" and the action entries of the menus, and the
// buttons of the bar of a stopped cherry-pick, are disabled in a window that is not trusted and
// for a repository outside the workspace, and enabled again after trusting and "Refresh".
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import { checkActionMenus, commitOf, openLogOfFile } from './helpers.mjs';

const sandbox = createSandbox();
let app;
const ui = (body) => withScreenshot(() => app, body);

after(() => sandbox.dispose());

/** A cherry-pick of "Feature: extended" onto `work` that stops at a conflict in feature.txt. */
function stopCherryPick(repo) {
  git(repo, 'switch', '-c', 'work', 'v0.1');
  assert.throws(() => git(repo, 'cherry-pick', commitOf(repo, 'Feature: extended')));
  assert.equal(git(repo, 'diff', '--name-only', '--diff-filter=U'), 'feature.txt');
}

describe('the window is not trusted', () => {
  let repo;
  let log;

  before(async () => {
    repo = sandbox.repo('untrusted');
    stopCherryPick(repo);
    app = await launch(sandbox, repo, { trusted: false });
    await until('Restricted Mode', () => app.restricted(), 30_000);
    log = await app.openLog();
  });

  beforeEach(() => app.dismiss(log));

  after(() => app?.stop());

  test(
    '"Fetch" and the entries of the commit and ref menus are disabled',
    ui(async () => {
      assert.ok(await app.restricted());
      await checkActionMenus(app, log, repo, { enabled: false });
    }),
  );

  test(
    'the bar of the stopped cherry-pick says so, and "Continue", "Skip" and "Abort" are disabled',
    ui(async () => {
      const bar = await until('the bar', () =>
        log.run((doc) => {
          const element = doc.getElementById('operation-bar');
          return (
            !element.hidden && {
              text: element.firstElementChild?.textContent ?? element.textContent,
              buttons: [...element.querySelectorAll('button')].map((button) => ({
                label: button.textContent,
                disabled: button.disabled,
              })),
            }
          );
        }),
      );
      assert.match(bar.text, /^A cherry-pick is in progress\./);
      assert.match(bar.text, /Continue, Skip and Abort are not available in Restricted Mode\./);
      assert.deepEqual(bar.buttons, [
        { label: 'Open Source Control', disabled: false },
        { label: 'Continue', disabled: true },
        { label: 'Skip', disabled: true },
        { label: 'Abort', disabled: true },
      ]);
    }),
  );

  test(
    '"Open Source Control" works',
    ui(async () => {
      await log.click('#operation-bar button', 'Open Source Control');
      await until('the Source Control view', async () =>
        (await app.workbench.texts('.sidebar .composite.title .title-label')).some((title) =>
          /source control/i.test(title),
        ),
      );
    }),
  );
});

describe('after trusting the window', () => {
  let repo;
  let log;

  before(async () => {
    repo = sandbox.repo('trusting');
    app = await launch(sandbox, repo, { trusted: false });
    await until('Restricted Mode', () => app.restricted(), 30_000);
    log = await app.openLog();
  });

  after(() => app?.stop());

  test(
    '"Refresh" enables "Fetch" and the entries; after "Don\'t Trust" a new log has them disabled',
    ui(async () => {
      await checkActionMenus(app, log, repo, { enabled: false });

      await app.manageTrust('Trust');
      await log.click('#refresh');
      await until('"Fetch" to be enabled', () =>
        log.run((doc) => !doc.getElementById('fetch').disabled),
      );
      await checkActionMenus(app, log, repo, { enabled: true });

      // VS Code restarts the extension host when trust is revoked, which leaves the open log without
      // its host; a log that is opened afterwards is in Restricted Mode again.
      await app.manageTrust("Don't Trust");
      await app.press('Mod+W');
      await until(
        'the log tab to close',
        async () => (await app.workbench.texts('.tab')).length === 0,
      );
      log = await app.openLog();
      await checkActionMenus(app, log, repo, { enabled: false });
    }),
  );
});

describe('the repository is outside the workspace', () => {
  let other;
  let log;

  before(async () => {
    const demo = sandbox.repo('hist-demo');
    other = sandbox.repo('hist-other');
    app = await launch(sandbox, demo);
    await app.openLog(/hist-demo/);
    log = await openLogOfFile(app, join(other, 'README.md'), /hist-other/);
  });

  beforeEach(() => app.dismiss(log));

  after(() => app?.stop());

  test(
    '"Fetch" and the entries of the commit and ref menus are disabled, in a trusted window',
    ui(async () => {
      assert.ok(!(await app.restricted()));
      await checkActionMenus(app, log, other, { enabled: false });
    }),
  );
});
