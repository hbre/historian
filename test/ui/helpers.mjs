// Shared by the UI tests of Restricted Mode and the error cases (not a test file itself).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureFailure, git, until } from './driver.mjs';

/** The warning of every refused action ends in this text (src/vscode/trust.ts). */
export const RESTRICTED = 'in Restricted Mode (the workspace is not trusted, or the repository';
export const EXTERNAL_REFUSED = new RegExp(
  `^Historian: The external diff tool is not available ${escape(RESTRICTED)}`,
);
export const WORKTREE_REFUSED = new RegExp(
  `^Historian: The comparison with the working tree is not available ${escape(RESTRICTED)}`,
);
export const MANAGE_TRUST = 'Manage Workspace Trust';

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The full hash of the commit with this subject, on any branch. */
export function commitOf(repo, subject) {
  return git(repo, 'log', '--all', '--format=%H', `--grep=^${subject}$`);
}

/**
 * Makes `git difftool` run a fake tool that appends a line to `marker`: "<label> file" for the
 * comparison of one file and "<label> dir" for `--dir-diff`. No real diff tool is ever started.
 */
export function fakeDiffTool(repo, marker, label) {
  const path = marker.replace(/\\/g, '/');
  git(repo, 'config', 'diff.tool', 'fake');
  git(repo, 'config', 'difftool.prompt', 'false');
  git(
    repo,
    'config',
    'difftool.fake.cmd',
    `if [ -d "$LOCAL" ]; then echo '${label} dir'; else echo '${label} file'; fi >> '${path}'`,
  );
}

/** The lines the fake tool has written so far. */
export function started(marker) {
  return existsSync(marker) ? readFileSync(marker, 'utf8').split(/\r?\n/).filter(Boolean) : [];
}

/** Waits for the fake tool to have written exactly these lines (any order). */
export async function startedIs(marker, expected) {
  await until(`the diff tool to write ${expected.join(', ')}`, () => {
    const lines = started(marker);
    return lines.length >= expected.length && lines;
  });
  assert.deepEqual(started(marker).sort(), [...expected].sort());
}

/** Opens the menu of the first file of the commit's list; the commit must be selected. */
export async function fileMenu(log, path) {
  await log.click('.file-row', new RegExp(`${escape(path)}$`), { button: 'right' });
  return log.menu();
}

/** Selects the commit and waits for its files. */
export async function selectCommit(log, hash) {
  await log.clickCommit(hash);
  await until('the files of the commit', async () => (await log.texts('.file-row')).length > 0);
}

/** The notifications of this extension that are shown. */
export async function historianNotifications(app) {
  return (await app.notifications()).filter((text) => text.startsWith('Historian:'));
}

/**
 * Opens the menus of a commit and of a local branch, a remote branch and a tag badge, and checks
 * that the entries of the writing actions are all enabled or all disabled, and the entries that
 * only read (copy, compare, show log) are always enabled.
 */
export async function checkActionMenus(app, log, repo, { enabled }) {
  // The push of a tag needs a remote.
  if (git(repo, 'remote') === '')
    git(repo, 'remote', 'add', 'origin', join(repo, '..', 'remote.git'));
  const target = git(repo, 'branch', '--show-current') || 'HEAD';
  const rev = (ref) => git(repo, 'rev-parse', `${ref}^{commit}`);
  const menus = [
    {
      name: 'commit',
      open: () => log.openCommitMenu(commitOf(repo, 'Extend app.txt')),
      actions: [
        'Check out (detached)',
        'New branch here…',
        'New worktree here…',
        `Cherry-pick onto ${target}…`,
        'Revert…',
        `Reset ${target} to this…`,
        'New tag here…',
      ],
      reading: [
        'Compare with working tree',
        'Copy hash',
        'Copy message',
        'Copy commit info',
        'Compare entire commit externally',
      ],
    },
    {
      name: 'branch badge',
      open: () => openBadgeMenu(log, rev('feature'), 'feature'),
      actions: ['Switch to feature', 'New worktree here…', 'Delete branch…'],
      reading: ['Show log of feature'],
    },
    {
      name: 'remote branch badge',
      open: () => openBadgeMenu(log, rev('origin/main'), 'origin/main'),
      actions: ['Switch to main (existing local branch)', 'New worktree here…', 'Delete branch…'],
      reading: ['Show log of origin/main'],
    },
    {
      name: 'tag badge',
      open: () => openBadgeMenu(log, rev('v1.0'), 'v1.0'),
      actions: ['Check out (detached)', 'New branch here…', /^Push tag to/, 'Delete tag…'],
      reading: ['Show log of v1.0'],
    },
  ];
  for (const menu of menus) {
    const entries = await menu.open();
    const find = (label) =>
      entries.find((entry) =>
        label instanceof RegExp ? label.test(entry.label) : entry.label === label,
      );
    const state = (label) => find(label)?.disabled;
    for (const label of menu.actions) {
      assert.equal(
        state(label),
        !enabled,
        `${menu.name}: "${label}" in ${JSON.stringify(entries)}`,
      );
    }
    for (const label of menu.reading) {
      assert.equal(state(label), false, `${menu.name}: "${label}" in ${JSON.stringify(entries)}`);
    }
    // No other entry: a new writing action would have to be listed here.
    const known = [...menu.actions, ...menu.reading].map((label) => find(label)?.label);
    assert.deepEqual(
      entries.map((entry) => entry.label).filter((label) => !known.includes(label)),
      [],
      `${menu.name}: unexpected entries`,
    );
    await app.press('Escape');
    await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
  }
  assert.equal(await log.run((doc) => doc.getElementById('fetch').disabled), !enabled);
}

function openBadgeMenu(log, hash, name) {
  return log
    .click(`.commit-row[data-hash="${hash}"] .ref`, name, { button: 'right' })
    .then(() => log.menu());
}

/**
 * `File, Open File…` with the simple dialog, then `Ctrl+Alt+L` for the repository of that file.
 * Returns the log view whose title matches `title`.
 */
export async function openLogOfFile(app, file, title) {
  try {
    await app.press('Mod+O');
    await app.quickInput(/^Open File/);
    // The dialog fills in the folder of the active file when it has read it, which may replace
    // text typed before; so the text is checked, typed again if it is gone, and only then accepted.
    const input = '.quick-input-widget .quick-input-box input';
    const wanted = file.replace(/\\/g, '/');
    const name = wanted.split('/').pop();
    let accepted = 0;
    await until(
      'the file to open',
      async () => {
        if ((await app.workbench.texts('.tab.active')).includes(name)) return true;
        const value = await app.workbench.run(
          (doc, query) => doc.querySelector(query)?.value,
          input,
        );
        if (value === undefined || value === null) return false;
        if (value.replace(/\\/g, '/') !== wanted) {
          await app.press('Mod+A');
          await app.type(wanted);
        } else if (Date.now() - accepted > 2_000) {
          accepted = Date.now();
          await app.press('Enter');
        }
        return false;
      },
      60_000,
    );
    await app.pressUntil('Mod+Alt+L', 'the log of the file', () => app.findLog(title));
    return await app.openLog(title);
  } catch (error) {
    // Used in hooks, which have no screenshot of their own.
    await captureFailure(app, 'openLogOfFile');
    throw error;
  }
}
