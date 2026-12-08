# Historian

A simple git log tree viewer for VS Code, inspired by the TortoiseGit log dialog on Windows. It shows the commit graph with branches, tags and remotes, the list of changed files per commit, and diffs on double-click, either internal in VS Code or via an external tool (`git difftool`). Start it from VS Code (`Cmd+Alt+L` or `Ctrl+Alt+L`) or from the terminal with `tgit log`.

Status: in development. Requirements and architecture are described in [docs/SPEC.md](docs/SPEC.md), [docs/DESIGN.md](docs/DESIGN.md) and [docs/TASKS.md](docs/TASKS.md).

## Development

Prerequisites: Node.js (LTS), Git, [pre-commit](https://pre-commit.com).

```bash
npm ci
pre-commit install
```

In VS Code, `F5` starts an Extension Development Host (`npm run watch` runs automatically beforehand).

| Script                     | Purpose                                 |
| -------------------------- | --------------------------------------- |
| `npm run build`            | Build both bundles into `dist/`         |
| `npm run watch`            | Build in watch mode                     |
| `npm run lint`             | ESLint and typecheck (`tsc --noEmit`)   |
| `npm run typecheck`        | Typecheck only                          |
| `npm run format`           | Apply Prettier to all files             |
| `npm test`                 | Unit tests (Vitest)                     |
| `npm run test:coverage`    | Unit tests with coverage                |
| `npm run test:integration` | Integration tests in the Extension Host |
| `npm run package`          | Create a `.vsix` with `vsce`            |
| `pre-commit run -a`        | Run all formatting and lint hooks       |
