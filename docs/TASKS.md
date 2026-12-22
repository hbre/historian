# TASKS: Historian

Reference: [SPEC.md](SPEC.md), [DESIGN.md](DESIGN.md).

## Working method

- **Implementation** by cheap subagents (Sonnet; for clearly scoped parsers also Haiku). Each task is cut so that it can be completed with SPEC, DESIGN and this task text alone, without the conversation history.
- **Review** after each wave by a strong model (Opus, `/code-review high`), against SPEC and DESIGN. Findings are fixed before the next wave.
- **One Claude session per wave.** This keeps the context small; the state lives in the repo (code + checkboxes in this file), not in the chat.
- Each task ends with a green `npm run lint`, `npm test` and `pre-commit run --all-files`, and its own commit (`T03: logParser`). Parallel tasks work in separate worktrees or strictly on separate files.
- If the implementation deviates from DESIGN, DESIGN.md is updated in the same commit.

## Status

| Wave             | Tasks     | Parallel?        | Model implementation | Session            |
| ---------------- | --------- | ---------------- | -------------------- | ------------------ |
| 0 Foundation     | T01       | no               | Sonnet               | 1 (planning + T01) |
| 1 Core logic     | T02 – T05 | yes, 4 subagents | Haiku/Sonnet         | 2                  |
| 2 Extension + UI | T06 – T11 | partially        | Sonnet               | 3                  |
| 3 Acceptance     | T12 – T14 | no               | Sonnet + manual      | 4                  |

Iteration 2 (branch and worktree actions): waves 4 and 5, see below.

Iteration 3 (filter, navigate, look up): waves 6 to 8, see below.

Iteration 4 (cherry-pick, revert, reset, tags): waves 9 to 11, see below.

Iteration 6 (localization): wave 14, see below.

Review gates: R0 after T01, R1 after wave 1, R2 after wave 2, R3 final acceptance (each Opus).

______________________________________________________________________

## Wave 0: Foundation

### [x] T01 Project scaffold

**Goal:** An empty but fully buildable and testable extension project.

- `package.json` (name `historian`, `displayName` "Historian", `engines.vscode ^1.95.0`, publisher placeholder `hbre`, `activationEvents: onStartupFinished, onUri`, `main: ./dist/extension.js`), contributions as per SPEC F1/settings (commands, keybinding `cmd+alt+l`/`ctrl+alt+l`, Explorer context menu, configuration).
- Dev dependencies: `typescript`, `esbuild`, `vitest`, `@vitest/coverage-v8`, `eslint`, `typescript-eslint`, `prettier`, `@types/vscode`, `@types/node`, `@vscode/test-cli`, `@vscode/test-electron`, `@vscode/vsce`.
- `tsconfig.json` (strict, `noUncheckedIndexedAccess`), `esbuild.mjs` with two bundles (`src/extension.ts` → `dist/extension.js` cjs/node, `src/webview/main.ts` → `dist/webview/main.js` iife/browser) and watch mode.
- npm scripts: `build`, `watch`, `lint`, `format`, `test` (vitest), `test:coverage`, `test:integration`, `package`.
- `src/extension.ts` with an empty `activate`; the command `historian.showLog` shows an info message for now.
- `src/shared/types.ts` and `src/shared/protocol.ts` exactly as per DESIGN.
- `.vscode/launch.json` (Extension Development Host) and `.vscode/tasks.json` (watch).
- Prettier and ESLint configuration; local pre-commit hooks (`language: system`, `npx --no-install prettier --check` or `eslint`) for `*.ts`.
- CI: job `build-test` in `.github/workflows/ci.yml` (Node LTS, `npm ci`, lint, build, test with coverage; ubuntu + macos).
- A placeholder test `test/unit/smoke.test.ts`.

**Done when:** `npm ci && npm run build && npm test && npm run lint` is green; F5 in VS Code starts the Extension Host, and `Cmd+Alt+L` shows the info message.

______________________________________________________________________

## Wave 1: Core logic (`src/core/`, no VS Code dependency, parallel)

### [x] T02 `gitArgs.ts` + fixture repo script

- Functions for all rows of the table "Git calls" in DESIGN, returning `string[]`.
- Constant `EMPTY_TREE`, pseudo-revision `WORKTREE`, function `parentOf(sha, isMerge)`.
- `test/fixtures/make-repo.sh <target>`: deterministically creates a repo with linear history, feature branch + merge, tag, rename, deletion, binary file, a second root (orphan) and a remote ref (via `update-ref refs/remotes/origin/main`).
- Tests: every argument list, paths after `--`, no argument unintentionally starts with `-`.

### [x] T03 Parser: `logParser.ts`, `diffTreeParser.ts`, `refParser.ts`

- Parse the `-z`/`%x1f` outputs as per DESIGN into `Commit[]`, `FileChange[]`, `Ref[]`.
- Edge cases: empty output, subject with special characters/Unicode, commit without parents, octopus merge, `HEAD -> main`, `tag: v1`, detached HEAD, rename `R087`, paths with spaces, tabs and umlauts.
- Tests with recorded outputs from the fixture repo in `test/fixtures/*.txt` (created once with real Git and checked in).

### [x] T04 `graphLayout.ts`

- Incremental algorithm as per DESIGN, pure functions.
- Tests: linear, branch + merge, two parallel branches, octopus, multiple roots, branch head without children in the middle, continuation across block boundaries (result of 2 × 250 identical to 1 × 500).
- Benchmark test: 100,000 synthetic commits in < 500 ms.

### [x] T05 `launchRequest.ts`

- `parseLaunchUri(query): LaunchRequest | Error` with validation (absolute path, `path` relative and without `..` escaping).
- `buildLaunchUri(extId, req)` (counterpart, also for tests and docs).
- `workspaceContains(folders, repo)`, `takePending(stored, now, folders)` with 60 s expiry.
- Tests including Windows paths and URL encoding (spaces, umlauts, `&`).

**Review R1** after T02 to T05.

______________________________________________________________________

## Wave 2: Extension and UI (`src/vscode/`, `src/webview/`)

Dependencies: T06 → T08; T07 independent; T09 → T10; T11 needs T06.

### [x] T06 `GitService` and `exec`

- Runner via `execFile` (buffer size 64 MB, timeout, cancellation via `AbortSignal`), error classes `GitNotFound`, `NotARepository`, `GitFailed`.
- Methods: `findRoot`, `loadCommits(skip, allBranches, path?, query?)`, `filesOfCommit`, `filesBetween`, `filesVsWorktree`, `commitDetails`, `showFile`, `configuredDiffTool`.
- Integration test against the fixture repo (Vitest, real Git, without VS Code).

### [x] T07 `bin/tgit`

- POSIX `sh` script as per SPEC F1.4 and DESIGN, own URL encoding without Python dependency (`od`/`printf`), `--help`, error message outside a repo.
- Tests with `bats` or a simple shell test script in CI; `shellcheck` green.
- README section: installation via symlink to `~/.local/bin/tgit`.

### [x] T08 Start: `uriHandler`, `launchService`, commands

- URI handler, commands `historian.showLog` / `historian.showFileLog`, pending requests via `globalState`, check on activation and on window focus.
- `PanelManager` (one panel per repo + path), initially with an empty webview.

### [x] T09 Webview skeleton and commit list

- `LogPanel` with CSP, message routing, loading in blocks.
- Webview: toolbar (search, scope, refresh), virtualized commit list (fixed row height), ref badges, theme colors, keyboard navigation (↑/↓, Enter).

### [x] T10 Graph rendering

- `graphRenderer.ts`: inline SVG per row from `GraphRow`, colors from the theme palette.

### [x] T11 Details, file list, diffs

- Detail area, movable splitter, file list with status icons, multi-selection of two commits, context menus as per SPEC F3.
- `DiffService` (internal + external), `GitContentProvider` (`historian-git:`), "Open file in this version".

**Review R2** after T06 to T11.

______________________________________________________________________

## Wave 3: Acceptance

### [x] T12 Integration tests

- `@vscode/test-electron`: activation, `showLog` opens the panel, ContentProvider delivers content, URI handler with fixture repo.

### [x] T13 Performance

- Measurement in a large repo (e.g. Linux kernel or the `git` repo): time to first display, loading more, scrolling. If > 1 s: implement streaming instead of `--skip` (see DESIGN). Results in [PERFORMANCE.md](PERFORMANCE.md).

### [x] T14 Manual acceptance, package, README

- Go through the checklist from the SPEC acceptance criteria (with Beyond Compare, `diff.tool=bc`).
- `npm run package` → `.vsix`, installation instructions, screenshots in the README.

Note: package, README and the checklist [ACCEPTANCE.md](ACCEPTANCE.md) are done; the `.vsix` was checked in a VS Code with a temporary profile. **The manual run of ACCEPTANCE.md by the user (including Beyond Compare) is still pending.**

**Review R3** final acceptance.

______________________________________________________________________

## Wave 4: Git actions in the core (iteration 2)

Order: T15 first, then T16 to T18 in parallel.

### [x] T15 Write calls and foundations

`gitWriteArgs.ts`, `GitActions` skeleton with typed errors (would overwrite, checked out elsewhere, not merged, lease rejected), parsers for `for-each-ref`, `remote` and `worktree list`. Unit tests.

### [x] T16 Switch, detached, new branch, fetch

SPEC F6 in `GitActions`, including the stash flow. Tests against real Git with a bare remote, including a conflicting `stash pop`.

### [x] T17 New worktree

SPEC F7: `worktreePath.ts`, `worktree add`, `info/exclude`. Tests for both locations, from a linked worktree, slashes in branch names, occupied folders.

### [x] T18 Delete branch

SPEC F8: merged check, commit count, remote deletion with lease, worktree removal. Tests for every case of F8.4 to F8.7.

**Review R4** after T15 to T18. Data loss is the main risk.

## Wave 5: UI (iteration 2)

### [x] T19 Context menus, protocol, controller

Context menu on ref badges (and new commit menu entries), `refAction`, `canWrite`, `ActionController`, progress, errors, reload, fetch button.

### [x] T20 Dialogs and settings

QuickPick/InputBox/confirmation flows of F6 to F8, the two settings in `package.json`, restricted configurations.

### [x] T21 Integration tests, acceptance, README

Integration tests for the message flow, ACCEPTANCE.md for iteration 2, README.

**Review R5** after T19 to T21.

______________________________________________________________________

## Wave 6: Filter and lookups in the core (iteration 3)

Only `core/` and `shared/`, so it can run beside wave 5. Order: T22 first, then T23 and T24 in parallel.

### [x] T22 Filter model and log arguments

`LogFilter`, `ViewOptions`, `logFilter.ts`, extended `searchQuery.ts`, new options in `gitArgs.ts` (SPEC F9, F10). Unit tests.

### [x] T23 Ranges and view options in GitService

Start commits for scope and ranges, follow paging without `--skip`, first parent in the graph layout. Tests against real Git.

### [x] T24 Working tree and lookups

Working tree list with untracked files, "contained in", resolving "Go to…" (SPEC F11, F13). Tests.

**Review R6** after T22 to T24.

## Wave 7: UI (iteration 3)

Needs waves 5 and 6 merged (same files: protocol, `logPanel.ts`, context menus). Order: T25 first, then T26 and T27.

### [x] T25 Filter bar and view menu

SPEC F9 and F10 in the webview and `LogPanel`, ref picker, stored view options.

### [x] T26 Working tree row and file actions

SPEC F11 and F12, including Restricted Mode.

### [x] T27 Navigation and commit information

SPEC F13: parent links, history, "Go to…", paste, "contained in", copy.

**Review R7** after T25 to T27.

## Wave 8: Acceptance (iteration 3)

### [x] T28 Integration tests, performance, README

Integration tests for the message flow, measurement with the large repository (filtered lists, "Go to…", working tree row), ACCEPTANCE.md for iteration 3, README.

**Review R8** final acceptance.

______________________________________________________________________

## Wave 12: Automated acceptance

The open items of ACCEPTANCE.md, sorted in [ACCEPTANCE-COVERAGE.md](ACCEPTANCE-COVERAGE.md). Order: T36 first, then T37 to T41 in any order.

### [x] T36 Coverage list and UI driver

Sort the open acceptance items; `test/ui/driver.mjs` with a first test, `npm run test:ui`.

### [x] T37 UI tests: keyboard, splitter, search, entry points

Package 1 of the coverage list, with screenshots of the themes for a look by hand. Run on macOS. The user judged them readable on 2026-12-19; the findings F-2 and F-3 are fixed (see ACCEPTANCE-COVERAGE).

### [x] T38 UI tests: filters, view options, navigation, working tree

Package 2. Four items stay open and the findings F-4 to F-6 are not fixed, see the coverage list.

### [x] T39 UI tests: menus and dialogs of the actions

Package 3 (iteration 2, sections 1 to 3). Every test was seen failing with a fault in the code. Two limits of the tests are in the coverage list.

### [x] T40 UI tests: Restricted Mode and error cases

Package 4. The finding F-1 is fixed; iteration 2, section 4 stays open, see the coverage list.

### [ ] T41 Large repository

Package 5: extend `test/perf/`. Local only.

**Review R14** after T37 to T41. Every new test must have been seen failing with a fault in the code.

______________________________________________________________________

## Wave 9: Cherry-pick, revert, reset, tags in the core (iteration 4)

Needs wave 4 merged. Order: T29 first, then T30 to T32 in parallel.

### [x] T29 Write calls and operation state

New calls in `gitWriteArgs.ts` / `gitArgs.ts`, `operationState.ts`, new typed errors. Unit tests.

### [x] T30 Cherry-pick and revert

SPEC F14 to F16 in `applyActions.ts`. Tests for conflicts, empty results, merge commits, two commits, apply without committing.

### [x] T31 Reset

SPEC F17: lost commits, lost files, stash first. Tests for every mode and kind of file.

### [x] T32 Tags

SPEC F18 in `tagActions.ts`. Tests against a bare remote.

**Review R9** after T29 to T32. Data loss is the main risk. Done: "Undo" refuses to drop changes staged after the conflict, local tag deletion is leased, NFD names on macOS, SPEC F17.3 aligned with the code.

## Wave 10: UI (iteration 4)

Needs waves 5, 7 and 9 merged.

### [x] T33 Menus, operation bar, protocol

Commit and tag badge menus, `operationBar.ts`, messages, reload after actions.

### [x] T34 Dialogs and confirmations

The flows of F14 to F18 in `ActionController`.

**Review R10** after T33 and T34. Done: "Abort" names the commits made so far and every file whose changes it drops (resolved ones too), SPEC F17.1 to F17.3 aligned with the code (Mixed first, Mixed confirmation and stash), one default-remote rule, one `rev-parse` for the operation state, duplicate hashes refused, Restricted Mode named in the operation bar, a flaky cherry-pick test made deterministic.

## Wave 11: Acceptance (iteration 4)

### [x] T35 Integration tests, acceptance, README

Integration tests for the message flow (`test/integration/operations.test.ts`, with scripted dialogs in the test host), ACCEPTANCE.md for iteration 4, README and CHANGELOG.

**Review R11** final acceptance. Done: the test hook stays out of reach outside `ExtensionMode.Test` (DESIGN names the exposure to co-loaded extensions in the test host), a failed "Apply without committing" says if its changes could not be removed, a failing reachability count of a tag is reported instead of read as zero, every acceptance criterion of iteration 4 is covered by a test or listed as manual in ACCEPTANCE.md.

______________________________________________________________________

## Wave 13: Columns and Gravatar (iteration 5)

Order: T44, then T45.

### [x] T44 Display options in core and host

`DisplayOptions`, `displayOptions.ts`, protocol, `LogPanel`, `PanelManager`, storage in the extension and the app, CSP. Unit tests.

### [x] T45 Header, columns, relative dates and Gravatar in the webview

SPEC F19 and F20 in the webview, unit tests and UI tests, README, CHANGELOG, ACCEPTANCE.md for iteration 5.

**Review R15** after T44 and T45. Done: a window no longer undoes or misses the display options of another one (only the change is sent, the stored options are read each time), sideways scrolling does not jump back, `aria-valuenow` of every border follows its width, the CSP is the same everywhere in DESIGN.

______________________________________________________________________

## Wave 14: Localization (iteration 6)

Order: T51, T52, T53. The rules for every text are in DESIGN "Localization", the list of places in "Where the texts are".

### [x] T51 Foundation

`src/shared/l10n/`: list of languages, choice of the language, typed catalog, `t`; setting `historian.language`; the way of the language into the log page and the reload of open logs after a change (SPEC F21.2 to F21.5). The manifest with `package.nls.json` and `package.nls.de.json` (F21.6). First texts as a pattern: the markup and the status of the log page, `repository.ts`. Tests: completeness of every translation and of the manifest, compile-time checks, one UI test in German.

### [x] T52 Texts of the extension and the log view

Every other text of `src/core/`, `src/vscode/`, `src/extension.ts` and `src/webview/` into the catalog, with the German translation. Constants with texts become functions, sentences made of fragments become whole ones. UI tests in German for menus, a dialog and a confirmation; README, CHANGELOG, ACCEPTANCE.md for iteration 6.

### [x] T53 Texts of the app

SPEC F21 in the app: language in the settings window, one set of pages per language, quick pick, settings, diff window and host; menu bar, dialogs and messages of `src-tauri/` from the same catalog. The tests of the app run in English on every computer, one of them in German. README, CHANGELOG, ACCEPTANCE.md.

**Review R16** after T51 to T53: left-over English texts, fragments, texts evaluated before the language is known, and whether the confirmations for reset, deletion and trust say the same in both languages (F21.9). Done: two German messages that referred to nothing, the layout check no longer demands the full title of the author at 560 px and includes the operation bar, the remote UI run holds one lock from the copy to the end and has a time limit per test, a UI test no longer types into the editor behind the quick open, the language of the dates on Windows and the size of the catalog named in README, SPEC and DESIGN.

______________________________________________________________________

## Standalone app

### [x] T36 Tauri prototype

Log and diff windows without VS Code, reading only (DESIGN "Standalone app"). Checks whether the logic can run in an invisible window and how fast the list is in a large repository.

### [x] T37 Trust in the app

Question, storage and enforcement of trust per repository; with it external diffs and the working tree row (DESIGN "Standalone app").

### [x] T38 Terminal commands of the app

`historian [path]` and the short form `hist`; `tgit log` still opens VS Code.

### [x] T39 Dialogs of the app

Quick pick for "Go to…" and "Select…" of the branch filter, in the window that asked.

### [x] T40 Settings of the app, with the external diff tool

Settings window: color theme, fonts, default diff, external diff tool, commits per block (DESIGN "Standalone app"). It replaces the hint "No external diff tool is configured" and offers the installed tools (for example Beyond Compare, VS Code).

### [x] T41 Release of the app

Universal `.dmg` in a GitHub release for tags `app-v<version>`, `bin/historian` in the bundle, signature and notarization as soon as the secrets exist (PUBLISHING.md).

### [x] T42 Zoom of the app

"Zoom In", "Zoom Out" and "Actual Size" in the menu "View", for all windows, kept for the next start (DESIGN "Standalone app").

### [x] T43 Findings of the review of T36 to T39

Two of them also concern the extension: in Restricted Mode, reading unresolved files ran clean filters, and showing a submodule entry ran `textconv` and `gpg.program`. The rest is about windows, processes, files, trust and the diff window of the app (DESIGN "Standalone app").

### [x] T46 The app on Windows

Paths with drives and shares, Git with its children in a job object, no console windows, diff tools in their Windows folders, keys of the menu (DESIGN "Standalone app", "Windows").

### [x] T47 Installer and terminal commands for Windows

NSIS installer in the GitHub release next to the `.dmg`, `hist` for cmd, PowerShell and Git Bash (PUBLISHING.md).

### [x] T48 The app on Linux

Menu, zoom keys, color theme and the environment of the AppImage (DESIGN "Standalone app", "Linux"). `npm run app:build` builds a `.deb` and an AppImage; `scripts/install-linux-deps.sh` installs what the build and the tests need. The tests of the app run in virtual displays, a new one presses real keys.

### [x] T49 Packages and terminal command for Linux

`.deb` and AppImage in the GitHub release (`publish-app.yml`), a check of the finished packages, the tests of the app in `ci.yml`. `bin/historian` finds the installed program, the build of the repository or an AppImage (PUBLISHING.md).

### [ ] T50 Wayland

The app has only run with X11 so far. GTK and WebKitGTK support Wayland, so first find out what really differs:

- Run the page tests (`test/app/*.test.mjs`) in a compositor without a screen (for example `weston` or `sway`). `keys.sh` and `package.sh` use `xdotool`, which needs X11; the key test needs another tool, for example `wtype`.
- Check by hand with GNOME and KDE:
  - Bringing a window to the front: a second start with a path, and a new diff in the open diff window. Wayland may only mark the window in the task bar; then the activation token of the second start has to reach the running app, which the single-instance plugin does not pass on.
  - Copying a hash and a path, also with a compositor without the data control protocol.
  - The icon in the task bar: the app ID of the windows has to match the name of the `.desktop` file (`Historian.desktop`, program `historian-app`).
  - Fractional scaling, and NVIDIA drivers (empty windows of WebKitGTK).
- Until then, `GDK_BACKEND=x11 historian` should start the app with XWayland; check it and add it to the README.

Done when the page tests also pass with Wayland, and the differences are fixed or recorded in DESIGN "Standalone app", "Linux".

### [x] T51 Recent repositories and favorites in the app

SPEC F22: "Open Repository…", "Open Recent" and favorites in the menu "File" (DESIGN "Standalone app").
