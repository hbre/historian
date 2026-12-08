# TASKS: Historian (MVP)

Reference: [SPEC.md](SPEC.md), [DESIGN.md](DESIGN.md).

## Working method

- **Implementation** by cheap subagents (Sonnet; for clearly scoped parsers also Haiku). Each task is cut so that it can be completed with SPEC, DESIGN and this task text alone, without the conversation history.
- **Review** after each wave by a strong model (Opus, `/code-review high`), against SPEC and DESIGN. Findings are fixed before the next wave.
- **One Claude session per wave.** This keeps the context small; the state lives in the repo (code + checkboxes in this file), not in the chat.
- Each task ends with a green `npm run lint`, `npm test` and `pre-commit run --all-files`, and its own commit (`T03: logParser`). Parallel tasks work in separate worktrees or strictly on separate files.
- If the implementation deviates from DESIGN, DESIGN.md is updated in the same commit.

## Status

| Wave             | Tasks     | Parallel?          | Model implementation | Session            |
| ---------------- | --------- | ------------------ | -------------------- | ------------------ |
| 0 Foundation     | T01       | no                 | Sonnet               | 1 (planning + T01) |
| 1 Core logic     | T02 – T05 | yes, 4 subagents   | Haiku/Sonnet         | 2                  |
| 2 Extension + UI | T06 – T11 | partially          | Sonnet               | 3                  |
| 2b Write actions | T15 – T17 | T15 yes, T16 → T17 | Sonnet               | 5                  |
| 3 Acceptance     | T12 – T14 | no                 | Sonnet + manual      | 6                  |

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

### [ ] T06 `GitService` and `exec`

- Runner via `execFile` (buffer size 64 MB, timeout, cancellation via `AbortSignal`), error classes `GitNotFound`, `NotARepository`, `GitFailed`.
- Methods: `findRoot`, `loadCommits(skip, allBranches, path?, query?)`, `filesOfCommit`, `filesBetween`, `filesVsWorktree`, `commitDetails`, `showFile`, `configuredDiffTool`.
- Integration test against the fixture repo (Vitest, real Git, without VS Code).

### [x] T07 `bin/tgit`

- POSIX `sh` script as per SPEC F1.4 and DESIGN, own URL encoding without Python dependency (`od`/`printf`), `--help`, error message outside a repo.
- Tests with `bats` or a simple shell test script in CI; `shellcheck` green.
- README section: installation via symlink to `~/.local/bin/tgit`.

### [ ] T08 Start: `uriHandler`, `launchService`, commands

- URI handler, commands `historian.showLog` / `historian.showFileLog`, pending requests via `globalState`, check on activation and on window focus.
- `PanelManager` (one panel per repo + path), initially with an empty webview.

### [ ] T09 Webview skeleton and commit list

- `LogPanel` with CSP, message routing, loading in blocks.
- Webview: toolbar (search, scope, refresh), virtualized commit list (fixed row height), ref badges, theme colors, keyboard navigation (↑/↓, Enter).

### [ ] T10 Graph rendering

- `graphRenderer.ts`: inline SVG per row from `GraphRow`, colors from the theme palette.

### [ ] T11 Details, file list, diffs

- Detail area, movable splitter, file list with status icons, multi-selection of two commits, context menus as per SPEC F3.
- `DiffService` (internal + external), `GitContentProvider` (`historian-git:`), "Open file in this version".

**Review R2** after T06 to T11.

______________________________________________________________________

## Wave 2b: Write actions (`bin/tgit`, `src/core/`, `src/vscode/`)

Rules and design: SPEC F6, DESIGN "Write operations". Dependencies: T15 is independent (only needs T07); T16 needs T08; T17 needs T06, T08 and T16.

### [ ] T15 `bin/tgit` subcommands `commit` and `sync`

- Add `commit` and `sync` to `bin/tgit`. Both take no path argument (exit code 2 with a message if one is given) and send only `repo=<root>` to the routes `commit` and `sync`, values encoded twice as for `log`.
- Still only `git rev-parse` as the Git command. Help text and error messages updated.
- Tests in `test/unit/tgit.test.ts` extended: routes, encoding, rejected path argument, outside-repo error.
- README: usage for `tgit commit` and `tgit sync`.
- Done when: `shellcheck`, `npm test` and `pre-commit run --all-files` are green.

### [ ] T16 URI routes `commit` and `sync`

- `core/launchRequest.ts`: `parseLaunchUri` reads the route (`log`, `commit`, `sync`) and returns `{ action, repo, path? }`. `log` behaves as before. `commit` and `sync` must not carry a `path`. `buildLaunchUri` gets the route argument.
- Tests in `test/unit/launchRequest.test.ts` extended for the routes, encoding and invalid routes.
- `uriHandler` and `launchService` (T08): `commit` opens the repo as in F1.3 and focuses `workbench.view.scm`. No Git call. `sync` is handed to the flow of T17.
- Done when: unit tests are green, and a manual check (T14 checklist) shows that `tgit commit` focuses the Source Control view.

### [ ] T17 Sync flow

- `GitService` (T06 extended) gets `currentBranch`, `upstreamOf`, `aheadBehind`, `pullFastForward`, `pushTo(remote, mergeRef)`. The calls follow DESIGN "Write operations", with `GIT_TERMINAL_PROMPT=0` and a timeout of 120 s.
- `src/core/syncPlan.ts`: pure function `planSync(facts, trusted)` that returns either a plan (pull yes/no, push yes/no, counts) or a refusal (detached HEAD, no upstream, untrusted workspace). Tests with Vitest, coverage per N4.
- Confirmation: modal dialog with the plan (SPEC F6.3). Cancel runs nothing. Errors (non-fast-forward pull, rejected push, failed authentication) are shown as messages. Nothing is retried with force.
- Integration test (T06 style, real Git) with a local bare remote from the fixture script: fast-forward pull, push, and refused non-fast-forward pull.
- Done when: all tests and `pre-commit run --all-files` are green, and the SPEC F6 criteria are checked in T14.

______________________________________________________________________

## Wave 3: Acceptance

### [ ] T12 Integration tests

- `@vscode/test-electron`: activation, `showLog` opens the panel, ContentProvider delivers content, URI handler with fixture repo.

### [ ] T13 Performance

- Measurement in a large repo (e.g. Linux kernel or the `git` repo): time to first display, loading more, scrolling. If > 1 s: implement streaming instead of `--skip` (see DESIGN).

### [ ] T14 Manual acceptance, package, README

- Go through the checklist from the SPEC acceptance criteria (with Beyond Compare, `diff.tool=bc`).
- `npm run package` → `.vsix`, installation instructions, screenshots in the README.

**Review R3** final acceptance.
