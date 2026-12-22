// Injected by settings.test.mjs. No diff tool is configured, so the external diff opens the
// settings; their changes show in the log and in the diff window.
const dark = matchMedia('(prefers-color-scheme: dark)');
const root = () => getComputedStyle(document.documentElement);
/** When the page starts, before any message of the host. */
const darkAtStart = dark.matches;

const steps = {
  '/log.html': async () => {
    const { $, fire, listLoaded, menu, sleep, until } = probe;
    await listLoaded();
    const refused = await window.__TAURI_INTERNALS__.invoke('settings_set', { settings: {} }).then(
      () => false,
      () => true,
    );
    fire($('.commit-row:not(.working-row)'), 'click');
    const file = await until('files', () => $('.file-row'));
    await menu(file, 'Diff (external)');
    await until('font size', () => root().getPropertyValue('--vscode-font-size') === '15px');
    await until('theme', () => dark.matches !== darkAtStart);
    await probe.send({
      refused,
      darkAtStart,
      logFont: getComputedStyle(document.body).fontSize,
      logScheme: dark.matches,
    });
    await until('tool', () => localStorage.getItem('toolChosen'));
    localStorage.removeItem('toolChosen');
    await menu($('.file-row'), 'Diff (external)');
    await sleep(2500);
    fire($('.file-row'), 'dblclick');
  },
  '/settings.html': async () => {
    const { $, sleep, until } = probe;
    /** As typed: there is no `change` if the window is closed now. */
    const change = (id, value) => {
      const field = $(`#${id}`);
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return field;
    };
    const labels = () => [...$('#externalDiffTool').options].map((option) => option.textContent);
    await until('notice', () => !$('#notice').hidden);
    await until('tools', () => labels().includes('Beyond Compare'));
    const result = {
      notice: $('#notice').textContent,
      focus: document.activeElement.id,
      gitTool: labels()[0],
      theme: $('#theme').value,
    };
    // Refused by the page, and by the host if a page sends it all the same.
    result.badFont = change('fontFamily', 'a; b').validity.valid;
    result.badSize = change('fontSize', '99').validity.valid;
    await window.__TAURI_INTERNALS__.invoke('view_send', {
      message: { type: 'change', settings: { fontSize: 99, externalDiffTool: '../x' } },
    });
    await sleep(500);
    result.refusedByHost =
      $('#externalDiffTool').value === '' &&
      root().getPropertyValue('--vscode-font-size') === '13px';
    change('fontFamily', '');
    change('theme', dark.matches ? 'light' : 'dark');
    change('fontSize', '15');
    change('editorFontFamily', 'Courier New');
    change('editorFontSize', '17');
    change('externalDiffTool', 'bc');
    await until('notice gone', () => $('#notice').hidden);
    await until('applied', () => root().getPropertyValue('--vscode-font-size') === '15px');
    await sleep(300);
    result.tool = $('#externalDiffTool').value;
    await probe.send(result);
    localStorage.setItem('toolChosen', 'yes');
  },
  '/diff.html': async () => {
    const { $, until } = probe;
    const line = await until('editor', () => $('.monaco-diff-editor .view-line'));
    const { fontFamily, fontSize } = getComputedStyle(line);
    await probe.send(
      {
        diffFont: fontFamily.split(',')[0].replaceAll('"', ''),
        diffSize: fontSize,
        diffDark: $('.monaco-editor.vs-dark') !== null,
      },
      true,
    );
  },
};
document.addEventListener('DOMContentLoaded', () => {
  steps[location.pathname]?.().catch((error) => probe.send({ error: String(error) }, true));
});
