// Header, columns, relative dates and Gravatar images of the commit list (ACCEPTANCE iteration 5,
// SPEC F19 and F20).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { chooseView, staysFalse, typeSearch, viewState } from './controls.mjs';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import { openLogOfFile, showLogTab } from './helpers.mjs';
import { closeTab, detailHash } from './viewHelpers.mjs';

const TITLES = ['Graph', 'Message', 'Author', 'Date', 'Hash'];
const RESIZABLE = ['graph', 'author', 'date', 'hash'];

const sandbox = createSandbox();
let app;
let log;
let repo;
let other;
let head;
/** The log of the other repository, open behind the first one: it is told of every change. */
let observer;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = sandbox.repo();
  other = sandbox.repo('other');
  // More rows than fit, so that the list has a scroll bar.
  for (let i = 0; i < 60; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `Empty ${i}`);
  head = git(repo, 'rev-parse', 'HEAD');
  // For the row "Working tree changes".
  writeFileSync(join(repo, 'new file.txt'), 'new\n');
  app = await launch(sandbox, repo);
  log = await app.openLog(/^repo$/);
  observer = await openLogOfFile(app, join(other, 'README.md'), /^other$/);
  await observer.run((doc) => {
    const view = doc.defaultView;
    view.testDisplays = [];
    view.addEventListener('message', ({ data }) => {
      if (data?.type === 'display') view.testDisplays.push(data.display);
    });
  });
  await classicScrollBars();
  await app.clearNotifications();
});

beforeEach(async () => {
  await app.dismiss(log);
  // The other log can still come to the front a moment after it was opened.
  const inFront = async () => (await app.workbench.texts('.tab.active'))[0] === 'Log: repo';
  await until('the log to stay in front', async () => {
    if (!(await inFront())) await showLogTab(app, /^Log: repo$/);
    const end = Date.now() + 300;
    let stayed = true;
    while (stayed && Date.now() < end) stayed = await inFront();
    return stayed && (await geometry());
  });
  await size();
  const state = await viewState(log);
  if (state['Relative dates']) await chooseView(log, 'Relative dates');
  if (state['Gravatar images']) await chooseView(log, 'Gravatar images');
  await chooseView(log, 'Reset columns');
  await log.run((doc) => {
    doc.getElementById('list').scrollTo(0, 0);
  });
  await stored();
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

let narrowed = false;
/** Makes the window this wide; without a width as wide as it really is. */
async function size(width) {
  if (width === undefined && !narrowed) return;
  narrowed = width !== undefined;
  if (width === undefined) {
    await app.session.send('Emulation.clearDeviceMetricsOverride');
  } else {
    await app.session.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 700,
      deviceScaleFactor: 0,
      mobile: false,
    });
  }
  await until('the size of the window to settle', async () => {
    const before = await log.origin();
    await geometry();
    const now = await log.origin();
    return before.x === now.x && before.y === now.y;
  });
}

/**
 * Scroll bars that take room, as on Windows and Linux; those of macOS may lie over the content,
 * depending on a setting of the system.
 */
async function classicScrollBars() {
  await log.run((doc) => {
    const sheet = new doc.defaultView.CSSStyleSheet();
    sheet.replaceSync(
      'html { scrollbar-color: auto !important; } ::-webkit-scrollbar { width: 14px; height: 14px; }',
    );
    doc.adoptedStyleSheets = [sheet];
  });
}

/**
 * The display options that the host stored since the last call: it sends each change to the other
 * open logs. Waits a moment, so that a message too many is seen as well.
 */
async function stored() {
  await new Promise((done) => setTimeout(done, 250));
  return observer.run((doc) => doc.defaultView.testDisplays.splice(0));
}

/** Left and right edge of each column: in the header and in every row; plus the borders. */
const geometry = () =>
  log.run(async (doc) => {
    // A view that is hidden by mistake has no frames: a failure is better than waiting for ever.
    const frame = () =>
      new Promise((done, fail) => {
        doc.defaultView.requestAnimationFrame(() => done());
        setTimeout(() => fail(new Error('The log is not shown')), 3_000);
      });
    // Changes of the size reach the view in the frame after the one that rendered the rows.
    await frame();
    await frame();
    const list = doc.getElementById('list');
    const cells = (parent) =>
      Object.fromEntries(
        [...parent.querySelectorAll('.cell')]
          .filter((cell) => cell.checkVisibility())
          .map((cell) => {
            const { left, right } = cell.getBoundingClientRect();
            return [/cell-(\w+)/.exec(cell.className)[1], { left, right, width: right - left }];
          }),
      );
    return {
      header: cells(doc.getElementById('list-header')),
      rows: [...doc.querySelectorAll('.commit-row')].map(cells),
      working: doc.querySelector('.working-row') !== null,
      scrollBar: list.offsetWidth - list.clientWidth,
      viewWidth: list.getBoundingClientRect().width,
      scrollLeft: list.scrollLeft,
      maxScrollLeft: list.scrollWidth - list.clientWidth,
    };
  });

/** What is wrong between header and rows: other columns, or edges that are not in line. */
function misaligned({ header, rows }) {
  const wrong = [];
  for (const [index, row] of rows.entries()) {
    if (Object.keys(row).join() !== Object.keys(header).join()) {
      wrong.push(`row ${index} has ${Object.keys(row)}, the header ${Object.keys(header)}`);
      continue;
    }
    for (const [column, { left, right }] of Object.entries(row)) {
      const title = header[column];
      if (Math.abs(left - title.left) > 0.5 || Math.abs(right - title.right) > 0.5) {
        wrong.push(`row ${index}, ${column}: ${left}-${right}, title ${title.left}-${title.right}`);
      }
    }
  }
  return wrong;
}

/** Fails unless header and rows line up; returns the geometry. */
async function aligned(what) {
  const now = await geometry();
  assert.ok(now.rows.length > 0, `${what}: no rows`);
  assert.deepEqual(misaligned(now), [], what);
  return now;
}

const borderPoint = (column) => log.point(`.column-border[data-column="${column}"]`);

const mouse = (type, { x, y }, buttons, more = {}) =>
  app.session.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: type === 'mouseMoved' && buttons === 0 ? 'none' : 'left',
    buttons,
    ...more,
  });

/**
 * Drags a border by `distance` pixels in several moves, at most to the edge of the view (events outside of
 * it go to other parts of VS Code); `during` runs before the button is released.
 */
async function drag(column, distance, during = async () => {}) {
  const { x, y } = await borderPoint(column);
  const left = (await log.origin()).x;
  const width = await log.run((doc) => doc.defaultView.innerWidth);
  const dx = Math.max(left + 2, Math.min(x + distance, left + width - 2)) - x;
  await mouse('mouseMoved', { x, y }, 0);
  await mouse('mousePressed', { x, y }, 1, { clickCount: 1 });
  for (const part of [0.25, 0.5, 0.75, 1]) await mouse('mouseMoved', { x: x + dx * part, y }, 1);
  await during();
  await mouse('mouseReleased', { x: x + dx, y }, 0, { clickCount: 1 });
}

const near = (actual, expected, what, by = 1) =>
  assert.ok(Math.abs(actual - expected) <= by, `${what}: ${actual} instead of ${expected}`);

/** Chooses an entry of the menu that a right click on a title opens. */
async function chooseInHeader(label) {
  await log.click('#list-header .cell-message .column-label', undefined, { button: 'right' });
  await log.chooseMenu(label);
  await until('the menu to close', async () => (await log.texts('.context-menu')).length === 0);
}

/** Selects the newest commit (which changes no files) and waits for its details. */
async function showDetails() {
  await log.clickCommit(head);
  await until('the details', async () => (await detailHash(log)) === head);
}

const titles = () => log.texts('#list-header .column-label');

describe('header and rows', () => {
  test(
    'the header names the columns and stays in line with the rows, with a scroll bar and the working tree row',
    ui(async () => {
      assert.deepEqual(await titles(), TITLES);
      const top = await aligned('at the top');
      assert.ok(top.working, 'the working tree row is there');
      assert.ok(top.scrollBar > 0, 'the scroll bar takes room');
      assert.deepEqual(
        Object.keys(top.header),
        TITLES.map((t) => t.toLowerCase()),
      );
      const place = () =>
        log.run((doc) => doc.getElementById('list-header').getBoundingClientRect().top);
      const before = await place();
      await log.run((doc) => {
        doc.getElementById('list').scrollTop = 500;
      });
      await aligned('scrolled down');
      assert.equal(await place(), before);
      // Seven characters fit into the default width of the hash.
      assert.deepEqual(
        await log.run((doc) => {
          const cells = [...doc.querySelectorAll('.commit-row .cell-hash')];
          return cells.filter((cell) => cell.scrollWidth > cell.clientWidth).length;
        }),
        0,
      );
    }),
  );

  test(
    'they stay in line at every width of the view; the author gives way first, then date and hash',
    ui(async () => {
      const seen = [];
      const squeezed = new Set();
      let sideways = 0;
      for (const width of [1400, 1200, 1100, 1050, 1000, 975, 950, 900, 800, 500]) {
        await size(width);
        await until(`a window of ${width} px`, () =>
          app.workbench.run((doc, w) => doc.defaultView.innerWidth === w, width),
        );
        await until(`the columns in line at ${width} px`, async () => {
          const now = await geometry();
          return now.rows.length > 0 && misaligned(now).length === 0;
        });
        const now = await aligned(`at ${width} px`);
        assert.ok(now.header.message.width >= 14 * 13 - 1, `message ${now.header.message.width}`);
        seen.push(now);
        const full = seen[0].header;
        for (const [column, before] of [
          ['author', undefined],
          ['date', 'author'],
          ['hash', 'date'],
          ['graph', 'hash'],
        ]) {
          if (now.header[column].width >= full[column].width - 1) continue;
          squeezed.add(column);
          if (before !== undefined) near(now.header[before].width, 0, `${before} at ${width} px`);
        }
        if (now.maxScrollLeft > 0) {
          sideways++;
          await log.run((doc) => {
            doc.getElementById('list').scrollLeft = 10_000;
          });
          const end = await aligned(`scrolled to the right at ${width} px`);
          near(end.scrollLeft, end.maxScrollLeft, 'the right end');
          await log.run((doc) => {
            doc.getElementById('list').scrollLeft = 0;
          });
        }
      }
      // The widths of the loop reach every case.
      assert.deepEqual([...squeezed], ['author', 'date', 'hash', 'graph']);
      assert.ok(sideways > 0, 'one view is too narrow even for the message');
      // The stored widths did not change.
      assert.deepEqual(await stored(), []);
      await size(1400);
      await until('the old widths', async () => {
        const { header } = await geometry();
        return Math.abs(header.author.width - seen[0].header.author.width) < 1;
      });
    }),
  );

  test(
    'a view narrower than the message scrolls sideways without jumping back, and to a border with the focus',
    ui(async () => {
      await size(500);
      const { maxScrollLeft } = await until('room to scroll', async () => {
        const now = await geometry();
        return now.maxScrollLeft >= 24 && now;
      });
      // One step per frame, as a wheel does. Some engines report the scroll position that the header
      // took over only a frame later, when the list has moved on; the additional event stands for that.
      const steps = 12;
      const step = Math.floor(maxScrollLeft / steps);
      const reached = await log.run(
        async (doc, count, by) => {
          const list = doc.getElementById('list');
          const header = doc.getElementById('list-header');
          const frame = () =>
            new Promise((done) => doc.defaultView.requestAnimationFrame(() => done()));
          for (let i = 0; i < count; i++) {
            await frame();
            list.scrollLeft += by;
            header.dispatchEvent(new Event('scroll'));
          }
          await frame();
          await frame();
          return list.scrollLeft;
        },
        steps,
        step,
      );
      near(reached, steps * step, 'the list');
      await aligned('after the steps');

      await log.run((doc) => {
        doc.getElementById('list').scrollLeft = 0;
      });
      await aligned('at the left end');
      await log.run((doc) => doc.querySelector('.column-border[data-column="hash"]').focus());
      await until('the list to follow the header', async () => (await geometry()).scrollLeft > 0);
      await aligned('with the focus on the last border');
    }),
  );

  test(
    'a search hides the graph in both; without a scroll bar they line up, and again when it comes back',
    ui(async () => {
      await typeSearch(log, 'Extend app.txt');
      await until('the short list', async () => (await geometry()).scrollBar === 0);
      const short = await aligned('the result of the search');
      assert.ok(!('graph' in short.header));
      assert.deepEqual(await titles(), TITLES.slice(1));
      await typeSearch(log, '');
      await until('the long list', async () => (await geometry()).scrollBar > 0);
      const long = await aligned('the whole list again');
      assert.ok('graph' in long.header);
    }),
  );
});

describe('widths', () => {
  test(
    'a border follows the pointer, the message gives the room, and one drag sends one message',
    ui(async () => {
      for (const [column, dx] of [
        ['graph', 60],
        ['graph', -30],
        ['author', -40],
        ['date', 50],
        ['hash', -35],
      ]) {
        const start = await geometry();
        const at = await borderPoint(column);
        await drag(column, dx, async () => {
          near((await borderPoint(column)).x, at.x + dx, `the border of ${column} in the drag`);
          assert.deepEqual(await stored(), [], 'nothing is stored during a drag');
        });
        const end = await aligned(`${column} after ${dx} px`);
        const change = column === 'graph' ? dx : -dx;
        near(end.header[column].width, start.header[column].width + change, column);
        near(end.header.message.width, start.header.message.width - change, 'the message');
        near((await borderPoint(column)).x, at.x + dx, `the border of ${column}`);
        const sent = await stored();
        assert.equal(sent.length, 1);
        near(sent[0].widths[column], end.header[column].width, 'the stored width', 0.5);
      }
      // The button is released: moving the pointer does nothing.
      const before = (await geometry()).header;
      const { x, y } = await borderPoint('author');
      await mouse('mouseMoved', { x: x - 80, y }, 0);
      assert.deepEqual((await geometry()).header, before);
    }),
  );

  test(
    'the message keeps its minimum and a column does not disappear',
    ui(async () => {
      await drag('author', -3000);
      const wide = await aligned('the author as wide as possible');
      const minimum = await log.run((doc) =>
        parseFloat(getComputedStyle(doc.querySelector('.commit-row .cell-message')).minWidth),
      );
      near(wide.header.message.width, minimum, 'the message');
      near(wide.maxScrollLeft, 0, 'nothing beyond the right edge');
      await drag('author', 3000);
      near((await aligned('the author as narrow as possible')).header.author.width, 24, 'author');
    }),
  );

  test(
    'a click on a border stores nothing, a double-click restores the default width',
    ui(async () => {
      const start = (await geometry()).header;
      await log.click('.column-border[data-column="author"]');
      await log.click('.column-border[data-column="date"]', undefined, { count: 2 });
      assert.deepEqual((await geometry()).header, start);
      assert.deepEqual(await stored(), []);

      for (const column of RESIZABLE) await drag(column, column === 'graph' ? 50 : -30);
      assert.equal((await stored()).length, 4);
      for (const column of RESIZABLE) {
        const before = (await geometry()).header;
        await log.click(`.column-border[data-column="${column}"]`, undefined, { count: 2 });
        const now = (await aligned(`${column} reset`)).header;
        near(now[column].width, start[column].width, column, 0.1);
        for (const same of RESIZABLE.filter((name) => name !== column)) {
          near(now[same].width, before[same].width, same, 0.1);
        }
        const sent = await stored();
        assert.equal(sent.length, 1);
        assert.ok(!(column in sent[0].widths));
      }
    }),
  );

  test(
    'the arrow keys move the border that has the focus; a key that is held down is stored once',
    ui(async () => {
      await log.run((doc) => doc.getElementById('fetch').focus());
      const focused = () => log.run((doc) => doc.activeElement?.dataset.column ?? '');
      for (const column of RESIZABLE) {
        await app.press('Tab');
        await until(`the focus on ${column}`, async () => (await focused()) === column);
        const start = await geometry();
        await app.press('ArrowRight');
        await app.press('ArrowRight');
        await app.press('ArrowLeft');
        await app.press('ArrowRight');
        const end = await aligned(`${column} with the keys`);
        const change = column === 'graph' ? 20 : -20;
        near(end.header[column].width, start.header[column].width + change, column, 1.5);
        assert.equal((await stored()).length, 4);
      }
      const key = { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 };
      const start = await geometry();
      for (let i = 0; i < 10; i++) {
        await app.session.send('Input.dispatchKeyEvent', {
          type: 'rawKeyDown',
          autoRepeat: i > 0,
          ...key,
        });
      }
      const held = await aligned('while the key is held');
      near(held.header.hash.width, start.header.hash.width + 100, 'the hash', 1.5);
      assert.deepEqual(await stored(), []);
      await app.session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      const sent = await stored();
      assert.equal(sent.length, 1);
      near(sent[0].widths.hash, held.header.hash.width, 'the stored width', 0.5);
      // The list follows the last border in the order of the Tab key.
      await app.press('Tab');
      await until('the focus on the list', () =>
        log.run((doc) => doc.activeElement?.id === 'list'),
      );
    }),
  );
});

test(
  'every border has the width of its column for screen readers, whatever changed it',
  ui(async () => {
    const announced = async (what) => {
      const { header } = await geometry();
      const values = await log.run((doc) =>
        Object.fromEntries(
          [...doc.querySelectorAll('.column-border')]
            .filter((border) => border.checkVisibility())
            .map((border) => [border.dataset.column, border.getAttribute('aria-valuenow')]),
        ),
      );
      assert.deepEqual(Object.keys(values), RESIZABLE, what);
      for (const [column, value] of Object.entries(values)) {
        assert.ok(value !== null, `${what}: ${column} has no value`);
        near(Number(value), header[column].width, `${what}: ${column}`, 0.6);
      }
      return header;
    };
    const start = await announced('before a border had the focus');
    await log.run((doc) => doc.querySelector('.column-border[data-column="author"]').focus());
    for (let i = 0; i < 3; i++) await app.press('ArrowLeft');
    near((await announced('after the keys')).author.width, start.author.width + 30, 'author', 1.5);
    await chooseInHeader('Reset columns');
    near((await announced('after the reset')).author.width, start.author.width, 'author');
    await size(900);
    assert.ok((await announced('in a narrow view')).author.width < start.author.width - 1);
  }),
);

describe('the menus', () => {
  test(
    'columns are hidden and shown in the View menu and in the menu of the header, and reset',
    ui(async () => {
      const commits = await log.run((doc) => doc.getElementById('status').textContent);
      const choices = [
        ['the View menu', (label) => chooseView(log, label)],
        ['the menu of the header', chooseInHeader],
      ];
      for (const [name, choose] of choices) {
        for (const title of TITLES.filter((t) => t !== 'Message')) {
          const label = `Show ${title.toLowerCase()}`;
          await choose(label);
          await aligned(`${title} hidden with ${name}`);
          assert.deepEqual(
            await titles(),
            TITLES.filter((t) => t !== title),
          );
          assert.equal((await viewState(log))[label], false);
          await choose(label);
          await aligned(`${title} shown with ${name}`);
          assert.deepEqual(await titles(), TITLES);
        }
        const start = (await geometry()).header;
        await drag('date', -40);
        await choose('Show author');
        await choose('Show hash');
        await aligned('two columns hidden');
        await choose('Reset columns');
        assert.deepEqual((await aligned(`reset with ${name}`)).header, start);
      }
      assert.equal(await log.run((doc) => doc.getElementById('status').textContent), commits);
    }),
  );

  test(
    'the menu of the header has the display entries only',
    ui(async () => {
      await log.click('#list-header .cell-message .column-label', undefined, { button: 'right' });
      assert.deepEqual(
        (await log.menu()).map((entry) => entry.label),
        [
          'Show graph',
          'Show author',
          'Show date',
          'Show hash',
          'Relative dates',
          'Gravatar images',
          'Reset columns',
        ],
      );
      await app.press('Escape');
    }),
  );
});

test(
  'relative dates have the full date as tooltip and are updated in place once per minute',
  ui(async () => {
    // Stands in for the timers of the page, so that the test need not wait for a minute.
    await log.run((doc) => {
      const view = doc.defaultView;
      view.testTimers = new Map();
      const real = view.clearInterval.bind(view);
      let id = 1_000_000;
      view.setInterval = (run, ms) => {
        view.testTimers.set(++id, { run, ms });
        return id;
      };
      view.clearInterval = (timer) => {
        if (!view.testTimers.delete(timer)) real(timer);
      };
    });
    const timers = () =>
      log.run((doc) => [...doc.defaultView.testTimers.values()].map(({ ms }) => ms));
    const dates = () =>
      log.run((doc, hash) => {
        const cells = [...doc.querySelectorAll('.commit-row')].map((row) =>
          row.querySelector('.cell-date'),
        );
        return {
          texts: cells.map((cell) => cell.textContent),
          titles: cells.map((cell) => cell.title),
          head: doc.querySelector(`.commit-row[data-hash="${hash}"] .cell-date`)?.textContent,
        };
      }, head);
    /** "3 hours ago" in the language of the page. */
    const words = (count, unit) =>
      log.run(
        (doc, n, u) => new Intl.RelativeTimeFormat(undefined, { numeric: 'always' }).format(n, u),
        count,
        unit,
      );

    const absolute = await dates();
    await chooseView(log, 'Relative dates');
    assert.deepEqual(await timers(), [60_000]);
    const relative = await dates();
    assert.deepEqual(relative.titles, absolute.texts, 'the tooltip is the date and time');
    assert.equal(relative.texts[0], '', 'the working tree row has no date');
    assert.ok(relative.texts.slice(1).every((text, i) => text !== absolute.texts[i + 1]));
    await aligned('with relative dates');

    // Three hours later, the timer runs: the texts change, the rows stay.
    const made = Number(git(repo, 'log', '-1', '--format=%at', head)) * 1000;
    const kept = await log.run(
      (doc, now) => {
        const view = doc.defaultView;
        const before = [...doc.querySelectorAll('.commit-row')];
        const real = view.Date.now;
        view.Date.now = () => now;
        for (const { run } of view.testTimers.values()) run();
        view.Date.now = real;
        const after = [...doc.querySelectorAll('.commit-row')];
        return before.length === after.length && before.every((row, i) => row === after[i]);
      },
      made + 3.5 * 3600_000,
    );
    assert.ok(kept, 'the rows are the same elements');
    assert.equal((await dates()).head, await words(-3, 'hour'));

    // The detail area always shows date and time.
    await showDetails();
    const detailDate = await log.run(
      (doc) =>
        [...doc.querySelectorAll('.detail-field')].find(
          (field) => field.querySelector('.detail-label').textContent === 'Date',
        ).lastElementChild.textContent,
    );
    assert.equal(detailDate, absolute.texts[1]);

    await chooseView(log, 'Show date');
    assert.deepEqual(await timers(), [], 'no timer without the column');
    await chooseView(log, 'Show date');
    assert.deepEqual(await timers(), [60_000]);
    await chooseView(log, 'Relative dates');
    assert.deepEqual(await timers(), [], 'no timer without the option');
    assert.deepEqual((await dates()).texts, absolute.texts);
  }),
);

describe('Gravatar images', () => {
  /** A picture of one pixel. */
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const requests = [];
  let answer = 'image';

  before(async () => {
    // Every request to Gravatar is answered here; nothing reaches the network.
    log.session.on('Fetch.requestPaused', ({ requestId, request }) => {
      requests.push(request);
      const reply =
        answer === 'image'
          ? ['Fetch.fulfillRequest', { requestId, responseCode: 200, body: PNG }]
          : ['Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }];
      if (reply[1].body !== undefined) {
        reply[1].responseHeaders = [{ name: 'Content-Type', value: 'image/png' }];
      }
      log.session.send(...reply).catch(() => undefined);
    });
    await log.session.send('Fetch.enable', { patterns: [{ urlPattern: '*gravatar.com*' }] });
  });

  beforeEach(() => {
    requests.length = 0;
    answer = 'image';
  });

  const urlOf = (email) =>
    `https://www.gravatar.com/avatar/${createHash('sha256').update(email).digest('hex')}?s=32&d=identicon`;
  const images = () =>
    log.run((doc) => ({
      all: [...doc.querySelectorAll('img')].length,
      list: [...doc.querySelectorAll('.commit-row .cell-author img')].map((img) => img.src),
      detail: [...doc.querySelectorAll('#commit-info img')].map((img) => img.src),
      slots: doc.querySelectorAll('.commit-row .avatar').length,
      rows: doc.querySelectorAll('.commit-row:not(.working-row)').length,
    }));
  const emails = () =>
    new Set(
      git(repo, 'log', '--all', '--format=%ae')
        .split('\n')
        .map((email) => email.trim().toLowerCase()),
    );

  test(
    'nothing is there and nothing is requested while they are off',
    ui(async () => {
      await showDetails();
      await log.click('#refresh');
      await log.loaded();
      await staysFalse('an image', async () => (await images()).all > 0, 1_000);
      assert.equal((await images()).slots, 0);
      assert.deepEqual(requests, []);
    }),
  );

  test(
    'the image of the author is in the list and in the detail area, requested once by its hash',
    ui(async () => {
      await showDetails();
      const start = await geometry();
      await chooseView(log, 'Gravatar images');
      const own = urlOf('test@example.com');
      await until('the images', async () => {
        const now = await images();
        return now.list.length === now.rows && now.detail.length === 1;
      });
      const shown = await images();
      assert.equal(shown.slots, shown.rows, 'none in the working tree row');
      assert.deepEqual(shown.detail, [own]);
      assert.equal(shown.list[0], own);
      assert.deepEqual((await aligned('with images')).header, start.header);
      assert.deepEqual(
        await log.run((doc) => {
          const img = doc.querySelector('.commit-row img');
          const { width, height } = img.getBoundingClientRect();
          return [img.alt, img.referrerPolicy, width, height, img.naturalWidth];
        }),
        ['', 'no-referrer', 16, 16, 1],
      );

      // Through the whole list: a row has its image at once, or waits for an address that is new.
      const missing = await log.run(async (doc) => {
        const list = doc.getElementById('list');
        const frame = () =>
          new Promise((done) => doc.defaultView.requestAnimationFrame(() => done()));
        const known = doc.querySelector('.commit-row .avatar').dataset.avatar;
        let count = 0;
        for (const top of [240, 480, 720, 100_000, 0]) {
          list.scrollTop = top;
          await frame();
          await frame();
          for (const slot of doc.querySelectorAll(`.commit-row .avatar[data-avatar="${known}"]`)) {
            const img = slot.querySelector('img');
            if (img === null || !img.complete || img.naturalWidth === 0) count++;
          }
        }
        return count;
      });
      assert.equal(missing, 0, 'rows without the image that was loaded before');
      const urls = requests.map((request) => request.url);
      assert.equal(new Set(urls).size, urls.length, `requested twice: ${urls}`);
      const allowed = [...emails()].map(urlOf);
      for (const request of requests) {
        assert.ok(allowed.includes(request.url), request.url);
        assert.ok(!/@|%40|example/.test(request.url));
        const names = Object.keys(request.headers).map((name) => name.toLowerCase());
        assert.ok(!names.includes('referer'), JSON.stringify(request.headers));
      }

      await chooseView(log, 'Show author');
      let now = await images();
      assert.deepEqual([now.list, now.slots], [[], 0], 'none in the list without the column');
      assert.deepEqual(now.detail, [own]);
      await chooseView(log, 'Show author');
      assert.equal((await images()).list.length, shown.rows);

      await chooseView(log, 'Gravatar images');
      now = await images();
      assert.deepEqual([now.all, now.slots], [0, 0]);
    }),
  );

  test(
    'without a connection the names stay; a failed address is requested again after "Refresh"',
    ui(async () => {
      answer = 'failure';
      // The images of the test before must not come from the memory of the page.
      await log.session.send('Network.enable');
      await log.session.send('Network.setCacheDisabled', { cacheDisabled: true });
      await chooseView(log, 'Gravatar images');
      await until('a request', () => requests.length > 0);
      // Renders the rows again and again.
      for (const top of [48, 24, 0]) {
        await log.run((doc, y) => {
          doc.getElementById('list').scrollTop = y;
        }, top);
        await geometry();
      }
      await staysFalse('an image or a repeated request', async () => {
        const urls = requests.map((request) => request.url);
        return (await images()).all > 0 || new Set(urls).size < urls.length;
      });
      assert.ok((await log.texts('.commit-row:not(.working-row) .cell-author')).every(Boolean));
      assert.deepEqual(await log.texts('#error'), []);
      assert.deepEqual(await app.notifications(), []);

      answer = 'image';
      await log.session.send('Network.setCacheDisabled', { cacheDisabled: false });
      await log.click('#refresh');
      await until('the images after the refresh', async () => {
        const now = await images();
        return now.list.length === now.rows;
      });
    }),
  );
});

test(
  'a new log looks the same, also of another repository; another open log follows',
  ui(async () => {
    await drag('date', -45);
    await drag('graph', 40);
    await chooseView(log, 'Show hash');
    await chooseView(log, 'Relative dates');
    const wanted = await geometry();
    const widths = ({ header }) =>
      Object.fromEntries(['graph', 'date'].map((name) => [name, header[name].width]));

    await closeTab(app, /^Log: repo$/);
    await closeTab(app, /^Log: other$/);
    // The shortcut opens the log of the file that is active, which is one of the other repository.
    await closeTab(app, /^README\.md/);
    await until('the views to be gone', async () => (await app.findLog()) === undefined);
    log = await app.openLog(/^repo$/);
    await classicScrollBars();
    const reopened = await aligned('the log opened again');
    assert.deepEqual(widths(reopened), widths(wanted));
    assert.deepEqual(await titles(), ['Graph', 'Message', 'Author', 'Date']);
    const state = await viewState(log);
    assert.deepEqual([state['Show hash'], state['Relative dates']], [false, true]);

    const first = log;
    log = await openLogOfFile(app, join(other, 'README.md'), /^other$/);
    try {
      assert.deepEqual(widths(await aligned('the other repository')).date, widths(wanted).date);
      assert.deepEqual(await titles(), ['Graph', 'Message', 'Author', 'Date']);
      // The first log is open behind this one.
      await chooseView(log, 'Show author');
      await until('the first log to follow', () =>
        first.run((doc) => doc.querySelector('.commit-row .cell-author') === null),
      );
    } finally {
      log = first;
    }
  }),
);
