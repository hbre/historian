// Injected by settings.test.mjs: the app is started with stored settings, and the external tool is
// the default for a double-click, but the repository is not trusted.
const darkAtStart = matchMedia('(prefers-color-scheme: dark)').matches;
probe.inLog(async () => {
  const { $, fire, listLoaded, until } = probe;
  await listLoaded();
  await until('font', () => getComputedStyle(document.body).fontSize === '16px');
  // A row is as high as ever, so its text must fit.
  const cell = $('.commit-row:not(.working-row) .cell-message');
  const button = getComputedStyle($('#go-to')).fontSize;
  await probe.send({
    darkAtStart,
    button,
    fits: cell.scrollHeight <= $('.commit-row').clientHeight,
  });
  fire($('.commit-row:not(.working-row)'), 'click');
  fire(await until('files', () => $('.file-row')), 'dblclick');
});
if (location.pathname === '/diff.html') {
  document.addEventListener('DOMContentLoaded', () => {
    probe
      .until('editor', () => probe.$('.monaco-diff-editor .view-line'))
      .then(
        () => probe.send({ internalDiff: true }, true),
        (error) => probe.send({ error: String(error) }, true),
      );
  });
}
