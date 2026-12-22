// The language of the interface (ACCEPTANCE iteration 6, SPEC F21). All other tests run in English,
// the language of VS Code without a language pack.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { chooseOption, chooseView, openViewMenu, viewState } from './controls.mjs';
import { createSandbox, git, gitFails, launch, until, withScreenshot } from './driver.mjs';
import {
  commitOf,
  fileMenu,
  openLogOfFile,
  operationBar,
  operationInGit,
  reloadLog,
  selectCommit,
  waitForBar,
} from './helpers.mjs';

const sandbox = createSandbox();
let app;
let repo;
let log;
/** The log of another repository, open next to the first one. */
let other;
const ui = (body) => withScreenshot(() => app, body);

before(async () => {
  repo = sandbox.repo();
  // Without the side bars, so that the width of the window is nearly the width of the log.
  app = await launch(sandbox, repo, {
    settings: {
      'historian.language': 'de',
      'chat.disableAIFeatures': true,
      'workbench.secondarySideBar.defaultVisibility': 'hidden',
    },
    // On Linux: a German system with VS Code in English.
    env: { LANGUAGE: 'de' },
  });
  log = await app.openLog(/^repo$/);
  other = await openLogOfFile(app, join(sandbox.repo('other'), 'README.md'), /^other$/);
  await app.clearNotifications();
  await app.press('Mod+B');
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

/** Widths of the window in CSS pixels: that of the README, and a narrow one. */
const WIDTHS = [1065, 560];

/** Sets the width of the window and waits until the log has it. */
async function resize(width) {
  await app.session.send('Emulation.setDeviceMetricsOverride', {
    width,
    height: 700,
    deviceScaleFactor: 0,
    mobile: false,
  });
  await until(`the log at ${width} px`, () =>
    log.run((doc, wide) => {
      const { innerWidth } = doc.defaultView;
      return innerWidth < wide && innerWidth > wide - 100;
    }, width),
  );
}

/**
 * Texts of the page that do not fit into their element, or that reach out of the window. The title
 * of the author is left out in a narrow window: this column gives way to the others (styles.css).
 */
function cutOff(view) {
  return view.run((doc) => {
    const { clientWidth } = doc.documentElement;
    const shown = [
      ...doc.querySelectorAll(
        'button, select, label, #status, .column-label, .detail-label, .operation-text',
      ),
    ]
      .filter((element) => element.getBoundingClientRect().width > 0)
      .filter((element) => clientWidth > 600 || !element.matches('.cell-author .column-label'));
    return shown
      .filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0)
      .concat(shown.filter((element) => element.getBoundingClientRect().right > clientWidth))
      .map((element) => element.id || element.textContent);
  });
}

const names = (entries) => entries.map((entry) => entry.label);

const GERMAN = {
  lang: 'de',
  refresh: 'Aktualisieren',
  hint: 'Log neu laden',
  status: 'Commits',
  date: '0.0.0, 0:0',
};
const ENGLISH = { lang: 'en', refresh: 'Refresh', hint: 'Reload the log', status: 'commits' };

describe('language', () => {
  afterEach(async () => {
    await app.session.send('Emulation.clearDeviceMetricsOverride');
    await app.dismiss(log);
  });

  test(
    'the setting chooses the language of texts and dates',
    ui(async () => {
      await pageIs(log, GERMAN);
      assert.equal((await page(other)).lang, 'de');
    }),
  );

  test(
    'menus, list header and detail area are German and fit into a narrow window',
    ui(async () => {
      await app.workbench.click('.tab', /^Log: repo$/);
      assert.deepEqual(await log.texts('.column-label'), [
        'Graph',
        'Nachricht',
        'Autor',
        'Datum',
        'Hash',
      ]);
      const hash = commitOf(repo, 'Extend app.txt');
      await selectCommit(log, hash);
      await until('the labels of the details', async () =>
        (await log.texts('.detail-label')).includes('Enthalten in'),
      );
      assert.deepEqual((await log.texts('.detail-label')).slice(0, 4), [
        'Commit',
        'Eltern',
        'Autor',
        'Datum',
      ]);
      assert.deepEqual(await log.texts('.file-header'), ['1 geänderte Datei']);

      for (const width of WIDTHS) {
        await resize(width);
        assert.deepEqual(await cutOff(log), [], `at ${width} px`);

        assert.deepEqual(names(await log.openCommitMenu(hash)), [
          'Mit Arbeitsverzeichnis vergleichen',
          'Hash kopieren',
          'Nachricht kopieren',
          'Commit-Infos kopieren',
          'Ganzen Commit extern vergleichen',
          'Auschecken (getrennt)',
          'Neuer Branch hier…',
          'Neuer Worktree hier…',
          'Cherry-Pick auf main…',
          'Revert…',
          'Reset von main auf diesen Commit…',
          'Neues Tag hier…',
        ]);
        assert.deepEqual(await cutOff(log), [], `the menu of a commit at ${width} px`);
        await app.dismiss(log);

        assert.deepEqual(names(await fileMenu(log, 'src/app.txt')), [
          'Diff (intern)',
          'Diff (extern)',
          'Datei in dieser Version öffnen',
          'Pfad kopieren',
          'Log dieser Datei anzeigen',
          'Diese Version speichern unter…',
          'Mit Arbeitsdatei vergleichen',
          'Arbeitsdatei öffnen',
          'Im Explorer anzeigen',
        ]);
        assert.deepEqual(await cutOff(log), [], `the menu of a file at ${width} px`);
        await app.dismiss(log);

        assert.ok(names(await openViewMenu(log)).includes('Nur erster Eltern-Commit'));
        assert.deepEqual(await cutOff(log), [], `the View menu at ${width} px`);
        await app.dismiss(log);
      }
    }),
  );

  test(
    'a stopped cherry-pick and its confirmation are German',
    ui(async () => {
      git(repo, 'switch', '-q', '-c', 'work', 'v0.1');
      gitFails(repo, 'cherry-pick', commitOf(repo, 'Feature: extended'));
      await reloadLog(log);
      await waitForBar(log);
      const bar = await operationBar(log);
      assert.match(
        bar.text,
        /^Ein Cherry-Pick ist nicht abgeschlossen\. 1 Datei hat ungelöste Konflikte\./,
      );
      assert.deepEqual(names(bar.buttons), [
        'Quellcodeverwaltung öffnen',
        'Fortsetzen',
        'Überspringen',
        'Abbrechen',
      ]);
      for (const width of WIDTHS) {
        await resize(width);
        assert.deepEqual(await cutOff(log), [], `the bar at ${width} px`);
      }

      await log.click('#operation-bar button', 'Abbrechen');
      const dialog = await app.dialog();
      assert.equal(dialog.message, 'Den Cherry-Pick abbrechen?');
      assert.match(dialog.detail, /einschließlich der eigenen Konfliktlösungen:\nfeature\.txt$/);
      // "Cancel" comes from VS Code, which runs in English here.
      assert.deepEqual(dialog.buttons, ['Cherry-Pick abbrechen', 'Cancel']);
      await app.answerDialog('Cherry-Pick abbrechen');
      await app.notification(/^Historian: Der Cherry-Pick wurde abgebrochen\.$/);
      await waitForBar(log, false);
      assert.ok(!operationInGit(repo, 'CHERRY_PICK_HEAD'));
      assert.equal(git(repo, 'status', '--porcelain'), '');
      git(repo, 'switch', '-q', 'main');
      await reloadLog(log);
    }),
  );

  test(
    'the answer to a question counts although the language changed while it was open',
    ui(async () => {
      const target = git(repo, 'rev-parse', 'main~1');
      const readme = join(repo, 'README.md');
      writeFileSync(readme, 'my edit\n');
      await until('the menu for main', async () => {
        const entries = names(await log.openCommitMenu(target));
        if (entries.includes('Reset von main auf diesen Commit…')) return true;
        await app.dismiss(log);
        return false;
      });
      await log.chooseMenu('Reset von main auf diesen Commit…');
      await app.quickInput(/^Reset von main auf /);
      assert.deepEqual(await app.quickPickLabels(), ['Mixed', 'Soft', 'Hard']);
      await app.choose(/^Reset von main auf /, 'Hard');
      const dialog = await app.dialog();
      assert.equal(
        dialog.message,
        `Reset von main auf ${target.slice(0, 8)} (hard) ausführen? Dabei gehen Daten verloren.`,
      );
      assert.match(dialog.detail, /1 Datei verliert ihren Inhalt:\nREADME\.md/);
      assert.deepEqual(dialog.buttons, ['Reset', 'Stash, dann Reset', 'Cancel']);

      app.changeSettings({ 'historian.language': 'en' });
      await until('the page in English', async () => (await page(log)).lang === 'en');
      await app.answerDialog('Stash, dann Reset');

      await app.notification(/^Historian: Reset main \(hard\) from /);
      assert.equal(git(repo, 'rev-parse', 'main'), target);
      assert.equal(readFileSync(readme, 'utf8').trim(), git(repo, 'show', 'main:README.md'));
      assert.match(git(repo, 'stash', 'show', '-p', 'stash@{0}'), /^\+my edit$/m);

      app.changeSettings({ 'historian.language': 'de' });
      await until('the page in German', async () => (await page(log)).lang === 'de');
      await log.loaded();
    }),
  );

  test(
    'a change counts in all open logs and keeps the filter and the view options',
    ui(async () => {
      await app.workbench.click('.tab', /^Log: repo$/);
      await chooseOption(log, 'scope', 'Aktueller', 'current');
      await log.loaded();
      assert.equal((await viewState(log))['Keine Merges'], false);
      await chooseView(log, 'Keine Merges');
      await log.loaded();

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
      const date = await dateIn(log);
      if (process.platform === 'linux') assert.equal(date, GERMAN.date);
      assert.deepEqual(await page(log), { ...ENGLISH, date });
    }),
  );
});
