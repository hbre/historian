// The German texts (wording: DESIGN "Localization", "German").
import type { Translation } from './catalog';

export const de: Translation = {
  // Toolbar of the log view
  'toolbar.scope': 'Branches',
  'toolbar.scope.hint': 'Branches und Tags, bei denen das Log beginnt',
  'toolbar.scope.all': 'Alle Branches',
  'toolbar.scope.current': 'Aktueller Branch',
  'toolbar.scope.pick': 'Auswählen…',
  'toolbar.range': 'Bereich der beiden Refs',
  'toolbar.swap': 'Die beiden Refs vertauschen',
  'toolbar.since': 'Von',
  'toolbar.since.hint': 'Commit-Datum, erster Tag (einschließlich)',
  'toolbar.until': 'Bis',
  'toolbar.until.hint': 'Commit-Datum, letzter Tag (einschließlich)',
  'toolbar.searchField': 'Suchen in',
  'toolbar.searchField.message': 'Nachricht',
  'toolbar.searchField.author': 'Autor',
  'toolbar.searchField.committer': 'Committer',
  'toolbar.search': 'Suchen',
  'toolbar.search.hint': 'Commits durchsuchen',
  'toolbar.regex': 'Regulärer Ausdruck',
  'toolbar.matchCase': 'Groß-/Kleinschreibung beachten',
  'toolbar.clearFilters': 'Leeren',
  'toolbar.clearFilters.hint': 'Alle Filter entfernen',
  'toolbar.view': 'Ansicht',
  'toolbar.view.hint': 'Optionen der Ansicht',
  'toolbar.back': 'Zurück',
  'toolbar.back.hint': 'Zurück (Alt+Pfeil links)',
  'toolbar.forward': 'Vorwärts',
  'toolbar.forward.hint': 'Vorwärts (Alt+Pfeil rechts)',
  'toolbar.goTo': 'Gehe zu…',
  'toolbar.goTo.hint': 'Zu einem Commit gehen: Hash, Branch, Tag oder HEAD',
  'toolbar.refresh': 'Aktualisieren',
  'toolbar.refresh.hint': 'Log neu laden',
  'toolbar.fetch': 'Fetch',
  'toolbar.fetch.hint': 'Fetch für alle Remotes ausführen und veraltete Remote-Branches entfernen',
  'toolbar.goToCancel': 'Abbrechen',
  'toolbar.goToCancel.hint': 'Laden des Logs abbrechen',

  // Number of commits at the end of the toolbar
  'status.loading': 'Wird geladen…',
  'status.none': 'Keine Commits',
  'status.commits': { one: '{count} Commit', other: '{count} Commits' },
  'status.commits.more': {
    one: '{count} Commit (mehr beim Scrollen)',
    other: '{count} Commits (mehr beim Scrollen)',
  },
  'status.commits.loading': {
    one: '{count} Commit, wird geladen…',
    other: '{count} Commits, wird geladen…',
  },
  'status.commits.searching': {
    one: '{count} Commit, Suche läuft…',
    other: '{count} Commits, Suche läuft…',
  },
  'status.commits.preliminary': {
    one: '{count} Commit, vorläufige Reihenfolge',
    other: '{count} Commits, vorläufige Reihenfolge',
  },

  // Commit list and detail area
  'list.columns': 'Spalten',
  'detail.title': 'Details zum Commit',
  'detail.resize': 'Größe des Detailbereichs ändern',

  // Opening a log, errors of Git
  'open.folderMissing': 'Der Ordner „{path}“ existiert nicht.',
  'open.outsideRepository': '„{path}“ liegt außerhalb des Repositorys „{repo}“.',
  'open.noRepository': '„{path}“ liegt nicht in einem Git-Repository.',
  'git.notFound':
    'Git wurde nicht gefunden. Installieren Sie Git und nehmen Sie es in den PATH auf.',
};
