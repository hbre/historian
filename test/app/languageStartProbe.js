// Injected by language.test.mjs: only the log, for the language that the app starts with.
probe.inLog(async () => {
  await probe.listLoaded();
  const text = (selector) => probe.$(selector).textContent;
  return {
    language: document.documentElement.lang,
    refresh: text('#refresh'),
    status: text('#status'),
    date: probe.firstDate(),
  };
});
