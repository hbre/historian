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

/**
 * The visible mark of each state that a high contrast theme must show without a background color:
 * an outline or a border of a style, a width and a color that stand out from what is behind it.
 */
const marks = () =>
  log.run((doc) => {
    const view = doc.defaultView;
    const clear = (color) => color === 'rgba(0, 0, 0, 0)' || color === 'transparent';
    const behind = (element) => {
      for (let node = element; node !== null; node = node.parentElement) {
        const color = view.getComputedStyle(node).backgroundColor;
        if (!clear(color)) return color;
      }
      return view.getComputedStyle(doc.documentElement).backgroundColor;
    };
    const result = {};
    for (const [part, selector] of [
      ['commit row', '.commit-row.selected'],
      ['file row', '.file-row.selected'],
      ['menu entry', '.context-menu button:focus'],
      ['branch badge', '.ref-branch'],
      ['remote badge', '.ref-remote'],
    ]) {
      const element = doc.querySelector(selector);
      if (element === null) throw new Error(`No ${selector}`);
      const style = view.getComputedStyle(element);
      const around = [behind(element.parentElement)];
      const found = [];
      for (const [kind, line, width, color] of [
        ['outline', 'outline-style', 'outline-width', 'outline-color'],
        ['border', 'border-top-style', 'border-top-width', 'border-top-color'],
      ]) {
        const value = {
          style: style.getPropertyValue(line),
          width: parseFloat(style.getPropertyValue(width)),
          color: style.getPropertyValue(color),
        };
        const shows =
          value.style !== 'none' &&
          value.width > 0 &&
          !clear(value.color) &&
          !around.includes(value.color);
        found.push(`${kind} ${value.style} ${value.width}px ${value.color}: ${shows}`);
        if (shows) result[part] = true;
      }
      if (result[part] !== true) result[part] = `${found.join('; ')}; behind ${around.join(', ')}`;
    }
    return result;
  });

/** The toolbar buttons in the colors of the buttons of the theme, as computed. */
const buttons = () =>
  log.run((doc) => {
    const result = {};
    for (const id of ['refresh', 'go-to', 'nav-back', 'nav-forward']) {
      const element = doc.getElementById(id);
      if (element === null) throw new Error(`No #${id}`);
      const style = doc.defaultView.getComputedStyle(element);
      result[id] = { color: style.color, background: style.backgroundColor };
    }
    return result;
  });

/** What a button shows of itself, as computed: outline, border, shadow and background. */
const look = (selector) =>
  log.run((doc, selector) => {
    const style = doc.defaultView.getComputedStyle(doc.querySelector(selector));
    return JSON.stringify(
      [
        'outline-style',
        'outline-width',
        'outline-color',
        'outline-offset',
        'border-top-style',
        'border-top-width',
        'border-top-color',
        'box-shadow',
        'background-color',
      ].map((name) => style.getPropertyValue(name)),
    );
  }, selector);

const activeId = () => log.run((doc) => doc.activeElement?.id ?? '');

/** Moves the focus with the real Tab key, from the search field, to the button. */
async function tabTo(id) {
  await log.click('#search');
  for (let step = 0; step < 20 && (await activeId()) !== id; step++) {
    const before = await activeId();
    await app.press('Tab');
    await until('the focus to move', async () => (await activeId()) !== before);
  }
  assert.equal(await activeId(), id);
}

const pointer = (to) =>
  app.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y });

/**
 * The marks of a toolbar button for focus and hover, and those of a toggle for pressing, each
 * against the same element without it. Leaves the toggle off and nothing focused.
 */
async function buttonStates(file) {
  const away = await log.point('#title');
  await pointer(away);
  const plain = await look('#refresh');
  await pointer(await log.point('#refresh'));
  const hovered = await look('#refresh');
  await pointer(away);
  await tabTo('refresh');
  const focused = await look('#refresh');
  await app.screenshot(`${file}-focus.png`);
  await log.run((doc) => doc.activeElement.blur());
  const off = await look('#regex');
  await pointer(await log.point('#regex'));
  const offHovered = await look('#regex');
  await log.click('#regex');
  await until('the toggle to be pressed', () =>
    log.run((doc) => doc.getElementById('regex').getAttribute('aria-pressed') === 'true'),
  );
  const onHovered = await look('#regex');
  await pointer(away);
  await log.run((doc) => doc.activeElement.blur());
  const on = await look('#regex');
  await app.screenshot(`${file}-pressed.png`);
  await tabTo('regex');
  const onFocused = await look('#regex');
  await log.run((doc) => doc.activeElement.blur());
  await log.click('#regex');
  await until('the toggle to be off', () =>
    log.run((doc) => doc.getElementById('regex').getAttribute('aria-pressed') === 'false'),
  );
  await log.run((doc) => doc.activeElement.blur());
  return { plain, hovered, focused, off, offHovered, on, onHovered, onFocused };
}

/** Selects the first file of the commit, so that a selected file row can be looked at. */
async function selectFile() {
  await until('a selected file', async () => {
    if ((await log.texts('.file-row.selected')).length > 0) return true;
    if ((await log.texts('.file-row')).length > 0) await log.click('.file-row');
    return false;
  });
}

test(
  'text, badges, graph, selection and menus follow the theme without a reload',
  ui(async () => {
    const hash = commitOf(repo, 'Feature: extended');
    await selectCommit(log, hash);
    // Gone if the page were loaded again.
    await log.run((doc) => {
      doc.defaultView.testMarker = 'same page';
    });

    await selectFile();
    const seen = {};
    const marked = {};
    const toolbar = {};
    const states = {};
    for (const [label, bodyClass] of THEMES) {
      await chooseTheme(label);
      await until(`the theme ${label} in the view`, () =>
        log.run((doc, wanted) => doc.body.classList.contains(wanted), bodyClass),
      );
      assert.equal(await log.run((doc) => doc.defaultView.testMarker), 'same page', label);
      assert.deepEqual(await log.selected(), [hash]);

      // Switching the toggle loads the list again, which drops the selected file.
      await selectFile();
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
      marked[label] = await marks();
      toolbar[label] = await buttons();
      await app.press('Escape');
      await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
      if (bodyClass.startsWith('vscode-high-contrast')) {
        states[label] = await buttonStates(file);
      }
    }

    // Focus, hover and pressed must look different from each other and from the plain button.
    const unclear = [];
    for (const [label, got] of Object.entries(states)) {
      const differs = (what, a, b) => {
        if (got[a] === got[b]) unclear.push(`${label}: ${what} looks like ${b}: ${got[a]}`);
      };
      differs('a focused button', 'focused', 'plain');
      differs('a focused button', 'focused', 'hovered');
      differs('a hovered button', 'hovered', 'plain');
      differs('a pressed toggle', 'on', 'off');
      differs('a pressed toggle with the pointer on it', 'onHovered', 'offHovered');
      differs('a pressed toggle', 'on', 'onFocused');
      differs('a pressed toggle with the pointer on it', 'onHovered', 'onFocused');
      differs('a focused toggle', 'onFocused', 'off');
    }
    assert.deepEqual(unclear, []);

    const unmarked = [];
    for (const label of ['Light High Contrast', 'Dark High Contrast']) {
      for (const [part, mark] of Object.entries(marked[label])) {
        if (mark !== true) unmarked.push(`${label}: the ${part} has no visible mark: ${mark}`);
      }
    }
    // The buttons of the toolbar all look like the ones that have a rule of their own.
    const unlike = [];
    for (const label of THEMES.map(([name]) => name)) {
      for (const id of ['go-to', 'nav-back', 'nav-forward']) {
        const [mine, refresh] = [toolbar[label][id], toolbar[label].refresh];
        if (JSON.stringify(mine) !== JSON.stringify(refresh)) {
          unlike.push(
            `${label}: #${id} ${JSON.stringify(mine)} but #refresh ${JSON.stringify(refresh)}`,
          );
        }
      }
    }
    assert.deepEqual({ unmarked, unlike }, { unmarked: [], unlike: [] });
    assert.notEqual(toolbar['Light Modern']['go-to'].color, toolbar['Dark Modern']['go-to'].color);
    assert.notEqual(
      toolbar['Light Modern']['go-to'].background,
      toolbar['Dark Modern']['go-to'].background,
    );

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
