// Injected by trust.test.mjs: tries everything that can run commands configured in the repository.
(() => {
  if (location.pathname !== '/log.html') return;
  const $ = (selector) => document.querySelector(selector);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (what, check, timeout = 10_000) => {
    for (const start = performance.now(); performance.now() - start < timeout; await sleep(20)) {
      const value = check();
      if (value) return value;
    }
    throw new Error(`timed out: ${what}`);
  };
  const send = (probe, exit) =>
    window.__TAURI_INTERNALS__.invoke('view_send', {
      message: { probe, ...(exit ? { exit } : {}) },
    });
  const fire = (element, type) =>
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  const menu = async (row, label) => {
    fire(row, 'contextmenu');
    const item = await until(label, () =>
      [...document.querySelectorAll('.context-menu button')].find((b) => b.textContent === label),
    );
    item.click();
  };
  const commit = () => $('.commit-row:not(.working-row)');

  async function run() {
    await until('list', () => /^\d+ commits$/.test($('#status')?.textContent ?? ''));
    // The answer is given at once; the row comes with the list that is read after it.
    const row = await until('working row', () => $('.working-row'), 3000).catch(() => undefined);
    fire(commit(), 'click');
    const file = await until('files', () => $('.file-row'));
    await menu(file, 'Diff (external)');
    await menu(commit(), 'Compare entire commit externally');
    await menu(commit(), 'Compare with working tree');
    await sleep(3000);
    await send({ workingRow: row !== undefined, detail: $('#file-list')?.textContent }, true);
  }
  document.addEventListener('DOMContentLoaded', () =>
    run().catch((error) => send({ error: String(error) }, true)),
  );
})();
