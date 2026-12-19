# Historian for Git

A Git log for VS Code in the style of the TortoiseGit log dialog: commit graph with branches, tags and remotes, the changed files of a commit, and diffs on double-click, internal in VS Code or in an external tool such as Beyond Compare (`git difftool`). From the graph you can switch branches, create worktrees and delete branches; viewing alone never changes the repository. It starts from VS Code or from the terminal with `tgit log`.

![Commit graph, commit details and file list](images/log.webp)

![Double-click on a file opens the diff beside the log](images/diff.webp)

![Two selected commits and the commit context menu](images/compare.webp)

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
| "Refresh"                            | Reload (the view does not update by itself)                                        |

Merge commits are compared with their first parent, root commits with the empty tree.

## Filter and view options

Nothing in this section changes the repository. Filters are not saved when the view closes; the view options are remembered per repository.

| Control                   | Result                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Branch selector           | All branches, the current branch, or "Select…" for any local branches, remote branches and tags                    |
| Two refs selected         | Both histories, `A..B` (in B, not in A) or `A...B` (in one, not in both); a button swaps A and B                   |
| "From" / "To"             | Commit date, whole days, both inclusive; each is optional                                                          |
| Search field and selector | Message (default), author or committer; words must all occur, `"quoted words"` are one term; "Regex", "Aa"         |
| "Clear"                   | Removes all filters                                                                                                |
| "View" menu               | First parent, no merges, labeled commits only, follow renames (log of one file), hide branch, remote or tag badges |
| Right-click a ref badge   | "Show log of <ref>"                                                                                                |

The graph is hidden while a search, a date range, "No merges", "Follow renames" or a range is active.

## Working tree, files and navigation

- **Working tree changes:** if the working tree or the index differs from HEAD, or there are untracked files, the list starts with this row. It shows staged, unstaged and untracked files (conflicts as `U`); double-click diffs HEAD against the working file. It is not shown with a search or date range, without the current branch in the list, or in Restricted Mode, and it is updated by "Refresh".
- **File list (right-click):** show the log of the file, save this version as…, compare with the working file, open the working file, reveal in Explorer. "Save this version as…" writes only the file you choose.
- **Navigation:** the parents in the detail area are links. `Alt+Left` / `Alt+Right` (or the arrow buttons) go back and forward through the selected commits. "Go to…" takes a hash, branch, tag or `HEAD` (pasting a hash into the list does the same), loads the list up to the commit and can be cancelled. "Contained in" lists the branches and tags that contain a commit.
- **Copy:** "Copy message" and "Copy commit info" (hash, author, date, message, changed files) in the commit menu; with two selected commits, both.

## Branches and worktrees

These actions need Git 2.23 or newer.

| Action                        | Result                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| Right-click a branch badge    | Switch to it (a remote branch gets a tracking branch), new worktree, delete branch |
| Right-click a commit or a tag | Check out detached, new branch here; on a commit also new worktree                 |
| "Fetch" button                | `git fetch --all --prune`                                                          |

- If local changes are in the way of a switch, "Stash, Switch and Restore" is offered. Nothing is ever switched with `--force`; if the changes cannot be restored, they stay in the stash.
- "Delete branch…" offers the local and the remote branch. A branch that is not fully merged is only deleted after a warning that names the number of commits that would be lost. The default branch of a remote needs an extra confirmation.

## Settings

| Setting                             | Default    | Meaning                                                                      |
| ----------------------------------- | ---------- | ---------------------------------------------------------------------------- |
| `historian.defaultDiff`             | `internal` | Diff tool for double-click: `internal` or `external`                         |
| `historian.externalDiffTool`        | empty      | Tool for `git difftool --tool=<name>`; empty = `diff.tool` of the Git config |
| `historian.openInNewWindow`         | `false`    | Move the log into its own window                                             |
| `historian.pageSize`                | `500`      | Commits loaded per block                                                     |
| `historian.worktreeLocation`        | `inside`   | New worktree: `inside` (`.worktrees/<branch>`) or `sibling` folder           |
| `historian.openWorktreeAfterCreate` | `ask`      | After creating a worktree: `ask`, `newWindow` or `never`                     |

For Beyond Compare set `historian.externalDiffTool` to `bc`, or configure Git with `git config --global diff.tool bc`.

## Restricted Mode

The external diff tool, the comparison with the working tree, the working tree row, "Compare with working file", fetch and all branch and worktree actions can run commands configured in a repository (hooks, filters). They therefore need a trusted window with a workspace folder that is the repository, contains it or lies inside it. Otherwise only the log and the internal diff between commits work.

## Development

Prerequisites: Node.js (LTS), Git, [pre-commit](https://pre-commit.com).

```bash
npm ci
pre-commit install
```

To try the current state in your installed IDE:

```bash
npm run install:prerelease
```

This builds a `<next version>-dev.<time stamp>` package, installs it over the installed version and checks the result. `package.json` is not changed. To go back to the released version (Marketplace, or Open VSX in Kiro and VSCodium):

```bash
npm run install:marketplace
```

The scripts use `code`, `kiro` or `codium`, depending on the integrated terminal they run in, and `code` elsewhere. Set `HISTORIAN_IDE` to choose another CLI (`code`, `code-insiders`, `codium`, `codium-insiders`, `kiro`, `cursor` or `windsurf`), for example `HISTORIAN_IDE=kiro npm run install:prerelease`. The CLI must be on your `PATH` (command palette: "Shell Command: Install ... command in PATH"). Reload the window afterwards.

In VS Code, `F5` starts an Extension Development Host (`npm run watch` runs automatically beforehand).

| Script                            | Purpose                                 |
| --------------------------------- | --------------------------------------- |
| `npm run build`                   | Build both bundles into `dist/`         |
| `npm run watch`                   | Build in watch mode                     |
| `npm run lint`                    | ESLint and typecheck (`tsc --noEmit`)   |
| `npm run typecheck`               | Typecheck only                          |
| `npm run format`                  | Apply Prettier to all files             |
| `npm test`                        | Unit tests (Vitest)                     |
| `npm run test:coverage`           | Unit tests with coverage                |
| `npm run test:integration`        | Integration tests in the Extension Host |
| `npm run test:ui`                 | UI tests in a real VS Code window       |
| `npm run test:integration:codium` | Integration tests in VSCodium           |
| `npm run test:ui:codium`          | UI tests in VSCodium                    |
| `sh test/shell/tgit_test.sh`      | Tests for `bin/tgit`                    |
| `npm run package`                 | Create a `.vsix` with `vsce`            |
| `pre-commit run -a`               | Run all formatting and lint hooks       |

The `:codium` variants run the same tests in VSCodium. They look for the VSCodium binary in its usual install location (Windows: `%LOCALAPPDATA%\Programs\VSCodium`, macOS: `/Applications/VSCodium.app`, Linux: `/usr/share/codium/codium`); set `VSCODIUM_PATH=<executable>` to use another one. Use the binary, not the `codium` command-line wrapper.

With `VSCODE_PATH=<executable>` the integration tests use an installed VS Code instead of downloading one.

Requirements and architecture: `docs/SPEC.md`, `docs/DESIGN.md`, `docs/TASKS.md`. Performance: `docs/PERFORMANCE.md`. Manual acceptance checklist: `docs/ACCEPTANCE.md`.

## License

Copyright (C) 2026 Henning Bredenkötter. Licensed under the GNU General Public License, version 3 only (`GPL-3.0-only`), see [LICENSE](LICENSE).

Historian is an independent project. It is not affiliated with or endorsed by the TortoiseGit project.
