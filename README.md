# Historian for Git

A read-only Git log for VS Code in the style of the TortoiseGit log dialog: commit graph with branches, tags and remotes, the changed files of a commit, and diffs on double-click, internal in VS Code or in an external tool such as Beyond Compare (`git difftool`). It starts from VS Code or from the terminal with `tgit log`.

![Commit graph, commit details and file list](images/log.png)

![Double-click on a file opens the diff beside the log](images/diff.png)

![Two selected commits and the commit context menu](images/compare.png)

## Install

Requirements: VS Code 1.95 or newer (or a compatible editor) and Git.

Search for "Historian for Git" in the Extensions view. The extension is published as `hbre.historian-for-git` on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=hbre.historian-for-git) (VS Code) and on [Open VSX](https://open-vsx.org/extension/hbre/historian-for-git) (Kiro, VSCodium and other editors).

### `tgit`

`bin/tgit` opens the log of the current repository in VS Code (the extension must be installed). It is not part of the extension package. It needs Git and `open` (macOS) or `xdg-open` (Linux). Clone the repository and symlink the script into a directory on your `PATH`, for example `~/.local/bin`:

```bash
git clone https://github.com/hbre/historian.git
mkdir -p ~/.local/bin
ln -s "$PWD/historian/bin/tgit" ~/.local/bin/tgit
```

| Command           | Opens                                                         |
| ----------------- | ------------------------------------------------------------- |
| `tgit log`        | Log of the repository that contains the current directory     |
| `tgit log <path>` | Log of a file or directory, relative to the current directory |
| `tgit --help`     | Usage                                                         |

If the repository is open in the VS Code window that was used last, the log opens there, otherwise in a window with the repository (a new one if needed). VS Code may ask whether the extension may open the link.

## Usage

Open the log with `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L`, with the command "Historian: Show Log", with the Historian icon in the activity bar, with the "Show Log" button of a repository in the Source Control view, or with `tgit log`. "Show Log" in the context menu of the Explorer and of editor tabs shows the history of one file or folder.

| Action                               | Result                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| Click a commit                       | Message, author, date and changed files below                                      |
| `Cmd`/`Ctrl`-click a second commit   | Files changed from the older to the newer of the two                               |
| Double-click a file (or `Enter`)     | Diff with the default tool                                                         |
| Right-click a commit                 | Compare with working tree, copy hash, compare as directories in the external tool  |
| Right-click a file                   | Internal or external diff, open the file in this version, copy path                |
| Arrow keys, `Home`, `End`, page keys | Move in the commit list or the file list                                           |
| Drag the splitter                    | Resize the detail area                                                             |
| Search field                         | Text in the message, `author:<name>` or a hash prefix (4+ characters); hides graph |
| "All branches" / "Refresh"           | All refs or only the current branch / reload (the view does not update by itself)  |

Merge commits are compared with their first parent, root commits with the empty tree.

## Settings

| Setting                      | Default    | Meaning                                                                      |
| ---------------------------- | ---------- | ---------------------------------------------------------------------------- |
| `historian.defaultDiff`      | `internal` | Diff tool for double-click: `internal` or `external`                         |
| `historian.externalDiffTool` | empty      | Tool for `git difftool --tool=<name>`; empty = `diff.tool` of the Git config |
| `historian.openInNewWindow`  | `false`    | Move the log into its own window                                             |
| `historian.pageSize`         | `500`      | Commits loaded per block                                                     |

For Beyond Compare set `historian.externalDiffTool` to `bc`, or configure Git with `git config --global diff.tool bc`.

## Restricted Mode

The external diff tool and the comparison with the working tree can run commands configured in a repository. They therefore need a trusted window with a workspace folder that is the repository, contains it or lies inside it. Otherwise only the log and the internal diff between commits work.

## Development

Prerequisites: Node.js (LTS), Git, [pre-commit](https://pre-commit.com).

```bash
npm ci
pre-commit install
```

To try the current state in your installed VS Code:

```bash
npm run install:prerelease
```

This builds a `<next version>-dev.<time stamp>` package, installs it over the installed version and checks the result. `package.json` is not changed. To go back to the released version:

```bash
npm run install:marketplace
```

Both need `code` on your `PATH` (run "Shell Command: Install 'code' command in PATH" from the command palette). Reload the window afterwards.

In VS Code, `F5` starts an Extension Development Host (`npm run watch` runs automatically beforehand).

| Script                       | Purpose                                 |
| ---------------------------- | --------------------------------------- |
| `npm run build`              | Build both bundles into `dist/`         |
| `npm run watch`              | Build in watch mode                     |
| `npm run lint`               | ESLint and typecheck (`tsc --noEmit`)   |
| `npm run typecheck`          | Typecheck only                          |
| `npm run format`             | Apply Prettier to all files             |
| `npm test`                   | Unit tests (Vitest)                     |
| `npm run test:coverage`      | Unit tests with coverage                |
| `npm run test:integration`   | Integration tests in the Extension Host |
| `sh test/shell/tgit_test.sh` | Tests for `bin/tgit`                    |
| `npm run package`            | Create a `.vsix` with `vsce`            |
| `pre-commit run -a`          | Run all formatting and lint hooks       |

With `VSCODE_PATH=<executable>` the integration tests use an installed VS Code instead of downloading one.

Requirements and architecture: `docs/SPEC.md`, `docs/DESIGN.md`, `docs/TASKS.md`. Performance: `docs/PERFORMANCE.md`. Manual acceptance checklist: `docs/ACCEPTANCE.md`.

## License

Copyright (C) 2026 Henning Bredenkötter. Licensed under the GNU General Public License, version 3 only (`GPL-3.0-only`), see [LICENSE](LICENSE).

Historian is an independent project. It is not affiliated with or endorsed by the TortoiseGit project.
