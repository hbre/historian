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
  'toolbar.range.both.hint': 'Beide Verläufe',
  'toolbar.range.exclude.hint': 'In {b}, nicht in {a}',
  'toolbar.range.symmetric.hint': 'In einem von beiden, nicht in beiden',
  'toolbar.swap': 'Die beiden Refs vertauschen',
  'toolbar.since': 'Von',
  'toolbar.since.hint': 'Commit-Datum, erster Tag (einschließlich)',
  'toolbar.until': 'Bis',
  'toolbar.until.hint': 'Commit-Datum, letzter Tag (einschließlich)',
  'toolbar.dateFormat': 'Das Datum muss die Form JJJJ-MM-TT haben: {date}',
  'toolbar.noSuchDay': 'Diesen Tag gibt es nicht: {date}',
  'toolbar.untilBeforeSince': '„Bis“ liegt vor „Von“',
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

  // View menu; the entries for the columns are also the menu of the list header
  'view.firstParent': 'Nur erster Eltern-Commit',
  'view.noMerges': 'Keine Merges',
  'view.labeledOnly': 'Nur Commits mit Branch oder Tag',
  'view.followRenames': 'Umbenennungen folgen',
  'view.label.branch': 'Lokale Branches anzeigen',
  'view.label.remote': 'Remote-Branches anzeigen',
  'view.label.tag': 'Tags anzeigen',
  'view.column.graph': 'Graph anzeigen',
  'view.column.author': 'Autor anzeigen',
  'view.column.date': 'Datum anzeigen',
  'view.column.hash': 'Hash anzeigen',
  'view.relativeDates': 'Relative Zeitangaben',
  'view.gravatar': 'Gravatar-Bilder',
  'view.resetColumns': 'Spalten zurücksetzen',

  // Commit list
  'list.commits': 'Commits',
  'list.workingTree': 'Änderungen im Arbeitsverzeichnis',
  'list.columns': 'Spalten',
  'list.column.graph': 'Graph',
  'list.column.message': 'Nachricht',
  'list.column.author': 'Autor',
  'list.column.date': 'Datum',
  'list.column.hash': 'Hash',
  'list.columnWidth.graph': 'Breite der Spalte „Graph“',
  'list.columnWidth.author': 'Breite der Spalte „Autor“',
  'list.columnWidth.date': 'Breite der Spalte „Datum“',
  'list.columnWidth.hash': 'Breite der Spalte „Hash“',

  // Instead of an empty list; `list.filter.*` are the entries of `{filters}`
  'list.empty.path': 'Keine Commits für „{path}“ gefunden.',
  'list.empty.repository': 'Dieses Repository hat noch keine Commits.',
  'list.empty.branch': 'Der aktuelle Branch hat noch keine Commits.',
  'list.empty.filtered': 'Kein Commit passt zu den aktiven Filtern: {filters}.',
  'list.empty.clear': '„Leeren“ entfernt die Filter.',
  'list.filter.currentBranch': 'aktueller Branch',
  'list.filter.range': 'Bereich {range}',
  'list.filter.refs': 'Branches {refs}',
  'list.filter.dates': 'Zeitraum',
  'list.filter.search': 'Suche „{text}“',
  'list.filter.firstParent': 'nur erster Eltern-Commit',
  'list.filter.noMerges': 'keine Merges',
  'list.filter.labeledOnly': 'nur Commits mit Branch oder Tag',

  // Detail area
  'detail.title': 'Details zum Commit',
  'detail.resize': 'Größe des Detailbereichs ändern',
  'detail.none': 'Einen Commit auswählen, um seine Details zu sehen.',
  'detail.loading': 'Wird geladen…',
  'detail.vsWorkingTree': 'Vergleich von {commit} mit dem Arbeitsverzeichnis',
  'detail.twoCommits': 'Vergleich von zwei Commits',
  'detail.from': 'Von',
  'detail.to': 'Bis',
  'detail.workingTree': 'Arbeitsverzeichnis',
  'detail.emptyTree': 'leerer Stand',
  'detail.commit': 'Commit',
  'detail.parents': 'Eltern',
  'detail.parents.hint': 'Zu {commit} gehen',
  'detail.author': 'Autor',
  'detail.date': 'Datum',
  'detail.committer': 'Committer',
  'detail.committed': 'Committet',
  'detail.mergeCommit': 'Merge-Commit: Änderungen gegenüber dem ersten Eltern-Commit',
  'detail.containedIn': 'Enthalten in',
  'detail.containedIn.show': 'Anzeigen',
  'detail.containedIn.show.hint': 'Die Branches und Tags auflisten, die diesen Commit enthalten',
  'detail.containedIn.branches': 'Branches: {refs}',
  'detail.containedIn.remotes': 'Remote-Branches: {refs}',
  'detail.containedIn.tags': 'Tags: {refs}',
  'detail.containedIn.none': 'Kein Branch oder Tag',
  'detail.files': 'Geänderte Dateien',
  'detail.files.count': { one: '{count} geänderte Datei', other: '{count} geänderte Dateien' },
  'detail.binary': 'binär',
  'detail.status.A': 'Hinzugefügt',
  'detail.status.M': 'Geändert',
  'detail.status.D': 'Gelöscht',
  'detail.status.R': 'Umbenannt',
  'detail.status.C': 'Kopiert',
  'detail.status.T': 'Typ geändert',
  'detail.status.U': 'Nicht gemergt',

  // Context menus of commits, ref badges and the working tree row
  'menu.compareWorkingTree': 'Mit Arbeitsverzeichnis vergleichen',
  'menu.copyHash': 'Hash kopieren',
  'menu.copyMessage': 'Nachricht kopieren',
  'menu.copyCommitInfo': 'Commit-Infos kopieren',
  'menu.compareCommit': 'Ganzen Commit extern vergleichen',
  'menu.compareSelected': 'Ausgewählte Commits extern vergleichen',
  'menu.compareWorkingTreeRow':
    'Arbeitsverzeichnis extern vergleichen (ohne nicht nachverfolgte Dateien)',
  'menu.checkoutDetached': 'Auschecken (getrennt)',
  'menu.newBranch': 'Neuer Branch hier…',
  'menu.newWorktree': 'Neuer Worktree hier…',
  'menu.cherryPick': {
    one: 'Cherry-Pick auf {branch}…',
    other: 'Cherry-Pick von {count} Commits auf {branch}…',
  },
  'menu.revert': { one: 'Revert…', other: 'Revert von {count} Commits…' },
  'menu.reset': 'Reset von {branch} auf diesen Commit…',
  'menu.newTag': 'Neues Tag hier…',
  'menu.showLogOf': 'Log von {ref} anzeigen',
  'menu.switchTo': 'Zu {branch} wechseln',
  'menu.switchTo.existing': 'Zu {branch} wechseln (vorhandener lokaler Branch)',
  'menu.switchTo.tracking': 'Zu {branch} wechseln (folgt {remoteBranch})',
  'menu.deleteBranch': 'Branch löschen…',
  'menu.pushTag': 'Tag pushen…',
  'menu.pushTag.remote': 'Tag zu {remote} pushen…',
  'menu.deleteTag': 'Tag löschen…',

  // Context menu of the file list
  'fileMenu.diffInternal': 'Diff (intern)',
  'fileMenu.diffExternal': 'Diff (extern)',
  'fileMenu.diffExternal.untracked':
    'Diff (extern): nicht verfügbar für nicht nachverfolgte Dateien',
  'fileMenu.open.commit': 'Datei in dieser Version öffnen',
  'fileMenu.open.workingTree': 'Datei im Arbeitsverzeichnis öffnen',
  'fileMenu.copyPath': 'Pfad kopieren',
  'fileMenu.log': 'Log dieser Datei anzeigen',
  'fileMenu.saveAs': 'Diese Version speichern unter…',
  'fileMenu.compareWorking': 'Mit Arbeitsdatei vergleichen',
  'fileMenu.openWorking': 'Arbeitsdatei öffnen',
  'fileMenu.reveal': 'Im Explorer anzeigen',

  // "Select…" of the branch filter and "Go to…"
  'refs.title': 'Log dieser Branches und Tags anzeigen',
  'refs.filter': 'Branches und Tags filtern',
  'refs.local': 'Lokale Branches',
  'refs.remote': 'Remote-Branches',
  'refs.tag': 'Tags',
  'goTo.title': 'Zu einem Commit gehen',
  'goTo.placeholder': 'Hash, Branch, Tag oder HEAD',
  'goTo.typed': 'Zu diesem Commit gehen',
  'goTo.head': 'Der ausgecheckte Commit',
  'goTo.progress': 'Log wird bis {commit} geladen…',
  'goTo.notInList':
    'Der Commit {commit} gehört mit dem aktuellen Filter und den Optionen der Ansicht nicht zur Liste.',

  // Opening a log: commands, links of `tgit` and `historian`, the view "Repositories"
  'open.showLog': 'Log anzeigen',
  'open.noFolder': 'Für das Log einen Ordner oder eine Datei eines Git-Repositorys öffnen.',
  'open.noFile': 'Für das Log eine lokale Datei oder einen lokalen Ordner auswählen.',
  'open.folderMissing': 'Der Ordner „{path}“ existiert nicht.',
  'open.outsideRepository': '„{path}“ liegt außerhalb des Repositorys „{repo}“.',
  'open.noRepository': '„{path}“ liegt nicht in einem Git-Repository.',
  'link.unknown': 'Historian kennt den Link „{link}“ nicht.',
  'link.encoding': 'Die Start-URI enthält eine ungültige Kodierung: „{text}“.',
  'link.duplicate': 'Der Parameter „{name}“ kommt in der Start-URI mehrfach vor.',
  'link.repo.missing': 'In der Start-URI fehlt der Parameter „repo“.',
  'link.repo.nul': 'Der Pfad des Repositorys enthält ein ungültiges NUL-Zeichen.',
  'link.repo.relative': 'Der Pfad des Repositorys „{path}“ ist nicht absolut.',
  'link.path.nul': 'Der Pfad enthält ein ungültiges NUL-Zeichen.',
  'link.path.absolute': 'Der Pfad „{path}“ muss relativ zum Repository sein.',
  'link.path.outside': 'Der Pfad „{path}“ führt aus dem Repository hinaus.',

  // Errors of Git calls
  'git.notFound':
    'Git wurde nicht gefunden. Git muss installiert und über den PATH erreichbar sein.',
  'git.notFound.difftool': 'Git wurde nicht gefunden.',
  'git.noExecutable': 'Git wurde nicht gefunden. Ist Git installiert und über den PATH erreichbar?',
  'git.noExecutable.path': 'Die Programmdatei von Git wurde nicht gefunden: {path}',
  'git.noDirectory': 'Der Arbeitsordner existiert nicht: {path}',
  'git.exitCode': 'Git ist mit dem Exitcode {code} fehlgeschlagen',
  'git.exitCode.difftool': 'Git wurde mit dem Exitcode {code} beendet.',
  'git.timeout': 'Zeitüberschreitung beim Git-Aufruf: {command}',
  'git.tooMuchOutput': 'Die Ausgabe von Git ist größer als {bytes} Bytes: {command}',
  'git.readFailed': 'Die Ausgabe von Git konnte nicht gelesen werden: {reason}',

  // Restricted Mode: one of the first three, then `restricted.howTo`
  'restricted.actions':
    'Aktionen, die das Repository ändern, sind im eingeschränkten Modus nicht verfügbar (der Arbeitsbereich ist nicht vertrauenswürdig, oder das Repository liegt außerhalb der Ordner des Arbeitsbereichs).',
  'restricted.workingTree':
    'Der Vergleich mit dem Arbeitsverzeichnis ist im eingeschränkten Modus nicht verfügbar (der Arbeitsbereich ist nicht vertrauenswürdig, oder das Repository liegt außerhalb der Ordner des Arbeitsbereichs).',
  'restricted.externalDiff':
    'Das externe Diff-Tool ist im eingeschränkten Modus nicht verfügbar (der Arbeitsbereich ist nicht vertrauenswürdig, oder das Repository liegt außerhalb der Ordner des Arbeitsbereichs).',
  'restricted.howTo': 'Zum Aktivieren den Ordner des Repositorys öffnen und ihm vertrauen.',
  'restricted.manageTrust': 'Arbeitsbereichsvertrauensstellung verwalten',
  'restricted.workingTree.app':
    'Der Vergleich mit dem Arbeitsverzeichnis ist in einem nicht vertrauenswürdigen Repository nicht verfügbar. Zum Aktivieren „Repository > Vertrauen ändern…“ wählen.',

  // Diffs and the actions of the file list; `diff.side.*` are in the title of the diff editor
  'diff.side.workingTree': 'Arbeitsverzeichnis',
  'diff.side.empty': 'leer',
  'diff.noTool':
    'Es ist kein externes Diff-Tool konfiguriert. Dafür „historian.externalDiffTool“ oder in Git „diff.tool“ setzen.',
  'diff.noTool.settings': 'Einstellungen öffnen',
  'diff.invalidTool': '„{tool}“ ist kein gültiger Name eines Diff-Tools.',
  'diff.externalFailed': 'Der externe Diff ist fehlgeschlagen: {reason}',
  'diff.externalUntracked':
    'Der externe Diff ist für nicht nachverfolgte Dateien nicht verfügbar: Git hat keine committete Version zum Vergleichen.',
  'file.deleted': '„{path}“ wurde gelöscht und existiert in dieser Version nicht.',
  'file.notInVersion': '„{path}“ existiert in dieser Version nicht.',
  'file.notInWorkingTree': '„{path}“ existiert im Arbeitsverzeichnis nicht.',
  'file.isFolder': '„{path}“ ist ein Ordner (Submodul); es gibt keine Datei zum Anzeigen.',
  'file.save': 'Speichern',
  'file.badAddress': 'Historian: Ungültige Adresse des Dokuments.',
  'file.noOpenLog':
    'Historian: Dieses Dokument wird nur angezeigt, wenn das Log von „{repo}“ offen ist.',

  // All actions that change the repository
  'action.busy': 'In diesem Repository läuft noch eine andere Git-Aktion.',
  'action.moreFiles': '… und {count} weitere',
  'action.untrackedInTheWay':
    'Nicht nachverfolgte Dateien würden überschrieben. Diese müssen zuerst verschoben oder gelöscht werden:',
  'action.ignoredInTheWay': 'Ignorierte Dateien würden überschrieben: {files}',
  'action.dirty':
    'Arbeitsverzeichnis oder Index enthalten Änderungen an nachverfolgten Dateien. Diese müssen zuerst committet oder gestasht werden.',
  'action.headMoved': 'Der aktuelle Branch hat sich inzwischen bewegt. Erneut versuchen.',
  'commit.unknown': '„{commit}“ ist kein Commit dieses Repositorys.',
  'commit.notFull': '„{commit}“ ist kein vollständiger Commit-Hash.',
  'commit.missing': 'Kein Commit: {refs}',
  'remote.none': 'Dieses Repository hat kein Remote.',
  'remote.unknown': 'Dieses Repository hat kein Remote namens „{remote}“.',
  'stash.failed': 'Der Stash ist fehlgeschlagen.',
  'stash.kept': 'Was bereits gestasht wurde, bleibt im Stash ({commit}) erhalten.',
  'stash.withoutIndex': 'Die Dateien sind wiederhergestellt, aber nicht, was davon gestaget war.',
  'stash.conflict':
    'Die Änderungen aus dem Stash stehen im Konflikt mit den Dateien im Arbeitsverzeichnis.',

  // Fetch, switch, branches
  'fetch.progress': 'Fetch für alle Remotes wird ausgeführt…',
  'fetch.refspec':
    'Fetch wird nicht ausgeführt: Die Refspec „{refspec}“ von „{remote}“ überschreibt lokale Branches oder Tags. Falls das beabsichtigt ist, Fetch im Terminal ausführen.',
  'switch.progress': 'Wechsel zu {target}…',
  'switch.wouldOverwrite': 'Beim Wechsel zu {target} würden lokale Änderungen überschrieben.',
  'switch.stash': 'Stashen, wechseln, wiederherstellen',
  'switch.stash.detail':
    '„Stashen, wechseln, wiederherstellen“ stasht alle Änderungen einschließlich nicht nachverfolgter Dateien, wechselt und stellt sie wieder her.',
  'switch.stashKept':
    'Der Wechsel zu {target} ist erfolgt, aber die Änderungen wurden nicht vollständig wiederhergestellt. Sie bleiben im Stash ({commit}) erhalten.',
  'switch.failedStashKept':
    'Die Änderungen wurden nicht vollständig wiederhergestellt; sie bleiben im Stash ({commit}) erhalten.',
  'branch.checkedOutElsewhere': '„{branch}“ ist im Worktree „{path}“ ausgecheckt.',
  'branch.missing': 'Es gibt keinen lokalen Branch „{branch}“.',
  'branch.missingRemote': 'Es gibt keinen Remote-Branch „{branch}“.',
  'branch.notRemote': '„{branch}“ ist kein Remote-Branch.',
  'branch.invalid': '„{branch}“ ist kein gültiger Branch-Name.',
  'branch.exists': 'Es gibt bereits einen Branch namens „{branch}“.',
  'branch.differsInCase':
    '„{branch}“ unterscheidet sich vom Branch „{other}“ nur in der Groß-/Kleinschreibung, was dieses Dateisystem nicht unterscheidet.',
  'branch.new.title': 'Neuer Branch auf {commit}',
  'branch.new.choose': 'Branch {branch} erstellen',
  'branch.new.switch': 'Erstellen und dorthin wechseln',
  'branch.new.stay': 'Erstellen, ohne zu wechseln',
  'branch.new.progress': '{branch} wird erstellt…',

  // "Delete branch…"
  'branch.delete.title': 'Branch löschen',
  'branch.delete.local': 'lokal: {branch}',
  'branch.delete.remote': 'remote: {branch}',
  'branch.delete.default': 'Standard-Branch',
  'branch.delete.progress': '{branch} wird gelöscht…',
  'branch.delete.current': '„{branch}“ ist der aktuelle Branch.',
  'branch.delete.bareHead': '„{branch}“ ist der HEAD-Branch des Bare-Repositorys.',
  'branch.delete.mainWorktree': '„{branch}“ ist im Haupt-Worktree „{path}“ ausgecheckt.',
  'branch.delete.severalWorktrees':
    '„{branch}“ ist in mehreren Worktrees ausgecheckt. Diese müssen zuerst entfernt werden.',
  'branch.delete.nothing': 'Es gibt nichts zu löschen.',
  'branch.delete.nothingSelected': 'Es ist nichts ausgewählt.',
  'branch.delete.changed': 'Die Branches haben sich inzwischen geändert. Erneut versuchen.',
  'branch.delete.localChanged': '„{branch}“ hat sich inzwischen geändert.',
  'branch.delete.remoteOnly':
    '„{remoteBranch}“ wurde auf dem Remote gelöscht, der lokale Branch „{branch}“ aber nicht:',
  'branch.delete.ambiguous': 'Es ist nicht eindeutig, für welchen Remote-Branch „{branch}“ steht.',
  'branch.delete.leaseRejected':
    '„{branch}“ auf „{remote}“ hat sich seit dem letzten Fetch bewegt. Fetch ausführen und erneut versuchen.',
  'branch.default': '„{branch}“ ist der Standard-Branch von „{remote}“.',
  'branch.default.ask':
    '„{branch}“ ist der Standard-Branch von „{remote}“. Auf dem Remote löschen?',
  'branch.default.delete': 'Standard-Branch löschen',
  'branch.unmerged': '„{branch}“ ist nicht vollständig gemergt.',
  'branch.unmerged.ask': '„{branch}“ ist nicht vollständig gemergt. Trotzdem löschen?',
  'branch.unmerged.askBoth':
    '„{branch}“ und „{remoteBranch}“ sind nicht vollständig gemergt. Trotzdem löschen?',
  'branch.unmerged.lost': {
    one: '{count} Commit wäre nicht mehr erreichbar.',
    other: '{count} Commits wären nicht mehr erreichbar.',
  },
  'branch.unmerged.nothingLost':
    'Alle Commits bleiben erreichbar: Andere Branches, Tags oder Worktrees enthalten sie noch.',
  'branch.unmerged.delete': 'Trotzdem löschen',

  // Worktrees
  'worktree.new.title': 'Neuer Worktree auf {commit}: Branch',
  'worktree.new.newBranch': 'Neuer Branch…',
  'worktree.new.creates': 'neuer lokaler Branch {branch}',
  'worktree.new.uses': 'verwendet den vorhandenen lokalen Branch {branch}',
  'worktree.new.usesOther':
    'verwendet den vorhandenen lokalen Branch {branch} auf {commit}, nicht diesen Commit',
  'worktree.new.branchName': 'Neuer Worktree: Name des neuen Branches',
  'worktree.new.folder': 'Neuer Worktree für {branch}: Ordner',
  'worktree.new.relativePath': 'Der Pfad muss absolut sein.',
  'worktree.new.progress': 'Worktree für {branch} wird erstellt…',
  'worktree.new.done': 'Worktree erstellt in {path}',
  'worktree.openInNewWindow': 'In neuem Fenster öffnen',
  'worktree.copyPath': 'Pfad kopieren',
  'worktree.open': 'Worktree öffnen',
  'worktree.none': 'Git listet keinen Worktree auf.',
  'worktree.relativePath': 'Der Pfad des Worktrees muss absolut sein: „{path}“',
  'worktree.unusable': '„{path}“ kann nicht als Ordner für einen Worktree verwendet werden.',
  'worktree.notEmpty': 'Der Ordner „{path}“ ist nicht leer.',
  'worktree.locked': 'Der Worktree „{path}“ ist gesperrt.',
  'worktree.contains': 'Der Worktree „{path}“ enthält einen weiteren: „{inner}“.',
  'worktree.inUse': '„{branch}“ ist in „{path}“ ausgecheckt.',
  'worktree.remove.ask': '„{branch}“ ist in „{path}“ ausgecheckt. Diesen Worktree entfernen?',
  'worktree.remove.ignored': 'Diese ignorierten Dateien werden mit ihm gelöscht:',
  'worktree.remove.button': 'Worktree entfernen',
  'worktree.remove.hasChanges': 'Der Worktree „{path}“ enthält Änderungen und wird nicht entfernt:',

  // Cherry-pick and revert
  'apply.title.cherry-pick': 'Cherry-Pick von {commit} auf {branch}',
  'apply.title.revert': 'Revert von {commit} auf {branch}',
  'apply.title.skipped':
    'Cherry-Pick von {commit} auf {branch} ({skipped} ist bereits in {branch} enthalten und wird ausgelassen)',
  'apply.titleMany.cherry-pick': {
    one: 'Cherry-Pick von {count} Commit auf {branch}',
    other: 'Cherry-Pick von {count} Commits auf {branch}',
  },
  'apply.titleMany.revert': {
    one: 'Revert von {count} Commit auf {branch}',
    other: 'Revert von {count} Commits auf {branch}',
  },
  'apply.mode.commit': 'Committen',
  'apply.mode.commit.detail': 'mit der Nachricht von Git',
  'apply.mode.recordOrigin': 'Committen und Herkunft vermerken',
  'apply.mode.recordOrigin.detail': 'ergänzt die Nachricht um „(cherry picked from commit …)“',
  'apply.mode.noCommit': 'Anwenden, ohne zu committen',
  'apply.mode.noCommit.detail':
    'in Index und Arbeitsverzeichnis; nur ohne Änderungen an nachverfolgten Dateien möglich',
  'apply.progress.cherry-pick': 'Cherry-Pick von {commit} wird ausgeführt…',
  'apply.progress.revert': 'Revert von {commit} wird ausgeführt…',
  'apply.progressMany.cherry-pick': {
    one: 'Cherry-Pick von {count} Commit wird ausgeführt…',
    other: 'Cherry-Pick von {count} Commits wird ausgeführt…',
  },
  'apply.progressMany.revert': {
    one: 'Revert von {count} Commit wird ausgeführt…',
    other: 'Revert von {count} Commits wird ausgeführt…',
  },
  'apply.done.cherry-pick': 'Cherry-Pick von {commits} auf {branch} ausgeführt.',
  'apply.done.revert': 'Revert von {commits} auf {branch} ausgeführt.',
  'apply.doneNoCommit.cherry-pick':
    'Cherry-Pick von {commits} auf Index und Arbeitsverzeichnis angewendet, ohne zu committen.',
  'apply.doneNoCommit.revert':
    'Revert von {commits} auf Index und Arbeitsverzeichnis angewendet, ohne zu committen.',
  'apply.unchanged.cherry-pick': 'Der Cherry-Pick von {commits} hat nichts geändert.',
  'apply.unchanged.revert': 'Der Revert von {commits} hat nichts geändert.',
  'apply.skipped': {
    one: '{commits} war bereits in {branch} enthalten.',
    other: '{commits} waren bereits in {branch} enthalten.',
  },
  'apply.nothingToDo': {
    one: 'Der Commit ist bereits in {branch} enthalten; es wird kein Cherry-Pick ausgeführt.',
    other: 'Beide Commits sind bereits in {branch} enthalten; es wird kein Cherry-Pick ausgeführt.',
  },
  'apply.alreadyOnBranch': {
    one: 'Der Commit ist bereits im aktuellen Branch enthalten.',
    other: 'Die Commits sind bereits im aktuellen Branch enthalten.',
  },
  'apply.selectCommits': 'Einen oder zwei Commits auswählen.',
  'apply.noOrigin': 'Ein Revert vermerkt keine Herkunft.',
  'apply.notRestored':
    'Die bisher angewendeten Änderungen konnten nicht entfernt werden und sind möglicherweise noch gestaget. Das Arbeitsverzeichnis prüfen.',

  // Confirmations of cherry-pick and revert
  'apply.merge': {
    one: '{commits} ist ein Merge-Commit.',
    other: '{commits} sind Merge-Commits.',
  },
  'apply.merge.ask.cherry-pick':
    'Cherry-Pick der Änderungen gegenüber dem ersten Eltern-Commit ausführen?',
  'apply.merge.ask.revert': 'Revert der Änderungen gegenüber dem ersten Eltern-Commit ausführen?',
  'apply.merge.detail.cherry-pick':
    'Angewendet werden die Änderungen, die der Merge in seinen ersten Eltern-Commit gebracht hat.',
  'apply.merge.detail.revert':
    'Ein späterer Merge desselben Branches bringt diese Änderungen nicht zurück; dafür wäre ein weiterer Revert nötig (Revert des Reverts).',
  'apply.merge.button.cherry-pick': 'Cherry-Pick',
  'apply.merge.button.revert': 'Revert',
  'apply.merge.unconfirmed':
    'Ein Merge-Commit wird gegenüber seinem ersten Eltern-Commit angewendet. Das muss bestätigt werden.',
  'apply.notOnBranch.ask': {
    one: '{commits} ist nicht in {branch} enthalten. Revert trotzdem ausführen?',
    other: '{commits} sind nicht in {branch} enthalten. Revert trotzdem ausführen?',
  },
  'apply.notOnBranch.detail': 'Die Umkehrung der Änderungen wird auf {branch} angewendet.',
  'apply.notOnBranch.button': 'Revert trotzdem ausführen',
  'apply.notOnBranch.unconfirmed':
    'Der Commit ist nicht im aktuellen Branch enthalten. Das muss bestätigt werden.',

  // A cherry-pick or revert that stopped; `apply.*.next` is followed by a list of files
  'apply.conflict.cherry-pick': 'Der Cherry-Pick wurde wegen Konflikten angehalten.',
  'apply.conflict.revert': 'Der Revert wurde wegen Konflikten angehalten.',
  'apply.conflict.next':
    'Die Konflikte lösen und dann fortsetzen, diesen Commit überspringen oder abbrechen:',
  'apply.empty.cherry-pick': 'Der Cherry-Pick würde nichts ändern.',
  'apply.empty.revert': 'Der Revert würde nichts ändern.',
  'apply.empty.next.cherry-pick': 'Diesen Commit überspringen oder den Cherry-Pick abbrechen.',
  'apply.empty.next.revert': 'Diesen Commit überspringen oder den Revert abbrechen.',
  'apply.unresolved': {
    one: '{count} Datei hat noch ungelöste Konflikte.',
    other: '{count} Dateien haben noch ungelöste Konflikte.',
  },
  'apply.unresolved.next': 'Die Konflikte lösen, die Dateien stagen und dann fortsetzen:',

  // "Undo" after conflicts without committing
  'undo.button': 'Rückgängig machen',
  'undo.conflict.cherry-pick':
    'Der Cherry-Pick hat Konflikte. Er lässt sich weder fortsetzen noch abbrechen, nur rückgängig machen.',
  'undo.conflict.revert':
    'Der Revert hat Konflikte. Er lässt sich weder fortsetzen noch abbrechen, nur rückgängig machen.',
  'undo.next': 'Die Konflikte in der Quellcodeverwaltung lösen oder alles rückgängig machen:',
  'undo.ask.cherry-pick': 'Den Cherry-Pick rückgängig machen?',
  'undo.ask.revert': 'Den Revert rückgängig machen?',
  'undo.detail.cherry-pick':
    'Die Änderungen des Cherry-Picks in diesen Dateien werden verworfen, einschließlich der eigenen Konfliktlösungen:',
  'undo.detail.revert':
    'Die Änderungen des Reverts in diesen Dateien werden verworfen, einschließlich der eigenen Konfliktlösungen:',
  'undo.progress.cherry-pick': 'Der Cherry-Pick wird rückgängig gemacht…',
  'undo.progress.revert': 'Der Revert wird rückgängig gemacht…',
  'undo.done.cherry-pick': 'Der Cherry-Pick wurde rückgängig gemacht.',
  'undo.done.revert': 'Der Revert wurde rückgängig gemacht.',
  'undo.nothing': 'Es gibt nichts rückgängig zu machen.',
  'undo.otherChanges':
    'Beim Rückgängigmachen würden auch gestagete Änderungen verworfen, die nicht von dieser Aktion stammen: {files}. Diese müssen zuerst committet oder aus dem Index genommen werden.',

  // The bar of an operation in progress, and its buttons (also in notifications)
  'operation.inProgress.cherry-pick': 'Ein Cherry-Pick ist nicht abgeschlossen.',
  'operation.inProgress.revert': 'Ein Revert ist nicht abgeschlossen.',
  'operation.inProgress.merge': 'Ein Merge ist nicht abgeschlossen.',
  'operation.inProgress.rebase': 'Ein Rebase ist nicht abgeschlossen.',
  'operation.unresolved': {
    one: '{count} Datei hat ungelöste Konflikte.',
    other: '{count} Dateien haben ungelöste Konflikte.',
  },
  'operation.blocks':
    'Bis er abgeschlossen ist, sind Cherry-Pick, Revert und Reset nicht verfügbar.',
  'operation.openScm': 'Quellcodeverwaltung öffnen',
  'operation.openScm.hint': 'Die Konflikte in der Quellcodeverwaltung lösen',
  'operation.continue': 'Fortsetzen',
  'operation.continue.hint':
    'Die gelösten Änderungen committen (nicht möglich, solange Dateien ungelöst sind)',
  'operation.skip': 'Überspringen',
  'operation.skip.hint': 'Den aktuellen Commit auslassen',
  'operation.abort': 'Abbrechen',
  'operation.abort.hint.cherry-pick': 'Zum Zustand vor dem Cherry-Pick zurückkehren',
  'operation.abort.hint.revert': 'Zum Zustand vor dem Revert zurückkehren',
  'operation.unavailable.restricted':
    '„Fortsetzen“, „Überspringen“ und „Abbrechen“ sind im eingeschränkten Modus nicht verfügbar.',
  'operation.unavailable.restricted.hint': '(im eingeschränkten Modus nicht verfügbar)',
  'operation.unavailable.app':
    '„Fortsetzen“, „Überspringen“ und „Abbrechen“ sind in der App noch nicht verfügbar.',
  'operation.unavailable.app.hint': '(in der App noch nicht verfügbar)',

  // "Continue", "Skip" and "Abort"
  'operation.none': 'Es gibt keinen offenen Cherry-Pick oder Revert.',
  'operation.finishFirst': 'Er muss zuerst abgeschlossen oder abgebrochen werden.',
  'operation.finishElsewhere':
    'Er muss mit Git oder in der Quellcodeverwaltung abgeschlossen oder abgebrochen werden.',
  'operation.notOurs.merge':
    'Ein Merge ist nicht abgeschlossen; er muss in der Quellcodeverwaltung oder im Terminal beendet werden.',
  'operation.notOurs.rebase':
    'Ein Rebase ist nicht abgeschlossen; er muss in der Quellcodeverwaltung oder im Terminal beendet werden.',
  'operation.stillInProgress.cherry-pick': 'Ein Cherry-Pick ist noch nicht abgeschlossen.',
  'operation.stillInProgress.revert': 'Ein Revert ist noch nicht abgeschlossen.',
  'operation.stillInProgress.merge': 'Ein Merge ist noch nicht abgeschlossen.',
  'operation.stillInProgress.rebase': 'Ein Rebase ist noch nicht abgeschlossen.',
  'operation.continue.progress.cherry-pick': 'Der Cherry-Pick wird fortgesetzt…',
  'operation.continue.progress.revert': 'Der Revert wird fortgesetzt…',
  'operation.continue.done.cherry-pick': 'Der Cherry-Pick ist abgeschlossen.',
  'operation.continue.done.revert': 'Der Revert ist abgeschlossen.',
  'operation.skip.progress': 'Der Commit wird übersprungen…',
  'operation.skip.done.cherry-pick': 'Commit übersprungen; der Cherry-Pick ist abgeschlossen.',
  'operation.skip.done.revert': 'Commit übersprungen; der Revert ist abgeschlossen.',
  'operation.abort.progress.cherry-pick': 'Der Cherry-Pick wird abgebrochen…',
  'operation.abort.progress.revert': 'Der Revert wird abgebrochen…',
  'operation.abort.done.cherry-pick': 'Der Cherry-Pick wurde abgebrochen.',
  'operation.abort.done.revert': 'Der Revert wurde abgebrochen.',
  'operation.abort.ask.cherry-pick': 'Den Cherry-Pick abbrechen?',
  'operation.abort.ask.revert': 'Den Revert abbrechen?',
  'operation.abort.button.cherry-pick': 'Cherry-Pick abbrechen',
  'operation.abort.button.revert': 'Revert abbrechen',
  'operation.abort.detail.cherry-pick':
    'Damit wird der Zustand vor Beginn des Cherry-Picks wiederhergestellt.',
  'operation.abort.detail.revert':
    'Damit wird der Zustand vor Beginn des Reverts wiederhergestellt.',
  'operation.abort.lostCommits.cherry-pick': {
    one: '{count} Commit, den der Cherry-Pick bisher erstellt hat, wird verworfen.',
    other: '{count} Commits, die der Cherry-Pick bisher erstellt hat, werden verworfen.',
  },
  'operation.abort.lostCommits.revert': {
    one: '{count} Commit, den der Revert bisher erstellt hat, wird verworfen.',
    other: '{count} Commits, die der Revert bisher erstellt hat, werden verworfen.',
  },
  'operation.abort.lostFiles':
    'Die Änderungen in diesen Dateien werden verworfen, einschließlich der eigenen Konfliktlösungen:',

  // Reset
  'reset.title': 'Reset von {branch} auf {commit}',
  'reset.mode.mixed': 'Mixed',
  'reset.mode.mixed.detail': 'Standard: Arbeitsverzeichnis behalten, Index zurücksetzen',
  'reset.mode.soft': 'Soft',
  'reset.mode.soft.detail': 'Index und Arbeitsverzeichnis behalten',
  'reset.mode.hard': 'Hard',
  'reset.mode.hard.detail': 'alle Änderungen an nachverfolgten Dateien verwerfen',
  'reset.progress': 'Reset von {branch} wird ausgeführt…',
  'reset.changed': 'Das Repository hat sich seit der letzten Bestätigung geändert.',
  'reset.ask': 'Reset von {branch} auf {commit} ({mode}) ausführen? Dabei gehen Daten verloren.',
  'reset.lostCommits': {
    one: '{count} Commit ist danach über keinen Branch und kein Tag mehr erreichbar.',
    other: '{count} Commits sind danach über keinen Branch und kein Tag mehr erreichbar.',
  },
  'reset.lostFiles.hard': {
    one: '{count} Datei verliert ihren Inhalt:',
    other: '{count} Dateien verlieren ihren Inhalt:',
  },
  'reset.lostFiles.mixed': {
    one: '{count} Datei verliert ihren gestageten Inhalt:',
    other: '{count} Dateien verlieren ihren gestageten Inhalt:',
  },
  'reset.stash.detail':
    '„Stash, dann Reset“ stasht zuerst die Änderungen an nachverfolgten Dateien und die nicht nachverfolgten Dateien und behält den Stash.',
  'reset.stash.mixed':
    'Anders als bei einem einfachen Mixed-Reset sind diese Änderungen danach nicht mehr im Arbeitsverzeichnis, sondern im Stash.',
  'reset.stash.lostAnyway': {
    one: 'Ignorierte Dateien und verschachtelte Repositorys werden nicht gestasht; diese {count} Datei geht trotzdem verloren:',
    other:
      'Ignorierte Dateien und verschachtelte Repositorys werden nicht gestasht; diese {count} Dateien gehen trotzdem verloren:',
  },
  'reset.button': 'Reset',
  'reset.stash.button': 'Stash, dann Reset',
  'reset.done': 'Reset ({mode}) ausgeführt: {branch} von {from} auf {to}.',
  'reset.done.stash': 'Die Änderungen bleiben im Stash ({commit}) erhalten.',
  'reset.copyOldHash': 'Alten Hash kopieren',
  'reset.unconfirmed':
    'Beim Reset gehen Daten verloren (Commits: {commits}, Dateien: {files}). Das muss bestätigt werden.',
  'reset.unknownMode': 'Unbekannter Reset-Modus: {mode}',
  'reset.unresolved': {
    one: '{count} Datei hat ungelöste Konflikte.',
    other: '{count} Dateien haben ungelöste Konflikte.',
  },
  'reset.unresolved.soft':
    'Ein Soft-Reset behält den Index, kann Konflikte darin aber nicht behalten; sie müssen zuerst gelöst werden.',
  'reset.unresolved.stash':
    'Ein Stash kann Konflikte nicht aufnehmen; sie müssen zuerst gelöst werden.',
  'reset.stashFailed': 'Der Stash ist fehlgeschlagen; es wurde kein Reset ausgeführt.',
  'reset.stashIncomplete':
    'Der Stash hat nicht alle Änderungen aufgenommen, daher wurde kein Reset ausgeführt.',
  'reset.failedStashKept':
    'Der Reset ist fehlgeschlagen. Die Änderungen bleiben im Stash ({commit}) erhalten.',

  // Tags
  'tag.new.name': 'Neues Tag auf {commit}: Name',
  'tag.new.message': 'Tag {tag}: Nachricht (leer lassen für ein Lightweight-Tag)',
  'tag.new.progress': 'Das Tag {tag} wird erstellt…',
  'tag.new.done': 'Das Tag {tag} wurde auf {commit} erstellt.',
  'tag.new.done.annotated': 'Das annotierte Tag {tag} wurde auf {commit} erstellt.',
  'tag.push.button': 'Tag pushen…',
  'tag.push.button.remote': 'Zu {remote} pushen',
  'tag.push.title': 'Tag {tag} pushen zu',
  'tag.push.progress': '{tag} wird zu {remote} gepusht…',
  'tag.push.done': '{tag} wurde zu {remote} gepusht.',
  'tag.push.upToDate': '{tag} ist bereits auf {remote}.',
  'tag.push.localKept': 'Das Tag {tag} wurde lokal erstellt und bleibt erhalten.',
  'tag.invalid': '„{tag}“ ist kein gültiger Tag-Name.',
  'tag.exists': 'Das Tag „{tag}“ gibt es bereits.',
  'tag.missing': 'Es gibt kein Tag „{tag}“.',
  'tag.notCreated': 'Das Tag „{tag}“ wurde nicht erstellt.',
  'tag.outdated':
    'Das Tag {tag} hat sich geändert, seit die Liste geladen wurde. Zuerst die Liste aktualisieren.',
  'tag.changed': 'Das Tag „{tag}“ hat sich inzwischen geändert. Erneut versuchen.',
  'tag.remoteDiffers':
    '„{tag}“ auf „{remote}“ zeigt auf ein anderes Objekt und wird nicht überschrieben.',
  'tag.remoteChanged':
    '„{tag}“ auf „{remote}“ hat sich seit der Abfrage geändert. Erneut versuchen.',
  'tag.delete.lookup': '{tag} wird auf den Remotes gesucht…',
  'tag.delete.title': 'Tag {tag} löschen',
  'tag.delete.title.unknown': 'Tag {tag} löschen (nicht abfragbar: {remotes})',
  'tag.delete.local': 'lokal: {tag}',
  'tag.delete.remote': '{tag} auf {remote}',
  'tag.delete.otherObject': 'anderes Objekt als das lokale Tag',
  'tag.delete.nowhere': 'Das Tag {tag} gibt es weder lokal noch auf einem Remote.',
  'tag.delete.nowhere.unknown':
    'Das Tag {tag} gibt es weder lokal noch auf einem Remote (nicht abfragbar: {remotes}).',
  'tag.delete.ask.local': 'Das Tag {tag} lokal löschen?',
  'tag.delete.ask.remote': 'Das Tag {tag} auf {remotes} löschen?',
  'tag.delete.ask.both': 'Das Tag {tag} lokal und auf {remotes} löschen?',
  'tag.delete.lost': {
    one: '{count} Commit ist nur über dieses Tag erreichbar und danach nicht mehr.',
    other: '{count} Commits sind nur über dieses Tag erreichbar und danach nicht mehr.',
  },
  'tag.delete.onRemote':
    'Ein auf einem Remote gelöschtes Tag ist für alle weg, die dieses Remote verwenden.',
  'tag.delete.notAsked': 'Nicht abgefragt: {remotes}',
  'tag.delete.button': 'Tag löschen',
  'tag.delete.progress': 'Das Tag {tag} wird gelöscht…',
  'tag.delete.done.local': 'Das Tag {tag} wurde lokal gelöscht.',
  'tag.delete.done.remote': 'Das Tag {tag} wurde auf {remotes} gelöscht.',
  'tag.delete.done.both': 'Das Tag {tag} wurde lokal und auf {remotes} gelöscht.',
  'tag.delete.nothingSelected': 'Es ist nichts zum Löschen ausgewählt.',
  'tag.delete.localChanged':
    'Das lokale Tag „{tag}“ wurde nicht gelöscht; es hat sich inzwischen geändert.',
  'tag.delete.localChanged.remotes': 'Auf {remotes} wurde es gelöscht.',
  'tag.delete.failed': '„{tag}“ konnte auf „{remote}“ nicht gelöscht werden.',
  'tag.delete.failed.remotes': 'Auf {remotes} wurde es bereits gelöscht.',

  // The standalone app; its windows use the texts above as well
  'app.notAvailable': 'Das ist in der App noch nicht verfügbar.',
  'app.notTrusted': 'Das Repository ist nicht vertrauenswürdig: {path}',
  'app.changeTrust.noWindow':
    'Das Log des Repositorys nach vorn holen und dann erneut „Vertrauen ändern…“ wählen.',

  // Start window of the app
  'start.browse': 'Ordner öffnen…',
  'start.favorites': 'Favoriten',
  'start.recent': 'Zuletzt geöffnet',
  'start.favorite.add': 'Zu den Favoriten hinzufügen',
  'start.favorite.remove': 'Aus den Favoriten entfernen',

  // Quick pick of the app
  'quickPick.ok': 'OK',
  'quickPick.cancel': 'Abbrechen',
  'quickPick.selected': '{count} ausgewählt',
  'quickPick.more': 'Weitere Einträge: {count}; zum Eingrenzen der Liste tippen',
  'quickPick.none': 'Keine passenden Einträge',

  // Diff window of the app
  'diffWindow.previous.hint': 'Vorherige Änderung (Umschalt+F7)',
  'diffWindow.next.hint': 'Nächste Änderung (F7)',
  'diffWindow.inline': 'Inline',
  'diffWindow.inline.hint': 'Eine Spalte statt zwei',
  'diffWindow.binary': 'Das ist eine Binärdatei; sie kann nicht als Text angezeigt werden.',

  // Settings window of the app
  'settings.title': 'Einstellungen',
  'settings.noTool':
    'Es ist kein externes Diff-Tool konfiguriert. Unten eines auswählen und dann den Diff erneut öffnen.',
  'settings.appearance': 'Darstellung',
  'settings.language': 'Sprache',
  'settings.language.auto': 'Wie im System',
  'settings.theme': 'Farbschema',
  'settings.theme.system': 'Wie im System',
  'settings.theme.light': 'Hell',
  'settings.theme.dark': 'Dunkel',
  'settings.fontFamily': 'Schrift',
  'settings.fontFamily.default': 'Systemschrift',
  'settings.fontSize': 'Schriftgröße',
  'settings.editorFontFamily': 'Code-Schrift',
  'settings.editorFontFamily.default': 'Nichtproportionale Systemschrift',
  'settings.editorFontFamily.note': 'Für Diffs und Hashes.',
  'settings.editorFontSize': 'Größe der Code-Schrift',
  'settings.diff': 'Diff',
  'settings.defaultDiff': 'Doppelklick öffnet',
  'settings.defaultDiff.internal': 'Diff-Fenster von Historian',
  'settings.defaultDiff.external': 'Externes Diff-Tool',
  'settings.externalDiffTool': 'Externes Diff-Tool',
  'settings.externalDiffTool.git': 'Aus der Git-Konfiguration',
  'settings.externalDiffTool.git.tool': 'Aus der Git-Konfiguration ({tool})',
  'settings.externalDiffTool.git.none': 'Aus der Git-Konfiguration (keines)',
  'settings.externalDiffTool.definedInGit': '{tool} (in Git definiert)',
  'settings.externalDiffTool.notFound': '{tool} (nicht gefunden)',
  'settings.externalDiffTool.noneFound': 'Auf diesem Computer wurde kein Diff-Tool gefunden.',
  'settings.externalDiffTool.filesOnly': 'Vergleicht einzelne Dateien, keine ganzen Commits.',
  'settings.log': 'Log',
  'settings.pageSize': 'Commits pro Block',
  'settings.pageSize.note': 'Für Logs, die ab jetzt geöffnet werden.',
  'settings.badFont': 'Namen von Schriften, durch Kommas getrennt',
  'settings.badNumber': 'Eine ganze Zahl von {min} bis {max}',

  // Used by Rust (src-tauri/): menu bar of the app, in the words of macOS
  'native.menu.about': 'Über Historian',
  'native.menu.settings': 'Einstellungen…',
  'native.menu.services': 'Dienste',
  'native.menu.hide': 'Historian ausblenden',
  'native.menu.hideOthers': 'Andere ausblenden',
  'native.menu.quit': 'Historian beenden',
  'native.menu.file': 'Ablage',
  'native.menu.open': 'Repository öffnen…',
  'native.menu.openRecent': 'Benutzte Repositories',
  'native.menu.addFavorite': 'Zu den Favoriten hinzufügen',
  'native.menu.removeFavorite': 'Aus den Favoriten entfernen',
  'native.menu.closeWindow': 'Fenster schließen',
  'native.menu.edit': 'Bearbeiten',
  'native.menu.undo': 'Widerrufen',
  'native.menu.redo': 'Wiederholen',
  'native.menu.cut': 'Ausschneiden',
  'native.menu.copy': 'Kopieren',
  'native.menu.paste': 'Einsetzen',
  'native.menu.selectAll': 'Alles auswählen',
  'native.menu.view': 'Darstellung',
  'native.menu.actualSize': 'Originalgröße',
  'native.menu.zoomIn': 'Vergrößern',
  'native.menu.zoomOut': 'Verkleinern',
  'native.menu.fullScreen': 'Vollbildmodus',
  'native.menu.window': 'Fenster',
  'native.menu.minimize': 'Im Dock ablegen',
  'native.menu.maximize': 'Zoomen',
  'native.menu.help': 'Hilfe',
  'native.menu.repository': 'Repository',
  'native.menu.changeTrust': 'Vertrauen ändern…',

  // Used by Rust: dialogs and errors
  'native.trust.title': 'Diesem Repository vertrauen?',
  'native.trust.message':
    '{path}\n\nGit kann Befehle ausführen, die in einem Repository konfiguriert sind, zum Beispiel Filter und Diff-Tools. Dem Repository nur vertrauen, wenn seine Herkunft bekannt ist; die Antwort wird für diesen Ordner gespeichert.\n\nOhne Vertrauen bleiben das Log und die Diffs zwischen Commits sichtbar, nicht aber die Änderungen im Arbeitsverzeichnis und der externe Diff.',
  'native.trust.yes': 'Vertrauen',
  'native.trust.no': 'Nicht vertrauen',
  'native.trust.notStored': 'Die Antwort konnte nicht gespeichert werden: {reason}',
  'native.settings.notStored': 'Die Einstellungen konnten nicht gespeichert werden: {reason}',
  'native.folder.title': 'Git-Repository öffnen',
  'native.file.unreadable': '„{path}“ kann nicht gelesen werden: {reason}',
  'native.file.notRegular': '„{path}“ kann nicht gelesen werden: Es ist keine reguläre Datei.',
  'native.file.tooLarge': '„{path}“ kann nicht gelesen werden: Die Datei ist größer als {size} MB.',
  'native.file.notChosen': '„{path}“ wurde in keinem Dialog ausgewählt.',
};
