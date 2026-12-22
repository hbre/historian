// Injected by windows.test.mjs.
probe.inLog(async () => {
  const { $, fire, listLoaded, sleep, until } = probe;
  await listLoaded();
  localStorage.removeItem('diffProbe');
  const rows = () => [...document.querySelectorAll('.file-row')];
  const commit = [...document.querySelectorAll('.commit-row')].find((row) =>
    row.textContent.includes('two'),
  );
  fire(commit, 'click');
  await until('files', () => rows().length === 2);
  const [first, second] = rows();
  fire(first, 'dblclick');
  fire(second, 'dblclick');
  const shown = () => JSON.parse(localStorage.getItem('diffProbe') ?? '{}');
  await until(
    'the diff after a reload',
    () => shown().loads > 1 && 'path' in shown(),
    40_000,
  ).catch((error) => {
    throw new Error(`${error.message}, ${JSON.stringify(shown())}`);
  });
  // A second window would be loaded meanwhile.
  await sleep(2000);
  const result = shown();
  localStorage.removeItem('diffProbe');
  return result;
});

if (location.pathname === '/diff.html') {
  document.addEventListener('DOMContentLoaded', async () => {
    const { $, until } = probe;
    const loads = (JSON.parse(localStorage.getItem('diffProbe') ?? '{}').loads ?? 0) + 1;
    localStorage.setItem('diffProbe', JSON.stringify({ loads }));
    const stage = (step) => localStorage.setItem('diffProbe', JSON.stringify({ loads, step }));
    await until('content', () => $('#path').textContent !== '', 30_000);
    stage('content');
    await until('diff', () => $('.monaco-diff-editor .view-line'), 30_000);
    stage('lines');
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
