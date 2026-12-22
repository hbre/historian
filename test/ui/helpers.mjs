// Shared by the UI tests of Restricted Mode and the error cases (not a test file itself).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureFailure, git, until } from './driver.mjs';

/** The warning of every refused action ends in this text (`restricted.*` in the catalog). */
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

/**
 * Selects the commit and waits for its files. A reload in between (e.g. the "Working tree
 * changes" row that appears after a file was edited) shifts the rows under the pointer, so the
 * click can land on a neighbour; the click is repeated until exactly this commit is selected.
 */
export async function selectCommit(log, hash) {
  await until(`the commit ${hash.slice(0, 7)} to be selected`, async () => {
    await log.clickCommit(hash);
    const selected = await log.selected();
    return selected.length === 1 && selected[0] === hash;
  });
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

/**
 * Right-clicks the badge `name` of the commit and returns the entries of its menu. The menu of a
 * badge starts with "Show log of <name>". The pointer is placed some milliseconds after the badge
 * was located, and a reload of the list in between (the one that follows an action) rebuilds the
 * rows, so the click can land on the row and open the menu of the commit instead; that menu is
 * closed and the badge clicked again.
 */
export async function openBadgeMenu(log, hash, name) {
  return until(`the menu of the badge ${name}`, async () => {
    await log.click(`.commit-row[data-hash="${hash}"] .ref`, name, { button: 'right' });
    const entries = await log.menu();
    if (entries.some((entry) => entry.label === `Show log of ${name}`)) return entries;
    await log.app.press('Escape');
    await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
    return false;
  });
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
          await app.selectAll();
          await app.type(wanted);
        } else if (Date.now() - accepted > 2_000) {
          accepted = Date.now();
          await app.press('Enter');
        }
        return false;
      },
      60_000,
    );
    // A press that came too early shows the log of the window's folder instead, and the file is no
    // longer the active editor, so the next press would do the same. When the log of the file has
    // not shown after a while, the file is made the active editor again.
    let away;
    await app.pressUntil('Mod+Alt+L', 'the log of the file', async () => {
      const found = await app.findLog(title);
      const active = (await app.workbench.texts('.tab.active')).includes(name);
      if (found || active) {
        away = undefined;
      } else if (away === undefined) {
        away = Date.now();
      } else if (Date.now() - away > 3_000) {
        away = undefined;
        await app.workbench.click('.tab', new RegExp(escape(name)));
      }
      return found;
    });
    return await app.openLog(title);
  } catch (error) {
    // Used in hooks, which have no screenshot of their own.
    await captureFailure(app, 'openLogOfFile');
    throw error;
  }
}

// ---- Repositories of the preparation sections of ACCEPTANCE.md (iterations 2 and 4) ----

/** A repository in a folder with a space in its name, as the Windows items ask for. */
export function spacedRepo(sandbox, folder = 'hist actions') {
  return sandbox.repo(`${folder}/repo`);
}

/**
 * The bare remote of the preparations: `remote.git` next to the repository, `origin` pointing at
 * it and fetched. Returns the path of the bare repository.
 */
export function addRemote(repo) {
  const root = join(repo, '..');
  git(root, 'clone', '-q', '--bare', 'repo', 'remote.git');
  git(repo, 'remote', 'add', 'origin', '../remote.git');
  git(repo, 'fetch', '-q');
  return join(root, 'remote.git');
}

/**
 * Preparation of iteration 2: the remote above, `main` tracking `origin/main`, `origin/HEAD`, and
 * a branch `only-remote` that exists only on the remote (not fetched yet).
 */
export function addActionsRemote(repo) {
  const remote = addRemote(repo);
  git(repo, 'branch', '-q', '-u', 'origin/main', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  git(remote, 'branch', 'only-remote', 'main');
  return remote;
}

/** Commits a change of one file on the current branch and returns the new commit. */
export function commitFile(repo, file, content, message) {
  writeFileSync(join(repo, file), content);
  git(repo, 'add', '--', file);
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** Normalised for comparing paths of Git (slashes) with paths of the system (backslashes). */
export function samePath(a, b) {
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32'
    ? norm(a).toLowerCase() === norm(b).toLowerCase()
    : norm(a) === norm(b);
}

/** The refs that Git lists for the remote, e.g. `heads/main` and `tags/v1.0`. */
export function remoteRefs(repo, remote = 'origin') {
  return git(repo, 'ls-remote', remote)
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t')[1].replace(/^refs\//, ''));
}

/** Right-clicks a badge and chooses an entry of its menu. */
export async function chooseBadgeMenu(log, hash, name, label) {
  await openBadgeMenu(log, hash, name);
  await log.chooseMenu(label);
}

/** Clicks "Refresh" and waits until `ready` is truthy (a reload has no signal of its own). */
export async function refresh(log, what, ready) {
  await log.click('#refresh');
  await until(what, ready);
}

/** Texts of the bar of a stopped operation and its buttons, or `undefined` while it is hidden. */
export function operationBar(log) {
  return log.run((doc) => {
    const element = doc.getElementById('operation-bar');
    if (element.hidden) return undefined;
    return {
      text: element.querySelector('.operation-text')?.textContent ?? '',
      buttons: [...element.querySelectorAll('button')].map((button) => ({
        label: button.textContent,
        disabled: button.disabled,
      })),
    };
  });
}

/** Waits for the bar to show, or (with `false`) to be hidden. */
export function waitForBar(log, shown = true) {
  return until(shown ? 'the operation bar' : 'the operation bar to be gone', async () => {
    const bar = await operationBar(log);
    return shown ? bar : bar === undefined;
  });
}

/** Whether an operation is recorded in the Git directory of the repository. */
export function operationInGit(repo, file) {
  return existsSync(join(repo, '.git', file));
}

/** The refs of a repository with their objects; `restoreRepo` returns to this state. */
export function snapshotRefs(repo) {
  const lines = git(repo, 'for-each-ref', '--format=%(refname) %(objectname)');
  return new Map(
    lines
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' ')),
  );
}

/**
 * Returns a repository to the state of `snapshot` (taken with `snapshotRefs` when it was clean on
 * `main`), whatever a test left: linked worktrees, a stopped operation, other branches, tags,
 * stashes, changes of the working tree. Remote refs of a bare repository are restored too.
 */
export function restoreRepo(repo, snapshot) {
  const worktrees = git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
  for (const path of worktrees.slice(1)) git(repo, 'worktree', 'remove', '--force', path);
  git(repo, 'worktree', 'prune');
  const gitDir = join(repo, '.git');
  for (const [marker, command] of [
    ['MERGE_HEAD', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
  ]) {
    if (existsSync(join(gitDir, marker))) git(repo, command, '--abort');
  }
  git(repo, 'checkout', '-q', '-f', 'main');
  git(repo, 'reset', '-q', '--hard', snapshot.get('refs/heads/main'));
  git(repo, 'clean', '-fdq');
  git(repo, 'stash', 'clear');
  const now = snapshotRefs(repo);
  for (const [ref, sha] of now) {
    if (!snapshot.has(ref)) {
      if (ref.startsWith('refs/heads/')) git(repo, 'branch', '-q', '-D', ref.slice(11));
      else git(repo, 'update-ref', '-d', ref);
    } else if (snapshot.get(ref) !== sha) {
      git(repo, 'update-ref', ref, snapshot.get(ref));
    }
  }
  for (const [ref, sha] of snapshot) {
    if (!now.has(ref)) git(repo, 'update-ref', ref, sha);
  }
}

/** Restores the refs of a bare repository. */
export function restoreBare(remote, snapshot) {
  const now = snapshotRefs(remote);
  for (const [ref] of now) if (!snapshot.has(ref)) git(remote, 'update-ref', '-d', ref);
  for (const [ref, sha] of snapshot) if (now.get(ref) !== sha) git(remote, 'update-ref', ref, sha);
}

/** Texts of all badges of the list, sorted; changes whenever a ref appears or disappears. */
export async function badgeSet(log) {
  return (await log.texts('.ref')).sort().join('|');
}

/**
 * The state every test of a file starts from: the repository (and its remote) as it was after
 * the preparation, menus and dialogs closed, no toast, and the log reloaded.
 */
export async function resetState({ app, log, repo, snapshot, remote, remoteSnapshot, badges }) {
  await app.dismiss(log);
  // On Windows Git fails while the Git extension of VS Code has one of its files open.
  await until('the repository to be restored', () => {
    restoreRepo(repo, snapshot);
    return true;
  });
  if (remote !== undefined) restoreBare(remote, remoteSnapshot);
  await app.clearNotifications();
  await log.click('#refresh');
  await until('the badges of the preparation', async () => (await badgeSet(log)) === badges);
  await log.loaded();
}

/**
 * Opens a menu again and again until `predicate(entries)` holds: the entries follow the state that
 * the view receives after "Refresh", and that arrives in a message of its own. Each menu that does
 * not match is closed first. Returns the entries that matched.
 */
export async function menuWhen(app, log, what, open, predicate) {
  return until(what, async () => {
    const entries = await open();
    if (predicate(entries)) return entries;
    await app.press('Escape');
    await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
    return false;
  });
}

/**
 * Selects one or two commits (the second with the modifier) and opens the menu of the last.
 * A reload may re-render the rows between the clicks and drop one of them, so the menu counts
 * only when exactly these commits are selected; otherwise it is closed and the clicks are redone.
 */
export async function openMenuOfCommits(log, ...hashes) {
  return until('the menu of exactly the commits that were clicked', async () => {
    await log.clickCommit(hashes[0]);
    for (const hash of hashes.slice(1)) await log.clickCommit(hash, { modifiers: ['Mod'] });
    const entries = await log.openCommitMenu(hashes.at(-1));
    const selected = await log.selected();
    if (selected.length === hashes.length && hashes.every((hash) => selected.includes(hash))) {
      return entries;
    }
    await log.app.press('Escape');
    await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
    return false;
  });
}

/** The entries `[label, disabled]` of a menu. */
export const labels = (entries) => entries.map((entry) => [entry.label, entry.disabled]);

/**
 * Clicks the tab of the log, so that the log is in front again after another editor or the
 * Source Control view had the focus.
 */
export async function showLogTab(app, title = /^Log: /) {
  await app.workbench.click('.tab', title);
}

/** Clicks "Refresh" and waits until the list is complete again (the click shows "loading…"). */
export async function reloadLog(log) {
  await log.click('#refresh');
  await log.loaded();
}
