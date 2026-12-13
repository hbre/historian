# SPEC: Historian (MVP)

A lean VS Code extension that replicates the log dialog of TortoiseGit: commit graph with branches, file list per commit, and diffs on double-click, either internal in VS Code or via an external tool such as Beyond Compare.

## Goals

- Start quickly from the command line (`tgit log`) and from VS Code.
- Overview of the history with all branches, tags and remotes.
- Diffs with as few clicks as possible.
- Nothing that changes Git state (read-only).

## Non-goals (MVP)

- No commit, merge, rebase, cherry-pick, reset, push or pull.
- No custom diff viewer (internally we use `vscode.diff`).
- No Finder integration; no support for multi-root workspaces beyond the first matching repo.
- No blame, no stash view, no submodule navigation.

## User stories

| ID   | Story                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------- |
| US1  | As a developer, I type `tgit log` in the terminal and immediately see the log of the current repo in VS Code.       |
| US2  | As a developer, I open the log of the current repo in VS Code via `Cmd+Alt+L` or the command palette.               |
| US3  | I see a commit graph with lanes, merge lines, branch, tag and remote badges, with HEAD highlighted.                 |
| US4  | I select a commit and see below it the message, author, date, hash and the changed files with status (A/M/D/R).     |
| US5  | Double-clicking a file opens the diff against the parent in the internal VS Code diff.                              |
| US6  | Via the context menu I open the diff of a file in the external diff tool (`git difftool`).                          |
| US7  | Via the context menu I compare the whole commit as a directory comparison in the external tool (`git difftool -d`). |
| US8  | I mark two commits and compare them (file list and diffs as in US4 to US7).                                         |
| US9  | I compare a commit with the working tree.                                                                           |
| US10 | I filter the list by text search (message, author, hash).                                                           |
| US11 | `tgit log <file>` or "Show Log" in the Explorer context menu shows the history of only this file or folder.         |
| US12 | Long histories (100,000+ commits) stay usable: first view in under 1 s, loading more while scrolling.               |

## Functional requirements

### F1 Start

- F1.1 Command `historian.showLog`, default keybinding `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L`.
- F1.2 Command `historian.showFileLog` in the context menu of the Explorer and editor tabs.
- F1.3 URI handler `vscode://<publisher>.historian-for-git/log?repo=<abs>&path=<rel, optional>`.
  - If `repo` is open in the current window (workspace folder that contains the repo or lies inside it), the view opens there.
  - Otherwise a request `{repo, path, createdAt}` is stored in `globalState` and the folder is opened with `vscode.openFolder` (new window). The extension in the new window reads the request on activation (`onStartupFinished`), executes it and deletes it. Requests older than 60 s are discarded.
- F1.4 Shell script `bin/tgit` with the subcommand `log [path]`. Unknown subcommands print help. The script determines the repo via `git rev-parse --show-toplevel` and calls the URI with `open` (macOS) or `xdg-open` (Linux).
- F1.5 Icon "Historian" in the activity bar with the view "Repositories": the repositories of the workspace folders, each once. A click opens the log of that repository. Without a repository, a note with a "Show Log" button.
- F1.6 "Show Log" button in the Source Control view (title of a Git repository and its row in "Source Control Repositories"): opens the log of that repository.

### F2 Log view

- F2.1 The view is a WebviewPanel in the editor area, titled `Log: <repo-name>` or `Log: <file>`. There is at most one panel per repo and path; calling it again focuses the existing panel.
- F2.2 Optional (setting `historian.openInNewWindow`, default `false`): move the panel into its own window after opening.
- F2.3 Layout: commit list at the top (graph, message with ref badges, author, date, short hash), detail area below (commit info on the left, file list on the right). The splitter is draggable.
- F2.4 Initially 500 commits are loaded (`--all`, `--topo-order`); more are loaded in blocks of 500 while scrolling. The list is virtualized.
- F2.5 Toolbar: search field, toggle "All branches" / "Current branch only", refresh button.
- F2.6 The view does not update automatically; refresh reloads and keeps the selection if the commit still exists.
- F2.7 Colors and fonts follow the VS Code theme (CSS variables `--vscode-*`).

### F3 Selection and comparison

- F3.1 A single click selects a commit, Cmd/Ctrl-click selects a second one. With two selected commits, the file list shows the differences older → newer.
- F3.2 Context menu on a commit: "Compare with working tree", "Copy hash", "Compare entire commit externally".
- F3.3 Context menu on a file: "Diff (internal)", "Diff (external)", "Open file in this version", "Copy path".
- F3.4 Double-click on a file = diff with the default tool from the setting `historian.defaultDiff` (`internal` | `external`, default `internal`).
- F3.5 Merge commits are compared against the first parent. The root commit is compared against the empty tree.
- F3.6 Status display: A, M, D, R (with old path), C, T. Binary files are marked; the internal diff is still attempted for them.

### F4 External diff tool

- F4.1 Default: `git difftool --no-prompt [--tool=<t>] <a> <b> -- <file>` or `git difftool --dir-diff --no-prompt [--tool=<t>] <a> <b>`.
- F4.2 Setting `historian.externalDiffTool` (empty = `diff.tool` from the Git configuration). If nothing is configured, a hint is shown with a link to the setting.
- F4.3 External processes run detached; errors (exit code ≠ 0 before start) are shown as an error message.

### F5 Error cases

- Git not installed, no repo, empty repo without commits, path outside the repo: in each case an understandable message in the panel or as a notification.

## Non-functional requirements

- N1 No network access, no telemetry.
- N2 Only read-only Git commands; all Git calls via `execFile` without shell (no injection via file names or refs).
- N3 Webview with a strict Content Security Policy (nonce, no external resources).
- N4 Unit test coverage of at least 80 % for parsers, graph layout and URI logic.
- N5 Supported platforms: macOS (primary), Linux, Windows (best effort).
- N6 Minimum VS Code version: 1.95.

## MVP acceptance criteria

1. `tgit log` opens the log from any subfolder of a repo, even if VS Code is not running yet or another window is in front.
2. In the Linux kernel repo or a comparably large repo, the first view appears in under 1 s, and scrolling stays smooth.
3. Double-clicking a file opens the correct diff; "external" opens Beyond Compare (with `diff.tool=bc`).
4. Comparing two commits and comparing with the working tree both work.
5. `npm test` and `pre-commit run --all-files` are green, CI is green.
