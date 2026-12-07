# TASKS: Historian (MVP)

Bezug: [SPEC.md](SPEC.md), [DESIGN.md](DESIGN.md).

## Arbeitsweise

- **Umsetzung** durch günstige Subagents (Sonnet, bei klar umrissenen Parsern auch Haiku). Jeder Task ist so geschnitten, dass er ohne die Gesprächshistorie nur mit SPEC, DESIGN und diesem Task-Text erledigt werden kann.
- **Review** nach jeder Welle durch ein starkes Modell (Opus, `/code-review high`), gegen SPEC und DESIGN. Findings werden vor der nächsten Welle behoben.
- **Eine Session pro Welle.** Dadurch bleibt der Kontext klein; der Stand liegt im Repo (Code + Häkchen in dieser Datei), nicht im Chat.
- Jeder Task endet mit grünem `npm run lint`, `npm test` und `pre-commit run --all-files` und einem eigenen Commit (`T03: logParser`). Parallele Tasks arbeiten in eigenen Worktrees oder strikt auf getrennten Dateien.
- Weicht die Umsetzung vom DESIGN ab, wird DESIGN.md im selben Commit angepasst.

## Status

| Welle            | Tasks     | Parallel?       | Modell Umsetzung | Session           |
| ---------------- | --------- | --------------- | ---------------- | ----------------- |
| 0 Fundament      | T01       | nein            | Sonnet           | 1 (Planung + T01) |
| 1 Kernlogik      | T02 – T05 | ja, 4 Subagents | Haiku/Sonnet     | 2                 |
| 2 Extension + UI | T06 – T11 | teilweise       | Sonnet           | 3                 |
| 3 Abnahme        | T12 – T14 | nein            | Sonnet + manuell | 4                 |

Review-Gates: R0 nach T01, R1 nach Welle 1, R2 nach Welle 2, R3 Endabnahme (jeweils Opus).

______________________________________________________________________

## Welle 0: Fundament

### [ ] T01 Projektgerüst

**Ziel:** Leeres, aber vollständig baubares und testbares Extension-Projekt.

- `package.json` (Name `historian`, `displayName` „Historian“, `engines.vscode ^1.95.0`, Publisher-Platzhalter `hbre`, `activationEvents: onStartupFinished, onUri`, `main: ./dist/extension.js`), Contributions laut SPEC F1/Einstellungen (Befehle, Keybinding `cmd+alt+l`/`ctrl+alt+l`, Explorer-Kontextmenü, Konfiguration).
- Dev-Dependencies: `typescript`, `esbuild`, `vitest`, `@vitest/coverage-v8`, `eslint`, `typescript-eslint`, `prettier`, `@types/vscode`, `@types/node`, `@vscode/test-cli`, `@vscode/test-electron`, `@vscode/vsce`.
- `tsconfig.json` (strict, `noUncheckedIndexedAccess`), `esbuild.mjs` mit zwei Bundles (`src/extension.ts` → `dist/extension.js` cjs/node, `src/webview/main.ts` → `dist/webview/main.js` iife/browser) und Watch-Modus.
- npm-Skripte: `build`, `watch`, `lint`, `format`, `test` (vitest), `test:coverage`, `test:integration`, `package`.
- `src/extension.ts` mit leerem `activate`, der Befehl `historian.showLog` zeigt vorerst eine Info-Meldung.
- `src/shared/types.ts` und `src/shared/protocol.ts` exakt laut DESIGN.
- `.vscode/launch.json` (Extension Development Host) und `.vscode/tasks.json` (watch).
- Prettier- und ESLint-Konfiguration; lokale pre-commit-Hooks (`language: system`, `npx --no-install prettier --check` bzw. `eslint`) für `*.ts`.
- CI: Job `build-test` in `.github/workflows/ci.yml` (Node LTS, `npm ci`, lint, build, test mit Coverage; ubuntu + macos).
- Ein Platzhalter-Test `test/unit/smoke.test.ts`.

**Fertig, wenn:** `npm ci && npm run build && npm test && npm run lint` grün; F5 in VS Code startet den Extension Host, `Cmd+Alt+L` zeigt die Info-Meldung.

______________________________________________________________________

## Welle 1: Kernlogik (`src/core/`, keine VS-Code-Abhängigkeit, parallel)

### [ ] T02 `gitArgs.ts` + Fixture-Repo-Skript

- Funktionen für alle Zeilen der Tabelle „Git-Aufrufe“ im DESIGN, Rückgabe `string[]`.
- Konstante `EMPTY_TREE`, Pseudo-Revision `WORKTREE`, Funktion `parentOf(sha, isMerge)`.
- `test/fixtures/make-repo.sh <ziel>`: erzeugt deterministisch ein Repo mit linearer Historie, Feature-Branch + Merge, Tag, Umbenennung, Löschung, Binärdatei, zweitem Root (orphan) und einem Remote-Ref (per `update-ref refs/remotes/origin/main`).
- Tests: jede Argumentliste, Pfade nach `--`, kein Argument beginnt ungewollt mit `-`.

### [ ] T03 Parser: `logParser.ts`, `diffTreeParser.ts`, `refParser.ts`

- Parsen der `-z`/`%x1f`-Ausgaben laut DESIGN in `Commit[]`, `FileChange[]`, `Ref[]`.
- Randfälle: leere Ausgabe, Subject mit Sonderzeichen/Unicode, Commit ohne Parents, Octopus-Merge, `HEAD -> main`, `tag: v1`, detached HEAD, Umbenennung `R087`, Pfade mit Leerzeichen, Tabs und Umlauten.
- Tests mit aufgezeichneten Ausgaben aus dem Fixture-Repo in `test/fixtures/*.txt` (einmal mit echtem Git erzeugt und eingecheckt).

### [ ] T04 `graphLayout.ts`

- Inkrementeller Algorithmus laut DESIGN, reine Funktionen.
- Tests: linear, Branch + Merge, zwei parallele Branches, Octopus, mehrere Roots, Branch-Kopf ohne Kinder in der Mitte, Fortsetzung über Blockgrenzen (Ergebnis von 2 × 250 identisch mit 1 × 500).
- Benchmark-Test: 100.000 synthetische Commits in < 500 ms.

### [ ] T05 `launchRequest.ts`

- `parseLaunchUri(query): LaunchRequest | Error` mit Validierung (absoluter Pfad, `path` relativ und ohne `..`-Ausbruch).
- `buildLaunchUri(extId, req)` (Gegenstück, auch für Tests und Doku).
- `workspaceContains(folders, repo)`, `takePending(stored, now, folders)` mit 60-s-Ablauf.
- Tests inklusive Windows-Pfaden und URL-Encoding (Leerzeichen, Umlaute, `&`).

**Review R1** nach T02 bis T05.

______________________________________________________________________

## Welle 2: Extension und UI (`src/vscode/`, `src/webview/`)

Abhängigkeiten: T06 → T08; T07 unabhängig; T09 → T10; T11 braucht T06.

### [ ] T06 `GitService` und `exec`

- Runner über `execFile` (Puffergröße 64 MB, Timeout, Abbruch per `AbortSignal`), Fehlerklassen `GitNotFound`, `NotARepository`, `GitFailed`.
- Methoden: `findRoot`, `loadCommits(skip, allBranches, path?, query?)`, `filesOfCommit`, `filesBetween`, `filesVsWorktree`, `commitDetails`, `showFile`, `configuredDiffTool`.
- Integrationstest gegen das Fixture-Repo (Vitest, echtes Git, ohne VS Code).

### [ ] T07 `bin/tgit`

- POSIX-`sh`-Skript laut SPEC F1.4 und DESIGN, eigenes URL-Encoding ohne Python-Abhängigkeit (`od`/`printf`), `--help`, Fehlermeldung außerhalb eines Repos.
- Tests mit `bats` oder einem einfachen Shell-Testskript in CI; `shellcheck` grün.
- README-Abschnitt: Installation per Symlink nach `~/.local/bin/tgit`.

### [ ] T08 Start: `uriHandler`, `launchService`, Befehle

- URI-Handler, Befehle `historian.showLog` / `historian.showFileLog`, pending-Aufträge über `globalState`, Prüfung bei Aktivierung und bei Fensterfokus.
- `PanelManager` (ein Panel pro Repo + Pfad) zunächst mit leerer Webview.

### [ ] T09 Webview-Grundgerüst und Commit-Liste

- `LogPanel` mit CSP, Nachrichten-Routing, Laden in Blöcken.
- Webview: Toolbar (Suche, Scope, Refresh), virtualisierte Commit-Liste (feste Zeilenhöhe), Ref-Badges, Theme-Farben, Tastaturnavigation (↑/↓, Enter).

### [ ] T10 Graph-Rendering

- `graphRenderer.ts`: Inline-SVG pro Zeile aus `GraphRow`, Farben aus Theme-Palette.

### [ ] T11 Details, Dateiliste, Diffs

- Detailbereich, verschiebbarer Trenner, Dateiliste mit Status-Icons, Mehrfachauswahl zweier Commits, Kontextmenüs laut SPEC F3.
- `DiffService` (intern + extern), `GitContentProvider` (`historian-git:`), „Datei in dieser Version öffnen“.

**Review R2** nach T06 bis T11.

______________________________________________________________________

## Welle 3: Abnahme

### [ ] T12 Integrationstests

- `@vscode/test-electron`: Aktivierung, `showLog` öffnet Panel, ContentProvider liefert Inhalt, URI-Handler mit Fixture-Repo.

### [ ] T13 Performance

- Messung in einem großen Repo (z. B. Linux-Kernel oder `git`-Repo): Zeit bis zur ersten Anzeige, Nachladen, Scrollen. Bei > 1 s: Streaming statt `--skip` (siehe DESIGN) umsetzen.

### [ ] T14 Manuelle Abnahme, Paket, README

- Checkliste aus den Akzeptanzkriterien der SPEC durchgehen (mit Beyond Compare, `diff.tool=bc`).
- `npm run package` → `.vsix`, Installationsanleitung, Screenshots im README.

**Review R3** Endabnahme.
