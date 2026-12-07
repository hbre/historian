# DESIGN: Historian (MVP)

Bezug: [SPEC.md](SPEC.md). Dieses Dokument legt Architektur, Module, Schnittstellen und Datenformate fest. Abweichungen bei der Umsetzung werden hier nachgetragen.

## Technologie

| Bereich           | Wahl                                                               | Begründung                                                       |
| ----------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Sprache           | TypeScript (strict)                                                | Standard für VS-Code-Extensions                                  |
| Bundler           | esbuild                                                            | Schnell, zwei Bundles (Extension + Webview)                      |
| Webview-UI        | Vanilla TS + DOM, kein Framework                                   | Klein, volle Kontrolle über Virtualisierung, kein Build-Overhead |
| Graph-Rendering   | Ein `<canvas>` pro sichtbarem Zeilenblock bzw. SVG pro Zeile       | Siehe Abschnitt Graph                                            |
| Git-Zugriff       | `git` CLI über `child_process.execFile`                            | Robust, verhält sich exakt wie Git, kein natives Modul           |
| Unit-Tests        | Vitest                                                             | Schnell, TS ohne Extra-Setup, für reine Logik ohne VS Code       |
| Integrationstests | `@vscode/test-cli` + `@vscode/test-electron`                       | Extension-Host mit echtem VS Code                                |
| Lint/Format       | ESLint (typescript-eslint) + Prettier, als lokale pre-commit-Hooks | Einheitlich mit dem restlichen pre-commit-Setup                  |
| Paketierung       | `@vscode/vsce`                                                     | `.vsix` für lokale Installation                                  |

## Architektur

```
 Terminal                VS Code Extension Host                       Webview (Panel)
 ────────                ──────────────────────                       ───────────────
 bin/tgit ──open URI──▶  UriHandler ─┐
                         Commands ───┼─▶ LaunchService ─▶ PanelManager ─▶ LogPanel ◀──postMessage──▶ main.ts
                         Activation ─┘   (globalState-       │               │                         ├─ CommitList (virtualisiert)
                                          Aufträge)          │               │                         ├─ GraphRenderer
                                                             │               ▼                         ├─ DetailView / FileList
                                                             │          GitService ──execFile──▶ git    └─ ContextMenus
                                                             │               │
                                                             │          DiffService ─▶ vscode.diff / git difftool
                                                             ▼
                                                        GitContentProvider (Schema historian-git:)
```

Grundsätze:

- **Reine Logik ohne `vscode`-Import** (`src/core/`): Parser, Graph-Layout, URI-Parsing, Auftrags-Logik, Kommandozeilen-Bau. Diese Teile sind vollständig per Vitest testbar.
- **VS-Code-Adapter** (`src/vscode/`): dünne Schichten, die `core` mit der VS-Code-API verbinden.
- **Webview** (`src/webview/`): eigenes Bundle, kennt nur das Nachrichtenprotokoll (`src/shared/protocol.ts`).

## Verzeichnisstruktur

```
bin/tgit                     Shell-Skript (zsh/bash-kompatibel, POSIX sh)
src/
  extension.ts               activate/deactivate, Registrierung
  shared/
    protocol.ts              Nachrichtentypen Extension ⇄ Webview
    types.ts                 Commit, Ref, FileChange, GraphRow …
  core/
    gitArgs.ts               Bau aller git-Argumentlisten
    logParser.ts             Parser für git log Ausgabe
    diffTreeParser.ts        Parser für --name-status -z Ausgabe
    refParser.ts             Parser für %D / for-each-ref
    graphLayout.ts           Lane-Zuweisung (inkrementell)
    launchRequest.ts         URI-Parsing, Auftrag, Ablauf, Workspace-Matching
    exec.ts                  Interface Runner + Fehlerklassen (ohne Node-spezifisches)
  vscode/
    gitService.ts            Runner-Implementierung (execFile), Repo-Erkennung
    uriHandler.ts
    launchService.ts         globalState, openFolder, Auftrags-Ausführung
    panelManager.ts          ein Panel pro (repo, path)
    logPanel.ts              Webview-Host, Message-Routing
    diffService.ts           intern/extern
    gitContentProvider.ts    historian-git:<repo>?ref=<sha>&path=<p>
    config.ts                Einstellungen typisiert lesen
  webview/
    main.ts
    state.ts
    commitList.ts
    graphRenderer.ts
    detailView.ts
    contextMenu.ts
    styles.css
test/
  unit/                      Vitest, *.test.ts
  fixtures/                  aufgezeichnete git-Ausgaben + Skript zum Erzeugen von Test-Repos
  integration/               @vscode/test-electron
docs/
```

## Datenmodell (`src/shared/types.ts`)

```ts
export interface Commit {
  hash: string;          // 40 Zeichen
  parents: string[];     // 0..n
  author: string;
  authorEmail: string;
  authorDate: number;    // Unix-Sekunden
  subject: string;
  refs: Ref[];
}

export type RefKind = 'head' | 'branch' | 'remote' | 'tag' | 'stash';
export interface Ref { kind: RefKind; name: string; isCurrent?: boolean }

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';
export interface FileChange {
  status: ChangeStatus;
  path: string;
  oldPath?: string;      // bei R/C
  similarity?: number;   // bei R/C
}

export interface GraphRow {
  lane: number;               // Spalte des Commit-Punkts
  color: number;              // Farbindex
  lines: GraphLine[];         // Liniensegmente in dieser Zeile
}
export interface GraphLine { fromLane: number; toLane: number; color: number; kind: 'top' | 'bottom' }

// Felder entsprechen dem show-Format der Tabelle „Git-Aufrufe“ (T01 ergänzt)
export interface CommitDetails {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorDate: number;    // Unix-Sekunden
  committer: string;
  committerEmail: string;
  committerDate: number; // Unix-Sekunden
  body: string;          // vollständige Message (%B)
}
```

## Git-Aufrufe (`src/core/gitArgs.ts`)

Alle Aufrufe ohne Shell, mit `-c core.quotepath=off -c color.ui=never` und `--no-pager`-Äquivalent (`execFile` liefert ohnehin kein TTY).

| Zweck                     | Argumente                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo-Root                 | `rev-parse --show-toplevel`                                                                                                                 |
| Log-Block                 | `log --all\|<HEAD> --topo-order --date-order? -z --format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s --skip=<n> --max-count=500 [-- <path>]` |
| Dateien eines Commits     | `diff-tree -r -z --name-status -M --root --no-commit-id <sha>` (Merge: `<sha>^1 <sha>`)                                                     |
| Zwei Commits              | `diff -z --name-status -M <a> <b>`                                                                                                          |
| Commit ↔ Working Tree     | `diff -z --name-status -M <sha>` (plus untracked nicht im MVP)                                                                              |
| Commit-Details            | `show -s -z --format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B <sha>`                                                        |
| Dateiinhalt               | `show <sha>:<path>`                                                                                                                         |
| Diff-Tool ermitteln       | `config --get diff.tool`                                                                                                                    |
| Externer Datei-Diff       | `difftool --no-prompt [--tool=<t>] <a> <b> -- <path>`                                                                                       |
| Externer Verzeichnis-Diff | `difftool --dir-diff --no-prompt [--tool=<t>] <a> <b>`                                                                                      |

Feldtrenner `%x1f` (Unit Separator), Datensatztrenner `\0` über `-z`. `--skip` ist für sehr große Repos langsam; Alternative (später): Stream mit `git log` ohne `--max-count`, Ausgabe zeilenweise lesen und nach Bedarf pausieren. Für den MVP reicht `--skip` mit Blöcken von 500, gemessen in T13.

Leerer Baum für den Root-Commit: `4b825dc642cb6eb9a060e54bf8d69288fbee4904` bzw. `git hash-object -t tree /dev/null`; `diff-tree --root` deckt die Dateiliste ab, für den Diff-Inhalt wird die linke Seite leer geliefert.

## Graph-Layout (`src/core/graphLayout.ts`)

Inkrementeller Algorithmus, damit nachgeladene Blöcke den Zustand fortsetzen:

- Zustand: `lanes: (string | null)[]`, jede Lane erwartet einen bestimmten Commit-Hash als nächsten.
- Für jeden Commit in topologischer Reihenfolge:
  1. Lane = erste Lane, die diesen Hash erwartet; sonst erste freie Lane (neuer Branch-Kopf).
  2. Alle weiteren Lanes, die denselben Hash erwarten, laufen in diese Lane zusammen (Merge-Linien nach oben) und werden frei.
  3. Erster Parent übernimmt die Lane des Commits; weitere Parents bekommen eine bestehende Lane, die diesen Parent schon erwartet, sonst eine freie Lane (Abzweig-Linien nach unten).
  4. Root-Commit: Lane wird frei.
- Farben: pro Lane-Belegung ein neuer Farbindex (rotierend, 8 bis 12 Farben aus dem Theme).
- Ausgabe pro Commit eine `GraphRow` mit allen Liniensegmenten, die durch die Zeile laufen.
- API: `createLayout(): LayoutState`, `layoutBlock(state, commits): GraphRow[]` (reine Funktionen, State wird zurückgegeben bzw. kopiert).

Rendering in der Webview: pro sichtbarer Zeile ein kleines Inline-SVG (Breite = `maxLane * 14px`). Bei virtualisierter Liste sind nur etwa 50 Zeilen gleichzeitig im DOM, das ist schnell genug. Canvas nur, falls T13 Probleme zeigt.

## Nachrichtenprotokoll (`src/shared/protocol.ts`)

Webview → Extension:

```ts
type ToHost =
  | { type: 'ready' }
  | { type: 'loadMore'; skip: number }
  | { type: 'selectCommits'; hashes: [string] | [string, string] }
  | { type: 'compareWorkingTree'; hash: string }
  | { type: 'openDiff'; mode: 'internal' | 'external' | 'default'; left: string; right: string; file: FileChange }
  | { type: 'openDirDiff'; left: string; right: string }
  | { type: 'openFileAtRevision'; hash: string; path: string }
  | { type: 'copy'; text: string }
  | { type: 'refresh' }
  | { type: 'setScope'; allBranches: boolean }
  | { type: 'search'; query: string };
```

Extension → Webview:

```ts
type ToWebview =
  | { type: 'init'; repoName: string; path?: string; allBranches: boolean }
  | { type: 'commits'; skip: number; commits: Commit[]; rows: GraphRow[]; hasMore: boolean }
  | { type: 'files'; left: string; right: string; details?: CommitDetails; files: FileChange[] }
  | { type: 'error'; message: string };
```

`left`/`right` sind Revisionen (`<sha>`, `<sha>^1`, `EMPTY_TREE` oder `WORKTREE`). Suche läuft im MVP auf dem Host per `git log --grep/--author` bzw. Hash-Präfix und ersetzt die Liste (Layout neu).

## Diffs

- **Intern**: `vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title)`. URIs im eigenen Schema `historian-git:/<path>?repo=<root>&ref=<rev>`; der `GitContentProvider` liefert den Inhalt über `git show`. `WORKTREE` → normale `file:`-URI. Fehlt die Datei auf einer Seite (A/D), wird leerer Inhalt geliefert.
- **Extern**: `DiffService` baut die Argumente über `gitArgs`, startet `git` mit `spawn(..., { detached: true, stdio: 'ignore' })` und `unref()`. Für `WORKTREE` fällt die rechte Revision weg (`git difftool <a> -- <p>`).

## Start-Ablauf (URI und `tgit`)

```
tgit log [pfad]
  └─ root = git rev-parse --show-toplevel; rel = Pfad relativ zu root
  └─ open "vscode://<publisher>.historian/log?repo=<root>&path=<rel>"

UriHandler.handleUri(uri)
  └─ req = parseLaunchUri(uri)                       (core/launchRequest.ts, validiert)
  └─ if workspaceContains(req.repo) → PanelManager.show(req)
     else → globalState.update('historian.pending', {...req, createdAt})
            → vscode.openFolder(repo, { forceNewWindow: true })

activate() (onStartupFinished und onUri)
  └─ pending = takePending(globalState, now, workspaceFolders)   (core, max. 60 s alt, muss zum Workspace passen)
  └─ if pending → PanelManager.show(pending)
```

Bekanntes Risiko: Ein URI-Aufruf geht an das zuletzt fokussierte Fenster. Wenn das Repo dort nicht offen ist, entsteht ein neues Fenster; ist der Ordner schon in einem *anderen* Fenster offen, fokussiert VS Code dieses (openFolder mit bestehendem Fenster). Der Auftrag wird dort beim nächsten Fokus nicht automatisch erkannt, weil die Extension schon aktiv ist. Lösung: Zusätzlich `vscode.window.onDidChangeWindowState` (focused) → `takePending` prüfen. Wird in T08 umgesetzt und in T14 manuell getestet.

## Einstellungen

| Key                          | Typ                      | Standard                 |
| ---------------------------- | ------------------------ | ------------------------ |
| `historian.defaultDiff`      | `internal` \| `external` | `internal`               |
| `historian.externalDiffTool` | string                   | `""` (Git-Konfiguration) |
| `historian.openInNewWindow`  | boolean                  | `false`                  |
| `historian.pageSize`         | integer                  | `500`                    |

Keybinding: `historian.showLog` liegt auf `Cmd+Alt+L` (macOS) bzw. `Ctrl+Alt+L` mit `when: !findWidgetVisible && !inSearchEditor`. Auf macOS belegt VS Code dieselbe Taste für „Suchen in Auswahl“ (Find-Widget) und die Kontextzeilen im Search Editor; dort behält die eingebaute Funktion Vorrang.

## Sicherheit

- `execFile`/`spawn` mit Argument-Arrays, nie Shell. Refs und Pfade aus der Webview werden gegen bekannte Hashes bzw. die zuletzt gelieferte Dateiliste validiert, bevor sie an Git gehen. Argumente nach `--` für Pfade.
- Webview: CSP `default-src 'none'; script-src 'nonce-…'; style-src ${webview.cspSource} 'unsafe-inline'`, `localResourceRoots` nur `dist/webview`.
- URI-Handler: `repo` muss ein absoluter Pfad sein, der existiert und ein Git-Repo ist; `path` darf nicht aus dem Repo herausführen.

## Teststrategie

- **Unit (Vitest, Ziel ≥ 80 %)**: `logParser`, `diffTreeParser`, `refParser`, `graphLayout` (Snapshot-Fälle: linear, Branch + Merge, Octopus, mehrere Roots, Block-Grenzen), `launchRequest`, `gitArgs`.
- **Fixtures**: `test/fixtures/make-repo.sh` erzeugt deterministische Test-Repos (feste Daten via `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`).
- **Integration (@vscode/test-electron)**: Aktivierung, Befehl öffnet Panel, `GitService` gegen Fixture-Repo, ContentProvider liefert Inhalte.
- **Manuell (T14)**: Checkliste aus den Akzeptanzkriterien der SPEC.
