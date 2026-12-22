// The stored zoom (zoom.test.mjs): how much of the page fits into the window.
/* global probe */
probe.inLog(async () => {
  await probe.listLoaded();
  const { innerWidth, innerHeight } = window;
  return { innerWidth, innerHeight, overflow: document.documentElement.scrollWidth > innerWidth };
});
