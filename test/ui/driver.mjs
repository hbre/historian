// Drives a real VS Code with this extension for the UI tests: real mouse and keyboard events over
// the Chrome DevTools Protocol, so the menus, pickers, dialogs and notifications are the ones the
// user sees (the integration tests answer them with `TestApi.dialogs` instead). No dependency.
//
// VS Code starts with a fresh profile in a temporary directory; nothing of the user's profile,
// Git configuration or running windows is touched. VSCODE_PATH = executable of an installed
// VS Code; without it the stable version in .vscode-test/ is used (downloaded if missing).
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SH } from '../unit/sh.ts';

const project = fileURLToPath(new URL('../..', import.meta.url));
const MAC = process.platform === 'darwin';
const WINDOWS = process.platform === 'win32';
/** Modifier bits of the DevTools Protocol. */
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8, Mod: MAC ? 4 : 2 };
/** Key name: [code, virtual key code, text]. */
const KEYS = {
  Enter: ['Enter', 13, '\r'],
  Escape: ['Escape', 27],
  Tab: ['Tab', 9],
  Space: ['Space', 32, ' '],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  Home: ['Home', 36],
  End: ['End', 35],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowUp: ['ArrowUp', 38],
  ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40],
};

/**
 * The buttons of a dialog in the order the extension names them, "Cancel" last, as Windows shows
 * them. On macOS and Linux VS Code puts "Cancel" second and then reverses the row.
 */
function buttonsAsNamed(shown) {
  if (WINDOWS || shown.length < 2) return shown;
  const [primary, cancel, ...others] = [...shown].reverse();
  return [primary, ...others, cancel];
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Waits for a truthy result; an error of the probe counts as "not yet" and is reported. */
export async function until(what, probe, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      const result = await probe();
      if (result) return result;
      last = undefined;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) {
      throw new Error(`Timed out waiting for ${what}`, { cause: last });
    }
    await sleep(50);
  }
}

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete gitEnv[key];

export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();
}

/** Runs a Git command that has to fail (a conflict) and returns what it printed. */
export function gitFails(cwd, ...args) {
  const run = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
  if (run.status === 0) throw new Error(`git ${args.join(' ')} did not fail`);
  return `${run.stdout}${run.stderr}`;
}

/** A temporary directory with fixture repositories; `dispose` removes it. */
export function createSandbox() {
  // /tmp: VS Code puts a socket into the user data dir, and macOS limits its path.
  const root = realpathSync.native(mkdtempSync(join(WINDOWS ? tmpdir() : '/tmp', 'hui-')));
  return {
    root,
    /** The repository of test/fixtures/make-repo.sh, with an identity for new commits. */
    repo(name = 'repo') {
      const path = join(root, name);
      execFileSync(SH, [join(project, 'test/fixtures/make-repo.sh'), path]);
      git(path, 'config', 'user.name', 'Test');
      git(path, 'config', 'user.email', 'test@example.com');
      return path;
    },
    dispose() {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    },
  };
}

async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

const ANSWER_TIMEOUT_MS = 60_000;

/** A DevTools session with one target (the workbench window or a webview). */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error(`Cannot connect to ${url}`));
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const settle = typeof message.id === 'number' ? pending.get(message.id) : undefined;
    if (typeof settle === 'function') {
      pending.delete(message.id);
      settle(message);
    }
    const listener = typeof message.method === 'string' ? listeners.get(message.method) : undefined;
    if (typeof listener === 'function') listener(message.params);
  };
  socket.onclose = () => {
    for (const settle of pending.values()) settle({ error: { message: 'target closed' } });
    pending.clear();
  };
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      if (socket.readyState !== WebSocket.OPEN) {
        fail(new Error(`${method}: target closed`));
        return;
      }
      const own = ++id;
      // Without a limit a lost answer would stop the whole run.
      const timer = setTimeout(() => {
        pending.delete(own);
        fail(new Error(`${method}: no answer`));
      }, ANSWER_TIMEOUT_MS);
      pending.set(own, (m) => {
        clearTimeout(timer);
        if (m.error) fail(new Error(`${method}: ${m.error.message}`));
        else done(m.result);
      });
      socket.send(JSON.stringify({ id: own, method, params }));
    });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? 'evaluation failed');
    }
    return result.value;
  };
  /** Calls `listener` for each event of this name, e.g. `Fetch.requestPaused`. */
  const on = (method, listener) => listeners.set(method, listener);
  return { send, evaluate, on, close: () => socket.close() };
}

/**
 * Runs in the page. Centre of the only visible element that matches; with `text`, its trimmed
 * text must be equal (string) or match (regular expression source). Throws if there is none,
 * several, or if another element covers it, so a click never goes to something else.
 */
function locate(doc, selector, text, pattern) {
  const found = [...doc.querySelectorAll(selector)].filter((element) => {
    const { width, height } = element.getBoundingClientRect();
    if (width === 0 || height === 0) return false;
    const own = element.textContent.trim();
    return pattern ? new RegExp(text).test(own) : text === undefined || own === text;
  });
  const name = text === undefined ? selector : `${selector} "${text}"`;
  if (found.length !== 1) throw new Error(`${found.length} visible elements for ${name}`);
  const [element] = found;
  element.scrollIntoView({ block: 'nearest' });
  const { left, top, width, height } = element.getBoundingClientRect();
  const point = { x: left + width / 2, y: top + height / 2 };
  const hit = doc.elementFromPoint(point.x, point.y);
  if (hit === null || !(element.contains(hit) || hit.contains(element))) {
    throw new Error(`${name} is covered by <${hit?.tagName} class="${hit?.className}">`);
  }
  return point;
}

/** Queries of a document: the workbench (`doc` = `document`) or the content of a webview. */
class Surface {
  constructor(app, session, doc) {
    this.app = app;
    this.session = session;
    this.doc = doc;
  }

  /** Runs `fn(document, ...args)` in the page; arguments and result must be JSON. */
  run(fn, ...args) {
    const list = [this.doc, ...args.map((arg) => JSON.stringify(arg) ?? 'undefined')].join(', ');
    return this.session.evaluate(`(${String(fn)})(${list})`);
  }

  /** Trimmed texts of the visible elements. */
  texts(selector) {
    return this.run(
      (doc, query) =>
        [...doc.querySelectorAll(query)]
          .filter((element) => element.getBoundingClientRect().height > 0)
          .map((element) => element.textContent.trim()),
      selector,
    );
  }

  /** Offset of the document in the window. */
  async origin() {
    return { x: 0, y: 0 };
  }

  /** Waits for the element and returns its centre in window coordinates. */
  async point(selector, text) {
    const pattern = text instanceof RegExp;
    const inner = await until(`${selector} ${String(text ?? '')}`, () =>
      this.run(locate, selector, pattern ? text.source : text, pattern),
    );
    const origin = await this.origin();
    return { x: origin.x + inner.x, y: origin.y + inner.y };
  }

  /** `options`: `button` ('left' | 'right'), `count` (2 = double-click), `modifiers` (names). */
  async click(selector, text, options) {
    await this.app.mouse(await this.point(selector, text), options);
  }
}

/** The log view. */
class LogView extends Surface {
  constructor(app, session, id) {
    super(app, session, `document.getElementById('active-frame').contentDocument`);
    this.id = id;
  }

  origin() {
    return this.app.workbench.run((doc, id) => {
      const frame = [...doc.querySelectorAll('iframe.webview')].find((f) => f.src.includes(id));
      const { x, y } = frame.getBoundingClientRect();
      return { x, y };
    }, this.id);
  }

  /** The list is complete and nothing is loading. */
  async loaded() {
    await until('the commit list', () =>
      this.run((doc) => {
        const status = doc.getElementById('status').textContent;
        // In every language of the interface (test/ui/language.test.mjs).
        return (
          /^\d+ commits?$/i.test(status) || / \((more on|mehr beim) scroll(en)?\)$/i.test(status)
        );
      }),
    );
  }

  /** Text of the badges of a commit. */
  badges(hash) {
    return this.texts(`.commit-row[data-hash="${hash}"] .ref`);
  }

  selected() {
    return this.run((doc) =>
      [...doc.querySelectorAll('.commit-row.selected')].map((row) => row.dataset.hash),
    );
  }

  clickCommit(hash, options) {
    return this.click(`.commit-row[data-hash="${hash}"] .cell-message`, undefined, options);
  }

  /** Entries of the open context menu: `{ label, disabled }`. */
  menu() {
    return until('the context menu', async () => {
      const items = await this.run((doc) =>
        [...doc.querySelectorAll('.context-menu button')].map((button) => ({
          label: button.textContent,
          disabled: button.disabled,
        })),
      );
      return items.length > 0 && items;
    });
  }

  async openCommitMenu(hash) {
    await this.clickCommit(hash, { button: 'right' });
    return this.menu();
  }

  async chooseMenu(label) {
    const entry = (await this.menu()).find((item) => item.label === label);
    if (entry === undefined) {
      throw new Error(`The menu has no entry "${label}" in ${JSON.stringify(await this.menu())}`);
    }
    if (entry.disabled) throw new Error(`The menu entry "${label}" is disabled`);
    await this.click('.context-menu button', label);
  }
}

class App {
  constructor(code, port, settingsFile) {
    this.code = code;
    this.port = port;
    this.settingsFile = settingsFile;
    this.exited = new Promise((done) => code.once('exit', done));
    this.recorders = 0;
  }

  async targets() {
    return (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
  }

  async start() {
    const page = await until(
      'the VS Code window',
      async () => {
        if (this.code.exitCode !== null) {
          throw new Error(`VS Code ended with exit code ${this.code.exitCode}`);
        }
        return (await this.targets()).find((t) => t.type === 'page' && t.url.includes('workbench'));
      },
      90_000,
    );
    this.session = await connect(page.webSocketDebuggerUrl);
    this.workbench = new Surface(this, this.session, 'document');
    // The tests do not depend on the window being in front.
    await this.session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await until(
      'the workbench',
      () => this.workbench.run((doc) => !!doc.querySelector('.monaco-workbench .statusbar')),
      60_000,
    );
  }

  async mouse({ x, y }, { button = 'left', count = 1, modifiers = [] } = {}) {
    const common = { x, y, modifiers: modifiers.reduce((sum, name) => sum | MODIFIERS[name], 0) };
    const send = (type, more) =>
      this.session.send('Input.dispatchMouseEvent', { type, ...common, ...more });
    await send('mouseMoved');
    const buttons = button === 'right' ? 2 : 1;
    for (let clickCount = 1; clickCount <= count; clickCount++) {
      await send('mousePressed', { button, buttons, clickCount });
      await send('mouseReleased', { button, clickCount });
    }
  }

  /** `press('Mod+Alt+L')`; `Mod` is Cmd on macOS, else Ctrl. */
  async press(chord) {
    const names = chord.split('+');
    const name = names.pop();
    const modifiers = names.reduce((sum, modifier) => sum | MODIFIERS[modifier], 0);
    const [code, windowsVirtualKeyCode, text] = KEYS[name] ?? [
      /\d/.test(name) ? `Digit${name}` : `Key${name.toUpperCase()}`,
      name.toUpperCase().charCodeAt(0),
      name.toLowerCase(),
    ];
    const key = {
      modifiers,
      code,
      windowsVirtualKeyCode,
      key: KEYS[name] === undefined ? name.toLowerCase() : name === 'Space' ? ' ' : name,
    };
    const typed = text !== undefined && (modifiers & ~MODIFIERS.Shift) === 0;
    await this.session.send('Input.dispatchKeyEvent', {
      type: typed ? 'keyDown' : 'rawKeyDown',
      ...key,
      ...(typed && { text }),
    });
    await this.session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }

  /**
   * Selects all text of the focused input of the workbench. A synthetic Cmd+A selects nothing on
   * macOS, so the selection is made through the DOM.
   */
  async selectAll() {
    await this.workbench.run((doc) => doc.activeElement?.select?.());
  }

  /** Types into the focused element. */
  type(text) {
    return this.session.send('Input.insertText', { text });
  }

  /**
   * Opens the log with the keybinding. The extension activates after the start, and until then
   * the key does nothing, so it is pressed again; a second press only focuses the view.
   */
  async openLog(title) {
    const view = await this.pressUntil('Mod+Alt+L', 'the log view', () => this.findLog(title));
    await view.loaded();
    return view;
  }

  /**
   * Presses the chord until the probe has a result; for keys that do nothing before the extension
   * has activated. A key that has an effect each time (a second message) is pressed once every
   * 5 s, so a slow probe may see two effects.
   */
  async pressUntil(chord, what, probe, timeout = 60_000) {
    let pressed = 0;
    return until(
      what,
      async () => {
        const result = await probe();
        if (!result && Date.now() - pressed > 5_000) {
          pressed = Date.now();
          await this.press(chord);
        }
        return result;
      },
      timeout,
    );
  }

  /** An open log view; with `title` (regular expression) the one whose title matches. */
  async findLog(title) {
    for (const target of await this.targets()) {
      if (target.type !== 'iframe' || !target.url.startsWith('vscode-webview:')) continue;
      const id = new URL(target.url).searchParams.get('id');
      const session = await connect(target.webSocketDebuggerUrl);
      const view = new LogView(this, session, id);
      const ready = await view
        .run((doc, source) => {
          const shown = doc.getElementById('title');
          return (
            !!doc.getElementById('toolbar') &&
            (source === undefined || new RegExp(source).test(shown?.textContent ?? ''))
          );
        }, title?.source)
        .catch(() => false);
      if (ready) return view;
      session.close();
    }
    return undefined;
  }

  /** Changes the user settings while VS Code runs; it notices the new file. */
  changeSettings(changes) {
    const settings = JSON.parse(readFileSync(this.settingsFile, 'utf8'));
    writeFileSync(this.settingsFile, JSON.stringify({ ...settings, ...changes }));
  }

  /** Runs a command of the command palette by its title. */
  async command(label) {
    await this.press('Mod+Shift+P');
    await until('the command palette', () =>
      this.workbench.run((doc) => {
        const input = doc.querySelector('.quick-input-widget .quick-input-box input');
        return input !== null && input.getBoundingClientRect().height > 0;
      }),
    );
    await this.type(label);
    await this.workbench.click('.quick-input-list .monaco-list-row .label-name', label);
    await until('the palette to close', async () => {
      return (
        (await this.workbench.texts('.quick-input-widget .quick-input-box input')).length === 0
      );
    });
  }

  /**
   * "Developer: Reload Window" and wait until the new window is up. The DevTools connection of
   * the window stays, but everything in the page, the webviews included, is new: a log view found
   * before is gone, and the extension activates again (`openLog` copes with that).
   */
  async reload() {
    const marker = '__historianBeforeReload';
    await this.workbench.run((doc, name) => {
      doc.defaultView[name] = true;
    }, marker);
    await this.command('Developer: Reload Window');
    await until(
      'the window to reload',
      () =>
        this.workbench.run(
          (doc, name) =>
            doc.defaultView[name] === undefined &&
            !!doc.querySelector('.monaco-workbench .statusbar'),
          marker,
        ),
      90_000,
    );
    await this.session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  }

  /** The window is in Restricted Mode (badge in the status bar). */
  async restricted() {
    return (await this.workbench.texts('.statusbar-item')).includes('Restricted Mode');
  }

  /**
   * Presses a button of the Workspace Trust editor ("Trust", "Don't Trust") and closes the
   * editor, so that the log tab is in front again.
   */
  async manageTrust(button) {
    await this.command('Workspaces: Manage Workspace Trust');
    await this.workbench.click('.workspace-trust-editor .monaco-button', button);
    await until(
      'the window to follow',
      async () => (await this.restricted()) === (button !== 'Trust'),
    );
    await this.press('Escape');
  }

  /**
   * Closes all notifications that are shown. VS Code drops a toast if more than three came within
   * 800 ms (its spam protection), so this waits until a second has passed since the last
   * notification that `notification()` returned; the next one then is shown for sure.
   */
  async clearNotifications() {
    await until('the spam protection of the toasts to pass', () => {
      return this.lastNotification === undefined || Date.now() - this.lastNotification > 1_000;
    });
    await until('the notifications to close', async () => {
      if ((await this.workbench.texts('.notification-toast')).length === 0) return true;
      await this.command('Notifications: Clear All Notifications');
      return (await this.workbench.texts('.notification-toast')).length === 0;
    });
  }

  /** Waits for a quick pick or input box whose title matches. */
  async quickInput(title) {
    return until(`the quick input ${String(title)}`, async () => {
      const [shown] = await this.workbench.texts('.quick-input-widget .quick-input-title');
      return shown !== undefined && title.test(shown) && shown;
    });
  }

  /** Labels of the open quick pick. */
  quickPickLabels() {
    return until('the choices', async () => {
      const labels = await this.workbench.texts(
        '.quick-input-list .monaco-list-row .quick-input-list-rows > .quick-input-list-row:first-child .label-name',
      );
      return labels.length > 0 && labels;
    });
  }

  async choose(title, label) {
    await this.quickInput(title);
    await this.workbench.click('.quick-input-list .monaco-list-row .label-name', label);
  }

  /** Answers an input box; an empty text accepts the proposed value. */
  async answerInput(title, text) {
    await this.quickInput(title);
    // The box may not have the focus yet when its title shows, and then "Enter" would be lost.
    await this.workbench.click('.quick-input-widget .quick-input-box input');
    if (text !== '') {
      await this.selectAll();
      await this.type(text);
    }
    await this.press('Enter');
  }

  /**
   * Rows of the open quick pick: label, description and, in a multi-select, whether the row is
   * checked.
   */
  pickRows() {
    return until('the choices', async () => {
      const rows = await this.workbench.run((doc) =>
        [...doc.querySelectorAll('.quick-input-list .monaco-list-row')]
          .filter((row) => row.getBoundingClientRect().height > 0)
          .map((row) => ({
            label: row.querySelector('.label-name')?.textContent.trim() ?? '',
            description: row.querySelector('.label-description')?.textContent.trim() ?? '',
            checked: row.getAttribute('aria-checked') === 'true',
          })),
      );
      return rows.length > 0 && rows;
    });
  }

  /** Toggles a row of a multi-select by a click on its label. */
  async toggleRow(label) {
    await this.workbench.click('.quick-input-list .monaco-list-row .label-name', label);
  }

  /** Presses "OK" of a multi-select. */
  async acceptPick() {
    await this.workbench.click('.quick-input-widget .quick-input-action .monaco-button', 'OK');
  }

  /** Text and the message below it (why it is not accepted) of the open input box. */
  async inputState() {
    return this.workbench.run((doc) => {
      const input = doc.querySelector('.quick-input-widget .quick-input-box input');
      const message = [...doc.querySelectorAll('.quick-input-widget .quick-input-message')]
        .filter((element) => element.getBoundingClientRect().height > 0)
        .map((element) => element.textContent.trim())
        // The hint that shows while nothing is wrong is not a message about the input.
        .filter((text) => !text.startsWith("Press 'Enter' to confirm"))
        .join('');
      return { value: input?.value, message };
    });
  }

  /**
   * Types into the open input box and waits until the box shows the text (the simple dialogs
   * and the validation fill in a moment after opening), then returns its state once the message
   * is the one `expectMessage` (a function of the message) accepts.
   */
  async typeInput(text, expectMessage = () => true) {
    await this.workbench.click('.quick-input-widget .quick-input-box input');
    await this.selectAll();
    await this.type(text);
    return until(`the input to show "${text}"`, async () => {
      const state = await this.inputState();
      return state.value === text && expectMessage(state.message) && state;
    });
  }

  /**
   * Collects the text of every notification that appears from now on, also those that are gone
   * before a poll would see them (a progress notification of a fast Git call).
   */
  async recordNotifications() {
    const name = `__seen${++this.recorders}`;
    await this.workbench.run((doc, key) => {
      const seen = new Set();
      globalThis[key] = seen;
      const collect = () => {
        for (const element of doc.querySelectorAll('.notification-list-item-message')) {
          seen.add(element.textContent.trim());
        }
      };
      collect();
      new MutationObserver(collect).observe(doc.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }, name);
    return {
      all: () => this.workbench.run((doc, key) => [...globalThis[key]], name),
      /** Waits for a text that matches. */
      async seen(pattern) {
        return until(`the notification ${String(pattern)} to have been shown`, async () =>
          (await this.all()).find((text) => pattern.test(text)),
        );
      },
    };
  }

  /** The text on the clipboard, read by pasting into the command palette (and closing it). */
  async clipboardText() {
    const input = '.quick-input-widget .quick-input-box input';
    // A paste that arrives before the input has the focus is lost: close the palette and redo.
    return until('the clipboard pasted into the command palette', async () => {
      await this.press('Mod+Shift+P');
      await until(
        'the command palette',
        async () => (await this.workbench.texts(input)).length > 0,
      );
      await this.press('Mod+V');
      let value;
      try {
        value = await until(
          'the pasted text',
          async () => {
            const shown = await this.workbench.run(
              (doc, query) => doc.querySelector(query)?.value,
              input,
            );
            return typeof shown === 'string' && shown.length > 1 && shown;
          },
          3_000,
        );
      } catch {
        value = undefined;
      }
      await this.press('Escape');
      await until(
        'the command palette to close',
        async () => (await this.workbench.texts(input)).length === 0,
      );
      return value === undefined ? false : value.slice(1);
    });
  }

  /** Workbench windows of this VS Code (the test instance), by title. */
  async windows() {
    return (await this.targets())
      .filter((target) => target.type === 'page' && target.url.includes('workbench'))
      .map((target) => target.title);
  }

  /**
   * Stages a file of the Source Control view with the "+" of its row, which shows while the
   * pointer is over the row. The view must be open.
   */
  async scmStage(name) {
    const row = `.scm-view .monaco-list-row[aria-label^="${name}"]`;
    await this.mouse(await this.workbench.point(row));
    await this.workbench.click(`${row} .action-label[aria-label="Stage Changes"]`);
  }

  /** Names of the files listed in the Source Control view, each with its group. */
  scmFiles() {
    return this.workbench.run((doc) => {
      let group = '';
      const files = [];
      for (const row of doc.querySelectorAll('.scm-view .monaco-list-row')) {
        const name = row.querySelector('.resource-group .name')?.textContent;
        if (name !== undefined) group = name;
        else if (row.querySelector('.resource') !== null) {
          files.push({ group, file: row.getAttribute('aria-label').split(',')[0] });
        }
      }
      return files;
    });
  }

  /**
   * The open modal dialog: message, detail, both as `text`, and buttons (the same order on every
   * platform, see `buttonsAsNamed`).
   */
  async dialog() {
    const dialog = await until('a modal dialog', () =>
      this.workbench.run((doc) => {
        const box = doc.querySelector('.monaco-dialog-box');
        // innerText keeps the line breaks of the message.
        const text = (selector) => box?.querySelector(selector)?.innerText.trim() ?? '';
        const message = text('.dialog-message-text');
        const detail = text('.dialog-message-detail');
        return (
          box && {
            message,
            detail,
            // A dialog without detail shows its message in the element of the detail.
            text: [message, detail].filter(Boolean).join('\n'),
            buttons: [...box.querySelectorAll('.dialog-buttons .monaco-button')].map((button) =>
              button.textContent.trim(),
            ),
          }
        );
      }),
    );
    return { ...dialog, buttons: buttonsAsNamed(dialog.buttons) };
  }

  async answerDialog(button) {
    await this.workbench.click('.monaco-dialog-box .dialog-buttons .monaco-button', button);
    await until('the dialog to close', () =>
      this.workbench.run((doc) => !doc.querySelector('.monaco-dialog-box')),
    );
  }

  /** Waits for a notification that matches and returns its text. */
  async notification(pattern) {
    const text = await until(`the notification ${String(pattern)}`, async () =>
      (await this.workbench.texts('.notification-toast .notification-list-item-message')).find(
        (shown) => pattern.test(shown),
      ),
    );
    this.lastNotification = Date.now();
    return text;
  }

  /** Texts of the notifications that are shown as toasts. */
  notifications() {
    return this.workbench.texts('.notification-toast .notification-list-item-message');
  }

  /**
   * Clicks a button of a toast, once the toast has stopped moving: it slides in, and it moves
   * again when another toast above it (a progress notification) closes. A toast closes when one
   * of its buttons takes the click; while it is still there, the click was lost and is redone.
   */
  async clickNotification(button) {
    const open = async () =>
      (await this.workbench.texts('.notification-toast .monaco-button')).includes(button);
    let clicked = false;
    await until('the notification to take the click', async () => {
      if (clicked && !(await open())) return true;
      let last;
      let since = Date.now();
      const point = await until('the notification button to rest', async () => {
        const now = await this.workbench.point('.notification-toast .monaco-button', button);
        if (last?.x !== now.x || last?.y !== now.y) since = Date.now();
        last = now;
        return Date.now() - since >= 300 && now;
      });
      // A tooltip of the toast's gear ("More Actions...") can cover the button when the mouse
      // rests on the gear from an earlier click; it then takes the click and stays open. Move the
      // mouse away until no hover is left.
      if ((await this.workbench.texts('.monaco-hover')).length > 0) {
        await this.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 300 });
        await until(
          'the tooltip to close',
          async () => (await this.workbench.texts('.monaco-hover')).length === 0,
          3_000,
        ).catch(() => undefined);
        return false;
      }
      await this.mouse(point);
      clicked = true;
      return until('the notification to close', async () => !(await open()), 2_000);
    });
  }

  /** Closes what a failed test may have left open, so that the next one starts clean. */
  async dismiss(log) {
    await until('menus and dialogs to close', async () => {
      const open =
        (await this.workbench.texts('.monaco-dialog-box, .quick-input-widget')).length > 0 ||
        (log !== undefined && (await log.texts('.context-menu')).length > 0);
      if (open) await this.press('Escape');
      return !open;
    });
  }

  async screenshot(file) {
    const { data } = await this.session.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(file, Buffer.from(data, 'base64'));
  }

  /** Ends this VS Code only: over its own DevTools port, else by its process ID. */
  async stop() {
    if (this.code.exitCode === null && this.code.signalCode === null) {
      try {
        const version = await (await fetch(`http://127.0.0.1:${this.port}/json/version`)).json();
        const browser = await connect(version.webSocketDebuggerUrl);
        await browser.send('Browser.close').catch(() => undefined);
      } catch {
        // Not reachable; ended below.
      }
      const ended = await Promise.race([this.exited.then(() => true), sleep(10_000)]);
      if (ended !== true) {
        if (WINDOWS) {
          execFileSync('taskkill', ['/pid', String(this.code.pid), '/T', '/F'], {
            stdio: 'ignore',
          });
        } else {
          this.code.kill('SIGKILL');
        }
        await this.exited;
      }
    }
  }
}

/**
 * Starts VS Code on `folder`. `settings` are added to the user settings; with `trusted: false`
 * the window is in Restricted Mode.
 */
export async function launch(
  sandbox,
  folder,
  { settings = {}, trusted = true, env = {}, args = [] } = {},
) {
  const executable = process.env.VSCODE_PATH || (await downloadAndUnzipVSCode('stable'));
  const profile = mkdtempSync(join(sandbox.root, 'vscode-'));
  const home = join(profile, 'home');
  mkdirSync(home);
  mkdirSync(join(profile, 'u', 'User'), { recursive: true });
  const settingsFile = join(profile, 'u', 'User', 'settings.json');
  writeFileSync(
    settingsFile,
    JSON.stringify({
      'workbench.startupEditor': 'none',
      'workbench.enableExperiments': false,
      'update.mode': 'none',
      // Dialogs and menus in the page instead of those of the system, which cannot be driven.
      'window.dialogStyle': 'custom',
      'window.titleBarStyle': 'custom',
      'window.menuStyle': 'custom',
      'files.simpleDialog.enable': true,
      'security.workspace.trust.startupPrompt': 'never',
      ...settings,
    }),
  );
  const childEnv = { ...gitEnv, HOME: home, ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  for (const key of Object.keys(childEnv)) if (key.startsWith('VSCODE_')) delete childEnv[key];

  const port = await freePort();
  const code = spawn(
    executable,
    [
      folder,
      `--extensionDevelopmentPath=${project}`,
      `--user-data-dir=${join(profile, 'u')}`,
      `--extensions-dir=${join(profile, 'x')}`,
      `--shared-data-dir=${join(profile, 's')}`,
      `--remote-debugging-port=${port}`,
      '--disable-extensions',
      ...(trusted ? ['--disable-workspace-trust'] : []),
      // Else VS Code on macOS and Linux takes the PATH from the login shell, not from `env`.
      '--force-disable-user-env',
      '--disable-telemetry',
      '--disable-crash-reporter',
      '--use-inmemory-secretstorage',
      '--skip-welcome',
      ...args,
      '--skip-release-notes',
      // The window may be covered by another one.
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
    ],
    { env: childEnv, stdio: 'ignore' },
  );
  const app = new App(code, port, settingsFile);
  try {
    await app.start();
  } catch (error) {
    await app.stop();
    throw error;
  }
  return app;
}

/** Writes a screenshot of the window to out/ui/<name>.png and returns the file. */
export async function captureFailure(app, name) {
  const folder = join(project, 'out', 'ui');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${name.replace(/[^\w]+/g, '-')}.png`);
  await app
    ?.screenshot(file)
    .then(() => console.error(`Screenshot: ${file}`))
    .catch(() => undefined);
}

/** Wraps a test body: on a failure a screenshot is written to out/ui/. */
export function withScreenshot(getApp, body) {
  return async (context) => {
    try {
      await body(context);
    } catch (error) {
      await captureFailure(getApp(), context.name);
      throw error;
    }
  };
}
