# DESIGN: Historian (MVP)

Reference: [SPEC.md](SPEC.md). This document defines architecture, modules, interfaces and data formats. Deviations during implementation are recorded here.

## Technology

| Area              | Choice                                                           | Rationale                                                    |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| Language          | TypeScript (strict)                                              | Standard for VS Code extensions                              |
| Bundler           | esbuild                                                          | Fast, two bundles (extension + webview)                      |
| Webview UI        | Vanilla TS + DOM, no framework                                   | Small, full control over virtualization, no build overhead   |
| Graph rendering   | One `<canvas>` per visible row block, or SVG per row             | See section Graph                                            |
| Git access        | `git` CLI via `child_process.execFile`                           | Robust, behaves exactly like Git, no native module           |
| Unit tests        | Vitest                                                           | Fast, TS without extra setup, for pure logic without VS Code |
| Integration tests | `@vscode/test-cli` + `@vscode/test-electron`                     | Extension host with real VS Code                             |
| Lint/format       | ESLint (typescript-eslint) + Prettier, as local pre-commit hooks | Consistent with the rest of the pre-commit setup             |
| Packaging         | `@vscode/vsce`                                                   | `.vsix` for local installation                               |

## Architecture

```
 Terminal                VS Code Extension Host                       Webview (panel)
 ────────                ──────────────────────                       ───────────────
 bin/tgit ──open URI──▶  UriHandler ─┐
                         Commands ───┼─▶ LaunchService ─▶ PanelManager ─▶ LogPanel ◀──postMessage──▶ main.ts
                         Activation ─┘   (globalState                │               │                         ├─ CommitList (virtualized)
                                          requests)                  │               │                         ├─ GraphRenderer
                                                             │               ▼                         ├─ DetailView / FileList
                                                             │          GitService ──execFile──▶ git    └─ ContextMenus
                                                             │               │
                                                             │          DiffService ─▶ vscode.diff / git difftool
                                                             ▼
                                                        GitContentProvider (scheme historian-git:)
```

Principles:

- **Pure logic without `vscode` import** (`src/core/`): parsers, graph layout, URI parsing, request logic, command-line construction. These parts are fully testable with Vitest.
- **VS Code adapter** (`src/vscode/`): thin layers that connect `core` with the VS Code API.
- **Webview** (`src/webview/`): its own bundle, knows only the message protocol (`src/shared/protocol.ts`).

## Directory structure

```
bin/tgit                     shell script (zsh/bash-compatible, POSIX sh)
src/
  extension.ts               activate/deactivate, registration
  shared/
    protocol.ts              message types extension ⇄ webview
    types.ts                 Commit, Ref, FileChange, GraphRow …
  core/
    gitArgs.ts               builds all git argument lists
    logParser.ts             parser for git log output
    diffTreeParser.ts        parser for --name-status -z output
    refParser.ts             parser for %D / for-each-ref
    graphLayout.ts           lane assignment (incremental)
    launchRequest.ts         URI parsing, request, expiry, workspace matching
    exec.ts                  Runner interface + error classes (without Node-specifics)
  vscode/
    gitService.ts            Runner implementation (execFile), repo detection
    uriHandler.ts
    launchService.ts         globalState, openFolder, request execution
    panelManager.ts          one panel per (repo, path)
    logPanel.ts              webview host, message routing
    diffService.ts           internal/external
    gitContentProvider.ts    historian-git:<repo>?ref=<sha>&path=<p>
    config.ts                read settings in a typed way
  webview/
    main.ts
    state.ts
    commitList.ts
    graphRenderer.ts
    detailView.ts
    contextMenu.ts
    styles.css
test/
  unit/                      Vitest, *.test.ts
  fixtures/                  recorded git outputs + script to create test repos
  integration/               @vscode/test-electron
docs/
```

## Data model (`src/shared/types.ts`)

```ts
export interface Commit {
  hash: string;          // 40 characters
  parents: string[];     // 0..n
  author: string;
  authorEmail: string;
  authorDate: number;    // Unix seconds
  subject: string;
  refs: Ref[];
}

export type RefKind = 'head' | 'branch' | 'remote' | 'tag' | 'stash';
export interface Ref { kind: RefKind; name: string; isCurrent?: boolean }

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';
export interface FileChange {
  status: ChangeStatus;
  path: string;
  oldPath?: string;      // for R/C
  similarity?: number;   // for R/C
}

export interface GraphRow {
  lane: number;               // column of the commit dot
  color: number;              // color index
  lines: GraphLine[];         // line segments in this row
}
export interface GraphLine { fromLane: number; toLane: number; color: number; kind: 'top' | 'bottom' }

// Fields match the show format of the table "Git calls" (T01 added)
export interface CommitDetails {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorDate: number;    // Unix seconds
  committer: string;
  committerEmail: string;
  committerDate: number; // Unix seconds
  body: string;          // full message (%B)
}
```

## Git calls (`src/core/gitArgs.ts`)

All calls run without a shell, with `-c core.quotepath=off -c color.ui=never` and the equivalent of `--no-pager` (`execFile` provides no TTY anyway).

| Purpose                 | Arguments                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo root               | `rev-parse --show-toplevel`                                                                                                                 |
| Log block               | `log --all\|<HEAD> --topo-order --date-order? -z --format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s --skip=<n> --max-count=500 [-- <path>]` |
| Files of a commit       | `diff-tree -r -z --name-status -M --root --no-commit-id <sha>` (merge: `<sha>^1 <sha>`)                                                     |
| Two commits             | `diff -z --name-status -M <a> <b>`                                                                                                          |
| Commit ↔ working tree   | `diff -z --name-status -M <sha>` (plus untracked files, not in the MVP)                                                                     |
| Commit details          | `show -s -z --format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B <sha>`                                                        |
| File content            | `show <sha>:<path>`                                                                                                                         |
| Determine diff tool     | `config --get diff.tool`                                                                                                                    |
| External file diff      | `difftool --no-prompt [--tool=<t>] <a> <b> -- <path>`                                                                                       |
| External directory diff | `difftool --dir-diff --no-prompt [--tool=<t>] <a> <b>`                                                                                      |

Field separator `%x1f` (unit separator), record separator `\0` via `-z`. `--skip` is slow for very large repos; alternative (later): stream with `git log` without `--max-count`, read output line by line and pause as needed. For the MVP, `--skip` with blocks of 500 is sufficient, measured in T13.

Empty tree for the root commit: `4b825dc642cb6eb9a060e54bf8d69288fbee4904`, or `git hash-object -t tree /dev/null`; `diff-tree --root` covers the file list, and for the diff content the left side is delivered empty.

## Graph layout (`src/core/graphLayout.ts`)

Incremental algorithm, so that reloaded blocks continue the state:

- State: `lanes: (string | null)[]`; each lane expects a specific commit hash as its next commit.
- For each commit in topological order:
  1. Lane = first lane that expects this hash; otherwise the first free lane (new branch head).
  2. All further lanes that expect the same hash converge into this lane (merge lines upward) and become free.
  3. The first parent takes over the lane of the commit; further parents get an existing lane that already expects this parent, otherwise a free lane (branch-off lines downward).
  4. Root commit: the lane becomes free.
- Colors: one new color index per lane occupancy (rotating, 8 to 12 colors from the theme).
- Output per commit: one `GraphRow` with all line segments that pass through the row.
- API: `createLayout(): LayoutState`, `layoutBlock(state, commits): GraphRow[]` (pure functions; state is returned or copied).

Rendering in the webview: one small inline SVG per visible row (width = `maxLane * 14px`). With a virtualized list, only about 50 rows are in the DOM at a time, which is fast enough. Canvas only if T13 shows problems.

## Message protocol (`src/shared/protocol.ts`)

Webview → extension:

```ts
type ToHost =
  | { type: 'ready' }
  | { type: 'loadMore'; skip: number }
  | { type: 'selectCommits'; hashes: [string] | [string, string] }
  | { type: 'compareWorkingTree'; hash: string }
  | { type: 'openDiff'; mode: 'internal' | 'external' | 'default'; left: string; right: string; file: FileChange }
  | { type: 'openDirDiff'; left: string; right: string }
  | { type: 'openFileAtRevision'; hash: string; path: string }
  | { type: 'copy'; text: string }
  | { type: 'refresh' }
  | { type: 'setScope'; allBranches: boolean }
  | { type: 'search'; query: string };
```

Extension → webview:

```ts
type ToWebview =
  | { type: 'init'; repoName: string; path?: string; allBranches: boolean }
  | { type: 'commits'; skip: number; commits: Commit[]; rows: GraphRow[]; hasMore: boolean }
  | { type: 'files'; left: string; right: string; details?: CommitDetails; files: FileChange[] }
  | { type: 'error'; message: string };
```

`left`/`right` are revisions (`<sha>`, `<sha>^1`, `EMPTY_TREE` or `WORKTREE`). In the MVP, search runs on the host via `git log --grep/--author` or a hash prefix and replaces the list (new layout).

## Diffs

- **Internal**: `vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title)`. URIs in our own scheme `historian-git:/<path>?repo=<root>&ref=<rev>`; the `GitContentProvider` delivers the content via `git show`. `WORKTREE` → normal `file:` URI. If the file is missing on one side (A/D), empty content is delivered.
- **External**: `DiffService` builds the arguments via `gitArgs`, starts `git` with `spawn(..., { detached: true, stdio: 'ignore' })` and `unref()`. For `WORKTREE` the right revision is dropped (`git difftool <a> -- <p>`).

## Start flow (URI and `tgit`)

```
tgit log [path]
  └─ root = git rev-parse --show-toplevel; rel = path relative to root
  └─ open "vscode://<publisher>.historian/log?repo=<root>&path=<rel>"

UriHandler.handleUri(uri)
  └─ req = parseLaunchUri(uri)                       (core/launchRequest.ts, validated)
  └─ if workspaceContains(req.repo) → PanelManager.show(req)
     else → globalState.update('historian.pending', {...req, createdAt})
            → vscode.openFolder(repo, { forceNewWindow: true })

activate() (onStartupFinished and onUri)
  └─ pending = takePending(globalState, now, workspaceFolders)   (core, max. 60 s old, must match the workspace)
  └─ if pending → PanelManager.show(pending)
```

Known risk: a URI call goes to the most recently focused window. If the repo is not open there, a new window is created; if the folder is already open in *another* window, VS Code focuses that window (openFolder with an existing window). The request is then not picked up automatically there, because the extension is already active. Solution: additionally check `takePending` on `vscode.window.onDidChangeWindowState` (focused). Implemented in T08 and tested manually in T14.

## Settings

| Key                          | Type                     | Default                  |
| ---------------------------- | ------------------------ | ------------------------ |
| `historian.defaultDiff`      | `internal` \| `external` | `internal`               |
| `historian.externalDiffTool` | string                   | `""` (Git configuration) |
| `historian.openInNewWindow`  | boolean                  | `false`                  |
| `historian.pageSize`         | integer                  | `500`                    |

Keybinding: `historian.showLog` is bound to `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L` with `when: !findWidgetVisible && !inSearchEditor`. On macOS, VS Code uses the same key for "Search in Selection" (find widget) and the context lines in the Search Editor; there the built-in function keeps priority.

## Security

- `execFile`/`spawn` with argument arrays, never a shell. Refs and paths from the webview are validated against known hashes or the most recently delivered file list before they go to Git. Paths are passed after `--`.
- Webview: CSP `default-src 'none'; script-src 'nonce-…'; style-src ${webview.cspSource} 'unsafe-inline'`, `localResourceRoots` only `dist/webview`.
- URI handler: `repo` must be an absolute path that exists and is a Git repo; `path` must not lead outside the repo.

## Test strategy

- **Unit (Vitest, target ≥ 80 %)**: `logParser`, `diffTreeParser`, `refParser`, `graphLayout` (snapshot cases: linear, branch + merge, octopus, multiple roots, block boundaries), `launchRequest`, `gitArgs`.
- **Fixtures**: `test/fixtures/make-repo.sh` creates deterministic test repos (fixed data via `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`).
- **Integration (@vscode/test-electron)**: activation, command opens panel, `GitService` against fixture repo, ContentProvider delivers content.
- **Manual (T14)**: checklist from the acceptance criteria of the SPEC.
