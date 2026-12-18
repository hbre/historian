# SPEC: Historian

A lean VS Code extension that replicates the log dialog of TortoiseGit: commit graph with branches, file list per commit, and diffs on double-click, either internal in VS Code or via an external tool such as Beyond Compare.

## Goals

- Start quickly from the command line (`tgit log`) and from VS Code.
- Overview of the history with all branches, tags and remotes.
- Diffs with as few clicks as possible.
- Nothing changes Git state by itself; only the explicit actions of F6 to F8 write.

## Non-goals (MVP)

- No commit, merge, rebase, cherry-pick, reset or pull. No push, except deleting a remote branch (F8).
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

- N1 No telemetry. Network access only for actions the user starts that need it: fetch (F6.6) and deleting a remote branch (F8).
- N2 Viewing uses only read-only Git commands; writing commands only for the actions of F6 to F8. All Git calls via `execFile`/`spawn` without shell (no injection via file names or refs).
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

## Iteration 2: Branch and worktree actions

The MVP sections above stay valid. "Tree" means the commit graph; the actions start from the ref badges and commit rows of the log list.

### User stories

| ID   | Story                                                                                        |
| ---- | -------------------------------------------------------------------------------------------- |
| US13 | Via the context menu of a branch badge I switch to the branch; a remote branch gets tracked. |
| US14 | From any commit I create a new worktree.                                                     |
| US15 | Via the context menu of a branch badge I delete the branch locally, on the remote, or both.  |
| US16 | From a commit or tag I check out detached, or create a new branch there.                     |
| US17 | A toolbar button fetches from all remotes and removes stale remote branches.                 |

### General rules for writing actions

- G1 Git 2.23 or newer (`git switch`).
- G2 In Restricted Mode and for repositories outside the workspace, all writing actions and fetch are disabled (hooks and configuration can execute code).
- G3 One writing action per repository at a time, with progress notification. Afterwards the view reloads. Errors show Git's message.
- G4 Never `--force` for switch or worktree removal. `-D` only after a confirmation.
- G5 Git never prompts on a terminal; authentication comes from the credential helper or SSH agent.

### F6 Switch

- F6.1 Context menu on a local branch badge: "Switch to <branch>" (`git switch`). Disabled for the current branch.
- F6.2 Context menu on a remote branch badge: "Switch to <branch> (tracking <remote>/<branch>)" (`git switch --track`). If a local branch of that name exists, it is switched to as it is (no reset, no pull); the menu says so. `<remote>/HEAD` has no actions.
- F6.3 If Git refuses because local changes or untracked files would be overwritten, a dialog offers "Stash, switch and restore". This stashes including untracked files, switches and pops the stash. If switching fails, the stash is popped again. If popping conflicts, the stash is kept and a message says so. Ignored files that are in the way are never overwritten and not stashed; a message names them. If only the staged state cannot be restored, the stash is kept too.
- F6.4 A branch checked out in another worktree cannot be switched to; the message offers to open that worktree.
- F6.5 Context menu on a commit or tag badge: "Check out (detached)" and "New branch here…" (name input, checkbox or choice "switch to it", default yes).
- F6.6 Toolbar button "Fetch": `git fetch --all --prune`. Refused if a fetch refspec writes to local branches or tags; refspecs outside `refs/remotes/` turn pruning off.

### F7 New worktree

- F7.1 Context menu on a commit (and on its branch badges): "New worktree here…".
- F7.2 Dialog: choose a branch at this commit that is not checked out elsewhere, or enter a new branch name. Choosing a remote branch creates a local tracking branch (or uses the existing local one). No detached worktrees.
- F7.3 Setting `historian.worktreeLocation`: `inside` (default) = `<main worktree>/.worktrees/<branch>`, `sibling` = `<main worktree>/../<repo-name>--<branch>`. In `<branch>`, `/` becomes `-`. The proposed path can be edited before creating; an existing non-empty folder is rejected.
- F7.4 If the path lies inside the main worktree under `.worktrees/`, `.worktrees/` is added to `info/exclude` of the common Git directory, unless it is already ignored.
- F7.5 Setting `historian.openWorktreeAfterCreate`: `ask` (default, notification with "Open in new window" and "Copy path"), `newWindow`, `never`.

### F8 Delete branch

- F8.1 Context menu on a local or remote branch badge: "Delete branch…". Disabled for the current branch.
- F8.2 One multi-select dialog with "local <branch>" and "remote <remote>/<branch>" (upstream of the local branch, or the clicked remote branch and its local tracking branch), both preselected. Only existing sides are listed. If the two branches have different names (e.g. `feature` with the upstream `origin/develop`), only the clicked side is preselected.
- F8.3 Exception: the default branch of a remote (`<remote>/HEAD`) is not preselected on the remote side and needs an extra confirmation. Without `<remote>/HEAD`, `main` and `master` count as default branch.
- F8.4 Merged means what `git branch -d` means: merged into the upstream, without upstream into HEAD. An upstream that is deleted in the same action does not count; then HEAD decides. A remote branch deleted alone counts as merged if its tip is reachable from the local branch or HEAD.
- F8.5 Merged branches are deleted without further question (`-d`). Otherwise one confirmation names the branch and the number of commits that would become unreachable; only then `-D` or the remote deletion runs.
- F8.6 Remote deletion fails if the branch on the remote has moved since the last fetch.
- F8.7 If the local branch is checked out in a linked worktree, a confirmation offers to remove the worktree first. This only works if it is clean. The main worktree and the worktree open in this window are never removed. Files marked assume-unchanged or skip-worktree count as changes. Ignored files are deleted with the worktree; the confirmation names them.

### Acceptance criteria (iteration 2)

1. Switching to a remote-only branch creates a local branch with the correct upstream.
2. With conflicting local changes, stash-and-switch restores the changes; on a conflict nothing is lost.
3. Both worktree locations work, also when the view shows a linked worktree; `git status` stays clean.
4. Deleting a pushed but unmerged branch (both sides selected) asks first. Deleting a merged branch does not.
5. In Restricted Mode no writing action can be triggered.

## Iteration 3: Filter, navigate, look up

The sections above stay valid. Everything in this iteration is read-only; it closes gaps to the TortoiseGit log dialog. F9.1 replaces the scope toggle of F2.5.

### User stories

| ID   | Story                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------- |
| US18 | I limit the log to some branches or tags, or see what one branch has that another has not.          |
| US19 | I limit the log to a date range and search with several words, regular expressions or by committer. |
| US20 | I simplify the history: first parent, no merges, labeled commits only, follow renames.              |
| US21 | I see my uncommitted changes as the first row of the log and open their diffs.                      |
| US22 | From a file of a commit I open its log, save that version or compare it with the working file.      |
| US23 | I jump to a parent, a hash, a branch or a tag, and back again.                                      |
| US24 | I see which branches and tags contain a commit, and copy its message or all its information.        |

### F9 Filter

- F9.1 Branch filter in the toolbar: "All branches" (default), "Current branch", "Select…" (multi-selection of local branches, remote branches and tags).
- F9.2 With exactly two refs A and B selected, the mode can be chosen: both histories (default), `A..B` (in B, not in A), `A...B` (in one of them, not in both). A button swaps A and B.
- F9.3 Context menu on a ref badge: "Show log of <ref>".
- F9.4 Date range: fields "From" and "To" (commit date, whole local days, both inclusive, each optional).
- F9.5 Search field with a choice "Message" (default), "Author", "Committer" and the switches "Regex" and "Match case". In message search without regex, words separated by spaces must all occur; "quoted words" are one term. The prefix `author:` and the lookup of hash prefixes stay.
- F9.6 Filters combine (AND). One control clears all of them. An empty result says that filters are active. Filters are not saved when the view closes.

### F10 View options

A "View" menu in the toolbar. The options are remembered per repository.

- F10.1 "First parent": only the first parent of merge commits is followed.
- F10.2 "No merges": merge commits are hidden.
- F10.3 "Labeled commits only": commits with a branch or tag (Git may keep a few commits needed to connect them).
- F10.4 "Follow renames": only in the log of a single file; the history continues under earlier names.
- F10.5 "Labels": local branches, remote branches and tags can each be hidden. This changes only the badges, not the commits shown. The current branch and HEAD are always shown.
- F10.6 The graph is hidden while a search, a date range, "No merges", "Follow renames" or a range scope (`A..B`, `A...B`) is active.

### F11 Working tree changes

- F11.1 If the working tree or the index differs from HEAD, or there are untracked files, the list starts with the row "Working tree changes". With a path filter only changes under that path count.
- F11.2 Selecting it shows one file list: staged and unstaged changes against HEAD, untracked files marked as such, conflicted files as `U`.
- F11.3 Double-click diffs HEAD against the working file. The external diff is not offered for untracked files; the external directory comparison does not contain them, and the menu says so.
- F11.4 The row is not shown if the current branch is not part of the list, while a search or date range is active, in an empty repository and in Restricted Mode.
- F11.5 It appears as soon as it is known and does not delay the first view. It is updated by refresh only (F2.6).

### F12 File list actions

- F12.1 "Show log of this file" opens the log view of that path (F2.1).
- F12.2 "Save this version as…" writes the file as of that commit to a chosen location. Disabled for deleted files.
- F12.3 "Compare with working file" diffs the version of the commit against the current file.
- F12.4 "Open working file" and "Reveal in Explorer" for files that exist in the working tree.

### F13 Navigation and commit information

- F13.1 The parents in the detail area are links that select the parent.
- F13.2 Back and forward through the selected commits (toolbar buttons, `Alt+Left`, `Alt+Right`).
- F13.3 "Go to…": hash, branch, tag or `HEAD`. Pasting a hash while the list has the focus does the same. The list loads up to that commit; this can be cancelled. If the commit is not part of the filtered list, a message says so.
- F13.4 The detail area offers "Contained in": local branches, remote branches and tags that contain the commit, computed on demand.
- F13.5 Commit context menu: "Copy message" and "Copy commit info" (hash, author, date, message, changed files). With two selected commits, both.

### Out of scope (later iterations)

Revert, cherry-pick, reset, tag creation and deletion, merge, rebase, format patch, export, notes, bisect, blame, statistics, unified diff, Gravatar (needs network access) and selecting more than two commits.

### Acceptance criteria (iteration 3)

1. `A..B` and `A...B` show the same commits as `git log` with the same range.
2. In a repository with 100,000+ commits the first view still appears in under 1 s, and "Go to…" can be cancelled.
3. The log of a renamed file with "Follow renames" loads in blocks without gaps or duplicates.
4. The working tree row lists the same files as `git status`, ignored files excluded.
5. Nothing in this iteration changes the repository, the index or the working tree; "Save this version as…" writes only to the chosen file.
