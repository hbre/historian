// Switching the color theme with the log open (ACCEPTANCE iteration 1, section 4, "Theme"). The
// test proves that the colors follow without a reload. Whether everything is readable is for a
// person to judge, on the screenshots out/ui/theme-*.png that it writes.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSandbox, launch, until, withScreenshot } from './driver.mjs';
import { commitOf, selectCommit } from './helpers.mjs';

const THEMES = [
  ['Light Modern', 'vscode-light'],
  ['Dark Modern', 'vscode-dark'],
  ['Light High Contrast', 'vscode-high-contrast-light'],
  ['Dark High Contrast', 'vscode-high-contrast'],
];
const folder = fileURLToPath(new URL('../../out/ui', import.meta.url));

const sandbox = createSandbox();
let app;
let log;
let repo;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  mkdirSync(folder, { recursive: true });
  repo = sandbox.repo();
  app = await launch(sandbox, repo);
  log = await app.openLog();
  await app.clearNotifications();
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** Chooses a theme with `Cmd/Ctrl+K Cmd/Ctrl+T`. */
async function chooseTheme(label) {
  const input = '.quick-input-widget .quick-input-box input';
  await app.press('Mod+K');
  await app.press('Mod+T');
  await until('the themes', async () => (await app.workbench.texts(input)).length > 0);
  await app.type(label);
  await app.workbench.click('.quick-input-list .monaco-list-row .label-name', label);
  await until('the pick to close', async () => (await app.workbench.texts(input)).length === 0);
}

/** Colors as the page computes them, by the part of the view that shows them. */
const colors = () =>
  log.run((doc) => {
    const view = doc.defaultView;
    const result = {};
    // One entry per color: a fixed one must not hide behind another that changes.
    for (const [part, selector, names] of [
      ['text', 'body', ['color', 'background-color']],
      ['date', '.commit-row:not(.selected) .cell-date', ['color']],
      ['branch badge', '.ref-branch', ['color', 'background-color']],
      ['remote badge', '.ref-remote', ['color', 'border-top-color']],
      ['tag badge', '.ref-tag', ['color', 'border-top-color']],
      // The list uses the first four colors of the graph and more.
      ...[0, 1, 2, 3].map((n) => [`graph ${n}`, `.graph-line.graph-c${n}`, ['stroke']]),
      ['HEAD ring', '.graph-head-ring', ['fill', 'stroke']],
      ['selection', '.commit-row.selected', ['color', 'background-color']],
      ['menu', '.context-menu', ['color', 'background-color']],
      ['menu entry', '.context-menu button:focus', ['color', 'background-color']],
    ]) {
      const element = doc.querySelector(selector);
      if (element === null) throw new Error(`No ${selector}`);
      const style = view.getComputedStyle(element);
      for (const name of names) result[`${part} ${name}`] = style.getPropertyValue(name);
    }
    return result;
  });

test(
  'text, badges, graph, selection and menus follow the theme without a reload',
  ui(async () => {
    const hash = commitOf(repo, 'Feature: extended');
    await selectCommit(log, hash);
    // Gone if the page were loaded again.
    await log.run((doc) => {
      doc.defaultView.testMarker = 'same page';
    });

    const seen = {};
    for (const [label, bodyClass] of THEMES) {
      await chooseTheme(label);
      await until(`the theme ${label} in the view`, () =>
        log.run((doc, wanted) => doc.body.classList.contains(wanted), bodyClass),
      );
      assert.equal(await log.run((doc) => doc.defaultView.testMarker), 'same page', label);
      assert.deepEqual(await log.selected(), [hash]);

      const file = join(folder, `theme-${label.toLowerCase().replace(/ /g, '-')}`);
      // Away from the rows, so that none shows the color of the pointer.
      await app.mouse(await log.point('#title'));
      await app.screenshot(`${file}.png`);
      await log.click('#view-menu');
      await log.menu();
      await app.screenshot(`${file}-view-menu.png`);
      await app.press('Escape');
      await log.openCommitMenu(hash);
      await app.screenshot(`${file}-commit-menu.png`);
      seen[label] = await colors();
      await app.press('Escape');
      await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
    }

    // Every color changes between light and dark, in the normal and in the high contrast themes,
    // except for white text that both themes put on a colored background.
    const parts = Object.keys(seen['Light Modern']);
    const same = (a, b) => parts.filter((part) => seen[a][part] === seen[b][part]);
    const without = (list, part) => list.filter((name) => name !== part);
    assert.deepEqual(without(same('Light Modern', 'Dark Modern'), 'menu entry color'), []);
    assert.deepEqual(same('Dark Modern', 'Light High Contrast'), []);
    assert.deepEqual(
      without(same('Light High Contrast', 'Dark High Contrast'), 'branch badge color'),
      [],
    );
    // High contrast is more than light or dark: these colors are its own.
    for (const kind of ['Light', 'Dark']) {
      const kept = same(`${kind} Modern`, `${kind} High Contrast`);
      for (const part of [
        'text color',
        'branch badge background-color',
        'tag badge border-top-color',
        'selection background-color',
        'menu color',
      ]) {
        assert.ok(!kept.includes(part), `${kind}: ${part} ${seen[`${kind} Modern`][part]}`);
      }
    }
  }),
);
