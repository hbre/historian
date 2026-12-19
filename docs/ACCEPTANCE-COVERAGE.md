# Coverage of the acceptance checklist (T36)

Sorts the items of [ACCEPTANCE.md](ACCEPTANCE.md) that were open on 2026-12-19 (98). An item is ticked without a manual run only if existing tests assert everything it says: the result in Git and the texts of the dialogs. Those tests answer the dialogs with a stand-in; that the real dialogs work is shown by `test/ui/`. Items about menus, keys, typing or the look of something stay open until a UI test or a person has checked them.

|                                                                  | Items |
| ---------------------------------------------------------------- | ----- |
| Proved by existing tests or runs, ticked                         | 15    |
| Package 1: keyboard, splitter, search, entry points (T37)        | 6     |
| Package 2: filters, view options, navigation, working tree (T38) | 29    |
| Package 3: menus and dialogs of the actions (T39)                | 27    |
| Package 4: Restricted Mode and error cases (T40)                 | 8     |
| Package 5: large repository, local scripts (T41)                 | 8     |
| Only by hand                                                     | 5     |

## Ticked

Runs of 2026-12-19: the integration tests on Windows with the downloaded VS Code (50 passing), the unit tests on Windows (1022 passing, 1 skipped), and the CI on ubuntu, macos and windows for commit `bcdad4d`.

| Item (iteration 4)                               | Proof                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3: modes of the pick                             | `operations.test.ts` "cherry-pick offers the three modes…", "revert commits with Git's message…"                                                                         |
| 3: commit already part of the branch             | `operations.test.ts` "a commit that is already part of the branch is not applied"                                                                                        |
| 3: merge commit                                  | `actionController.test.ts` "asks before a merge commit is applied…", `operations.test.ts` "revert commits with Git's message…"                                           |
| 3: revert of a commit not on the branch          | `operations.test.ts`, `actionController.test.ts` "asks before reverting a commit that is not part of the branch"                                                         |
| 3: "Apply without committing" with local changes | `actionController.test.ts` "refuses to apply without committing over local changes…", `applyActions.test.ts` "ignores untracked files"                                   |
| 3: "Skip"                                        | `actionController.test.ts` "offers to skip a commit whose changes the branch has already", `operations.test.ts` '"Skip" leaves out the stopped commit'                   |
| 3: "Continue" refuses                            | `operations.test.ts` "a conflicting cherry-pick is resolved and continued from the log"                                                                                  |
| 4: confirmation counts, "Stash, then Reset"      | both reset tests of `operations.test.ts`, `actionController.test.ts` "offers no stash if only ignored files would be lost", `resetActions.test.ts` (nested repositories) |
| 4: notification, "Copy old hash"                 | `operations.test.ts` "the reset pick lists Mixed first…"                                                                                                                 |
| 4: branch or HEAD changed                        | `resetActions.test.ts` "refuses if HEAD moved or the branch changed since the plan"                                                                                      |
| 5: delete, sides and confirmation                | `operations.test.ts` '"Delete tag…" offers local and remote sides…'                                                                                                      |
| 5: remote that cannot be asked                   | `operations.test.ts` "a remote that cannot be asked is named…"                                                                                                           |
| 5: tag changed on the remote                     | `operations.test.ts` "a tag that moved on the remote after the dialog…"                                                                                                  |

The other two are iteration 1, section 7: the local run of the integration tests and the CI run.

## Open, by package

"Logic proved" means that unit or integration tests cover the result, and only the way through the real user interface is missing.

### Package 1 (T37): done, all 6 items ticked

Iteration 1, section 4. Run of 2026-12-19 on macOS with VS Code 1.151.1: the six files three times in a row and all 87 UI tests once (in three groups at the same time), all pass. Before that, the hard reset of `commitMenu.test.mjs` failed in every run, also without the new tests: VS Code left out its toast after several messages in a short time (the message was in the notification center). The test now clears the notifications first, as the other files do. On Windows they pass since 2026-12-20, after the test of the entry points waits until the focus stays in the Explorer. Not run on Linux yet. Fault check: every test was seen failing with a fault in a copy of `src/`, one fault at a time, 25 in all.

| Item                        | Proof                                                                                                                                                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keyboard                    | `keyboard.test.mjs`: both lists, also where they have to scroll; `Enter`; both menus closed with `Escape`, a click in the view and a click in the Explorer                                                       |
| Splitter                    | `splitter.test.mjs`: mouse, arrow keys, both ends, hidden tab                                                                                                                                                    |
| Search and scope            | `search.test.mjs`; the lists are compared with `git log`                                                                                                                                                         |
| Entry points                | `entryPoints.test.mjs`, each way without an open log                                                                                                                                                             |
| `historian.openInNewWindow` | `newWindow.test.mjs`: switched on and off in the settings editor                                                                                                                                                 |
| Theme                       | `themes.test.mjs` proves that every color follows the theme without a reload. The user judged the screenshots `out/ui/theme-*.png` of macOS readable on 2026-12-19 (four themes, each plain and with both menus) |

Limits of these tests:

- The pointer stays inside the view while the splitter is dragged. DevTools sends an event to what is under the pointer, so a release outside of the view cannot be tested.
- The branch selector is operated with the keyboard (first letter of the entry), because its open list is drawn by the system.

**Finding F-2 (fixed):** in "Dark High Contrast" the selected commit and file rows, the focused menu entry and the badges of branches and remote branches could not be seen (evidence: `theme-dark-high-contrast.png`, `theme-dark-high-contrast-commit-menu.png`). Cause: the theme leaves the background colors unset (computed `rgba(0, 0, 0, 0)`) and `styles.css` had no outline. Fix: under `body.vscode-high-contrast` and `body.vscode-high-contrast-light`, `styles.css` draws a solid outline in `--vscode-contrastActiveBorder` (selection, menu focus; dashed on hover), a border in `--vscode-contrastBorder` on badges, and an inset frame on toolbar buttons (a shadow, so the outline stays free): `--vscode-contrastBorder`, `--vscode-contrastActiveBorder` on hover and 3 px for a pressed toggle, plus a 2 px outline for the keyboard focus. Normal themes define these variables too, so the rules are scoped by the body class. `themes.test.mjs` proves a visible mark in both high contrast themes, and that focus (real Tab key), hover and a pressed toggle look different from each other and from the plain button.

**Finding F-3 (fixed):** "Go to…", "←" and "→" (and "Cancel" while a search runs) were drawn by the browser, e.g. as a white button in dark themes (`theme-dark-modern.png`). Cause: `styles.css` had no rule for `#go-to`, `#nav-back`, `#nav-forward` and `#go-to-cancel`. Fix: they share the rules of `#refresh` and `#fetch`, including hover and the disabled state. `themes.test.mjs` compares their computed colors with those of `#refresh` in all four themes.

### Package 2 (T38): done, 25 of 29 items ticked

Iteration 3, sections 1 to 6, except "Go to…" in the large repository (package 5). Run of 2026-12-20 on Windows 11 with VS Code 1.151.1: all 134 UI tests pass (in three groups at the same time), and the 47 tests of this package three times in a row. Not run on macOS and Linux yet. Every test was seen failing with a fault in `src/`.

| Section             | Proof                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------- |
| 1: filters          | `filters.test.mjs`; the lists are compared with `git log`                                     |
| 2: view options     | `viewOptions.test.mjs`, also the reload of the window                                         |
| 3: working tree row | `workingTreeRow.test.mjs`; the index keeps its bytes and its time stamp                       |
| 4: file actions     | `fileActions.test.mjs`                                                                        |
| 5: navigation       | `navigation.test.mjs`; `Alt+Left` with another editor open that has a navigation history      |
| 6: Windows          | folder with a space, `Grüße.txt` and paths with backslashes in the files for sections 3 and 4 |

Four items stay open:

- The list of the working tree row: finding F-4. The rest of the item is proved.
- "Open working file" and "Reveal in Explorer": revealing an existing file is not clicked, as it opens a window of the file manager. The rest is proved.
- `Alt+Left`/`Alt+Right`: in a text field the tests prove that the log does not navigate, not that the cursor moves.
- "Go to…" and pasting: the paste event on the list is proved, the way from the key to the event is not. DevTools sends no paste event outside of a text field.

On macOS the editor's own back navigation is not on `Alt+Left`, so that check proves something on Windows and Linux only. On Linux the tests of the copy entries need `xclip` or `xsel` and are skipped otherwise.

Findings, not fixed:

- **F-4:** untracked files in the list of the working tree row have the status `A`, like files that were added. Only the disabled entry "Diff (external): not available for untracked files" tells them apart. SPEC F11.2 asks for a mark.
- **F-5:** a filter can get lost. The answer of the host to a first change rewrites all fields of the filter bar (`FilterBar.render`), also one that the user has changed meanwhile and that does not have the focus. Seen when a test changed several controls quickly.
- **F-6:** a "From" before 1970 shows no commits, because it becomes `--since-as-filter=@0`, which matches none in Git 2.56.1. Typing a year digit by digit can pass through such a date. Reported by the author of the tests, not checked again.

### Package 3 (T39): done, all 27 items ticked

Run of 2026-12-19 on macOS with VS Code 1.151.1: all 65 UI tests pass. Fault check on the same day: each of the 46 tests of this package ran alone, without a fault (all pass) and with one fault of its own in `src/` (all fail, at the check that the fault concerns).

| Item                                           | Proof                                                                                                                |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Iteration 2, 1: all five items                 | `switchAndFetch.test.mjs`                                                                                            |
| Iteration 2, 2: all three items                | `worktree.test.mjs`                                                                                                  |
| Iteration 2, 3: all four items                 | `deleteBranch.test.mjs`                                                                                              |
| Iteration 4, 1: criteria 1 and 3               | `cherryPick.test.mjs`, the tests of the conflict, of "Abort" and of "Apply without committing"                       |
| Iteration 4, 1: criteria 2 and 4               | `resetAndTags.test.mjs` "a hard reset names…", the tests of "New tag here…", "Push tag to origin…" and "Delete tag…" |
| Iteration 4, 2: menus (three items)            | `actionMenus.test.mjs`                                                                                               |
| Iteration 4, 2: bar (two items)                | `cherryPick.test.mjs` "a cherry-pick started in a terminal…", "during a merge…", "during a rebase…"                  |
| Iteration 4, 3: two commits                    | `cherryPick.test.mjs` "two commits are cherry-picked…", "two commits are reverted…"                                  |
| Iteration 4, 4: pick of "Reset"                | `resetAndTags.test.mjs` "the pick lists…", "only the current branch can be reset…"                                   |
| Iteration 4, 5: name rejected, several remotes | `resetAndTags.test.mjs` "…rejects an existing or invalid name…", both tests "with several remotes…"                  |

Iteration 4, section 6, Windows: run of 2026-12-19 on Windows 11 with VS Code 1.151.1, all 71 UI tests pass (with those of F-1). The repositories are in folders with spaces, a hard reset names `Grüße.txt`, and `readme.md` is in the way of `README.md` (`resetAndTags.test.mjs`).

Two limits of these tests:

- Switching with local changes: Git always restores the edit in the test, so the other allowed outcome (the stash is kept and a message says so) does not occur in it.
- "New branch here…" and "Check out (detached)" are tested one by one, not one after the other.

### Package 4 (T40): done, all 8 items ticked

| Item                                             | Proof                                                                                                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Iteration 1, 5: repository outside the workspace | `restrictedMode.test.mjs` "the log of the other repository shows, and the three actions are blocked", with the control test in the workspace repository                            |
| Iteration 1, 5: subfolder                        | `restrictedMode.test.mjs` "after trusting the subfolder the three actions work; before, they are refused"                                                                          |
| Iteration 1, 7: no repository, fresh `git init`  | `errors.test.mjs`, first two tests                                                                                                                                                 |
| Iteration 1, 7: Git missing                      | `errors.test.mjs` "Git is not on the PATH…"                                                                                                                                        |
| Iteration 2, 4: both items                       | `restrictedActions.test.mjs`, menu tests and '"Refresh" enables "Fetch" and the entries…'                                                                                          |
| Iteration 1, 5: window not trusted               | `restrictedMode.test.mjs` "the window is not trusted" (log opened afterwards), `trustRevoked.test.mjs` "the log of the workspace is open when trust is revoked"                    |
| Iteration 4, 1, criterion 5                      | `restrictedActions.test.mjs` "the window is not trusted", `trustRevoked.test.mjs` "the open log works on in Restricted Mode…" and "a cherry-pick is stopped when trust is revoked" |

**Finding F-1 (fixed):** "Don't Trust" while a log was open left that log dead: "Fetch" and the entries of the writing actions stayed enabled but did nothing, selecting a commit and "Refresh" stayed on "Loading…", and `Ctrl+Alt+L` opened a second tab beside it. Nothing was written. Cause, proved in VS Code 1.151.1: when trust is revoked, VS Code stops the extension host and starts a new one (another process), while the webview stays open (same ID) without a host. Fix: the new host puts a new log in the place of such a tab (DESIGN "Restart of the extension host"). The selection and the filter of the old log are lost. Every test of `trustRevoked.test.mjs` was seen failing without the fix.

### Package 5 (T41)

Iteration 1, section 6, except the trackpad; iteration 3, "Go to…" in the large repository; iteration 4, section 6, the first view with 100,000 commits. `test/perf/` has the measurements; missing are the interaction during the preview and the check for `git` processes left behind.

## Only by hand

- Iteration 1, section 1 (4 items): `tgit` with VS Code closed, with another window in front, the focus change, file and folder. They depend on the system's URI handler, and `tgit` supports macOS and Linux only.
- Iteration 1, section 6: smooth scrolling with the trackpad. `test/perf/vscode.mjs` measures the frame times only.
