// Injected by dialogs.test.mjs. Two windows show the same repository; the log of the file (its
// title has a path) only watches that no dialog opens there.
probe.inLog(async () => {
  const { $, fire, key, listLoaded, sleep, until } = probe;
  await listLoaded();
  if ($('#title').textContent.includes('·')) {
    await probe.send({ watching: true });
    await until('a dialog in the wrong window', () => $('.quick-pick'), 30_000);
    return { error: 'dialog in the wrong window' };
  }
  const result = {};
  const input = () => $('.quick-pick-input');
  const labels = () => [...document.querySelectorAll('.quick-pick-row .quick-pick-label')];
  const type = (text) => {
    input().value = text;
    input().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const closed = () => until('dialog closed', () => !$('.quick-pick'));
  const selected = () => $('.commit-row.selected .cell-message')?.textContent ?? '';
  const goTo = async () => {
    fire($('#go-to'), 'click');
    await until('dialog', input);
  };
  // Waits until the file log is there as well.
  await sleep(1500);

  await goTo();
  result.focus = document.activeElement === input();
  result.entries = labels().map((label) => label.textContent);
  key(input(), 'Escape');
  await closed();
  result.afterEscape = selected();

  // Can be asked again after "cancel"; a ref by the arrow keys.
  await goTo();
  type('v1');
  key(input(), 'ArrowDown');
  key(input(), 'Enter');
  await closed();
  await until('tag', () => selected().includes('one'));
  result.tag = true;

  await goTo();
  type('topic');
  key(input(), 'Enter');
  await until('typed branch', () => selected().includes('on topic'));
  result.typed = true;

  // "Select…": two refs by click and Space.
  const scope = $('#scope');
  const pick = async () => {
    scope.value = 'pick';
    scope.dispatchEvent(new Event('change', { bubbles: true }));
    await until('dialog', input);
  };
  await pick();
  result.okDisabled = $('.quick-pick-button.primary').disabled;
  fire(
    labels().find((label) => label.textContent === 'topic'),
    'click',
  );
  key(input(), 'ArrowUp');
  key(input(), ' ');
  result.count = $('.quick-pick-count').textContent;
  key(input(), 'Enter');
  await closed();
  await until('range', () => !$('#range').hidden);
  result.scope = scope.selectedOptions[0].textContent;

  // The current choice is preselected, also when the filter hides it.
  await pick();
  type('nothing like this');
  result.noMatch = $('.quick-pick-note').textContent;
  result.preselected = $('.quick-pick-count').textContent;
  $('.quick-pick-button:not(.primary)').click();
  await closed();
  result.scopeAfterCancel = scope.selectedOptions[0].textContent;
  return result;
});
