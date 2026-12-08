# Historian

A simple git log tree viewer for VS Code, inspired by the TortoiseGit log dialog on Windows. It shows the commit graph with branches, tags and remotes, the list of changed files per commit, and diffs on double-click, either internal in VS Code or via an external tool (`git difftool`). Start it from VS Code (`Cmd+Alt+L` or `Ctrl+Alt+L`) or from the terminal with `tgit log`.

Status: in development. Requirements and architecture are described in [docs/SPEC.md](docs/SPEC.md), [docs/DESIGN.md](docs/DESIGN.md) and [docs/TASKS.md](docs/TASKS.md).

## Start from the terminal: `tgit`

`bin/tgit` is a POSIX shell script without further dependencies. It determines the Git repo of the current directory and opens the log in VS Code via the URI handler of the extension. On macOS it uses `open`, otherwise `xdg-open`.

Installation via symlink from the repo root:

```bash
mkdir -p ~/.local/bin
ln -sf "$PWD/bin/tgit" ~/.local/bin/tgit
```

`~/.local/bin` must be in your `PATH`. Then:

```bash
tgit log                 # open the log of the repo
tgit log src/core        # only the history of this folder
tgit --help              # show help
```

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
