// The language of the real app: that of the system, a chosen one, and a change while windows are
// open. A test build prints the menu bar and the question about trust, which no page can read.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, commit, remove } = createFolder('language');
const settingsFile = join(folder, 'settings.json');
const env = {
  HISTORIAN_PROBE_NATIVE: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const start = (options) => runApp({ folder, args: [repo], trust: 'yes', env, ...options });

before(() => {
  commit('one', { 'a.txt': 'one\n' });
  commit('two', { 'a.txt': 'two\n' });
});
beforeEach(() => {
  rmSync(settingsFile, { force: true });
  rmSync(join(folder, 'trust.json'), { force: true });
});
after(remove);

const LINUX = process.platform === 'linux';
// The language of the system can only be set there. On Linux its locale has to be installed.
const MACOS = { skip: process.platform !== 'darwin' };
const GERMAN_SYSTEM = {
  skip: LINUX
    ? !/^de_AT\.utf-?8$/im.test(execFileSync('locale', ['-a'], { encoding: 'utf8' }))
    : MACOS.skip,
};
// The menu bars below are those of macOS and Linux.
const NOT_WINDOWS = { skip: process.platform === 'win32' };

const ENGLISH_MACOS = [
  'Historian',
  'Historian > About Historian',
  'Historian > Settings…',
  'Historian > Services',
  'Historian > Hide Historian',
  'Historian > Hide Others',
  'Historian > Quit Historian',
  'File',
  'File > Open Repository…',
  'File > Open Recent',
  'File > Add to Favorites',
  'File > Remove from Favorites',
  'File > Close Window',
  'Edit',
  'Edit > Undo',
  'Edit > Redo',
  'Edit > Cut',
  'Edit > Copy',
  'Edit > Paste',
  'Edit > Select All',
  'View',
  'View > Actual Size',
  'View > Zoom In',
  'View > Zoom Out',
  'View > Toggle Full Screen',
  'Window',
  'Window > Minimize',
  'Window > Zoom',
  'Window > Close Window',
  'Help',
  'Repository',
  'Repository > Change Trust…',
];
const GERMAN_MACOS = [
  'Historian',
  'Historian > Über Historian',
  'Historian > Einstellungen…',
  'Historian > Dienste',
  'Historian > Historian ausblenden',
  'Historian > Andere ausblenden',
  'Historian > Historian beenden',
  'Ablage',
  'Ablage > Repository öffnen…',
  'Ablage > Benutzte Repositories',
  'Ablage > Zu den Favoriten hinzufügen',
  'Ablage > Aus den Favoriten entfernen',
  'Ablage > Fenster schließen',
  'Bearbeiten',
  'Bearbeiten > Widerrufen',
  'Bearbeiten > Wiederholen',
  'Bearbeiten > Ausschneiden',
  'Bearbeiten > Kopieren',
  'Bearbeiten > Einsetzen',
  'Bearbeiten > Alles auswählen',
  'Darstellung',
  'Darstellung > Originalgröße',
  'Darstellung > Vergrößern',
  'Darstellung > Verkleinern',
  'Darstellung > Vollbildmodus',
  'Fenster',
  'Fenster > Im Dock ablegen',
  'Fenster > Zoomen',
  'Fenster > Fenster schließen',
  'Hilfe',
  'Repository',
  'Repository > Vertrauen ändern…',
];
const ENGLISH_LINUX = [
  'File',
  'File > Open Repository…',
  'File > Open Recent',
  'File > Add to Favorites',
  'File > Remove from Favorites',
  'File > Close Window',
  'File > Quit Historian',
  'Edit',
  'Edit > Undo',
  'Edit > Redo',
  'Edit > Cut',
  'Edit > Copy',
  'Edit > Paste',
  'Edit > Select All',
  'View',
  'View > Actual Size',
  'View > Zoom In',
  'View > Zoom Out',
  'Repository',
  'Repository > Change Trust…',
  'Repository > Settings…',
  'Help',
  'Help > About Historian',
];
const GERMAN_LINUX = [
  'Ablage',
  'Ablage > Repository öffnen…',
  'Ablage > Benutzte Repositories',
  'Ablage > Zu den Favoriten hinzufügen',
  'Ablage > Aus den Favoriten entfernen',
  'Ablage > Fenster schließen',
  'Ablage > Historian beenden',
  'Bearbeiten',
  'Bearbeiten > Widerrufen',
  'Bearbeiten > Wiederholen',
  'Bearbeiten > Ausschneiden',
  'Bearbeiten > Kopieren',
  'Bearbeiten > Einsetzen',
  'Bearbeiten > Alles auswählen',
  'Darstellung',
  'Darstellung > Originalgröße',
  'Darstellung > Vergrößern',
  'Darstellung > Verkleinern',
  'Repository',
  'Repository > Vertrauen ändern…',
  'Repository > Einstellungen…',
  'Hilfe',
  'Hilfe > Über Historian',
];
const ENGLISH_MENU = LINUX ? ENGLISH_LINUX : ENGLISH_MACOS;
const GERMAN_MENU = LINUX ? GERMAN_LINUX : GERMAN_MACOS;

test('without a choice the app has the language of the system', GERMAN_SYSTEM, async () => {
  const german = await start({ script: 'languageStartProbe.js', system: 'de-AT' });
  assert.equal(german.language, 'de');
  assert.equal(german.refresh, 'Aktualisieren');
  assert.match(german.date, /^\d\d\.\d\d\.\d\d,/);
  assert.deepEqual(german['menu.de'], GERMAN_MENU);
  assert.equal(german['trust.de'][0], 'Diesem Repository vertrauen?');
});

test('a system in a language without texts gets English, with its own dates', MACOS, async () => {
  const french = await start({ script: 'languageStartProbe.js', system: 'fr' });
  assert.equal(french.language, 'en');
  assert.equal(french.refresh, 'Refresh');
  assert.match(french.date, /^\d\d\/\d\d\/\d{4} /);
  assert.deepEqual(french['menu.en'], ENGLISH_MENU);
  assert.equal(french['menu.de'], undefined);
});

test(
  'with a chosen language every window, the menu bar and the dialogs have it',
  NOT_WINDOWS,
  async () => {
    writeFileSync(settingsFile, JSON.stringify({ language: 'de' }));
    const result = await start({ script: 'languageProbe.js' });
    // From the start, not only when the host page is there.
    assert.equal(result['menu.en'], undefined);
    assert.deepEqual(result['menu.de'], GERMAN_MENU);
    const [title, message, yes, no] = result['trust.de'];
    assert.deepEqual(
      [title, yes, no],
      ['Diesem Repository vertrauen?', 'Vertrauen', 'Nicht vertrauen'],
    );
    assert.ok(message.includes('/repo\n\nGit kann Befehle ausführen'), message);
    assert.deepEqual(result.log, {
      language: 'de',
      refresh: 'Aktualisieren',
      status: '2 Commits',
      goTo: [
        'Zu einem Commit gehen',
        'Hash, Branch, Tag oder HEAD',
        'Zu diesem Commit gehen',
        '0 ausgewählt',
        'Abbrechen',
        'OK',
      ],
      select: [
        'Log dieser Branches und Tags anzeigen',
        'Branches und Tags filtern',
        'Keine passenden Einträge',
        '0 ausgewählt',
        'Abbrechen',
        'OK',
      ],
    });
    assert.deepEqual(result.settings, {
      language: 'de',
      languages: ['Wie im System', 'English', 'Deutsch'],
      title: 'Einstellungen',
      legends: ['Darstellung', 'Diff', 'Log'],
      labels: [
        'Sprache',
        'Farbschema',
        'Schrift',
        'Schriftgröße',
        'Code-Schrift',
        'Größe der Code-Schrift',
        'Doppelklick öffnet',
        'Externes Diff-Tool',
        'Commits pro Block',
      ],
      notice:
        'Es ist kein externes Diff-Tool konfiguriert. Unten eines auswählen und dann den Diff erneut öffnen.',
      gitTool: 'Aus der Git-Konfiguration (keines)',
      placeholder: 'Systemschrift',
      problem: 'Eine ganze Zahl von 10 bis 16',
      overflow: false,
    });
    assert.deepEqual(result.diff, {
      inline: 'Inline',
      next: 'Nächste Änderung (F7)',
      editor: 'Editor',
    });
  },
);

test('an error before the first window is in the chosen language', async () => {
  writeFileSync(settingsFile, JSON.stringify({ language: 'de' }));
  const outside = join(folder, 'no-repository');
  mkdirSync(outside);
  const { message } = await start({ script: 'languageStartProbe.js', args: [outside] });
  assert.equal(message, `„${outside}“ liegt nicht in einem Git-Repository.`);
});

test(
  'a change counts at once in all windows, the menu bar and the stored settings',
  NOT_WINDOWS,
  async () => {
    const result = await start({ script: 'languageChangeProbe.js' });
    assert.deepEqual(result['menu.en'], ENGLISH_MENU);
    assert.deepEqual(result['menu.de'], GERMAN_MENU);
    assert.deepEqual(result.log, {
      search: 'two',
      status: '1 Commit',
      refresh: 'Aktualisieren',
      germanDate: true,
    });
    assert.deepEqual(result.diff, { path: 'a.txt', inline: 'Inline' });
    assert.deepEqual(result.settings, {
      language: 'de',
      focus: 'language',
      notice:
        'Es ist kein externes Diff-Tool konfiguriert. Unten eines auswählen und dann den Diff erneut öffnen.',
    });
    assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).language, 'de');
  },
);
