# DESIGN: Historian (MVP)

Reference: [SPEC.md](SPEC.md). This document defines architecture, modules, interfaces and data formats. Deviations during implementation are recorded here.

## Technology

| Area              | Choice                                                           | Rationale                                                    |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| Language          | TypeScript (strict)                                              | Standard for VS Code extensions                              |
| Bundler           | esbuild                                                          | Fast, two bundles (extension + webview)                      |
| Webview UI        | Vanilla TS + DOM, no framework                                   | Small, full control over virtualization, no build overhead   |
| Graph rendering   | One `<canvas>` per visible row block, or SVG per row             | See section Graph                                            |
| Git access        | `git` CLI via `child_process.execFile`                           | Robust, behaves exactly like Git, no native module           |
| Unit tests        | Vitest                                                           | Fast, TS without extra setup, for pure logic without VS Code |
| Integration tests | `@vscode/test-cli` + `@vscode/test-electron`                     | Extension host with real VS Code                             |
| Lint/format       | ESLint (typescript-eslint) + Prettier, as local pre-commit hooks | Consistent with the rest of the pre-commit setup             |
| Packaging         | `@vscode/vsce`                                                   | `.vsix` for local installation                               |

## Architecture

```
 Terminal                VS Code Extension Host                       Webview (panel)
 ────────                ──────────────────────                       ───────────────
 bin/tgit ──open URI──▶  UriHandler ─┐
                         Commands ───┼─▶ LaunchService ─▶ PanelManager ─▶ LogPanel ◀──postMessage──▶ main.ts
                         Activation ─┘   (globalState                │               │                         ├─ CommitList (virtualized)
                                          requests)                  │               │                         ├─ GraphRenderer
                                                             │               ▼                         ├─ DetailView / FileList
                                                             │          GitService ──execFile──▶ git    └─ ContextMenus
                                                             │               │
                                                             │          DiffService ─▶ vscode.diff / git difftool
                                                             ▼
                                                        GitContentProvider (scheme historian-git:)
```

Principles:

- **Pure logic without `vscode` import** (`src/core/`): parsers, graph layout, URI parsing, request logic, command-line construction. These parts are fully testable with Vitest.
- **VS Code adapter** (`src/vscode/`): thin layers that connect `core` with the VS Code API.
- **Webview** (`src/webview/`): its own bundle, knows only the message protocol (`src/shared/protocol.ts`).

## Directory structure

```
bin/tgit                     shell script (zsh/bash-compatible, POSIX sh)
src/
  extension.ts               activate/deactivate, registration
  shared/
    protocol.ts              message types extension ⇄ webview
    types.ts                 Commit, Ref, FileChange, GraphRow …
  core/
    gitArgs.ts               builds all git argument lists
    logParser.ts             parser for git log output
    diffTreeParser.ts        parser for --name-status -z output
    refParser.ts             parser for %D / for-each-ref
    graphLayout.ts           lane assignment (incremental)
    launchRequest.ts         URI parsing, request, expiry, workspace matching
    exec.ts                  Runner interface + error classes (without Node-specifics)
  vscode/
    gitService.ts            Runner implementation (execFile), repo detection
    uriHandler.ts
    launchService.ts         globalState, openFolder, request execution
    panelManager.ts          one panel per (repo, path)
    logPanel.ts              webview host, message routing
    diffService.ts           internal/external
    gitContentProvider.ts    historian-git:<repo>?ref=<sha>&path=<p>
    config.ts                read settings in a typed way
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
  fixtures/                  recorded git outputs + script to create test repos
  integration/               @vscode/test-electron
docs/
```

## Data model (`src/shared/types.ts`)

```ts
export interface Commit {
  hash: string;          // 40 characters
  parents: string[];     // 0..n
  author: string;
  authorEmail: string;
  authorDate: number;    // Unix seconds
  subject: string;
  refs: Ref[];
}

export type RefKind = 'head' | 'branch' | 'remote' | 'tag' | 'stash';
export interface Ref { kind: RefKind; name: string; isCurrent?: boolean }

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';
export interface FileChange {
  status: ChangeStatus;
  path: string;
  oldPath?: string;      // for R/C
  similarity?: number;   // for R/C
}

export interface GraphRow {
  lane: number;               // column of the commit dot
  color: number;              // color index
  lines: GraphLine[];         // line segments in this row
}
export interface GraphLine { fromLane: number; toLane: number; color: number; kind: 'top' | 'bottom' }

// Fields match the show format of the table "Git calls" (T01 added)
export interface CommitDetails {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorDate: number;    // Unix seconds
  committer: string;
  committerEmail: string;
  committerDate: number; // Unix seconds
  body: string;          // full message (%B)
}
```

## Git calls (`src/core/gitArgs.ts`)

Alle Aufrufe ohne Shell, mit dem globalen Präfix `--literal-pathspecs -c core.quotepath=off -c color.ui=never -c core.fsmonitor=false` vor dem Unterbefehl und `--no-pager`-Äquivalent (`execFile` liefert ohnehin kein TTY).

| Zweck                     | Argumente                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repo-Root                 | `rev-parse --show-toplevel`                                                                                                                                                                                                                                                                                  |
| Log-Block                 | `log --exclude=refs/notes/* --exclude=refs/prefetch/* --all\|HEAD --topo-order --parents --no-show-signature --decorate=full -z --format=%H%n%P%n%an%n%ae%n%at%n%D%n%s --skip=<n> --max-count=500 [--regexp-ignore-case --fixed-strings --grep=<q>\|--author=<q>] -- [<path>]` (`--exclude` nur bei `--all`) |
| Dateien eines Commits     | `diff-tree -r -z --name-status -M --root --no-commit-id <sha> --` (Merge: `<sha>^1 <sha>`)                                                                                                                                                                                                                   |
| Zwei Commits              | `diff -z --name-status -M <a> <b> --`                                                                                                                                                                                                                                                                        |
| Commit ↔ Working Tree     | `diff -z --name-status -M <sha> --` (plus untracked nicht im MVP)                                                                                                                                                                                                                                            |
| Commit-Details            | `show -s --no-show-signature -z --format=%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B <sha> --`                                                                                                                                                                                                                  |
| Dateiinhalt               | `show <sha>:<path> --`                                                                                                                                                                                                                                                                                       |
| Diff-Tool ermitteln       | `config --get diff.tool`                                                                                                                                                                                                                                                                                     |
| Externer Datei-Diff       | `difftool --no-prompt [-M] [--tool=<t>] <a> [<b>] -- [<alt>] <path>` (`-M` und `<alt>` nur bei Umbenennung)                                                                                                                                                                                                  |
| Externer Verzeichnis-Diff | `difftool --dir-diff --no-prompt [--tool=<t>] <a> [<b>] --`                                                                                                                                                                                                                                                  |

Umsetzung (T02):

- Jede Funktion liefert die vollständige Argumentliste inklusive `GLOBAL_PREFIX` (`--literal-pathspecs -c core.quotepath=off -c color.ui=never -c core.fsmonitor=false`). `--literal-pathspecs` macht Pfade wörtlich (`[ab].txt` trifft nicht `a.txt`, keine `:(magic)`-Präfixe) und gilt über die Umgebung auch für Unterprozesse von `difftool`; `core.fsmonitor=false` verhindert, dass ein in der Repo-Konfiguration eingetragener fsmonitor-Hook startet.
- `log` setzt immer `--parents`: Bei Pfadfilter liefert `%P` sonst die echten statt der umgeschriebenen Parents, und im Datei-Log entstünde pro Commit eine neue Graph-Lane. Mit `--parents` verweist `%P` nur auf Commits derselben Ausgabe (oder ist leer).
- `--no-show-signature` bei `log` und `show -s`, damit `log.showSignature` aus der Konfiguration das Format nicht stört.
- `--exclude=refs/notes/* --exclude=refs/prefetch/*` direkt vor `--all`, sonst erscheinen Notes-Commits und die von `git maintenance` (prefetch) angelegten, noch nicht gefetchten Remote-Commits als Branch-Köpfe ohne Badge in der Historie.
- Nach den Revisionen steht immer `--`, auch ohne Pfad, damit Git eine Revision nie als gleichnamige Datei liest. Revisionen, die leer sind, mit `-` beginnen, NUL enthalten oder `WORKTREE` lauten, werden mit einem Error abgelehnt.
- `--date-order` entfällt: Es schließt `--topo-order` aus, und die Topologie ist für den Graph Pflicht.
- Suche (`--grep`, `--author`) als ein einziges Argument mit `=`, immer mit `--regexp-ignore-case --fixed-strings` (wirkt auf beide). Git verknüpft `--grep` und `--author` mit UND; `logBlock` akzeptiert deshalb höchstens eines von beiden (beide gesetzt → Error).
- Suchsemantik für den Host (Umsetzung in T06/T09): Eingabe `author:<q>` → `--author=<q>`, sonst `--grep=<q>`. Ein Hash-Präfix (4–40 Hex-Zeichen) wird zusätzlich als Revision gesucht.
- `difftoolFile(a, b, path, { tool?, oldPath? })`: Bei Umbenennung (`oldPath` gesetzt und verschieden) stehen `-M` und `-- <alt> <neu>` in der Liste; nur so zeigt das Tool links den alten und rechts den neuen Inhalt.
- `WORKTREE` als rechte Seite lässt bei `difftool` (Datei und Verzeichnis) die rechte Revision weg.
- `parentOf(sha, isMerge, hasParent = true)` liefert `<sha>^1`, für Root-Commits (`hasParent = false`) `EMPTY_TREE`.
- `test/fixtures/make-repo.sh <ziel>` erzeugt das deterministische Test-Repo (isolierte Git-Konfiguration, feste Zeitstempel).

Parser (T03):

- `parseLog(output, remotes = ['origin'])`, `parseCommitDetails(output)`, `parseRefs(decoration, remotes)`, `parseNameStatus(output)`.
- `log` setzt `--decorate=full`, damit `%D` volle Refnamen liefert (`refs/heads/…`, `refs/remotes/…`, `tag: refs/tags/…`): Lokale Branches mit `/` sind so ohne `git remote` von Remote-Branches unterscheidbar. Kurznamen werden nur als Rückfall über `remotes` zugeordnet. Zurückgegeben werden immer Kurznamen.
- HEAD: `HEAD -> main` ergibt nur den Branch `main` mit `isCurrent: true`; ein Ref `kind: 'head'` entsteht nur bei detached HEAD. Jeder Ref ist genau ein Badge.
- Abweichende Datensätze (Feldanzahl, Hash, Zeitstempel, unbekannter Status) werfen einen `Error`, statt still eine lückenhafte Historie zu liefern. Unbekannte Dekorationen (`grafted`, `refs/notes/…`) werden übersprungen.
- `test/fixtures/record.sh` zeichnet die echten Ausgaben nach `test/fixtures/git/*.txt` auf (byte-genau, in `.gitattributes` und pre-commit ausgenommen). Ändern sich Argumente in `gitArgs.ts`, Skript anpassen und neu ausführen.

Feldtrenner `%n` (Zeilenumbruch), Datensatztrenner `\0` über `-z`. Kein Feld vor dem letzten kann `\n` enthalten (Ident-Felder stammen aus Kopfzeilen des Commit-Objekts, `%s` fasst die Betreffzeilen mit Leerzeichen zusammen); `%x1f` war ungeeignet, weil Autor-Namen und E-Mails Steuerzeichen wie `\x1f` enthalten dürfen und ein einziger solcher Commit das ganze Log unlesbar machte (Review R1). `--skip` ist für sehr große Repos langsam; Alternative (später): Stream mit `git log` ohne `--max-count`, Ausgabe zeilenweise lesen und nach Bedarf pausieren. Für den MVP reicht `--skip` mit Blöcken von 500, gemessen in T13.

Empty tree for the root commit: `4b825dc642cb6eb9a060e54bf8d69288fbee4904`, or `git hash-object -t tree /dev/null`; `diff-tree --root` covers the file list, and for the diff content the left side is delivered empty.

## Graph layout (`src/core/graphLayout.ts`)

Incremental algorithm, so that reloaded blocks continue the state:

- Zustand: `lanes: (string | null)[]`, jede Lane erwartet einen bestimmten Commit-Hash als nächsten.
- Für jeden Commit in topologischer Reihenfolge:
  1. Lane = erste Lane, die diesen Hash erwartet; sonst erste freie Lane (neuer Branch-Kopf).
  2. Alle weiteren Lanes, die denselben Hash erwarten, laufen in diese Lane zusammen (Merge-Linien nach oben) und werden frei.
  3. Erster Parent übernimmt die Lane des Commits; weitere Parents bekommen eine bestehende Lane, die diesen Parent schon erwartet, sonst eine freie Lane (Abzweig-Linien nach unten).
  4. Root-Commit: Lane wird frei.
- Farben: pro Lane-Belegung ein neuer Farbindex (rotierend, 8 bis 12 Farben aus dem Theme).
- Ausgabe pro Commit eine `GraphRow` mit allen Liniensegmenten, die durch die Zeile laufen.
- API: `createLayout(): LayoutState`, `layoutBlock(state, commits): { state, rows }` (reine Funktion; der Eingangs-State wird nicht verändert, der neue State setzt den nächsten Block fort), `laneCount(rows)` für die SVG-Breite.

Umsetzung (T04):

- `COLOR_COUNT = 10`.
- Benchmark (100.000 Commits < 500 ms) prüft die Zeitgrenze nur lokal; in CI (`CI` gesetzt, mit Coverage) wird die Zeit nur ausgegeben, damit geteilte Runner den Lauf nicht zufällig rot färben.
- Zeilensemantik: `top` = Segment von der Oberkante (x = `fromLane`) zur Zeilenmitte (x = `toLane`), `bottom` = von der Mitte (x = `fromLane`) zur Unterkante (x = `toLane`). Eine durchlaufende Lane erzeugt `top i→i` und `bottom i→i`. Damit lässt sich jede Zeile isoliert zeichnen.
- Farben: `top` hat die Farbe seiner `fromLane` (Belegung oberhalb), `bottom` die Farbe seiner `toLane` (Belegung unterhalb), `GraphRow.color` die der Commit-Lane.
- Der erste Parent übernimmt die Commit-Lane auch dann, wenn eine andere Lane ihn schon erwartet; beide Lanes laufen erst beim Parent zusammen.
- Keine Kompaktierung: Neue Belegungen nehmen die kleinste freie Lane, freie Lanes am rechten Rand werden abgeschnitten. Parents, die nie erscheinen (`--max-count`, Pfadfilter), halten ihre Lane, solange der State fortgeschrieben wird.

Rendering in der Webview: pro sichtbarer Zeile ein kleines Inline-SVG (Breite = `laneCount(rows) * 14px`). Bei virtualisierter Liste sind nur etwa 50 Zeilen gleichzeitig im DOM, das ist schnell genug. Canvas nur, falls T13 Probleme zeigt.

## Message protocol (`src/shared/protocol.ts`)

Webview → extension:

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

Extension → webview:

```ts
type ToWebview =
  | { type: 'init'; repoName: string; path?: string; allBranches: boolean }
  | { type: 'commits'; skip: number; commits: Commit[]; rows: GraphRow[]; hasMore: boolean }
  | { type: 'files'; left: string; right: string; details?: CommitDetails; files: FileChange[] }
  | { type: 'error'; message: string };
```

`left`/`right` sind Revisionen (`<sha>`, `<sha>^1`, `EMPTY_TREE` oder `WORKTREE`). Suche läuft im MVP auf dem Host und ersetzt die Liste: Eingabe `author:<q>` → `git log --author=<q>`, sonst `--grep=<q>` (nie beides, Git verknüpft mit UND; fester Text, Groß/Klein egal); ein Hash-Präfix (4–40 Hex-Zeichen) wird zusätzlich als Revision gesucht. Im Suchmodus wird der Graph ausgeblendet (`rows` leer, keine Lanes), weil `--grep`/`--author` die Parents nicht umschreiben und die Linien sonst ins Leere liefen.

## Diffs

- **Internal**: `vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title)`. URIs in our own scheme `historian-git:/<path>?repo=<root>&ref=<rev>`; the `GitContentProvider` delivers the content via `git show`. `WORKTREE` → normal `file:` URI. If the file is missing on one side (A/D), empty content is delivered.
- **External**: `DiffService` builds the arguments via `gitArgs`, starts `git` with `spawn(..., { detached: true, stdio: 'ignore' })` and `unref()`. For `WORKTREE` the right revision is dropped (`git difftool <a> -- <p>`).

## Start flow (URI and `tgit`)

```
tgit log [pfad]
  └─ root = git rev-parse --show-toplevel; rel = Pfad relativ zu root
  └─ open "vscode://<publisher>.historian/log?repo=<root>&path=<rel>"   (Werte zweifach kodiert)

UriHandler.handleUri(uri)
  └─ req = parseLaunchUri(uri.query)                 (core/launchRequest.ts, validiert)
  └─ if workspaceContains(realpath(folders), realpath(req.repo)) → PanelManager.show(req)
     else → globalState.update('historian.pending', {...req, createdAt})
            → vscode.openFolder(repo, { forceNewWindow: true })

activate() (onStartupFinished und onUri)
  └─ { request, discard } = takePending(globalState.get(...), now, workspaceFolders)
         (core, max. 60 s alt, max. 5 s in der Zukunft, Workspace-Ordner = Repo oder im Repo)
  └─ if discard → globalState löschen (vor dem Ausführen)
  └─ if request → PanelManager.show(request)
```

Umsetzung (T05):

- VS Code dekodiert die Query einer eingehenden URI vollständig (`vscode.Uri.query` ist dekodiert, `uri.toString()` kodiert anders neu). Vertrag: Der UriHandler ruft `parseLaunchUri(uri.query)` auf. Damit ein `&` oder `=` im Pfad danach noch eindeutig ist, kodieren `buildLaunchUri` und `tgit` (T07) jeden Wert **zweifach** (`encodeURIComponent(encodeURIComponent(v))`, Leerzeichen → `%2520`). `parseLaunchUri` teilt an `&` und am ersten `=` und dekodiert dann einmal mit `decodeURIComponent`; `+` bleibt ein Plus.
- `repo` muss absolut sein (`/…`, `C:\…`, `C:/…`, UNC `\\server\share`); `path` wird normalisiert (`..` aufgelöst, leer bzw. `.` → ganzes Repo) und darf nicht absolut sein oder aus dem Repo herausführen. Backslash und Laufwerkspräfix (`C:`) gelten nur bei einem Windows-Repo (Laufwerk oder UNC) als Trenner bzw. absolut; auf POSIX sind `\` und `x:` legale Zeichen im Dateinamen (`a\b.txt` und `a:b.txt` bleiben erhalten). Als UNC gilt nur ein Pfad, der mit `\\` beginnt; `//host/dir` ist ein POSIX-Pfad.
- `workspaceContains(folders, repo)` (direkter Weg im UriHandler): wahr, wenn ein Workspace-Ordner gleich dem Repo ist, darin liegt oder es enthält; Vergleich ganzsegmentig, Windows-Pfade ohne Groß-/Kleinschreibung.
- `takePending` gibt `{ request?, discard }` zurück: Abgelaufene oder ungültige Einträge werden verworfen, gültige für ein anderes Fenster bleiben bis zum Ablauf stehen. Ein Auftrag passt nur, wenn ein Workspace-Ordner gleich dem Repo ist oder im Repo liegt, nicht wenn er das Repo nur enthält (sonst holt ein Fenster mit Elternordner wie `~` den Auftrag ab, der für das neue Fenster bestimmt ist).
- Symlinks werden in `core` nicht aufgelöst. Der Aufrufer übergibt für das Repo und die Workspace-Ordner reale Pfade (`fs.realpathSync.native`), sowohl bei `workspaceContains` im UriHandler als auch beim Ablegen und bei `takePending`, weil `tgit` den echten Pfad liefert; sonst öffnet ein über Symlink geöffnetes Repo ein zweites Fenster.

Bekanntes Risiko: Ein URI-Aufruf geht an das zuletzt fokussierte Fenster. Wenn das Repo dort nicht offen ist, entsteht ein neues Fenster; ist der Ordner schon in einem *anderen* Fenster offen, fokussiert VS Code dieses (openFolder mit bestehendem Fenster). Der Auftrag wird dort beim nächsten Fokus nicht automatisch erkannt, weil die Extension schon aktiv ist. Lösung: Zusätzlich `vscode.window.onDidChangeWindowState` (focused) → `takePending` prüfen. Wird in T08 umgesetzt und in T14 manuell getestet.

## Settings

| Key                          | Type                     | Default                  |
| ---------------------------- | ------------------------ | ------------------------ |
| `historian.defaultDiff`      | `internal` \| `external` | `internal`               |
| `historian.externalDiffTool` | string                   | `""` (Git configuration) |
| `historian.openInNewWindow`  | boolean                  | `false`                  |
| `historian.pageSize`         | integer                  | `500`                    |

Keybinding: `historian.showLog` is bound to `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L` with `when: !findWidgetVisible && !inSearchEditor`. On macOS, VS Code uses the same key for "Search in Selection" (find widget) and the context lines in the Search Editor; there the built-in function keeps priority.

## Security

- `execFile`/`spawn` with argument arrays, never a shell. Refs and paths from the webview are validated against known hashes or the most recently delivered file list before they go to Git. Paths are passed after `--`.
- Webview: CSP `default-src 'none'; script-src 'nonce-…'; style-src ${webview.cspSource} 'unsafe-inline'`, `localResourceRoots` only `dist/webview`.
- URI handler: `repo` must be an absolute path that exists and is a Git repo; `path` must not lead outside the repo.

## Hinweise für Welle 2

- `EMPTY_TREE` ist der SHA-1-Wert. Für SHA-256-Repos ermittelt der GitService den leeren Baum per `git hash-object -t tree /dev/null` (einmal pro Repo) und nutzt diesen statt der Konstante.
- Repo-Konfiguration kann Code ausführen: `difftool.<tool>.cmd`, Clean-/Smudge-Filter (z. B. bei `filesVsWorktree`, das den Working Tree liest) u. a. Deshalb Workspace Trust beachten (`capabilities.untrustedWorkspaces` im Manifest; in nicht vertrauenswürdigen Workspaces mindestens den externen Diff und den Vergleich mit dem Working Tree sperren).
- `show <rev>:<path>` liefert den rohen Blob ohne `core.autocrlf` und ohne Filter. Auf Windows kann der interne Diff gegen den Working Tree deshalb jede Zeile als geändert zeigen (CRLF gegen LF). Für den MVP akzeptiert.

## Teststrategie

- **Unit (Vitest, target ≥ 80 %)**: `logParser`, `diffTreeParser`, `refParser`, `graphLayout` (snapshot cases: linear, branch + merge, octopus, multiple roots, block boundaries), `launchRequest`, `gitArgs`.
- **Fixtures**: `test/fixtures/make-repo.sh` creates deterministic test repos (fixed data via `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`).
- **Integration (@vscode/test-electron)**: activation, command opens panel, `GitService` against fixture repo, ContentProvider delivers content.
- **Manual (T14)**: checklist from the acceptance criteria of the SPEC.
