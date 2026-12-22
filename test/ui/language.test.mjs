// The language of the log view (ACCEPTANCE iteration 6, SPEC F21). All other tests run in English,
// the language of VS Code without a language pack.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chooseOption, chooseView, viewState } from './controls.mjs';
import { createSandbox, launch, until, withScreenshot } from './driver.mjs';
import { openLogOfFile } from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
/** The log of another repository, open next to the first one. */
let other;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  const repo = sandbox.repo();
  app = await launch(sandbox, repo, { settings: { 'historian.language': 'de' } });
  log = await app.openLog(/^repo$/);
  other = await openLogOfFile(app, join(sandbox.repo('other'), 'README.md'), /^other$/);
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** Texts of the page from the host, the script and `Intl`; of the date only the form. */
function page(view) {
  return view.run((doc) => {
    const date = doc.querySelector('.commit-row[data-hash] .cell-date')?.textContent ?? '';
    return {
      lang: doc.documentElement.lang,
      refresh: doc.getElementById('refresh').textContent,
      hint: doc.getElementById('refresh').title,
      status: doc.getElementById('status').textContent.replace(/^\d+ /, ''),
      date: date.replace(/\d+/g, '0').replace('AM', 'PM'),
    };
  });
}

/** The form of a date in the chosen language, without one in the locale of the page (`auto`). */
function dateIn(view, language) {
  return view.run((doc, chosen) => {
    const { languages } = doc.defaultView.navigator;
    const locale = chosen && (languages.find((tag) => tag.startsWith(chosen)) ?? chosen);
    return new Date(2024, 0, 2, 3, 4)
      .toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
      .replace(/\d+/g, '0')
      .replace('AM', 'PM');
  }, language);
}

async function pageIs(view, expected) {
  await until(
    `the page in "${expected.lang}"`,
    async () => (await page(view)).lang === expected.lang,
  );
  await view.loaded();
  assert.deepEqual(await page(view), expected);
}

const GERMAN = {
  lang: 'de',
  refresh: 'Aktualisieren',
  hint: 'Log neu laden',
  status: 'Commits',
  date: '0.0.0, 0:0',
};
const ENGLISH = { lang: 'en', refresh: 'Refresh', hint: 'Reload the log', status: 'commits' };

describe('language', () => {
  test(
    'the setting chooses the language of texts and dates',
    ui(async () => {
      await pageIs(log, GERMAN);
      assert.equal((await page(other)).lang, 'de');
    }),
  );

  test(
    'a change counts in all open logs and keeps the filter and the view options',
    ui(async () => {
      await app.workbench.click('.tab', /^Log: repo$/);
      await chooseOption(log, 'scope', 'Aktueller', 'current');
      await log.loaded();
      const before = await viewState(log);
      await chooseView(log, 'No merges');
      await log.loaded();
      assert.equal(before['No merges'], false);

      app.changeSettings({ 'historian.language': 'en' });

      await pageIs(log, { ...ENGLISH, date: await dateIn(log, 'en') });
      assert.equal(await log.run((doc) => doc.getElementById('scope').value), 'current');
      assert.equal((await viewState(log))['No merges'], true);
      await until('the other log in English', async () => (await page(other)).lang === 'en');
    }),
  );

  test(
    'with "auto" the texts follow VS Code and the dates the user',
    ui(async () => {
      app.changeSettings({ 'historian.language': 'de' });
      await pageIs(log, GERMAN);
      app.changeSettings({ 'historian.language': 'auto' });
      await until('the page in English', async () => (await page(log)).lang === 'en');
      await log.loaded();
      assert.deepEqual(await page(log), { ...ENGLISH, date: await dateIn(log) });
    }),
  );
});
