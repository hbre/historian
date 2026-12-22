// Injected by trust.test.mjs: tries everything that can run commands configured in the repository.
probe.inLog(async () => {
  const { $, fire, listLoaded, menu, sleep, until } = probe;
  const commit = () => $('.commit-row:not(.working-row)');
  await listLoaded();
  // The answer is given at once; the row comes with the list that is read after it.
  const row = await until('working row', () => $('.working-row'), 3000).catch(() => undefined);
  fire(commit(), 'click');
  const file = await until('files', () => $('.file-row'));
  // The submodule entry: an error, but no command.
  const entry = [...document.querySelectorAll('.file-row')].find((row) =>
    row.textContent.includes('sub'),
  );
  await menu(entry, 'Diff (internal)');
  await menu(file, 'Diff (external)');
  await menu(commit(), 'Compare entire commit externally');
  await menu(commit(), 'Compare with working tree');
  await sleep(3000);
  return { workingRow: row !== undefined };
});
