# SPEC: Historian

A lean VS Code extension that replicates the log dialog of TortoiseGit: commit graph with branches, file list per commit, and diffs on double-click, either internal in VS Code or via an external tool such as Beyond Compare.

## Goals

- Start quickly from the command line (`tgit log`) and from VS Code.
- Overview of the history with all branches, tags and remotes.
- Diffs with as few clicks as possible.
- Nothing changes Git state by itself; only the explicit actions of F6 to F8 and F14 to F18 write.

## Non-goals (MVP)

- No commit, merge, rebase, cherry-pick, reset or pull. No push, except deleting a remote branch (F8).
- No custom diff viewer (internally we use `vscode.diff`). The standalone app shows diffs with Monaco (DESIGN "Standalone app").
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

- N1 No telemetry. Network access only for actions the user starts that need it: fetch (F6.6), deleting a remote branch (F8) and pushing or deleting a remote tag (F18). The only other access is the Gravatar images of F20, which are off until the user turns them on.
- N2 Viewing uses only read-only Git commands; writing commands only for the actions of F6 to F8 and F14 to F18. All Git calls via `execFile`/`spawn` without shell (no injection via file names or refs).
- N3 Webview with a strict Content Security Policy (nonce). The only external resources allowed are images from `https://www.gravatar.com` (F20).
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

Revert, cherry-pick, reset, tag creation and deletion, merge, rebase, format patch, export, notes, bisect, blame, statistics, unified diff and selecting more than two commits.

### Acceptance criteria (iteration 3)

1. `A..B` and `A...B` show the same commits as `git log` with the same range.
2. In a repository with 100,000+ commits the first view still appears in under 1 s, and "Go to…" can be cancelled.
3. The log of a renamed file with "Follow renames" loads in blocks without gaps or duplicates.
4. The working tree row lists the same files as `git status`, ignored files excluded.
5. Nothing in this iteration changes the repository, the index or the working tree; "Save this version as…" writes only to the chosen file.

## Iteration 4: Cherry-pick, revert, reset, tags

The sections above stay valid, including the general rules G1 to G5. This iteration lifts the non-goals cherry-pick, revert and reset; the only new push is the push of a single tag.

### User stories

| ID   | Story                                                                                |
| ---- | ------------------------------------------------------------------------------------ |
| US25 | I cherry-pick one or two commits onto the current branch.                            |
| US26 | I revert one or two commits.                                                         |
| US27 | When a cherry-pick or revert stops, I see it in the log and continue, skip or abort. |
| US28 | I reset the current branch to a commit and know beforehand what gets lost.           |
| US29 | I create a tag at a commit, push it, and delete it locally or on the remote.         |

### F14 Cherry-pick

- F14.1 Commit context menu: "Cherry-pick onto <branch>…" ("onto HEAD" if detached). With two selected commits, both are applied, the older one first.
- F14.2 Choice: "Commit" (default), "Commit and record the origin" (`-x`), "Apply without committing". The last one requires a working tree and index without changes to tracked files.
- F14.3 For a merge commit a confirmation says that the changes relative to the first parent are applied.
- F14.4 A commit that is already part of the current branch is not applied; a message says so.

### F15 Revert

- F15.1 Commit context menu: "Revert…". With two selected commits, both are reverted, the newer one first.
- F15.2 Choice: "Commit" (default, with Git's message) or "Apply without committing" (same condition as F14.2).
- F15.3 For a merge commit a confirmation says that the revert is relative to the first parent and that merging the branch again will not bring the changes back.
- F15.4 A commit that is not part of the current branch needs a confirmation.

### F16 Stopped operations

- F16.1 While a cherry-pick or revert is in progress, also one started outside the extension, a bar above the list says so: "Open Source Control", "Continue", "Skip", "Abort". It updates on refresh and after every action.
- F16.2 "Continue" keeps the prepared commit message and refuses while there are unresolved files. "Skip" leaves out the current commit, also one that became empty. "Abort" returns to the state before the operation, after a confirmation.
- F16.3 Conflicts while applying without committing leave nothing to continue or abort. The message says so and offers "Undo", which restores the state before the action after a confirmation.
- F16.4 During a merge, rebase, cherry-pick or revert, the actions cherry-pick, revert and reset are refused with a message.

### F17 Reset

- F17.1 Commit context menu: "Reset <branch> to this…" ("Reset HEAD" if detached), with the choice "Mixed" (default, listed first), "Soft" or "Hard". Only the current branch can be reset.
- F17.2 A confirmation appears if commits become unreachable from every branch and tag (it names their number), or if "Hard" would lose file contents (it names the number of files): changes to tracked files, and untracked or ignored files that the target commit tracks. Git overwrites the latter without warning. "Mixed" asks as well if it would lose staged contents that the working tree no longer has.
- F17.3 If "Hard" or "Mixed" would lose files that a stash can take (changes to tracked files, untracked files), the confirmation also offers "Stash, then reset". The stash includes untracked files and is kept; ignored files and nested repositories are not stashed and stay listed in the confirmation. If only such files would be lost, the stash is not offered, because it would save nothing.
- F17.4 After the reset, a notification names the old and the new commit and offers "Copy old hash".

### F18 Tags

- F18.1 Commit context menu: "New tag here…": name and optional message. With a message the tag is annotated, otherwise lightweight. An existing tag is never moved.
- F18.2 Context menu on a tag badge (and after creating): "Push tag to <remote>…". A tag of the same name at another object on the remote is not overwritten.
- F18.3 Context menu on a tag badge: "Delete tag…", one multi-select of "local <tag>" (preselected) and "<tag> on <remote>" (not preselected) for every remote that has it. It is followed by one confirmation.
- F18.4 If a remote cannot be asked, the local side is still offered and the dialog says which remote is missing.
- F18.5 Deleting on the remote fails if the tag there has changed since the dialog asked.

### Out of scope (later iterations)

Merge, rebase, squash, ranges of more than two commits, editing commit messages, pushing branches, signing options.

### Acceptance criteria (iteration 4)

1. A conflicting cherry-pick can be resolved in Source Control and continued from the log; "Abort" restores the previous HEAD and working tree.
2. A hard reset never removes or overwrites file contents without a confirmation that counts them.
3. After "Apply without committing" no operation is left in progress.
4. Creating, pushing and deleting a tag work with a bare repository as remote; a tag moved on the remote is neither overwritten nor deleted.
5. In Restricted Mode none of these actions can be triggered.

## Iteration 5: Columns and Gravatar

The sections above stay valid. Everything in this iteration is display only.

### User stories

| ID   | Story                                                                                 |
| ---- | ------------------------------------------------------------------------------------- |
| US30 | I change the width of the columns of the commit list and hide columns I do not need.  |
| US31 | I switch the date column between date and time and the relative time ("3 hours ago"). |
| US32 | I see the Gravatar image next to the name of the author, if I turn it on.             |

### F19 Columns

- F19.1 The commit list has a header row: Graph, Message, Author, Date, Hash. It stays in place while the list scrolls, and its columns line up with the rows.
- F19.2 The width of Graph, Author, Date and Hash is changed by dragging the border in the header, or with the left and right arrow keys while the border has the focus. The border follows the pointer. The message takes the remaining width and always keeps a minimum. A double-click on a border restores the default width of that column.
- F19.3 Graph, Author, Date and Hash can each be hidden and shown again, in the "View" menu and in the context menu of the header. The message is always shown. Hiding the graph does not change which commits are listed.
- F19.4 "Relative dates" (same menus, default off): the date column shows the time since the commit ("3 hours ago"), kept current while the view is open. The tooltip shows date and time. The detail area always shows date and time.
- F19.5 "Reset columns" (same menus) restores the default widths and shows all columns.
- F19.6 Widths, hidden columns, "Relative dates" and "Gravatar images" are remembered for all repositories. A change also applies to the other open logs of the window.

### F20 Gravatar

- F20.1 "Gravatar images" (same menus as F19.3, default off): the image of the author is shown next to the name in the author column and in the detail area.
- F20.2 While the option is off, nothing is requested. While it is on, `https://www.gravatar.com` receives the SHA-256 hash of the email address of the authors shown, never the address itself, and no referrer.
- F20.3 Without a network connection the name stays, without an image and without an error message. An address unknown to Gravatar gets a generated pattern.

### Acceptance criteria (iteration 5)

1. After changing widths, hiding a column and closing the view, a new log (also of another repository) looks the same.
2. Header and rows line up at every width of the view, also with a visible scroll bar.
3. With "Gravatar images" off, the page contains no image element and requests nothing.

## Iteration 6: Localization

The sections above stay valid. English is the default language, German the first and for now only translation. The texts quoted in this document are the English ones.

### User stories

| ID   | Story                                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------------------- |
| US33 | I use Historian in German if my VS Code is in German; the standalone app follows the language of my system.      |
| US34 | I choose the language of Historian myself, whatever the language of VS Code or of the system is.                 |
| US35 | As a contributor, I add another language with new files and an entry in a list, and a test says what is missing. |

### F21 Language

- F21.1 Every text of the interface is translated: toolbar, header, list, detail area, menus, pickers, questions, confirmations, notifications, error messages, tooltips and texts for screen readers. In the app also its settings and diff windows, the menu bar and the native dialogs.
- F21.2 Setting `historian.language`: `auto` (default), `en`, `de`. `auto` is the display language of VS Code. The app has the same choice in its settings window; there `auto` is the language of the system.
- F21.3 A language without a translation becomes English. A text that a translation does not have is shown in English.
- F21.4 A change of the setting counts at once, also in open logs. Filter and view options stay as they are; the list starts at the top without a selection.
- F21.5 With `auto`, dates and relative times are in the language of the user, as before, also if the texts are English. That is the language of the system on macOS and Linux; on Windows it is the display language of VS Code, which VS Code sets for its pages. With a chosen language they are in that one, in the regional form the user has set up for it (`en-GB`), if any.
- F21.6 The names of commands and views and the descriptions of the settings are in the manifest. VS Code translates them itself, so they follow its display language, not `historian.language`. The same counts for what VS Code adds to a dialog ("Cancel").
- F21.7 Terms of Git stay as they are in German: commit, branch, tag, cherry-pick, reset, revert, merge, rebase, stash, worktree, HEAD, upstream, fetch, push and the like.
- F21.8 A number and its noun agree ("1 commit", "2 commits") in every language.
- F21.9 A confirmation says the same in every language: what gets lost, how much of it, and what the button does.
- F21.10 Not translated: content of the repository, messages of Git itself, the text of "Copy commit info" (the format of `git log`), the tab title `Log: <name>`, the search prefix `author:`, the names of the settings and their values, and the terminal commands `tgit` and `historian`.

### Out of scope (later iterations)

More languages, right-to-left scripts, translated documentation, formatting of numbers (thousands separators).

### Acceptance criteria (iteration 6)

1. With `historian.language` = `de` there is no English text in the log view, its menus and its dialogs, apart from F21.7 and F21.10.
2. With VS Code in a language without a translation, the texts are English and the dates are in the language of the user.
3. A change of the setting while a log is open changes its texts without a restart and keeps the filter.
4. A test fails if a translation lacks a text, a placeholder or a plural form, or if the manifest lacks a language.
5. Names from the repository appear literally in a translated text, also `<b>`, `{path}` and `$&`.
6. In the app, the menu bar and the question about trust are in the chosen language.

## App: Recent repositories and favorites

Only the standalone app; in VS Code the view "Repositories" (F1.5) does this.

- F22.1 "File > Open Repository…" (`Cmd+O` or `Ctrl+O`) asks for a folder and opens its log.
- F22.2 "File > Open Recent" lists the favorites and then the ten last opened repositories and worktrees; a favorite appears only once.
- F22.3 A folder that is no longer a repository, such as a removed worktree, is not listed.
- F22.4 "File > Add to Favorites" and "Remove from Favorites" act on the repository of the front window.
- F22.5 A start outside a repository shows a start window with these lists and "Open Folder…"; an entry can be made a favorite there. Without any known repository the folder dialog appears at once.
