// Shared by the UI tests of package 1: keyboard, splitter, search, themes, entry points and the
// own window (not a test file itself).
import assert from 'node:assert/strict';
import { git, until } from './driver.mjs';

/** Hashes as Git lists them, in the order of the log view; `args` limit the list. */
export function gitLog(repo, ...args) {
  return git(repo, 'log', '--topo-order', '--format=%H', ...args)
    .split('\n')
    .filter(Boolean);
}

/** Hashes of the rows of the commit list (those in the DOM: the visible ones and some more). */
export function shownCommits(log) {
  return log.run((doc) => [...doc.querySelectorAll('.commit-row')].map((row) => row.dataset.hash));
}

/** Waits until the list shows exactly these commits. */
export async function waitForCommits(log, what, expected) {
  let shown;
  try {
    await until(what, async () => {
      shown = await shownCommits(log);
      return shown.join() === expected.join();
    });
  } catch {
    // Says which commits are wrong, not only that the time is up.
    assert.deepEqual(shown, expected, what);
  }
  await log.loaded();
}

/** The hash in the detail area, or `undefined` while it shows no single commit. */
export function detailHash(log) {
  return log.run((doc) => {
    const field = [...doc.querySelectorAll('#commit-info .detail-field')].find(
      (row) => row.querySelector('.detail-label')?.textContent === 'Commit',
    );
    return field?.lastElementChild.textContent;
  });
}

/** Texts of the editor tabs of a window. */
export function tabs(app) {
  return app.workbench.texts('.tab');
}

/** Text of the two sides of the diff editor that is shown (lines without white space around). */
export function diffText(app) {
  return app.workbench.run((doc) => {
    const side = (name) =>
      [...doc.querySelectorAll(`.monaco-diff-editor .editor.${name} .view-line`)]
        .map((line) => line.textContent.replace(/\u00a0/g, ' ').trim())
        .filter(Boolean);
    return { left: side('original'), right: side('modified') };
  });
}

/** Closes the tab with the button it shows while the pointer is over it. */
export async function closeTab(app, title) {
  await app.mouse(await app.workbench.point('.tab', title));
  await app.workbench.run((doc, source) => {
    for (const tab of doc.querySelectorAll('.tab')) {
      tab.toggleAttribute('data-test-tab', new RegExp(source).test(tab.textContent.trim()));
    }
  }, title.source);
  await app.workbench.click('.tab[data-test-tab] .tab-actions .action-label');
  await until('the tab to close', async () => !(await tabs(app)).some((text) => title.test(text)));
}

/**
 * Puts the focus into the Explorer. When a webview with the focus is closed, the focus is nowhere
 * for a moment, and a key pressed then is lost. A moment after the last tab has closed, VS Code
 * also moves the focus to the empty editor area, which closes a menu that is open by then; so the
 * focus has to stay in the Explorer, else the click is redone.
 */
export async function focusExplorer(app) {
  const row = '.explorer-folders-view .monaco-list-row .label-name';
  const focused = () =>
    app.workbench.run(
      (doc) => doc.hasFocus() && doc.activeElement?.closest('.explorer-folders-view') !== null,
    );
  await until('the focus to stay in the Explorer', async () => {
    await app.workbench.click(row, 'src');
    const end = Date.now() + 500;
    let stayed = await focused();
    while (stayed && Date.now() < end) stayed = await focused();
    return stayed;
  });
}
