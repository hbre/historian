// Injected into every window of a test build (`npm run app:test`). Drives the real views and
// reports one JSON line per step through `view_send`.
(() => {
  const page = location.pathname;
  if (page === '/host.html') return;
  const report = (step, data = {}, exit = false) =>
    window.__TAURI_INTERNALS__.invoke('view_send', {
      message: { probe: { page, step, ...data }, ...(exit ? { exit } : {}) },
    });
  const now = () => Math.round(performance.now());
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (what, check, timeout = 20_000) => {
    const start = performance.now();
    for (;;) {
      const value = check();
      if (value) return value;
      if (performance.now() - start > timeout) throw new Error(`timed out: ${what}`);
      await sleep(5);
    }
  };
  const $ = (selector) => document.querySelector(selector);
  const mouse = (element, type) =>
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));

  window.addEventListener('error', (e) => report('pageError', { message: String(e.message) }));
  window.addEventListener('unhandledrejection', (e) =>
    report('pageError', { message: String(e.reason) }),
  );
  document.addEventListener('securitypolicyviolation', (e) =>
    report('pageError', { message: `CSP: ${e.violatedDirective} ${e.blockedURI}` }),
  );

  async function log() {
    const status = () => $('#status')?.textContent ?? '';
    const count = () => Number.parseInt(status(), 10) || 0;
    const loading = () => /loading|geladen/i.test(status());
    await until('first rows', () => $('.commit-row'));
    report('firstRows', { ms: now(), status: status() });
    await until('final list', () => count() > 0 && !loading());
    const box = $('.commit-row').getBoundingClientRect();
    report('finalList', { ms: now(), status: status(), rowHeight: box.height });
    if (window.HISTORIAN_PROBE_START_ONLY) return report('done', {}, true);

    // The views must not be able to start Git or read files.
    for (const [command, args] of [
      ['git_run', { id: 1, args: ['--version'], cwd: '/', timeoutMs: 1000 }],
      ['fs_read', { path: '/etc/hosts' }],
    ]) {
      const refused = await window.__TAURI_INTERNALS__.invoke(command, args).then(
        () => false,
        (error) => String(error),
      );
      report('refused', { command, refused });
    }

    const list = $('#commit-list') ?? $('.commit-list');
    const scroller = [list, ...list.querySelectorAll('*')].find(
      (e) => e.scrollHeight > e.clientHeight + 100,
    );
    const blocks = [];
    for (let i = 0; i < 20; i++) {
      const before = count();
      const start = performance.now();
      scroller.scrollTop = scroller.scrollHeight;
      await until('next block', () => count() > before && !loading());
      blocks.push(Math.round(performance.now() - start));
    }
    report('scrolled', { status: status(), blocks });

    const select = async (row) => {
      const start = performance.now();
      const old = $('.file-row');
      mouse(row, 'mousedown');
      mouse(row, 'click');
      await until('file list', () => $('.file-row') && $('.file-row') !== old);
      return Math.round(performance.now() - start);
    };
    scroller.scrollTop = 0;
    await sleep(200);
    const rows = () => [...document.querySelectorAll('.commit-row')];
    report('select', { ms: await select(rows()[1]) });
    // The host is invisible all the time: does it still answer promptly when nothing happened?
    const idle = Number(window.HISTORIAN_PROBE_IDLE ?? 30_000);
    await sleep(idle);
    report('selectAfterIdle', { idle, ms: await select(rows()[3]) });
    mouse($('.file-row'), 'dblclick');
    report('openedDiff', { file: $('.file-row').textContent });
  }

  async function diff() {
    await until('editor', () => $('.monaco-diff-editor .view-line'));
    report('editor', { ms: now(), path: $('#path').textContent });
    // Computed in the worker.
    await until('changes', () =>
      $('.monaco-diff-editor .line-insert, .monaco-diff-editor .line-delete'),
    );
    report('changes', {
      ms: now(),
      highlighted: document.querySelectorAll('.view-line [class*="mtk"]').length,
    });
    await sleep(Number(window.HISTORIAN_PROBE_LINGER ?? 4000));
    report('done', {}, true);
  }

  document.addEventListener('DOMContentLoaded', () => {
    // Also `log.de.html`.
    const run = page.startsWith('/log.') ? log : diff;
    run().catch((error) => report('failed', { message: String(error) }, true));
  });
})();
