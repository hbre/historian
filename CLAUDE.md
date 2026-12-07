# Historian

VS-Code-Extension, die den Log-Dialog von TortoiseGit nachbildet (Commit-Graph, Dateiliste, Diffs intern oder per `git difftool`). Start auch aus dem Terminal per `tgit log`.

## Dokumente (vor jeder Arbeit lesen)

- [docs/SPEC.md](docs/SPEC.md): Was gebaut wird, Akzeptanzkriterien
- [docs/DESIGN.md](docs/DESIGN.md): Architektur, Module, Protokoll, Git-Aufrufe
- [docs/TASKS.md](docs/TASKS.md): Tasks in Wellen, Status-Häkchen

## Arbeitsprozess

- Umsetzung pro Task durch einen günstigen Subagent (Sonnet/Haiku) mit Task-Text + SPEC + DESIGN als Kontext.
- Nach jeder Welle Review durch ein starkes Modell (Opus, `/code-review high`) gegen SPEC und DESIGN; Findings beheben, bevor die nächste Welle startet.
- Eine Claude-Session pro Welle. Der Stand steht im Repo, nicht im Chat.
- Ein Commit pro Task, Präfix mit Task-ID (`T03: logParser`). Erledigte Tasks in TASKS.md abhaken.
- Abweichungen vom DESIGN im selben Commit in DESIGN.md nachtragen.

## Regeln

- `src/core/` importiert niemals `vscode`; alles dort ist per Vitest testbar.
- Git nur über `execFile`/`spawn` mit Argument-Arrays, nie über eine Shell. Pfade nach `--`.
- Nur lesende Git-Befehle.
- Dokumentation und Kommentare auf Deutsch, Code-Bezeichner auf Englisch.

## Befehle

```bash
pre-commit install
pre-commit run --all-files
```

npm-Skripte (ab T01): `npm run build`, `npm run watch`, `npm test`, `npm run lint`, `npm run package`.
