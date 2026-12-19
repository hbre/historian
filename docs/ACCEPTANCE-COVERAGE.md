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

### Package 1 (T37)

Iteration 1, section 4, all six items. The models are covered (`listModel.test.ts`, `launchService.test.ts`), the DOM and the keys are not. Theme: the test switches the themes and writes screenshots; a person judges them.

### Package 2 (T38)

Iteration 3, sections 1 to 6, except "Go to…" in the large repository. Logic proved for most of it (`filters.test.ts`, `logView.test.ts`, `gitServiceRanges.test.ts`, `lookups.test.ts`, `detail.test.ts`). Not covered by anything yet: that `Alt+Left` does not also trigger the navigation of the editor, pasting a hash, and that view options survive a reload of the window. Section 6 is done by running the package on Windows.

### Package 3 (T39): done, 26 of 27 items ticked

Every test of this package was seen failing with a fault of its own in `src/`.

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

Open: iteration 4, section 6, Windows. The tests cover it (folders with spaces, `Grüße.txt`, `readme.md` in the way of `README.md`), but no run on Windows is recorded.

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
