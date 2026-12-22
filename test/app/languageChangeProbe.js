// Injected by language.test.mjs: German is chosen in the settings window while a log with a filter
// and a diff are open. Every page is loaded again, and the script with it.
const german = document.documentElement?.lang === 'de' || location.pathname.includes('.de.');
const done = (name) => localStorage.setItem(`language.${name}`, 'yes');
const waitFor = async (name) => {
  await probe.until(name, () => localStorage.getItem(`language.${name}`), 20_000);
  localStorage.removeItem(`language.${name}`);
};
const steps = {
  log: async () => {
    const { $, fire, firstDate, listLoaded, menu, until } = probe;
    await listLoaded();
    const text = (selector) => $(selector).textContent;
    if (german) {
      await probe.send({
        log: {
          search: $('#search').value,
          status: text('#status'),
          refresh: text('#refresh'),
          germanDate: /^\d\d\.\d\d\.\d\d, /.test(firstDate()),
        },
      });
      done('log');
      return;
    }
    // Left over if an earlier run was stopped.
    for (const name of ['log', 'settings', 'diffShown']) {
      localStorage.removeItem(`language.${name}`);
    }
    const search = $('#search');
    // Without the focus, the next message of the host writes the old text back.
    search.focus();
    search.value = 'two';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await until('filtered', () => text('#status') === '1 commit');
    fire($('.commit-row'), 'click');
    const file = await until('files', () => $('.file-row'));
    fire(file, 'dblclick');
    await waitFor('diffShown');
    await menu($('.file-row'), 'Diff (external)');
  },
  diff: async () => {
    const { $, until } = probe;
    await until('content', () => $('#path').textContent !== '');
    if (!german) {
      done('diffShown');
      return;
    }
    await probe.send({
      diff: { path: $('#path').textContent, inline: $('#inline').textContent.trim() },
    });
    await waitFor('log');
    await waitFor('settings');
    await probe.send({}, true);
  },
  settings: async () => {
    const { $, until } = probe;
    await until('notice', () => !$('#notice').hidden);
    const language = $('#language');
    if (german) {
      await probe.send({
        settings: {
          language: language.value,
          focus: document.activeElement.id,
          notice: $('#notice').textContent,
        },
      });
      done('settings');
      return;
    }
    language.focus();
    language.value = 'de';
    language.dispatchEvent(new Event('input', { bubbles: true }));
  },
};
document.addEventListener('DOMContentLoaded', () => {
  steps[probe.page]?.().catch((error) => probe.send({ error: String(error) }, true));
});
