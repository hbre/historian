// Injected by language.test.mjs: the texts of every window. No diff tool is configured, so the
// external diff opens the settings.
const steps = {
  log: async () => {
    const { $, fire, key, listLoaded, until } = probe;
    await listLoaded();
    const text = (selector) => $(selector).textContent;
    const result = {
      language: document.documentElement.lang,
      refresh: text('#refresh'),
      status: text('#status'),
    };
    const pick = async (open) => {
      open();
      const input = await until('dialog', () => $('.quick-pick-input'));
      const titles = [text('.quick-pick-title'), input.placeholder];
      input.value = 'nothing like this';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const buttons = [...document.querySelectorAll('.quick-pick-button')];
      const texts = [
        ...titles,
        text('.quick-pick-note') || text('.quick-pick-description'),
        text('.quick-pick-count'),
        ...buttons.map((button) => button.textContent),
      ];
      key(input, 'Escape');
      await until('dialog closed', () => !$('.quick-pick'));
      return texts;
    };
    result.goTo = await pick(() => fire($('#go-to'), 'click'));
    const scope = $('#scope');
    result.select = await pick(() => {
      scope.value = 'pick';
      scope.dispatchEvent(new Event('change', { bubbles: true }));
    });
    fire($('.commit-row:not(.working-row)'), 'click');
    const file = await until('files', () => $('.file-row'));
    await probe.send({ log: result });
    await probe.menu(file, 'Diff (extern)');
    await until('settings', () => localStorage.getItem('settingsDone'));
    localStorage.removeItem('settingsDone');
    fire($('.file-row'), 'dblclick');
  },
  settings: async () => {
    const { $, until } = probe;
    await until('notice', () => !$('#notice').hidden);
    await until('tools', () => $('#toolNote').textContent !== '' || $('#externalDiffTool')[1]);
    const number = $('#fontSize');
    number.value = '99';
    number.dispatchEvent(new Event('input', { bubbles: true }));
    const texts = (selector) =>
      [...document.querySelectorAll(selector)].map((element) => element.textContent);
    await probe.send({
      settings: {
        language: $('#language').value,
        languages: texts('#language option'),
        title: document.title,
        legends: texts('legend'),
        labels: texts('label'),
        notice: $('#notice').textContent,
        gitTool: texts('#externalDiffTool option')[0],
        placeholder: $('#fontFamily').placeholder,
        problem: number.validationMessage,
        overflow: document.documentElement.scrollWidth > innerWidth,
      },
    });
    localStorage.setItem('settingsDone', 'yes');
  },
  diff: async () => {
    const { $, until } = probe;
    await until('editor', () => $('.monaco-diff-editor .view-line'));
    // A text of Monaco that is always in the page; "editor" in English.
    const editor = $('.modified [role="textbox"]').getAttribute('aria-roledescription');
    await probe.send(
      {
        diff: {
          inline: $('#inline').textContent.trim(),
          next: $('#next').title,
          editor,
        },
      },
      true,
    );
  },
};
document.addEventListener('DOMContentLoaded', () => {
  steps[probe.page]?.().catch((error) => probe.send({ error: String(error) }, true));
});
