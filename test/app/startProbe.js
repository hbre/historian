// Injected by start.test.mjs.
if (probe.page === 'start') {
  document.addEventListener('DOMContentLoaded', async () => {
    const { $, until } = probe;
    try {
      await until('repositories', () => $('#recent li'));
      const entries = document.querySelectorAll('li').length;
      $('.star').click();
      await until('favorite', () => $('#favorites li'));
      await probe.send({ entries, favorite: true });
      $('.open').click();
    } catch (error) {
      await probe.send({ error: String(error) }, true);
    }
  });
}
probe.inLog(async () => {
  await probe.listLoaded();
  return { commits: probe.$('#status').textContent };
});
