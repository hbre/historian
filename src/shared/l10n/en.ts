// The English texts of the interface (DESIGN "Localization"): the default, and the source of the
// keys and placeholders for all translations. Keys are `<area>.<what>`, in the order of the
// interface; whole sentences only, no HTML.
import type { Text } from './catalog';

export const en = {
  // Toolbar of the log view
  'toolbar.scope': 'Branches',
  'toolbar.scope.hint': 'Branches and tags the log starts from',
  'toolbar.scope.all': 'All branches',
  'toolbar.scope.current': 'Current branch',
  'toolbar.scope.pick': 'Select…',
  'toolbar.range': 'Range of the two refs',
  'toolbar.swap': 'Swap the two refs',
  'toolbar.since': 'From',
  'toolbar.since.hint': 'Commit date, first day (inclusive)',
  'toolbar.until': 'To',
  'toolbar.until.hint': 'Commit date, last day (inclusive)',
  'toolbar.searchField': 'Search in',
  'toolbar.searchField.message': 'Message',
  'toolbar.searchField.author': 'Author',
  'toolbar.searchField.committer': 'Committer',
  'toolbar.search': 'Search',
  'toolbar.search.hint': 'Search commits',
  'toolbar.regex': 'Regular expression',
  'toolbar.matchCase': 'Match case',
  'toolbar.clearFilters': 'Clear',
  'toolbar.clearFilters.hint': 'Clear all filters',
  'toolbar.view': 'View',
  'toolbar.view.hint': 'View options',
  'toolbar.back': 'Back',
  'toolbar.back.hint': 'Back (Alt+Left)',
  'toolbar.forward': 'Forward',
  'toolbar.forward.hint': 'Forward (Alt+Right)',
  'toolbar.goTo': 'Go to…',
  'toolbar.goTo.hint': 'Go to a commit: hash, branch, tag or HEAD',
  'toolbar.refresh': 'Refresh',
  'toolbar.refresh.hint': 'Reload the log',
  'toolbar.fetch': 'Fetch',
  'toolbar.fetch.hint': 'Fetch all remotes and remove stale remote branches',
  'toolbar.goToCancel': 'Cancel',
  'toolbar.goToCancel.hint': 'Stop loading the log',

  // Number of commits at the end of the toolbar
  'status.loading': 'Loading…',
  'status.none': 'No commits',
  'status.commits': { one: '{count} commit', other: '{count} commits' },
  'status.commits.more': {
    one: '{count} commit (more on scroll)',
    other: '{count} commits (more on scroll)',
  },
  'status.commits.loading': {
    one: '{count} commit, loading…',
    other: '{count} commits, loading…',
  },
  'status.commits.searching': {
    one: '{count} commit, searching…',
    other: '{count} commits, searching…',
  },
  'status.commits.preliminary': {
    one: '{count} commit, preliminary order',
    other: '{count} commits, preliminary order',
  },

  // Commit list and detail area
  'list.columns': 'Columns',
  'detail.title': 'Commit details',
  'detail.resize': 'Resize the detail area',

  // Opening a log, errors of Git
  'open.folderMissing': 'The folder "{path}" does not exist.',
  'open.outsideRepository': '"{path}" is outside the repository "{repo}".',
  'open.noRepository': '"{path}" is not inside a Git repository.',
  'git.notFound': 'Git was not found. Install Git and make sure it is on the PATH.',
} as const satisfies Readonly<Record<string, Text>>;
