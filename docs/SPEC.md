# SPEC: Historian (MVP)

Eine schlanke VS-Code-Extension, die den Log-Dialog von TortoiseGit nachbildet: Commit-Graph mit Branches, Dateiliste pro Commit und Diffs per Doppelklick, intern in VS Code oder über ein externes Tool wie Beyond Compare.

## Ziele

- Schnell aus der Kommandozeile (`tgit log`) und aus VS Code heraus starten.
- Übersicht über die Historie mit allen Branches, Tags und Remotes.
- Diffs mit möglichst wenigen Klicks.
- Nichts, was Git-Zustand verändert (nur lesen).

## Nicht-Ziele (MVP)

- Kein Commit, Merge, Rebase, Cherry-Pick, Reset, Push oder Pull.
- Kein eigener Diff-Viewer (intern nutzen wir `vscode.diff`).
- Keine Finder-Integration, keine Unterstützung für Multi-Root-Workspaces über das erste passende Repo hinaus.
- Kein Blame, keine Stash-Ansicht, keine Submodule-Navigation.

## User Stories

| ID   | Story                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------- |
| US1  | Als Entwickler tippe ich im Terminal `tgit log` und sehe sofort das Log des aktuellen Repos in VS Code.                   |
| US2  | Als Entwickler öffne ich in VS Code per `Cmd+Alt+L` oder über die Befehlspalette das Log des aktuellen Repos.             |
| US3  | Ich sehe einen Commit-Graph mit Lanes, Merge-Linien, Branch-, Tag- und Remote-Badges, HEAD hervorgehoben.                 |
| US4  | Ich wähle einen Commit aus und sehe darunter Message, Autor, Datum, Hash und die geänderten Dateien mit Status (A/M/D/R). |
| US5  | Doppelklick auf eine Datei öffnet den Diff zum Parent im internen VS-Code-Diff.                                           |
| US6  | Per Kontextmenü öffne ich den Diff einer Datei im externen Diff-Tool (`git difftool`).                                    |
| US7  | Per Kontextmenü vergleiche ich den ganzen Commit als Verzeichnisvergleich im externen Tool (`git difftool -d`).           |
| US8  | Ich markiere zwei Commits und vergleiche sie (Dateiliste und Diffs wie bei US4 bis US7).                                  |
| US9  | Ich vergleiche einen Commit mit dem Working Tree.                                                                         |
| US10 | Ich filtere die Liste per Textsuche (Message, Autor, Hash).                                                               |
| US11 | `tgit log <datei>` oder „Show Log“ im Explorer-Kontextmenü zeigt die Historie nur dieser Datei oder dieses Ordners.       |
| US12 | Lange Historien (100.000+ Commits) bleiben bedienbar: erste Ansicht in unter 1 s, Nachladen beim Scrollen.                |

## Funktionale Anforderungen

### F1 Start

- F1.1 Befehl `historian.showLog`, Standard-Keybinding `Cmd+Alt+L` (macOS) bzw. `Ctrl+Alt+L`.
- F1.2 Befehl `historian.showFileLog` im Kontextmenü von Explorer und Editor-Tab.
- F1.3 URI-Handler `vscode://<publisher>.historian/log?repo=<abs>&path=<rel, optional>`.
  - Ist `repo` im aktuellen Fenster geöffnet (Workspace-Ordner, der das Repo enthält oder in ihm liegt), öffnet sich die Ansicht dort.
  - Sonst wird ein Auftrag `{repo, path, createdAt}` in `globalState` abgelegt und der Ordner mit `vscode.openFolder` (neues Fenster) geöffnet. Die Extension im neuen Fenster liest den Auftrag beim Aktivieren (`onStartupFinished`), führt ihn aus und löscht ihn. Aufträge älter als 60 s werden verworfen.
- F1.4 Shell-Skript `bin/tgit` mit den Unterbefehlen `log [pfad]`. Unbekannte Unterbefehle geben eine Hilfe aus. Das Skript ermittelt das Repo per `git rev-parse --show-toplevel` und ruft die URI mit `open` (macOS) bzw. `xdg-open` (Linux) auf.

### F2 Log-Ansicht

- F2.1 Die Ansicht ist ein WebviewPanel im Editor-Bereich, Titel `Log: <repo-name>` bzw. `Log: <datei>`. Pro Repo und Pfad gibt es höchstens ein Panel; ein erneuter Aufruf fokussiert es.
- F2.2 Optional (Einstellung `historian.openInNewWindow`, Standard `false`): Panel nach dem Öffnen in ein eigenes Fenster verschieben.
- F2.3 Layout: oben Commit-Liste (Graph, Message mit Ref-Badges, Autor, Datum, Kurz-Hash), darunter Detailbereich (Commit-Info links, Dateiliste rechts). Der Trenner ist verschiebbar.
- F2.4 Initial werden 500 Commits geladen (`--all`, `--topo-order`), weitere beim Scrollen in Blöcken von 500. Die Liste ist virtualisiert.
- F2.5 Toolbar: Suchfeld, Umschalter „Alle Branches“ / „Nur aktueller Branch“, Refresh-Button.
- F2.6 Die Ansicht aktualisiert sich nicht automatisch; Refresh lädt neu und behält die Auswahl, falls der Commit noch existiert.
- F2.7 Farben und Schriften folgen dem VS-Code-Theme (CSS-Variablen `--vscode-*`).

### F3 Auswahl und Vergleich

- F3.1 Einfachklick wählt einen Commit, Cmd/Ctrl-Klick wählt einen zweiten. Bei zwei markierten Commits zeigt die Dateiliste die Unterschiede älter → neuer.
- F3.2 Kontextmenü auf einem Commit: „Mit Working Tree vergleichen“, „Hash kopieren“, „Ganzen Commit extern vergleichen“.
- F3.3 Kontextmenü auf einer Datei: „Diff (intern)“, „Diff (extern)“, „Datei in dieser Version öffnen“, „Pfad kopieren“.
- F3.4 Doppelklick auf eine Datei = Diff mit dem Standard-Tool aus der Einstellung `historian.defaultDiff` (`internal` | `external`, Standard `internal`).
- F3.5 Merge-Commits werden gegen den ersten Parent verglichen. Der Root-Commit wird gegen den leeren Baum verglichen.
- F3.6 Status-Anzeige: A, M, D, R (mit altem Pfad), C, T. Binärdateien sind markiert; der interne Diff wird für sie trotzdem versucht.

### F4 Externes Diff-Tool

- F4.1 Standard: `git difftool --no-prompt [--tool=<t>] <a> <b> -- <datei>` bzw. `git difftool --dir-diff --no-prompt [--tool=<t>] <a> <b>`.
- F4.2 Einstellung `historian.externalDiffTool` (leer = `diff.tool` aus der Git-Konfiguration). Ist nichts konfiguriert, kommt ein Hinweis mit Link zur Einstellung.
- F4.3 Externe Prozesse laufen losgelöst (detached); Fehler (Exit-Code ≠ 0 vor dem Start) werden als Fehlermeldung angezeigt.

### F5 Fehlerfälle

- Kein Git installiert, kein Repo, leeres Repo ohne Commits, Pfad außerhalb des Repos: jeweils eine verständliche Meldung im Panel bzw. als Notification.

## Nicht-funktionale Anforderungen

- N1 Kein Netzwerkzugriff, keine Telemetrie.
- N2 Nur lesende Git-Befehle; alle Git-Aufrufe über `execFile` ohne Shell (keine Injection über Dateinamen oder Refs).
- N3 Webview mit strikter Content Security Policy (Nonce, keine externen Ressourcen).
- N4 Unit-Test-Abdeckung für Parser, Graph-Layout und URI-Logik ≥ 80 %.
- N5 Unterstützte Plattformen: macOS (primär), Linux, Windows (best effort).
- N6 Minimale VS-Code-Version: 1.95.

## Akzeptanzkriterien MVP

1. `tgit log` öffnet aus einem beliebigen Unterordner eines Repos das Log, auch wenn VS Code noch nicht läuft oder ein anderes Fenster vorne ist.
2. Im Linux-Kernel-Repo oder einem vergleichbar großen Repo erscheint die erste Ansicht in unter 1 s, und Scrollen bleibt flüssig.
3. Doppelklick auf eine Datei öffnet den korrekten Diff; „extern“ öffnet Beyond Compare (mit `diff.tool=bc`).
4. Der Vergleich zweier Commits und der Vergleich mit dem Working Tree funktionieren.
5. `npm test` und `pre-commit run --all-files` sind grün, CI ist grün.
