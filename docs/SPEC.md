# SPEC: Historian (MVP)

A lean VS Code extension that replicates the log dialog of TortoiseGit: commit graph with branches, file list per commit, and diffs on double-click, either internal in VS Code or via an external tool such as Beyond Compare.

## Goals

- Start quickly from the command line (`tgit log`, `tgit commit`, `tgit sync`) and from VS Code.
- Overview of the history with all branches, tags and remotes.
- Diffs with as few clicks as possible.
- Changes to Git state are limited to commit (through VS Code's commit flow) and sync (`pull --ff-only`, `push`), each after an explicit user action (F6).

## Non-goals (MVP)

- No merge, rebase, cherry-pick, reset, stash, force push, or any other history rewrite. Commit and sync are in scope (F6).
- No custom diff viewer (internally we use `vscode.diff`).
- No Finder integration; no support for multi-root workspaces beyond the first matching repo.
- No blame, no stash view, no submodule navigation.

## User stories

| ID   | Story                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------- |
| US1  | As a developer, I type `tgit log` in the terminal and immediately see the log of the current repo in VS Code.              |
| US2  | As a developer, I open the log of the current repo in VS Code via `Cmd+Alt+L` or the command palette.                      |
| US3  | I see a commit graph with lanes, merge lines, branch, tag and remote badges, with HEAD highlighted.                        |
| US4  | I select a commit and see below it the message, author, date, hash and the changed files with status (A/M/D/R).            |
| US5  | Double-clicking a file opens the diff against the parent in the internal VS Code diff.                                     |
| US6  | Via the context menu I open the diff of a file in the external diff tool (`git difftool`).                                 |
| US7  | Via the context menu I compare the whole commit as a directory comparison in the external tool (`git difftool -d`).        |
| US8  | I mark two commits and compare them (file list and diffs as in US4 to US7).                                                |
| US9  | I compare a commit with the working tree.                                                                                  |
| US10 | I filter the list by text search (message, author, hash).                                                                  |
| US11 | `tgit log <file>` or "Show Log" in the Explorer context menu shows the history of only this file or folder.                |
| US12 | Long histories (100,000+ commits) stay usable: first view in under 1 s, loading more while scrolling.                      |
| US13 | As a developer, I type `tgit commit` in the terminal and VS Code opens the repo's Source Control view to commit.           |
| US14 | As a developer, I type `tgit sync` and, after a confirmation, the current branch is pulled (fast-forward only) and pushed. |

## Functional requirements

### F1 Start

- F1.1 Command `historian.showLog`, default keybinding `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L`.
- F1.2 Command `historian.showFileLog` in the context menu of the Explorer and editor tabs.
- F1.3 URI handler `vscode://<publisher>.historian/log?repo=<abs>&path=<rel, optional>`.
  - If `repo` is open in the current window (workspace folder that contains the repo or lies inside it), the view opens there.
  - Otherwise a request `{repo, path, createdAt}` is stored in `globalState` and the folder is opened with `vscode.openFolder` (new window). The extension in the new window reads the request on activation (`onStartupFinished`), executes it and deletes it. Requests older than 60 s are discarded.
- F1.4 Shell script `bin/tgit` with the subcommands `log [path]`, `commit` and `sync` (F6). Unknown subcommands print help. The script determines the repo via `git rev-parse --show-toplevel` and calls the URI with `open` (macOS) or `xdg-open` (Linux).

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

### F6 Write actions

- F6.1 `tgit commit` (URI route `commit`) opens the repo in VS Code, as in F1.3, and focuses the Source Control view. The user writes the message and commits there with VS Code's own commit flow. Historian creates no commits itself and runs no `git commit`.
- F6.2 `tgit sync` (URI route `sync`) brings the current branch up to date with its upstream: `git pull --ff-only`, then `git push` to the upstream. It never merges, rebases, force-pushes or pushes other branches.
- F6.3 Before any network call, a modal confirmation shows the branch, the upstream, the number of commits to pull and the number to push. Cancelling runs nothing. A `sync` URI alone never starts a pull or push without this confirmation.
- F6.4 If the branch has no upstream, the pull would not be a fast-forward, or the push is rejected, the error is shown and no further step runs. Nothing is retried with force.
- F6.5 `commit` and `sync` are not run in an untrusted workspace; the user sees a message instead.
- F6.6 Git prompts are disabled during sync (`GIT_TERMINAL_PROMPT=0`). Failed authentication shows an error and does not hang.

## Non-functional requirements

- N1 The extension makes no network access itself and no telemetry. Network access happens only through Git during an explicit sync (F6.2).
- N2 Read-only Git commands, plus the write operations of DESIGN "Write operations", which run only from explicit user actions; all Git calls via `execFile` without shell (no injection via file names or refs).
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
6. `tgit commit` opens the repo's Source Control view. `tgit sync` pulls (fast-forward only) and pushes only after the confirmation, and a failed step stops the sync.
