// The splitter between commit list and detail area (ACCEPTANCE iteration 1, section 4,
// "Splitter").
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import { selectCommit, showLogTab } from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
let head;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  const repo = sandbox.repo();
  head = git(repo, 'rev-parse', 'HEAD');
  app = await launch(sandbox, repo);
  log = await app.openLog();
});

beforeEach(async () => {
  await app.dismiss(log);
  await selectCommit(log, head);
  // Every test starts in the middle, with room in both directions.
  const { list, detail } = await areas();
  await drag(Math.round((detail - list) / 2));
  await until('the splitter in the middle, with the details of the commit', async () => {
    const now = await areas();
    return Math.abs(now.list - now.detail) <= 2 && now.commitVisible && now.detailVisible;
  });
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** Heights of the two areas, and whether a commit and the details can be seen in them. */
function areas() {
  return log.run((doc) => {
    const box = (id) => doc.getElementById(id).getBoundingClientRect();
    const list = box('list');
    const detail = box('detail');
    const sees = (selector, area) =>
      [...doc.querySelectorAll(selector)].some((element) => {
        const { top, bottom, height } = element.getBoundingClientRect();
        return height > 0 && top >= area.top - 1 && bottom <= area.bottom + 1;
      });
    return {
      list: Math.round(list.height),
      detail: Math.round(detail.height),
      inWindow: list.top >= 0 && detail.bottom <= doc.defaultView.innerHeight + 1,
      commitVisible: sees('.commit-row', list),
      detailVisible: sees('.detail-field', detail) && sees('.file-row', detail),
    };
  });
}

/** Whether VS Code shows the view; that of a hidden tab stays in the page. */
const logShown = () =>
  app.workbench.run((doc, id) => {
    const frame = [...doc.querySelectorAll('iframe.webview')].find((f) => f.src.includes(id));
    return frame.checkVisibility({ visibilityProperty: true });
  }, log.id);

function assertBothVisible(now) {
  assert.ok(
    now.inWindow && now.commitVisible && now.detailVisible && now.list >= 72 && now.detail >= 80,
    JSON.stringify(now),
  );
}

/**
 * Drags the splitter by `dy` pixels (negative = up) with the mouse, in several moves, at most to
 * the edge of the view: DevTools sends an event to what is under the pointer, so the view would
 * not see a move or a release outside of it.
 */
async function drag(dy) {
  const { x, y } = await log.point('#splitter');
  const top = (await log.origin()).y;
  const height = await log.run((doc) => doc.defaultView.innerHeight);
  const end = Math.max(top + 2, Math.min(y + dy, top + height - 2));
  const send = (type, at, button, buttons) =>
    app.session.send('Input.dispatchMouseEvent', { type, x, y: at, button, buttons });
  await send('mouseMoved', y, 'none', 0);
  await send('mousePressed', y, 'left', 1);
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await send('mouseMoved', y + (end - y) * part, 'left', 1);
  }
  await send('mouseReleased', end, 'left', 0);
}

/** Waits until the detail area has this height and both areas show their content. */
async function waitForDetail(detail, total) {
  let now;
  try {
    await until(`a detail area of ${detail} px`, async () => {
      now = await areas();
      return Math.abs(now.detail - detail) <= 1 && now.commitVisible && now.detailVisible;
    });
  } catch (cause) {
    throw new Error(`Not a detail area of ${detail} px: ${JSON.stringify(now)}`, { cause });
  }
  assert.ok(Math.abs(now.list + now.detail - total) <= 1, JSON.stringify(now));
  assertBothVisible(now);
}

test(
  'dragging moves the border up and down, and both areas stay visible at the ends',
  ui(async () => {
    const start = await areas();
    const total = start.list + start.detail;
    assertBothVisible(start);
    await drag(-100);
    await waitForDetail(start.detail + 100, total);
    await drag(160);
    await waitForDetail(start.detail - 60, total);

    // Far beyond both ends of the areas.
    await drag(-total);
    await waitForDetail(total - 72, total);
    await drag(total);
    await waitForDetail(80, total);
    // The button is released: moving the pointer does nothing.
    const { x, y } = await log.point('#splitter');
    for (const at of [y - 100, y - 200]) {
      const move = { type: 'mouseMoved', x, y: at, button: 'none', buttons: 0 };
      await app.session.send('Input.dispatchMouseEvent', move);
    }
    await drag(-50);
    await waitForDetail(130, total);
  }),
);

test(
  'the arrow keys move the border while it has the focus, and both areas stay visible',
  ui(async () => {
    const start = await areas();
    const total = start.list + start.detail;
    // The splitter follows the commit list in the order of the Tab key.
    await log.clickCommit(head);
    await app.press('Tab');
    await until('the focus on the splitter', () =>
      log.run((doc) => doc.activeElement?.id === 'splitter'),
    );
    await app.press('ArrowUp');
    await waitForDetail(start.detail + 24, total);
    await app.press('ArrowUp');
    await waitForDetail(start.detail + 48, total);
    await app.press('ArrowDown');
    await waitForDetail(start.detail + 24, total);

    const steps = Math.ceil(total / 24);
    for (let i = 0; i < steps; i++) await app.press('ArrowUp');
    await waitForDetail(total - 72, total);
    for (let i = 0; i < steps; i++) await app.press('ArrowDown');
    await waitForDetail(80, total);
    assert.deepEqual(await log.selected(), [head]);
  }),
);

test(
  'the height is kept while the tab is hidden',
  ui(async () => {
    const start = await areas();
    const total = start.list + start.detail;
    await drag(-70);
    await waitForDetail(start.detail + 70, total);

    await app.workbench.click('.explorer-folders-view .monaco-list-row .label-name', 'README.md');
    await until('the file in front of the log', async () => {
      const [active] = await app.workbench.texts('.tab.active');
      return active === 'README.md' && !(await logShown());
    });
    await showLogTab(app);
    await until('the log in front', async () => {
      const [active] = await app.workbench.texts('.tab.active');
      return active === 'Log: repo' && (await logShown());
    });
    await waitForDetail(start.detail + 70, total);
  }),
);
