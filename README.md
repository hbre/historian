# Historian

VS-Code-Extension, die den Log-Dialog von TortoiseGit nachbildet: Commit-Graph mit Branches, Tags und Remotes, Dateiliste pro Commit und Diffs per Doppelklick, intern in VS Code oder über ein externes Tool (`git difftool`). Start aus VS Code (`Cmd+Alt+L` bzw. `Ctrl+Alt+L`) oder aus dem Terminal per `tgit log`.

Status: in Entwicklung. Anforderungen und Architektur stehen in [docs/SPEC.md](docs/SPEC.md), [docs/DESIGN.md](docs/DESIGN.md) und [docs/TASKS.md](docs/TASKS.md).

## Entwicklung

Voraussetzungen: Node.js (LTS), Git, [pre-commit](https://pre-commit.com).

```bash
npm ci
pre-commit install
```

In VS Code startet `F5` einen Extension Development Host (vorher läuft automatisch `npm run watch`).

| Skript                     | Zweck                                        |
| -------------------------- | -------------------------------------------- |
| `npm run build`            | Beide Bundles nach `dist/` bauen             |
| `npm run watch`            | Bauen im Watch-Modus                         |
| `npm run lint`             | ESLint und Typecheck (`tsc --noEmit`)        |
| `npm run typecheck`        | Nur Typecheck                                |
| `npm run format`           | Prettier auf alle Dateien anwenden           |
| `npm test`                 | Unit-Tests (Vitest)                          |
| `npm run test:coverage`    | Unit-Tests mit Coverage                      |
| `npm run test:integration` | Integrationstests im Extension Host          |
| `npm run package`          | `.vsix` mit `vsce` erzeugen                  |
| `pre-commit run -a`        | Alle Formatierungs- und Lint-Hooks ausführen |
