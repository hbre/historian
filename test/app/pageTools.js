// Put in front of every probe script by driver.mjs: helpers inside a page of the app.
/* exported probe */
const probe = (() => {
  const $ = (selector) => document.querySelector(selector);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (what, check, timeout = 10_000) => {
    for (const start = performance.now(); performance.now() - start < timeout; await sleep(20)) {
      const value = check();
      if (value) return value;
    }
    // WebKit draws nothing in a window that is covered, so the diff has no lines there.
    throw new Error(`timed out: ${what} (the window is ${document.visibilityState})`);
  };
  const send = (result, exit) =>
    window.__TAURI_INTERNALS__.invoke('view_send', {
      message: { probe: result, ...(exit ? { exit } : {}) },
    });
  const fire = (element, type) =>
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  const key = (element, name) =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  return {
    /** `log`, `diff`, `settings` or `host`, in any language. */
    page: location.pathname.match(/\w+/)?.[0],
    $,
    sleep,
    until,
    send,
    fire,
    key,
    /** All commits of the list are there. */
    listLoaded: () => until('list', () => /^\d+ commits?$/i.test($('#status')?.textContent ?? '')),
    /** Date and time of the first commit. With relative dates (remembered) they are in the tooltip. */
    firstDate: () => {
      const cell = $('.commit-row:not(.working-row) .cell-date');
      return cell.title || cell.textContent;
    },
    /** Opens the context menu of a row and chooses an entry. */
    async menu(row, label) {
      fire(row, 'contextmenu');
      const item = await until(label, () =>
        [...document.querySelectorAll('.context-menu button')].find((b) => b.textContent === label),
      );
      item.click();
    },
    /** Runs `test` in the log window; its result (or error) ends the app. */
    inLog(test) {
      if (probe.page !== 'log') return;
      document.addEventListener('DOMContentLoaded', () => {
        test().then(
          (result) => result !== undefined && send(result, true),
          (error) => send({ error: String(error) }, true),
        );
      });
    },
  };
})();
