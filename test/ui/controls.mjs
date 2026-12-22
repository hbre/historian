// Controls of the toolbar and readers of the commit list, shared by the UI tests of the filters,
// the view options, the working tree row, the file actions and the navigation (not a test file).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, until } from './driver.mjs';

/**
 * Chooses an option of a native `<select>` of the toolbar with the keyboard: the select gets the
 * focus and the start of the option's text is typed (type-ahead), which selects the option and
 * fires `change` without opening the popup. The arrow keys cannot be used: Chromium on macOS opens
 * the native popup for them, and a test cannot drive that.
 */
export async function chooseOption(log, id, typeAhead, value) {
  // Type-ahead keeps the characters typed less than a second ago: wait, so that the text of the
  // last choice does not become the beginning of this one.
  const key = `${log.id}/${id}`;
  await until('the type-ahead of the select to be over', () => {
    return Date.now() - (lastTypeAhead.get(key) ?? 0) > 1_100;
  });
  await watchEchoes(log);
  await log.run((doc, name) => doc.getElementById(name).focus(), id);
  for (const character of typeAhead) await log.app.press(character);
  lastTypeAhead.set(key, Date.now());
  await until(`the select ${id} to show ${value}`, () =>
    log.run((doc, name, wanted) => doc.getElementById(name).value === wanted, id, value),
  );
  await settled(log);
}

/**
 * Starts to note when the host sends the filter, which it does for each change of a control. The
 * view writes what the host sends into the controls that are not being typed into, so a second
 * change that is made before the answer to the first has arrived is lost (the answer shows the
 * first state). `settled` waits for that answer.
 */
async function watchEchoes(log) {
  await log.run((doc) => {
    const win = doc.defaultView;
    if (win.__filterEchoAt !== undefined) return;
    win.__filterEchoAt = Date.now();
    win.addEventListener('message', (event) => {
      if (event.data?.type === 'filter') win.__filterEchoAt = Date.now();
    });
  });
}

/**
 * Waits until the host has answered the change of a control: the list is loaded and no filter has
 * arrived for a short time.
 */
async function settled(log) {
  const idle = () =>
    log.run((doc) => !/loading|geladen/i.test(doc.getElementById('status').textContent));
  const from = Date.now();
  await until('the host to have answered the filter', async () => {
    const since = await log.run((doc) => Date.now() - doc.defaultView.__filterEchoAt);
    return since > 500 && Date.now() - from > 500 && (await idle());
  });
}

/** When the type-ahead of a select was used last, by view and select. */
const lastTypeAhead = new Map();

/**
 * Opens the picker of "Select…" in the branch filter. The select shows the current scope again at
 * once, so the open picker is what shows that the option was taken.
 */
export async function openRefPicker(log) {
  await log.run((doc) => doc.getElementById('scope').focus());
  await log.app.press('S');
  await log.app.quickInput(/^Show the log of these branches and tags$/);
}

/** Texts shown by the controls of the filter bar. */
export function filterBarState(log) {
  return log.run((doc) => {
    const byId = (id) => doc.getElementById(id);
    const range = byId('range');
    const scope = byId('scope');
    return {
      scope: scope.value,
      scopeText: scope.selectedOptions[0]?.textContent ?? '',
      rangeHidden: range.hidden,
      range: range.hidden ? undefined : range.value,
      rangeOptions: [...range.options].map((option) => option.textContent),
      swapHidden: byId('swap').hidden,
      since: byId('since').value,
      until: byId('until').value,
      searchField: byId('search-field').value,
      search: byId('search').value,
      regex: byId('regex').getAttribute('aria-pressed') === 'true',
      matchCase: byId('match-case').getAttribute('aria-pressed') === 'true',
      clearDisabled: byId('clear-filters').disabled,
    };
  });
}

/**
 * Types text into the search field (a debounce of 250 ms follows) and waits until the field
 * shows it. A second call replaces the text.
 */
export async function typeSearch(log, text) {
  await watchEchoes(log);
  await log.click('#search');
  // Select the old text through the DOM: on macOS a synthetic Cmd+A does not select all.
  await log.run((doc) => doc.getElementById('search').select());
  if (text === '') await log.app.press('Backspace');
  else await log.app.type(text);
  await until(
    `the search field to show "${text}"`,
    async () => (await filterBarState(log)).search === text,
  );
  // The view sends the search 250 ms after the last key.
  await new Promise((done) => setTimeout(done, 300));
  await settled(log);
}

/** Switches "Regex" or "Match case" and waits until the button shows the state. */
export async function setToggle(log, id, on) {
  const pressed = () =>
    log.run((doc, name) => doc.getElementById(name).getAttribute('aria-pressed') === 'true', id);
  await watchEchoes(log);
  if ((await pressed()) !== on) await log.click(`#${id}`);
  await until(`${id} to be ${on}`, async () => (await pressed()) === on);
  await settled(log);
}

/**
 * Types a day (`YYYY-MM-DD`) into a date field. The order of the parts follows the locale of the
 * window, so the order is read from the page; the field is clicked at its left edge, which
 * focuses the first part.
 */
export async function typeDay(log, id, day) {
  await watchEchoes(log);
  const [year, month, dayOfMonth] = day.split('-');
  const order = await log.run(() =>
    new Intl.DateTimeFormat(undefined)
      .formatToParts(new Date(2001, 10, 22))
      .filter((part) => ['year', 'month', 'day'].includes(part.type))
      .map((part) => part.type),
  );
  const digits = { year, month, day: dayOfMonth };
  const box = await log.run((doc, name) => {
    const { left, top, height } = doc.getElementById(name).getBoundingClientRect();
    return { x: left + 6, y: top + height / 2 };
  }, id);
  const origin = await log.origin();
  await log.app.mouse({ x: origin.x + box.x, y: origin.y + box.y });
  for (const digit of order.map((part) => digits[part]).join('')) await log.app.press(digit);
  await until(
    `the field ${id} to show ${day}`,
    async () => (await filterBarState(log))[id] === day,
  );
  await settled(log);
}

/** Clears a date field: the field is focused and every part is deleted. */
export async function clearDay(log, id) {
  await watchEchoes(log);
  await log.run((doc, name) => doc.getElementById(name).focus(), id);
  for (let part = 0; part < 3; part++) {
    await log.app.press('Backspace');
    await log.app.press('Tab');
  }
  await log.run((doc, name) => doc.getElementById(name).focus(), id);
  await until(`the field ${id} to be empty`, async () => (await filterBarState(log))[id] === '');
  await settled(log);
}

/**
 * Reads the whole list: scrolls to the end until nothing more is loaded, then collects the rows
 * position by position (the list holds only the rows in view). `working` is true if the first
 * row is "Working tree changes". Returns `{ hashes, subjects, graph, badges, working }`; hashes
 * and subjects are in the order shown.
 */
export async function readList(log) {
  await until('the whole list', async () => {
    const status = await log.run((doc) => {
      const list = doc.getElementById('list');
      list.scrollTop = list.scrollHeight;
      return doc.getElementById('status').textContent;
    });
    return /^(\d+ commits?|No commits)$/.test(status);
  });
  const read = await log.run(async (doc) => {
    const list = doc.getElementById('list');
    const frame = () => new Promise((done) => doc.defaultView.requestAnimationFrame(() => done()));
    const rows = new Map();
    const step = Math.max(24, list.clientHeight - 48);
    for (let top = 0; ; top += step) {
      list.scrollTop = top;
      await frame();
      await frame();
      for (const row of doc.querySelectorAll('.commit-row')) {
        const message = row.querySelector('.cell-message');
        rows.set(Number(row.dataset.index), {
          hash: row.dataset.hash ?? '',
          subject: message.lastChild?.textContent ?? '',
          working: row.classList.contains('working-row'),
          graph: row.querySelector('.cell-graph svg') !== null,
          badges: [...row.querySelectorAll('.ref')].map((badge) => badge.textContent),
        });
      }
      if (top + list.clientHeight >= list.scrollHeight) break;
    }
    list.scrollTop = 0;
    await frame();
    return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
  });
  return {
    hashes: read.filter((row) => !row.working).map((row) => row.hash),
    subjects: read.filter((row) => !row.working).map((row) => row.subject),
    graph: read.some((row) => row.graph),
    /** The texts of the badges of each commit, by hash (commits without a badge are left out). */
    badges: Object.fromEntries(
      read.filter((row) => row.badges.length > 0).map((row) => [row.hash, row.badges]),
    ),
    working: read[0]?.working === true,
  };
}

/** The hashes Git prints for `git log` with these arguments, newest first as Git orders them. */
export function gitHashes(repo, ...args) {
  return git(repo, 'log', '--format=%H', ...args)
    .split('\n')
    .filter(Boolean);
}

/**
 * Waits until the list shows exactly these commits in this order, and fails with both lists if it
 * never does. The list is read again and again: the old list may still be there when the filter
 * was just changed.
 */
export async function listIs(log, expected, what) {
  let last;
  try {
    await until(`the list of ${what}`, async () => {
      last = await readList(log);
      return JSON.stringify(last.hashes) === JSON.stringify(expected);
    });
  } catch {
    assert.deepEqual(last?.hashes, expected, `the list of ${what}`);
    throw new Error(`The list of ${what} did not settle`);
  }
  return last;
}

/** Scrolls the commit list until the row of this commit is in the page (the list is virtual). */
export async function showRow(log, hash) {
  await until(`the row of ${hash.slice(0, 7)}`, () =>
    log.run(async (doc, wanted) => {
      const list = doc.getElementById('list');
      const frame = () =>
        new Promise((done) => doc.defaultView.requestAnimationFrame(() => done()));
      const step = Math.max(24, list.clientHeight - 48);
      for (let top = 0; ; top += step) {
        list.scrollTop = top;
        await frame();
        await frame();
        if (doc.querySelector(`.commit-row[data-hash="${wanted}"]`) !== null) return true;
        if (top + list.clientHeight >= list.scrollHeight) return false;
      }
    }, hash),
  );
}

/** The environment of the Git calls of the tests, as `git()` of the driver has it. */
function cleanEnv() {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[key];
  return env;
}

/** The output of a Git command exactly as printed (`git()` of the driver trims it). */
export function gitRaw(repo, ...args) {
  return execFileSync('git', args, { cwd: repo, env: cleanEnv(), encoding: 'utf8' });
}

/** The bytes of a file in a commit (`git cat-file blob <hash>:<path>`). */
export function gitBlob(repo, hash, path) {
  return execFileSync('git', ['cat-file', 'blob', `${hash}:${path}`], {
    cwd: repo,
    env: cleanEnv(),
    maxBuffer: 1 << 26,
  });
}

/**
 * Commits a new file on the checked out branch with this author and committer date (local time,
 * `YYYY-MM-DDTHH:MM:SS`), so that tests can place commits on chosen days. Returns the hash.
 */
export function commitDated(repo, subject, date) {
  const env = cleanEnv();
  env.GIT_AUTHOR_DATE = date;
  env.GIT_COMMITTER_DATE = date;
  const file = `${subject.replace(/\W+/g, '-')}.txt`;
  writeFileSync(join(repo, file), `${subject}\n`);
  for (const args of [
    ['add', '--', file],
    ['commit', '-q', '-m', subject],
  ]) {
    execFileSync('git', args, { cwd: repo, env });
  }
  return git(repo, 'rev-parse', 'HEAD');
}

/** The entries of the "View" menu, opened by a click on the button: `{ label, checked, disabled }`. */
export async function openViewMenu(log) {
  await log.click('#view-menu');
  return until('the View menu', async () => {
    const entries = await log.run((doc) =>
      [...doc.querySelectorAll('.context-menu button')].map((button) => ({
        label: button.textContent,
        checked: button.getAttribute('aria-checked') === 'true',
        disabled: button.disabled,
      })),
    );
    return entries.length > 0 && entries;
  });
}

/** Chooses an entry of the "View" menu and waits for the menu to close. */
export async function chooseView(log, label) {
  await watchEchoes(log);
  const entry = (await openViewMenu(log)).find((item) => item.label === label);
  assert.ok(entry && !entry.disabled, `the View menu offers "${label}"`);
  await log.click('.context-menu button', label);
  await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
  await settled(log);
}

/** `{ label: checked }` of the View menu, which is closed again. */
export async function viewState(log) {
  const entries = await openViewMenu(log);
  await log.app.press('Escape');
  await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
  return Object.fromEntries(entries.map((entry) => [entry.label, entry.checked]));
}

/** The rows of the file list: `{ status, path }`, `path` as the row shows it (`old → new`). */
export function fileRows(log) {
  return log.run((doc) =>
    [...doc.querySelectorAll('.file-row')].map((row) => ({
      status: row.querySelector('.file-status')?.textContent ?? '',
      path: row.querySelector('.file-path')?.textContent ?? '',
    })),
  );
}

/** Waits until the file list has these rows (sorted by path, as Git lists them). */
export async function fileRowsAre(log, expected, what) {
  let last;
  try {
    await until(`the file list of ${what}`, async () => {
      last = await fileRows(log);
      return JSON.stringify(last) === JSON.stringify(expected);
    });
  } catch {
    assert.deepEqual(last, expected, `the file list of ${what}`);
    throw new Error(`The file list of ${what} did not settle`);
  }
}

/**
 * The diff editor that is open: the title of its tab and the lines of both sides (the lines that
 * are rendered, which is all of a short file). The settings `diffEditor.renderSideBySide`,
 * `diffEditor.useInlineViewWhenSpaceIsLimited` = false and `editor.wordWrap` = off keep the
 * two sides apart and the lines whole in a narrow window.
 */
export function diffEditor(app) {
  return app.workbench.run((doc) => {
    const lines = (side) =>
      [...doc.querySelectorAll(`.monaco-diff-editor .editor.${side} .view-line`)]
        .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
        .map((line) => line.textContent.replace(/\u00a0/g, ' '));
    const group = doc.querySelector('.monaco-diff-editor')?.closest('.editor-group-container');
    return {
      title: group?.querySelector('.tab.active')?.textContent ?? '',
      original: lines('original'),
      modified: lines('modified'),
    };
  });
}

/** Checks that `probe()` stays falsy for `ms` (a wait for something that must not happen). */
export async function staysFalse(what, probe, ms = 2_500) {
  const end = Date.now() + ms;
  do {
    assert.ok(!(await probe()), `${what} appeared`);
    await new Promise((done) => setTimeout(done, 100));
  } while (Date.now() < end);
}

/**
 * The system clipboard, read and written with the tool of the platform (the pasted text of the
 * command palette cannot hold line breaks). Throws on a Linux without xclip, xsel or wl-clipboard,
 * which the tests report as a skipped test.
 */
function clipboardTool(direction) {
  if (process.platform === 'win32') {
    const script =
      direction === 'read'
        ? '[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Out.Write((Get-Clipboard -Raw))'
        : 'Set-Clipboard -Value $env:HISTORIAN_CLIPBOARD';
    return { command: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', script] };
  }
  if (process.platform === 'darwin') {
    return { command: direction === 'read' ? 'pbpaste' : 'pbcopy', args: [] };
  }
  for (const [command, read, write] of [
    ['xclip', ['-selection', 'clipboard', '-o'], ['-selection', 'clipboard', '-i']],
    ['xsel', ['--clipboard', '--output'], ['--clipboard', '--input']],
    ['wl-paste', ['--no-newline'], undefined],
  ]) {
    const found = spawnSync(command, ['--version'], { stdio: 'ignore' });
    if (found.error === undefined) return { command, args: direction === 'read' ? read : write };
  }
  throw new Error('NO_CLIPBOARD_TOOL');
}

/** Whether the test can read and write the system clipboard here. */
export function hasClipboardTool() {
  try {
    clipboardTool('read');
    clipboardTool('write');
    return true;
  } catch {
    return false;
  }
}

/** The text on the system clipboard, with `\n` for line breaks (Windows stores `\r\n`). */
export function readClipboard() {
  const { command, args } = clipboardTool('read');
  return execFileSync(command, args, { encoding: 'utf8' }).replace(/\r\n/g, '\n');
}

/** Puts a text on the system clipboard, e.g. a marker that a later copy has to replace. */
export function writeClipboard(text) {
  const { command, args } = clipboardTool('write');
  execFileSync(command, args, {
    input: text,
    env: { ...process.env, HISTORIAN_CLIPBOARD: text },
    stdio: ['pipe', 'ignore', 'inherit'],
  });
}
