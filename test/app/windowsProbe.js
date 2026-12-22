// Injected by windows.test.mjs.
probe.inLog(async () => {
  const { $, fire, listLoaded, sleep, until } = probe;
  await listLoaded();
  const rows = () => [...document.querySelectorAll('.file-row')];
  const commit = [...document.querySelectorAll('.commit-row')].find((row) =>
    row.textContent.includes('two'),
  );
  fire(commit, 'click');
  await until('files', () => rows().length === 2);
  const [first, second] = rows();
  fire(first, 'dblclick');
  fire(second, 'dblclick');
  await sleep(6000);
  const { loads, ...shown } = JSON.parse(localStorage.getItem('diffProbe') ?? '{}');
  localStorage.removeItem('diffProbe');
  return { loads, ...shown };
});

if (location.pathname === '/diff.html') {
  document.addEventListener('DOMContentLoaded', async () => {
    const { $, until } = probe;
    const loads = (JSON.parse(localStorage.getItem('diffProbe') ?? '{}').loads ?? 0) + 1;
    localStorage.setItem('diffProbe', JSON.stringify({ loads }));
    await until('diff', () => $('.monaco-diff-editor .view-line'));
    const changedLines = await until('changes', () => $('.line-insert')).then(
      () => true,
      () => false,
    );
    const tokens = document.querySelectorAll('.modified .view-line span[class^="mtk"]');
    const result = {
      loads,
      path: $('#path').textContent,
      changedLines,
      colors: new Set([...tokens].map((token) => token.className)).size > 1,
    };
    localStorage.setItem('diffProbe', JSON.stringify(result));
    if (loads === 1) location.reload();
  });
}
