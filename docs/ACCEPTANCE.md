# Acceptance checklist (T14)

Manual run of what the automated tests do not prove (SPEC acceptance criteria and F1 to F5). Ordered by importance. Tick an item if the expected result is what you see, or if automated tests assert all of it; which test proves what, and what is planned for the open items, is in [ACCEPTANCE-COVERAGE.md](ACCEPTANCE-COVERAGE.md).

The unit and integration tests already cover the Git calls, parsers, graph layout, URI and pending-request logic, message routing, trust decisions, `git difftool` with a fake tool, and in a real VS Code: activation, `showLog` and the file log, the internal diff and the URI handler.

## Preparation

In the root of the clone (`~/repos/historian` below; adapt the path):

```bash
npm ci && npm run package
code --install-extension historian-for-git-*.vsix --force
mkdir -p ~/.local/bin && ln -sf "$PWD/bin/tgit" ~/.local/bin/tgit
command -v tgit # must print the link; otherwise add ~/.local/bin to PATH
sh test/fixtures/make-repo.sh /tmp/hist-demo
sh test/fixtures/make-repo.sh /tmp/hist-other
```

Reload open VS Code windows. In VS Code, open `/tmp/hist-demo` once and trust it.

## 1. `tgit log` with the installed extension (criterion 1)

If VS Code asks whether Historian for Git may open the link, allow it. In every case the tab is titled `Log: hist-demo` (or the file name), and the commits are listed.

- [ ] **VS Code closed** (`Cmd+Q`): `cd /tmp/hist-demo/src && tgit log`. VS Code starts and shows the log of the whole repository. A new window is opened unless the restored window already has the repository.
- [x] **VS Code running, repository open** in the window used last: `tgit log`. The log opens in that window; a second `tgit log` only focuses the tab.
- [ ] **Other window in front** (only another folder, e.g. `hist-other`, is open): `cd /tmp/hist-demo && tgit log`. A new window with `hist-demo` opens and shows the log.
- [ ] **Focus change between two windows:** open `hist-demo` in window A and `hist-other` in window B, click B last, then run `tgit log` in `/tmp/hist-demo` in an external terminal. Window A comes to the front and shows the log within about 1 s. No third window opens, and B shows nothing.
- [ ] **File and folder:** `cd /tmp/hist-demo/src && tgit log main.txt` shows `Log: main.txt` with only its commits. `tgit log .` shows `Log: src`.
- [x] **Outside a repository:** `cd /tmp && tgit log` prints an error in the terminal and opens nothing.

## 2. Beyond Compare (criterion 3)

On 2026-12-13 this machine had no global `diff.tool`, and `bcomp` was at `/opt/homebrew/bin/bcomp`. Check with `git config --global diff.tool; command -v bcomp`. Set the tool for this test (undo afterwards with `git config --global --unset diff.tool`):

```bash
git config --global diff.tool bc
```

Quit VS Code and start it from the Dock, so that the test does not depend on the `PATH` of a terminal. Open the log of `/tmp/hist-demo`.

- [x] **File:** select "Extend app.txt", right-click `src/app.txt`, "Diff (external)". Beyond Compare opens with the old content left and the new content right.
- [x] **Rename:** select "Rename app.txt to main.txt", same action. Both sides have content.
- [x] **Directory, one commit:** right-click a commit, "Compare entire commit externally". Beyond Compare opens a folder comparison with exactly the changed files.
- [x] **Directory, two commits:** `Cmd`-click two commits, right-click one of them, "Compare selected commits externally". Older left, newer right.
- [x] **Double-click:** set `historian.defaultDiff` to `external` and double-click a file. Beyond Compare opens.
- [x] **Without Git configuration:** unset `diff.tool`; "Diff (external)" shows "No external diff tool is configured" with "Open Settings". Then set `historian.externalDiffTool` to `bc`; Beyond Compare opens again. Reset both settings.

## 3. Comparing and diffs in the view (criterion 4)

In the log of `/tmp/hist-demo`:

- [x] **Double-click** a file: the diff opens beside the log, and the log keeps the focus.
- [x] **Two commits:** `Cmd`-click two commits. Both are highlighted, the detail area shows "Comparing two commits" with From (older) and To (newer), whatever the click order. `Cmd`-click one again: back to one commit.
- [x] **Working tree:** edit `README.md` without committing, right-click a commit, "Compare with working tree". The file is listed; double-click shows your edit on the right.
- [x] **File menu:** "Open file in this version" opens the old content; it is disabled for a deleted file. "Copy path" and, in the commit menu, "Copy hash" put the text into the clipboard.

## 4. Mouse, keyboard and window

- [x] **Keyboard:** arrows, `Home`, `End`, page keys move the selection in the commit list and the file list; `Enter` on a file opens the diff. The context menu closes with `Escape` or a click elsewhere.
- [x] **Splitter:** drag it up and down, also with arrow keys when it has the focus. Both areas stay visible; the height is kept while the tab is hidden.
- [x] **Search and scope:** `author:grace`, then a hash prefix, then clear the field (graph returns). Choose "Current branch" in the branch selector: the "Docs" commits disappear. "Refresh" after a new commit shows it and keeps the selection.
- [x] **Theme:** switch between a light, a dark and a high contrast theme (`Cmd+K Cmd+T`) with the log open. Text, badges, graph, selection and menus stay readable without reloading.
- [x] **Entry points:** `Cmd+Alt+L`, "Historian: Show Log" in the command palette, "Show Log" in the context menu of a file in the Explorer and of an editor tab.
- [x] **`historian.openInNewWindow`:** enable it and open the log again (close the old tab first). The view moves into its own window, shows the commits, and a double-click opens the diff there. Disable it afterwards.

## 5. Restricted Mode

A repository counts as trusted if the window is trusted **and** one of its workspace folders equals the repository, contains it, or lies inside it (real paths, `src/vscode/trust.ts`). In particular, trusting only a subfolder also trusts the parent repository including its `.git/config`. Untrusted repositories still show the log and the diff between commits; Git then fetches nothing.

- [x] **Window not trusted** ("Workspaces: Manage Workspace Trust", "Don't Trust"): the log and the internal diff work. "Diff (external)", "Compare entire commit externally" and "Compare with working tree" show "... not available in Restricted Mode" with "Manage Workspace Trust"; nothing starts.
- [x] **Repository outside the workspace:** in the trusted `hist-demo` window, open `/tmp/hist-other/README.md` (File, Open; choose "Open" if VS Code asks) and press `Cmd+Alt+L`. The log of `hist-other` shows, and the three actions above are blocked.
- [x] **Subfolder:** open only `/tmp/hist-demo/src` and trust it. The three actions work.

## 6. Large repository (criterion 2)

```bash
node test/perf/make-big-repo.mjs /tmp/hist-big 1200000 # takes a while, about 600 MB of history
code /tmp/hist-big
```

Better still, use a clone of the Linux kernel. Numbers to compare with are in [PERFORMANCE.md](PERFORMANCE.md).

- [ ] First rows appear in under 1 s after `Cmd+Alt+L` (without a commit-graph they are a preview in date order, replaced after some seconds; `git commit-graph write --reachable` avoids this).
- [ ] Scrolling with the trackpad is smooth, also after several further blocks have loaded.

Without commit-graph (`rm -f /tmp/hist-big/.git/objects/info/commit-graph; rm -rf /tmp/hist-big/.git/objects/info/commit-graphs`, then reload the window):

- [ ] **Select during the preview:** select one commit, and in a second run two. The file list appears, and the detail area never stays on "loading".
- [ ] **Search, scope and refresh during the preview:** an older list never replaces a newer one.
- [ ] **Close the tab** during the preview and after the list is complete: `pgrep -fl "git.*log"` shows no process.
- [ ] **Idle:** leave the tab for more than 2 minutes. The `git log` process is gone, and scrolling still loads further blocks.
- [ ] **Restricted Mode:** "Don't Trust" the window. The log opens and loads further blocks.

## 7. Error cases and CI (F5, criterion 5)

- [x] `Cmd+Alt+L` in a folder without repository, and in a fresh `git init` folder: an understandable message, no empty or broken view.
- [x] **Git missing:** start a second instance with a `PATH` without Git: `env PATH=/nonexistent VSCODE_CLI=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" --user-data-dir /tmp/hist-nogit /tmp/hist-demo`. (`VSCODE_CLI` keeps VS Code from reading `PATH` from the login shell). `Cmd+Alt+L` says that Git was not found.
- [x] Locally: `VSCODE_PATH="/Applications/Visual Studio Code.app/Contents/MacOS/Code" npm run test:integration` passes. (2026-12-19 on Windows with the downloaded VS Code: 50 passing.)
- [x] After the push, the CI run is green, including the integration tests on ubuntu, macos and windows. (2026-12-19, commit `bcdad4d`.)

Not tested: Linux and Windows by hand, and a real clone of the Linux kernel.

## Cleanup

`rm -rf /tmp/hist-demo /tmp/hist-other /tmp/hist-big /tmp/hist-nogit`, and undo the settings and the Git configuration changed above.

# Iteration 2: Git actions (T21)

Manual run of what the automated tests do not prove: the menus, dialogs and notifications of SPEC F6 to F8. The unit tests already cover every flow against real Git with a stand-in for the dialogs; the integration tests cover switch, fetch and a repository outside the workspace.

## Preparation

A repository with a bare remote that can be thrown away. Open `/tmp/hist-actions/repo` in VS Code and trust it.

```bash
mkdir -p /tmp/hist-actions && sh test/fixtures/make-repo.sh /tmp/hist-actions/repo
```

```bash
cd /tmp/hist-actions && git clone -q --bare repo remote.git && git -C repo remote add origin ../remote.git && git -C repo fetch -q && git -C repo branch -q -u origin/main main && git -C repo remote set-head origin main && git -C remote.git branch only-remote main
```

## 1. Fetch and switch

- [x] "Fetch" shows a progress notification; the badge `origin/only-remote` appears.
- [x] Right-click the badge `origin/only-remote`: "Switch to only-remote (tracking origin/only-remote)". Afterwards the local branch is current and `git status -sb` names the upstream (criterion 1).
- [x] The current branch has "Switch to" and "Delete branch…" disabled.
- [x] Switch to `main`. Edit `src/main.txt` without committing and switch to `feature`: "Stash, Switch and Restore" is offered. Cancel changes nothing; accepting keeps the edit, or keeps the stash and says so (criterion 2).
- [x] Right-click a tag badge or a commit, "Check out (detached)", then "New branch here…" with and without switching. An existing or invalid name is rejected while typing.

## 2. New worktree (criterion 3)

- [x] "New worktree here…" on a commit: pick a branch or "New branch…"; the proposed path is `<repo>/.worktrees/<branch>` and can be edited. The notification offers "Open in New Window" and "Copy Path". `git status` stays clean.
- [x] With `historian.worktreeLocation` = `sibling`, also from a log of the linked worktree: the folder is `../repo--<branch>`.
- [x] A branch that is checked out in a worktree: "Switch to" reports it and "Open Worktree" opens it.

## 3. Delete (criterion 4)

- [x] Delete a pushed, merged branch with both sides selected: no further question.
- [x] Delete an unmerged branch: one warning with the number of lost commits; Cancel keeps both sides.
- [x] `origin/main` is not preselected and needs its own confirmation.
- [x] Delete a branch that is checked out in a clean worktree: the worktree is removed after a confirmation; with an uncommitted file it is refused.

## 4. Restricted Mode (criterion 5)

- [x] Window not trusted, and a repository outside the workspace: "Fetch" and all action menu entries are disabled.
- [x] After trusting the window, "Refresh" enables them.

## Cleanup

`rm -rf /tmp/hist-actions`

# Iteration 3: Filter, navigate, look up (T28)

Manual run of what the automated tests do not prove: the toolbar, menus and keys of SPEC F9 to F13 in a real VS Code. The unit tests cover the Git calls and the models; the integration tests cover the message flow (view options, search, date range, follow renames, working tree row, file actions, copy, "Go to…") on the fixture repository.

## Preparation

```bash
mkdir -p /tmp/hist-iter3 && sh test/fixtures/make-repo.sh /tmp/hist-iter3/repo
```

For the large repository (criterion 2) use the 100,000 commit repository from `test/perf/make-big-repo.mjs` (see `docs/PERFORMANCE.md`). Open `/tmp/hist-iter3/repo` in VS Code and trust it.

## 1. Filters (F9, criterion 1)

- [x] "Select…" opens a picker with local branches, remote branches and tags; selecting two refs shows the mode list "A and B", `A..B`, `A...B` and the swap button.
- [x] `feature..main` and `main...feature` show exactly the commits of `git log --topo-order feature..main` and `main...feature`; no graph while a range is active.
- [x] Right-click a branch, tag or remote badge: "Show log of <ref>" limits the list to that ref.
- [x] "From" and "To": the first and last day are included; one of them alone works. A range without commits shows an empty list that says that filters are active. "To" before "From" marks both fields and changes nothing.
- [x] Search "extended feature" finds only commits that contain both words; `"Feature: new" file` treats the quotes as one term; "Author" and "Committer" search those fields; "Regex" and "Match case" change the result as expected; `author:Grace` and a hash prefix still work.
- [x] Filters combine: a branch, a date range and a search together show the intersection.
- [x] "Clear" resets all of them. Close and reopen the view: the filters are gone.

## 2. View options (F10, criterion 3)

- [x] "First parent" and "No merges" show the commits of `git log --first-parent` and `--no-merges`; "No merges" hides the graph.
- [x] "Labeled commits only" keeps commits with a branch or tag.
- [x] Log of a renamed file (`src/main.txt`) with "Follow renames": the history continues under `src/app.txt`; scroll through all blocks (set `historian.pageSize` to 2): no gap, no duplicate. The option is disabled in the log of the whole repository.
- [x] "Show local branches", "Show remote branches" and "Show tags" hide only the badges; the current branch and HEAD stay.
- [x] Reload the window: the options are still set for this repository, but not for another one.

## 3. Working tree row (F11, criterion 4)

- [x] Clean tree: no row. Edit `README.md`, create `new.txt`, stage another change, then "Refresh": the row "Working tree changes" is first in the list and appears after the commits (it does not delay them).
- [ ] Select it: staged and unstaged changes against HEAD, `new.txt` marked as untracked; the list equals `git status --short` without ignored files. A merge conflict shows `U`.
- [x] Double-click `README.md`: HEAD on the left, the working file on the right. For `new.txt` the external diff entry says it is not available.
- [x] The row is gone with a date range, a search, a branch filter without the current branch, in an empty repository (`git init`) and in a window that is not trusted.
- [x] `git status` and `git diff --stat` are the same before and after viewing the row; `.git/index` is not rewritten.

## 4. File actions (F12, criterion 5)

- [x] Right-click a file of a commit: "Show log of this file" opens the log of the path.
- [x] "Save this version as…" writes the version of that commit to the chosen file and nothing else; cancelling the dialog writes nothing. It is disabled for a deleted file.
- [x] "Compare with working file" opens the diff of the commit's version against the current file.
- [ ] "Open working file" and "Reveal in Explorer" work for files that exist. They are disabled for deleted files in the working tree list; otherwise a message says the file does not exist in the working tree.

## 5. Navigation and commit information (F13, criterion 2)

- [x] A parent hash in the detail area is a link; clicking selects and scrolls to the parent. A merge commit has several links.
- [x] Back and forward buttons walk through the selected commits.
- [ ] `Alt+Left` and `Alt+Right` (`Option+Left`/`Right` on macOS) with the log focused go back and forward, and the editor's own back navigation does **not** also fire (the active editor does not change, no earlier cursor position is restored). Check this with another editor open and with navigation history in it. In the text fields of the toolbar, the keys move the cursor and do not navigate. (They are the keybindings of `historian.historyBack`/`historyForward`, active only while a log is the active editor.)
- [ ] "Go to…" with a full hash, a prefix, `v1.0`, `main` and `HEAD` selects the commit. Pasting a hash while the list has the focus does the same. An unknown name says so and keeps the list.
- [ ] In the large repository: "Go to…" of a commit near the end shows a progress notification, the first view stays under 1 s, and "Cancel" (notification and toolbar) ends it at once; the list stays usable and no `git` process keeps running (`ps`).
- [x] With a filter that leaves the commit out, "Go to…" says that the commit is not part of the list.
- [x] "Contained in" in the detail area lists branches, remote branches and tags; for `v0.1` it names `main`.
- [x] "Copy message" and "Copy commit info" put the expected text on the clipboard; with two selected commits both are copied.

## 6. Windows

- [x] On Windows: paths with spaces, `Grüße.txt` and a path with backslashes work in "Save this version as…", "Compare with working file" and the working tree row; `Alt+Left`/`Alt+Right` behave as above. (2026-12-20: the UI tests on Windows, not by hand.)

## Cleanup

`rm -rf /tmp/hist-iter3`, and reset `historian.pageSize`.

# Iteration 4: Cherry-pick, revert, reset, tags (T35)

What is automated, and what only a person in a real VS Code can check (SPEC F14 to F18 and the acceptance criteria of iteration 4).

- **Unit tests** (Vitest, real Git, stand-ins for the dialogs): the core classes `ApplyActions`, `ResetActions`, `TagActions`, `operationState` (`test/unit/applyActions.test.ts`, `resetActions.test.ts`, `tagActions.test.ts`, `operationState.test.ts`, `writeCalls.test.ts`) and every dialog flow in `test/unit/actionController.test.ts`; menus and bar in `actionMenu.test.ts` and `operationBar.test.ts`.
- **Integration tests** (`test/integration/operations.test.ts`, real VS Code, fixture repo): the message flow `commitAction`, `tagAction`, `operationAction`, the `operation` message, the reload after an action and the trust gating. A test cannot answer a QuickPick or a modal warning, so the test host asks `TestApi.dialogs` (scripted answers, recorded notifications; `src/vscode/testApi.ts`) instead. What this does **not** show: that the real menus offer the entries, that the real dialogs look right, and conflict resolution in Source Control.

"Auto" below names the integration test (quoted from its title); "unit" names the unit test file. Run `npm run test:integration` first; the items marked manual need the preparation below.

## Preparation

Same as iteration 2: a repository with a bare remote that can be thrown away. Open `/tmp/hist-iter4/repo` in VS Code and trust it.

```bash
mkdir -p /tmp/hist-iter4 && sh test/fixtures/make-repo.sh /tmp/hist-iter4/repo
```

```bash
cd /tmp/hist-iter4 && git clone -q --bare repo remote.git && git -C repo remote add origin ../remote.git && git -C repo fetch -q
```

A conflict to resolve: `git -C /tmp/hist-iter4/repo switch -c work v0.1`. Cherry-picking "Feature: extended" onto it conflicts in `feature.txt`.

## 1. Acceptance criteria of the iteration

1. **A conflicting cherry-pick can be resolved in Source Control and continued from the log; "Abort" restores the previous HEAD and working tree.**
   - Auto: "a conflicting cherry-pick is resolved and continued from the log" (resolution by writing and staging the file, "Continue" keeps the message, the bar disappears) and '"Abort" asks first and returns to HEAD and working tree before'.
   - [x] Manual: on `work`, cherry-pick "Feature: extended". The bar "A cherry-pick is in progress. 1 file has unresolved conflicts." appears above the list. "Open Source Control" opens the view; resolve `feature.txt` there and stage it. "Continue" creates the commit with Git's message, and the bar is gone.
   - [x] Manual: repeat, press "Abort": a confirmation names the files and the commits made so far; after it, `git status` is clean and `git rev-parse HEAD` is the old HEAD.
2. **A hard reset never removes or overwrites file contents without a confirmation that counts them.**
   - Auto: "the reset pick lists Mixed first; a refused confirmation changes nothing" (commit and file counts, files named, Cancel keeps the edit) and '"Stash, then Reset" keeps the changes in a stash'.
   - Unit: `resetActions.test.ts` for every kind of file (tracked changes, untracked and ignored files that the target tracks, folders and nested repositories in the way, case-insensitive names) and `actionController.test.ts` for the confirmation texts.
   - [x] Manual: edit a tracked file, create an untracked file that the target commit tracks (e.g. reset `work` to a commit that contains `Grüße.txt` after creating it untracked), and choose "Hard": the confirmation lists both files. "Cancel" changes nothing.
3. **After "Apply without committing" no operation is left in progress.**
   - Auto: '"Apply without committing" leaves no operation, also after a conflict' (no `CHERRY_PICK_HEAD`, no `sequencer/`, the bar is empty, "Undo" restores the state).
   - Unit: `applyActions.test.ts`, also for two commits and revert.
   - [x] Manual: "Apply without committing" for a conflicting commit: the message offers "Open Source Control" and "Undo", the bar does not appear.
4. **Creating, pushing and deleting a tag work with a bare repository as remote; a tag moved on the remote is neither overwritten nor deleted.**
   - Auto: "a new tag is pushed to the only remote from the notification", '"Push tag" never overwrites a tag that is at another object on the remote', '"Delete tag…" offers local and remote sides, the local one preselected', 'a tag that moved on the remote after the dialog is neither deleted there nor locally'.
   - Unit: `tagActions.test.ts` (bare remote, moved tag, leases).
   - [x] Manual: "New tag here…" with and without message, push from the notification, "Push tag to origin…" from the badge, "Delete tag…" with local and remote: the badge disappears after the refresh and `git ls-remote --tags origin` agrees.
5. **In Restricted Mode none of these actions can be triggered.**
   - Auto: 'in a repository outside the workspace none of these actions can start' (nine messages: all three message types, no dialog, repository unchanged; "Open Source Control" needs no trust) and 'messages with unknown commits, unknown badges or the same commit twice are ignored'.
   - Unit: `actionController.test.ts` (untrusted session), `operationBar.test.ts` (disabled buttons).
   - [x] Manual: "Workspaces: Manage Workspace Trust", "Don't Trust": the commit and tag menu entries and the buttons "Continue", "Skip", "Abort" are disabled and the bar says so; "Open Source Control" works.

## 2. Menus and the bar (F14.1, F15.1, F16.1, F17.1, F18.1)

- [x] The commit menu has "Cherry-pick onto <branch>…", "Revert…", "Reset <branch> to this…" and "New tag here…"; with a detached HEAD "onto HEAD…" and "Reset HEAD to this…". The branch, remote and tag badge menus do not have them.
- [x] With two selected commits the first two entries say "2 commits", the last two are disabled. Auto only for the message flow ("cherry-pick offers the three modes…" sends one commit; two commits: unit `applyActions.test.ts`).
- [x] The tag badge menu has "Push tag to <remote>…" (the remote is `origin`, else the only one; disabled without a remote) and "Delete tag…".
- [x] Start a cherry-pick in a terminal that stops with a conflict, then press "Refresh": the bar appears. Auto: 'an operation started outside shows in the bar; new actions are refused'.
- [x] During a merge or rebase (`git merge` with conflict) the bar says so, with only "Open Source Control"; cherry-pick, revert and reset are refused with a message (F16.4). Auto: the refusal for a cherry-pick in progress, same test.

## 3. Cherry-pick and revert (F14, F15)

- [x] Modes of the pick: "Commit" first (default), "Commit and record the origin", "Apply without committing". Auto: 'cherry-pick offers the three modes, records the origin and reloads'. For revert only "Commit" and "Apply without committing": auto 'revert commits with Git's message…'.
- [x] A commit that is already part of the branch is not applied and a message says so. Auto: 'a commit that is already part of the branch is not applied'.
- [x] A merge commit: the confirmation names the first parent; for a revert also that merging the branch again will not bring the changes back. Auto: 'revert commits with Git's message, and asks for a merge commit'.
- [x] A revert of a commit that is not on the branch needs a confirmation. Auto: 'a revert of a commit that is not on the branch needs a confirmation'.
- [x] "Apply without committing" with changes to tracked files is refused and lists the files (unit `applyActions.test.ts`). Manual: edit a tracked file, try it: the message names the file; an untracked file does not matter.
- [x] Two commits: both are applied, the older one first for a cherry-pick and the newer one first for a revert. Unit only; manual: `Cmd`-click two commits, "Cherry-pick 2 commits onto…", check `git log` order.
- [x] "Skip" also for a commit that became empty (unit); "Skip" after a conflict: auto '"Skip" leaves out the stopped commit'.
- [x] "Continue" refuses while files are unresolved and names them. Auto: in the "conflicting cherry-pick" test.

## 4. Reset (F17)

- [x] The pick lists "Mixed" first, then "Soft" and "Hard"; only the current branch can be reset. Auto: the labels, in the reset test.
- [x] The confirmation counts the commits that become unreachable and the files that lose their contents; "Stash, then Reset" appears if a stash can save something and keeps the stash. Auto: both reset tests; unit for ignored files and nested repositories (named, not stashed).
- [x] After the reset the notification names the old and the new commit; "Copy old hash" puts the old hash on the clipboard. Auto: the reset test (clipboard).
- [x] A reset while the branch or HEAD changed after the confirmation (second window or terminal) is refused. Unit only.

## 5. Tags (F18)

- [x] "New tag here…": name, then message. An existing name is rejected while typing and no tag is moved. Auto: 'creates annotated and lightweight tags, never moves one'.
- [x] After creating with a remote, the notification offers "Push to <remote>". Auto: 'a new tag is pushed to the only remote from the notification'. With several remotes a pick asks, `origin` first (manual, or unit).
- [x] Delete: one multi-select with "local <tag>" preselected and "<tag> on <remote>" not preselected, then one confirmation naming the sides. Auto: '"Delete tag…" offers local and remote sides, the local one preselected'.
- [x] A remote that cannot be asked is named in the title, the local side is still offered. Auto: 'a remote that cannot be asked is named, the local side is still offered'.
- [x] The delete fails if the tag changed on the remote since the dialog asked. Auto: 'a tag that moved on the remote after the dialog is neither deleted there nor locally'.

## 6. Windows and large repositories

- [x] On Windows: the actions above with paths that have spaces, `Grüße.txt` and a case-insensitive file system (reset in a repository where an untracked `readme.md` is in the way of `README.md`). (2026-12-19: the UI tests on Windows, not by hand.)
- [ ] In the repository of 100,000 commits (`docs/PERFORMANCE.md`): the bar and the state calls do not delay the first view (the `rev-parse --git-path` call is one process per list).

## Cleanup

`rm -rf /tmp/hist-iter4`.

# Iteration 5: Columns and Gravatar (T45)

SPEC F19 and F20. "UI" names a test of `test/ui/columns.test.mjs` (real VS Code, real mouse and keyboard; run `npm run test:ui`), "unit" the unit test file. Ticked is what a test proves.

## 1. Acceptance criteria of the iteration

- [x] After changing widths, hiding a column and closing the view, a new log looks the same, also of another repository. UI: 'a new log looks the same, also of another repository; another open log follows'.
- [x] Header and rows line up at every width of the view, also with a visible scroll bar. UI: 'the header names the columns…', 'they stay in line at every width of the view…' (ten widths, sideways scrolling included), 'a search hides the graph in both…'.
- [x] With "Gravatar images" off, the page contains no image element and requests nothing. UI: 'nothing is there and nothing is requested while they are off'.

## 2. Columns (F19)

- [x] Dragging a border: it follows the pointer, the message takes the difference and keeps its minimum. UI: 'a border follows the pointer…', 'the message keeps its minimum…'.
- [x] A double-click restores the default width, a click changes nothing. UI: 'a click on a border stores nothing…'.
- [x] `Tab` reaches the borders, the left and right arrow keys move them. UI: 'the arrow keys move the border that has the focus…'.
- [x] Hide, show and "Reset columns" in the "View" menu and in the context menu of the header; the commits stay the same. UI: 'columns are hidden and shown…'.
- [x] "Relative dates": tooltip with date and time, updated once per minute, detail area with date and time. UI: 'relative dates have the full date as tooltip…' (with a stand-in for the timer); texts and units: unit `displayModel.test.ts`.
- [ ] The focus and the pointer on a border are easy to see in a light, a dark and a high contrast theme.
- [ ] After "Developer: Reload Window" and after a restart of VS Code the columns are as before.
- [ ] Two windows with an open log each: a change in the first one is in a new log of the second one, and a change there keeps it (with a shared store: unit `panelManager.test.ts`).
- [ ] In the app: header, drag, both menus; the columns are as before after a restart of the app.

## 3. Gravatar (F20)

- [x] The image of the author in the list and in the detail area; each address is requested once, with its SHA-256 hash and without a referrer. UI: 'the image of the author is in the list…' (the test answers the requests itself).
- [x] Without a connection the names stay, without an image or a message. UI: 'without a connection the names stay…'.
- [ ] With the real Gravatar: known addresses show their image, unknown ones a generated pattern.
- [ ] In the app: the images show.

# Iteration 6: Localization (T52, T53)

SPEC F21. "UI" names a test of `test/ui/language.test.mjs` (real VS Code; run `npm run test:ui`), "unit" the unit test file. Ticked is what a test proves. For the manual items set `"historian.language": "de"` in the user settings.

## 1. Acceptance criteria of the iteration

- [x] Toolbar, header, detail area, the menus of commits, files and "View", the operation bar, a pick list and two confirmations are German. UI: 'the setting chooses the language…', 'menus, list header and detail area are German…', 'a stopped cherry-pick and its confirmation are German'.
- [x] A test fails if a translation lacks a text, a placeholder or a plural form, or if the manifest lacks a language. Unit: `l10n.test.ts`.
- [x] With `auto` in an English VS Code the texts are English and the dates are in the language of the user. UI: 'with "auto" the texts follow VS Code and the dates the user'. Choice for other languages: unit `l10n.test.ts`.
- [x] A change of the setting while logs are open changes their texts without a restart and keeps the filter and the view options. UI: 'a change counts in all open logs…'.
- [x] Names from the repository appear literally in a text, also `<b>`, `{path}` and `$&`. Unit: `l10n.test.ts`.
- [ ] No English text is left in the dialogs and messages that no German test opens: new branch, new worktree, "Delete branch…", tags, "Go to…", "Select…", the errors.

## 2. Dialogs and layout

- [x] The answer to a question counts although the language changed while it was open: "Stash, dann Reset" stashes and resets. UI: 'the answer to a question counts…'; unit `actionController.test.ts`.
- [x] No label of the toolbar, the header, the details, the bar and the menus is cut off at 1065 px and 560 px, except "Autor" in the header at 560 px: the author column gives way first in a narrow view. UI: 'menus, list header and detail area are German and fit into a narrow window', for the bar 'a stopped cherry-pick and its confirmation are German'.
- [ ] With the German language pack of VS Code and `auto`: commands, the view "Repositories" and the settings of Historian are German, and so is the log.
- [ ] On Windows with `auto`, the dates are in the display language of VS Code, whatever the language of the system is.
- [ ] A German screen reader reads the toolbar, the header and the list in German.

## 3. The standalone app

"App" names a test of `test/app/language.test.mjs` (real app on macOS; run `npm run app:test`). For the manual items choose "Deutsch" in "Historian > Settings…".

- [x] Without a choice the app has the language of the system, and English with the dates of the system if there is no translation. App: 'without a choice the app has the language of the system', 'a system in a language without texts gets English…'.
- [x] With a chosen language the log, "Go to…", "Select…", the settings window, the diff window and the menu bar have it. App: 'with a chosen language every window…'.
- [x] The question about trust is in the chosen language and starts with the path in a line of its own. App: the same test; unit `appPages.test.ts`.
- [x] A change in the settings counts at once in the open windows and the menu bar; the filter and the shown diff stay. App: 'a change counts at once…'.
- [x] An error before the first window is in the chosen language. App: 'an error before the first window…'.
- [x] A test fails if the settings or diff page has a text of its own, or if a page or Rust uses one that is not in the catalog. Unit: `appPages.test.ts`.
- [ ] The menu bar on the screen after a change: every menu opens, "Fenster" lists the open windows, `Cmd+,`, `Cmd++` and `Cmd+0` still work.
- [ ] The native question about trust on the screen: "Vertrauen" trusts, "Nicht vertrauen" does not.
- [ ] The built app (`npm run app:build`) on a German system with "Same as system": texts, menu bar and the dialog "Git-Repository öffnen" are German.
