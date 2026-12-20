# Coverage of the acceptance checklist (T36)

Sorts the items of [ACCEPTANCE.md](ACCEPTANCE.md) that were open on 2026-12-19 and belong to iterations 1 to 3 (68). An item is ticked without a manual run only if existing tests assert everything it says: the result in Git and the texts of the dialogs. Those tests answer the dialogs with a stand-in; that the real dialogs work is shown by `test/ui/`. Items about menus, keys, typing or the look of something stay open until a UI test or a person has checked them.

|                                                                  | Items |
| ---------------------------------------------------------------- | ----- |
| Proved by existing tests or runs, ticked                         | 2     |
| Package 1: keyboard, splitter, search, entry points (T37)        | 6     |
| Package 2: filters, view options, navigation, working tree (T38) | 29    |
| Package 3: menus and dialogs of the actions (T39)                | 12    |
| Package 4: Restricted Mode and error cases (T40)                 | 7     |
| Package 5: large repository, local scripts (T41)                 | 7     |
| Only by hand                                                     | 5     |

## Ticked

Runs of 2026-12-19: the integration tests on Windows with the downloaded VS Code (50 passing), the unit tests on Windows (1022 passing, 1 skipped), and the CI on ubuntu, macos and windows for commit `bcdad4d`.

The two items are iteration 1, section 7: the local run of the integration tests and the CI run.

## Open, by package

"Logic proved" means that unit or integration tests cover the result, and only the way through the real user interface is missing.

### Package 1 (T37): done, all 6 items ticked

Iteration 1, section 4. Run of 2026-12-19 on macOS with VS Code 1.151.1: the six files three times in a row, all pass. On Windows they pass since 2026-12-20, after the test of the entry points waits until the focus stays in the Explorer. Not run on Linux yet. Fault check: every test was seen failing with a fault in a copy of `src/`, one fault at a time, 25 in all.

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

### Package 3 (T39): done, all 12 items ticked

Every test of this package was seen failing with a fault of its own in `src/`.

| Item                            | Proof                     |
| ------------------------------- | ------------------------- |
| Iteration 2, 1: all five items  | `switchAndFetch.test.mjs` |
| Iteration 2, 2: all three items | `worktree.test.mjs`       |
| Iteration 2, 3: all four items  | `deleteBranch.test.mjs`   |

Two limits of these tests:

- Switching with local changes: Git always restores the edit in the test, so the other allowed outcome (the stash is kept and a message says so) does not occur in it.
- "New branch here…" and "Check out (detached)" are tested one by one, not one after the other.

### Package 4 (T40): done, 5 of 7 items ticked

| Item                                             | Proof                                                                                                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Iteration 1, 5: repository outside the workspace | `restrictedMode.test.mjs` "the log of the other repository shows, and the three actions are blocked", with the control test in the workspace repository         |
| Iteration 1, 5: subfolder                        | `restrictedMode.test.mjs` "after trusting the subfolder the three actions work; before, they are refused"                                                       |
| Iteration 1, 7: no repository, fresh `git init`  | `errors.test.mjs`, first two tests                                                                                                                              |
| Iteration 1, 7: Git missing                      | `errors.test.mjs` "Git is not on the PATH…"                                                                                                                     |
| Iteration 1, 5: window not trusted               | `restrictedMode.test.mjs` "the window is not trusted" (log opened afterwards), `trustRevoked.test.mjs` "the log of the workspace is open when trust is revoked" |

Two items stay open: iteration 2, section 4 (Restricted Mode: the action entries are disabled, and "Refresh" enables them after trusting). `trustRevoked.test.mjs` checks the disabled entries after trust is revoked, but no test proves the whole item here.

**Finding F-1 (fixed):** "Don't Trust" while a log was open left that log dead: "Fetch" and the entries of the writing actions stayed enabled but did nothing, selecting a commit and "Refresh" stayed on "Loading…", and `Ctrl+Alt+L` opened a second tab beside it. Nothing was written. Cause, proved in VS Code 1.151.1: when trust is revoked, VS Code stops the extension host and starts a new one (another process), while the webview stays open (same ID) without a host. Fix: the new host puts a new log in the place of such a tab (DESIGN "Restart of the extension host"). The selection and the filter of the old log are lost. Every test of `trustRevoked.test.mjs` was seen failing without the fix.

### Package 5 (T41)

Iteration 1, section 6, except the trackpad; iteration 3, "Go to…" in the large repository. `test/perf/` has the measurements; missing are the interaction during the preview and the check for `git` processes left behind.

## Only by hand

- Iteration 1, section 1 (4 items): `tgit` with VS Code closed, with another window in front, the focus change, file and folder. They depend on the system's URI handler, and `tgit` supports macOS and Linux only.
- Iteration 1, section 6: smooth scrolling with the trackpad. `test/perf/vscode.mjs` measures the frame times only.
