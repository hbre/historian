# DESIGN: Historian

Reference: [SPEC.md](SPEC.md). This document defines architecture, modules, interfaces and data formats. Deviations during implementation are noted here.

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
                         Activation ─┘   (globalState             │               │                         ├─ CommitList (virtualized)
                                          requests)                 │               │                         ├─ GraphRenderer
                                                             │               ▼                         ├─ DetailView / FileList
                                                             │          GitService ──execFile──▶ git    └─ ContextMenus
                                                             │               │
                                                             │          DiffService ─▶ vscode.diff / git difftool
                                                             ▼
                                                        GitContentProvider (scheme historian-git:)
```

Principles:

- **Pure logic without `vscode` import** (`src/core/`): parsers, graph layout, URI parsing, request logic, command-line construction. These parts are fully testable with Vitest.
- **VS Code adapter** (`src/vscode/`): thin layers that connect `core` to the VS Code API.
- **Webview** (`src/webview/`): its own bundle, knows only the message protocol (`src/shared/protocol.ts`).

## Directory structure

```
bin/tgit                     shell script (zsh/bash-compatible, POSIX sh)
src/
  extension.ts               activate/deactivate, registration
  shared/
    protocol.ts              message types extension ⇄ webview
    types.ts                 Commit, Ref, FileChange, GraphRow …
    l10n/                    texts of the interface in all languages (iteration 6)
  core/
    gitArgs.ts               builds all git argument lists
    logParser.ts             parser for git log output
    diffTreeParser.ts        parser for --name-status -z output
    refParser.ts             parser for %D / for-each-ref
    graphLayout.ts           lane assignment (incremental)
    launchRequest.ts         URI parsing, pending request, expiry, workspace matching
    exec.ts                  Runner interface, error classes, execFile runner (Node, no vscode)
    gitService.ts            GitService: typed read-only Git calls, repo detection (T06)
    contentUri.ts            historian-git: URI parts (T11)
    externalGit.ts           detached git difftool (T11)
    displayOptions.ts        defaults and validation of the display options (T44)
    searchQuery.ts           search field → grep / author / revision (T09)
    repository.ts            path → repo + relative path, realpath, error wording (T08)
  vscode/
    uriHandler.ts
    launchService.ts         globalState, openFolder, request execution
    panelManager.ts          one panel per (repo, path)
    orphanedLogs.ts          replaces log tabs that lost their extension host
    detailController.ts      detail area and context menu messages (T11)
    logPanel.ts              webview host, message routing
    diffService.ts           internal/external
    repositoryList.ts        repositories of the workspace folders (F1.5)
    repositoryView.ts        tree view in the activity bar (F1.5)
    gitContentProvider.ts    historian-git:<repo>?ref=<sha>&path=<p>
    config.ts                read settings in a typed way
    trust.ts                 Workspace Trust per repository, restricted runner
    testApi.ts               hook for the integration tests, test host only (T12)
  webview/
    main.ts
    state.ts
    commitList.ts
    columnHeader.ts          header row: titles, borders, widths (T45)
    displayModel.ts          pure helpers: display menu entries, widths, relative dates (T45)
    avatar.ts                Gravatar images (T45)
    dates.ts                 date and relative time in the language of the user (T51)
    listModel.ts             pure helpers: virtualization window, load trigger, keys, ref classes (T09)
    graphRenderer.ts
    detailView.ts
    detailModel.ts           pure helpers of the detail area (T11)
    splitter.ts
    contextMenu.ts
    styles.css
test/
  unit/                      Vitest, *.test.ts
  fixtures/                  recorded git output + script to create test repos
  integration/               @vscode/test-electron
  ui/                        real VS Code over the DevTools Protocol (T36)
  perf/                      synthetic big repo and measurement scripts (T13, not part of npm test)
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

All calls run without a shell, with the global prefix `--literal-pathspecs -c core.quotepath=off -c color.ui=never -c core.fsmonitor=false -c protocol.allow=never -c fetch.bundleURI=` before the subcommand, and the equivalent of `--no-pager` (`execFile` provides no TTY anyway).

| Purpose                 | Arguments                                                                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo root               | `rev-parse --show-toplevel`                                                                                                                                                                                                                                                                                    |
| Start commits of a list | `log <revisions of the log block> --no-walk=unsorted --no-show-signature --format=%H --`                                                                                                                                                                                                                       |
| Log block               | `log --exclude=refs/notes/* --exclude=refs/prefetch/* --all\|HEAD --topo-order --parents --no-show-signature --decorate=full -z --format=%H%n%P%n%an%n%ae%n%at%n%D%n%s --skip=<n> --max-count=500 [--regexp-ignore-case --fixed-strings --grep=<q>\|--author=<q>] -- [<path>]` (`--exclude` only with `--all`) |
| Files of a commit       | `diff-tree -r -z --name-status -M --root --no-commit-id <sha> --` (merge: `<sha>^1 <sha>`)                                                                                                                                                                                                                     |
| Two commits             | `diff -z --name-status -M <a> <b> --`                                                                                                                                                                                                                                                                          |
| Commit ↔ working tree   | `diff -z --name-status -M <sha> --` (plus untracked files, not in the MVP)                                                                                                                                                                                                                                     |
| Binary files of a list  | `diff-tree -r -z --numstat -M --root --no-commit-id <revs> --` or `diff -z --numstat -M --no-ext-diff --no-textconv <revs> --`                                                                                                                                                                                 |
| Commit details          | `show -s --no-show-signature -z --format=%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B <sha> --`                                                                                                                                                                                                                    |
| File content            | `show <sha>:<path> --`                                                                                                                                                                                                                                                                                         |
| Determine diff tool     | `config -z --get-regexp ^(diff\.(tool\|guitool)\|merge\.(tool\|guitool)\|difftool\.guidefault)$`                                                                                                                                                                                                               |
| Resolve hash prefix     | `rev-parse --verify --quiet <sha>^{commit}` (exit code 1 if unknown; T06)                                                                                                                                                                                                                                      |
| External file diff      | `difftool --no-prompt [-M] [--tool=<t>] <a> [<b>] -- [<alt>] <path>` (`-M` and `<alt>` only on rename)                                                                                                                                                                                                         |
| External directory diff | `difftool --dir-diff --no-prompt [--tool=<t>] <a> [<b>] --`                                                                                                                                                                                                                                                    |

Implementation (T02):

- Every function returns the complete argument list including `GLOBAL_PREFIX` (`--literal-pathspecs -c core.quotepath=off -c color.ui=never -c core.fsmonitor=false -c protocol.allow=never -c fetch.bundleURI=`). `protocol.allow=never` enforces N1: Git uses no transport, so a partial clone does not fetch missing objects (also in a trusted repository; such a diff then fails), whatever the Git version. `--literal-pathspecs` makes paths literal (`[ab].txt` does not match `a.txt`, no `:(magic)` prefixes) and, via the environment, also applies to subprocesses of `difftool`; `core.fsmonitor=false` prevents a fsmonitor hook configured in the repo from starting.
- Paging: `--skip` counts from the start commits, so a new list takes a snapshot of them (`startPoints`) and all its blocks pass it to `log --stdin` (on stdin because of argument length limits) instead of `--all`/`HEAD`. Otherwise commits made while the view is open would cause duplicate rows, gaps and phantom lanes. Ref badges (`%D`) still show the current refs.
- `log` always sets `--parents`: with a path filter, `%P` would otherwise show the real instead of the rewritten parents, and the file log would create a new graph lane per commit. With `--parents`, `%P` refers only to commits in the same output (or is empty).
- `--no-show-signature` for `log` and `show -s`, so that `log.showSignature` from the configuration does not disturb the format.
- `--exclude=refs/notes/* --exclude=refs/prefetch/*` directly before `--all`, otherwise notes commits and the not yet fetched remote commits created by `git maintenance` (prefetch) appear as branch heads without a badge in the history.
- After the revisions, `--` always follows, even without a path, so that Git never reads a revision as a file of the same name. Revisions that are empty, start with `-`, contain NUL, or equal `WORKTREE` are rejected with an error.
- `--date-order` is dropped: it excludes `--topo-order`, and the topology is mandatory for the graph.
- Search (`--grep`, `--author`) as a single argument with `=`, always with `--regexp-ignore-case --fixed-strings` (applies to both). Git combines `--grep` and `--author` with AND; `logBlock` therefore accepts at most one of the two (both set → error).
- Search semantics for the host (implemented in T06/T09): input `author:<q>` → `--author=<q>`, otherwise `--grep=<q>`. A hash prefix (4–40 hex characters) is additionally searched as a revision.
- `difftoolFile(a, b, path, { tool?, oldPath? })`: on rename (`oldPath` set and different), `-M` and `-- <alt> <new>` are in the list; only then does the tool show the old content on the left and the new content on the right.
- `WORKTREE` as the right side omits the right revision for `difftool` (file and directory).
- `parentOf(sha, isMerge, hasParent = true)` returns `<sha>^1`; for root commits (`hasParent = false`) it returns `EMPTY_TREE`.
- `test/fixtures/make-repo.sh <target>` creates the deterministic test repo (isolated Git configuration, fixed timestamps).

Parser (T03):

- `parseLog(output, remotes = ['origin'])`, `parseCommitDetails(output)`, `parseRefs(decoration, remotes)`, `parseNameStatus(output)`.
- `log` sets `--decorate=full`, so that `%D` yields full ref names (`refs/heads/…`, `refs/remotes/…`, `tag: refs/tags/…`). This way local branches with `/` can be told apart from remote branches without `git remote`. Short names are only resolved as a fallback via `remotes`. Short names are always what is returned.
- HEAD: `HEAD -> main` yields only the branch `main` with `isCurrent: true`; a ref of `kind: 'head'` arises only with a detached HEAD. Each ref is exactly one badge.
- Deviating records (field count, hash, timestamp, unknown status) throw an `Error` instead of silently delivering an incomplete history. Unknown decorations (`grafted`, `refs/notes/…`) are skipped.
- `test/fixtures/record.sh` records the real outputs to `test/fixtures/git/*.txt` (byte-exact, excluded in `.gitattributes` and pre-commit). If the arguments in `gitArgs.ts` change, adapt the script and run it again.

Field separator `%n` (line break), record separator `\0` via `-z`. No field before the last one can contain `\n` (ident fields come from header lines of the commit object; `%s` joins subject lines with spaces). `%x1f` was unsuitable because author names and emails may contain control characters such as `\x1f`, and a single such commit made the whole log unreadable (review R1). `--skip` repeats the history walk for every block, therefore the log view streams (T13, [PERFORMANCE.md](PERFORMANCE.md)):

- `GitService.openLog` runs the log block without `--max-count` (`Runner.stream`, `spawn`) and reads it block by block; while nothing is read, the pipe is not drained and Git blocks. The view's `CommitSource` (`createCommitSource`) keeps one such process per list, restarts it with `--skip` if a request does not continue it, and stops it on close of the view and after 2 minutes without a read. The timeout applies to each read.
- Preview: `logBlock` with `topoOrder: false` yields the block in date order without a walk up front. `LogPanel` shows it (`commits` with `preliminary: true`) if the first `--topo-order` block of a new, unfiltered list of the whole repository takes more than 300 ms (`PREVIEW_DELAY_MS`), and replaces it with that block. Meanwhile the webview shows "loading" and requests no further block. If that block fails, the preview stays, marked as "preliminary order", and a file list still awaited for a kept selection is requested again (`requestAfter` in `state.ts`).

Empty tree for the root commit: `4b825dc642cb6eb9a060e54bf8d69288fbee4904`, or `git hash-object -t tree /dev/null`; `diff-tree --root` covers the file list, and for the diff content the left side is delivered empty.

GitService (T06):

- `src/core/exec.ts`: `Runner` interface (`run(args, { cwd?, signal?, timeoutMs? }) → Promise<Buffer>`), error classes `GitNotFound`, `NotARepository` and `GitFailed` (properties `exitCode`, `stderr`), and `createExecRunner({ gitPath?, env? })` based on `execFile`. `Runner.stream(args, options) → RecordStream` (`read(count)`, `close()`, based on `spawn`) delivers NUL-terminated records on demand; see "Git calls" above. Deviation from the directory structure above: the execFile runner lives in `src/core/` and not in `src/vscode/`, so that the Git calls are tested in Vitest against real Git. The module uses only Node APIs, never `vscode`.
- Output is returned as a Buffer (binary content of `showFile` stays byte-exact). Limits: output 64 MB, timeout 60 s by default, cancellation via `AbortSignal` (rejects with an `AbortError`).
- Environment of every call: `LC_ALL=C` (stable messages for the error mapping), `GIT_OPTIONAL_LOCKS=0` (read-only calls do not write the index), `GIT_TERMINAL_PROMPT=0`. `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` are removed from the inherited environment, the repository is always determined by the cwd.
- Error mapping: no `git` executable → `GitNotFound`; stderr "not a git repository" or "must be run in a work tree" → `NotARepository`; any other exit code ≠ 0, timeout or exceeded output limit → `GitFailed`.
- `src/core/gitService.ts`: class `GitService`, bound to a repository root (`new GitService(root, runner)`); `GitService.findRoot(startPath, runner)` is static. Methods: `loadCommits(skip, allBranches, path?, query?)`, `filesOfCommit(sha, isMerge)`, `filesBetween(a, b)`, `filesVsWorktree(sha)`, `commitDetails(sha)`, `showFile(rev, path)` (returns a Buffer; a path that does not exist at `rev` raises `GitFailed`, the caller delivers empty content for A/D), `configuredDiffTool()` (the tool `difftool` would start: `diff.tool`, then `merge.tool`, with `difftool.guiDefault` first `diff.guitool` and `merge.guitool`; `undefined` if none), `startPoints(allBranches)` (snapshot for `loadBlock({ starts })`), `openLog(query)` (one running log without `--max-count`, read block by block through `Runner.stream`, see "Git calls"). Each method takes optional `{ signal?, timeoutMs? }` as last parameter. Deviation: the file is in `src/core/` and not in `src/vscode/`; the VS Code adapter (T08, T11) wraps it.
- Search: `parseSearchQuery(query)` splits the search text. `author:<q>` → `--author=<q>`, otherwise `--grep=<q>`; a hash prefix (4–40 hex characters) is additionally resolved as a revision (`revParseCommit`, new row in the table above). If it exists and `skip` is 0, the commit is put first in the result, unless it is already in the list. For this, `logBlock` got the option `revision` that replaces `HEAD`/`--all`.
- Empty repository (unborn HEAD): `loadCommits` returns `[]` instead of an error. Git's wording for this case differs between versions and is recognized by pattern.
- `loadCommits` returns at most `maxCount` (500) commits per call; whether more are available is determined by the caller via the number of results (T09).
- `loadBlock({ skip, maxCount, allBranches, path?, grep?, author? })` and `findCommit(revision, path?)` are what the log view uses (block size = `historian.pageSize`); `loadCommits` combines the two.
- Not in the GitService, to be handled by the caller: Workspace Trust (see "Notes for wave 2"), and `EMPTY_TREE` for SHA-256 repositories, which no method needs so far.
- Tests: `test/unit/gitService.test.ts` creates the fixture repo with `make-repo.sh` in a temporary directory and checks the methods against real Git, without VS Code.

## Graph layout (`src/core/graphLayout.ts`)

Incremental algorithm, so that reloaded blocks continue the state:

- State: `lanes: (string | null)[]`; each lane expects a specific commit hash as its next commit.
- For each commit in topological order:
  1. Lane = first lane that expects this hash; otherwise the first free lane (new branch head).
  2. All further lanes that expect the same hash converge into this lane (merge lines upward) and become free.
  3. The first parent takes over the lane of the commit; further parents get an existing lane that already expects this parent, otherwise a free lane (branch-off lines downward).
  4. Root commit: lane becomes free.
- Colors: one new color index per lane assignment (rotating, 8 to 12 colors from the theme).
- Output per commit: one `GraphRow` with all line segments that run through the row.
- API: `createLayout(): LayoutState`, `layoutBlock(state, commits): { state, rows }` (pure function; the input state is not modified, the new state continues the next block), `laneCount(rows)` for the SVG width.

Implementation (T04):

- `COLOR_COUNT = 10`.
- The benchmark (100,000 commits < 500 ms) checks the time limit only locally; in CI (`CI` set, with coverage) only the time is printed, so that shared runners do not randomly turn the run red.
- Line semantics: `top` = segment from the top edge (x = `fromLane`) to the middle of the row (x = `toLane`), `bottom` = from the middle (x = `fromLane`) to the bottom edge (x = `toLane`). A lane that passes through produces `top i→i` and `bottom i→i`. This way each row can be drawn in isolation.
- Colors: `top` has the color of its `fromLane` (occupancy above), `bottom` the color of its `toLane` (occupancy below), `GraphRow.color` that of the commit lane.
- The first parent takes over the commit lane even if another lane already expects it; both lanes only meet at the parent.
- No compaction: new occupancies take the smallest free lane; free lanes at the right edge are cut off. Parents that never appear (`--max-count`, path filter) keep their lane as long as the state is continued.

Rendering in the webview: one small inline SVG per visible row (width = `laneCount(rows) * 14px`). With a virtualized list, only about 50 rows are in the DOM at a time, which is fast enough. Canvas only if T13 shows problems (it did not, [PERFORMANCE.md](PERFORMANCE.md)).

Implementation (T10):

- `src/webview/graphRenderer.ts`: pure geometry (`segmentPath`, `rowGeometry`) plus `createGraphSvg`. Lane `n` is centered at x = `n * 14 + 7`; the SVG is `ROW_HEIGHT` high. A lane change is an S curve with vertical tangents at both ends, so adjacent rows join smoothly. Segments of one color are combined into one `<path>`.
- Width: `laneCount` over all loaded rows, the same for every row. It can grow when a further block is appended and is recomputed on refresh. The column is at most 40% of the row; lanes beyond that are clipped.
- With empty `rows` (search) the graph column is not created.
- Colors: classes `graph-c0` … `graph-c9` in `styles.css` map to theme variables, so a theme change needs no re-render.
- HEAD (`kind: 'head'` or `isCurrent`): the commit dot gets an additional ring in the foreground color.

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
  | { type: 'commits'; skip: number; commits: Commit[]; rows: GraphRow[]; hasMore: boolean; preliminary?: boolean }
  | { type: 'files'; left: string; right: string; details?: CommitDetails; files: FileChange[] }
  | { type: 'error'; message: string };
```

`left`/`right` are revisions (`<sha>`, `<sha>^1`, `EMPTY_TREE` or `WORKTREE`). In the MVP, search runs on the host and replaces the list: input `author:<q>` → `git log --author=<q>`, otherwise `--grep=<q>` (never both, Git combines them with AND; fixed text, case-insensitive); a hash prefix (4–40 hex characters) is additionally searched as a revision. In search mode the graph is hidden (`rows` empty, no lanes), because `--grep`/`--author` do not rewrite the parents, and the lines would otherwise lead nowhere.

Implementation (T09):

- `LogPanel` (`src/vscode/logPanel.ts`) does not import `vscode`. It gets the panel as `PanelWebview` (subset of `vscode.Webview`) and the commits from a `CommitSource` with `loadCommits(query: CommitQuery): Promise<Commit[]>`. `CommitQuery` = `{ skip, maxCount, allBranches, path?, grep?, author? }` and maps 1:1 to `logBlock` in `gitArgs.ts`. GitService (T06) implements `CommitSource` (`logBlock` + `parseLog`) and must reject on errors.
- Routing: `ready` → `init`, then the first block; `loadMore` only if `skip` equals the loaded count and no request is in flight; `refresh`, `setScope`, `search` reload from skip 0 (replace) with a new snapshot (`CommitSource.snapshot`). `refresh` loads max(`pageSize`, loaded) commits in one block, so that a selection beyond the first block survives (F2.6). Other messages go to `onUnhandled` (selection validation, diffs, copy are T11). Incoming messages are validated by `parseToHost`; invalid ones are dropped.
- Stale responses: each load gets a generation number; a response of a superseded request is dropped.
- `hasMore` = the block is full (as many commits as requested).
- Graph rows are computed in `LogPanel` with `layoutBlock`, one block at a time; `skip 0` resets the layout. With an active search no rows are sent (`rows: []`), and the layout is not continued.
- Search (`parseSearchQuery`, `src/core/searchQuery.ts`, also used by GitService): `author:<q>` → `author`, otherwise `grep`; a hash prefix additionally yields `revision`. `CommitSource.findCommit(revision, path?)` looks it up (`GitService.findCommit`; with a path only if the commit itself touches it). LogPanel puts the hit first, drops it from later blocks and counts `--skip` separately from the number of commits shown; `hasMore` refers to the block read from Git.
- A second `ready` means the webview was reloaded: LogPanel sends `init` again, clears the search and reloads from skip 0.
- An unfiltered first block without commits is followed by an `error` message (no commits in the repository / current branch / for the path).
- The scope reaches the webview only with `init`; on a change of the checkbox the webview updates its own state (`setScope`). (Iteration 3: replaced by `setFilter` and the `filter` message, see "Filter, navigation and lookups", T25.)
- Webview: `src/webview/state.ts` (reducer), `listModel.ts` (pure helpers), `commitList.ts` (DOM, fixed row height `ROW_HEIGHT = 24`, only rows in view are rendered). Keyboard: ↑/↓/Home/End/PageUp/PageDown move and select (`selectCommits`), Enter sends `selectCommits` for the selected commit again.
- Styles: `main.ts` imports `styles.css`; esbuild emits `dist/webview/main.css` next to the bundle, and the host links it (`asWebviewUri`). No separate copy step.
- Markup of the webview is generated in `buildHtml` (`logPanel.ts`) with the element IDs from `src/shared/webviewIds.ts`. CSP exactly as in "Security" (`style-src <cspSource> 'unsafe-inline'`; `img-src` only for Gravatar).
- Multi-selection (Ctrl/Cmd-click) is not part of T09; the graph column is rendered by T10.

Changes from T14 (found in the packaged extension):

- Every row is its own flex line, so no column width may depend on the content: the message has basis 0 (at least 14em), author and date have fixed bases.
- `historian.openInNewWindow` moves the panel only after the first list for the first `ready` was posted (`LogPanelOptions.onReady`; a preview counts, so does an error instead of the list), and reveals it before. A webview moved while it still loads stays blank in the new window. The move reloads the webview, so the list is read a second time; a read that is still running is stopped and started again.
- The `.vsix` contains `dist/`, `package.json`, the README and the icon in `images/`. The screenshots `images/*.webp` are excluded in `.vscodeignore`: the extension page of a locally installed `.vsix` shows no README images (VS Code resolves no relative paths there and strips `data:` URIs), and the Marketplace resolves the README links against the repository. They show in the repository.

## Diffs

- **Internal**: `vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title)`. URIs in our own scheme `historian-git:/<path>?repo=<root>&ref=<rev>`; the `GitContentProvider` delivers the content via `git cat-file blob` (not `git show`, which runs `textconv` commands of the repository for a submodule entry). `WORKTREE` → normal `file:` URI. If the file is missing on one side (A/D), empty content is delivered.
- **External**: `DiffService` builds the arguments via `gitArgs`, starts `git` with `spawn(..., { detached: true, stdio: 'ignore' })` and `unref()`. For `WORKTREE` the right revision is dropped (`git difftool <a> -- <p>`).

Implementation (T11):

- `DetailController` (`src/vscode/detailController.ts`) handles the messages `LogPanel` does not, with `DiffService`; neither imports `vscode` at runtime. `LogSession` also has `signal` and `commit(hash)` (the commits of the list the webview has). Hashes must be delivered commits; `openDiff`, `openDirDiff` and `openFileAtRevision` must name the revisions and a path of the file list delivered last; `copy` accepts only such a hash or path. A newer file list request aborts the older one.
- A single commit is compared using the parents from `show -s`, not from the log (with a path filter those are rewritten). Two commits: the lower row is the older one; if one is a pinned search hit, the committer dates decide.
- SHA-256: the empty tree is a second constant chosen by hash length (`emptyTreeFor`). Deviation from "Notes for wave 2": no `hash-object` call.
- `FileChange.binary` comes from a second `--numstat` call per file list.
- Protocol additions: `compareCommit { hash }` (directory diff of one commit against its first parent), `openFileAtRevision.hash` may be `WORKTREE`, and `detailError { message }` to the webview.
- Internal diff: `historian-git:/<path>?repo=<root>&ref=<sha|sha^1|empty>` (`src/core/contentUri.ts`); `ref=empty` is the missing side of A/D and root commits. Diffs open beside the log as a preview, and the log keeps the focus. The content is decoded as UTF-8.
- External diff (`src/core/externalGit.ts`): detached, but stderr is piped instead of `stdio: 'ignore'`, so a non-zero exit can be reported. The hint appears if `historian.externalDiffTool` is empty and Git has no tool configured either (`configuredDiffTool`). Tool names containing anything but letters, digits, `_ . + -` are rejected, because Git's mergetool scripts read a file named after the tool.
- Workspace Trust: `untrustedWorkspaces: limited`, `historian.externalDiffTool` is a restricted configuration. Trust is decided per repository (`src/vscode/trust.ts`), because a view can show a repository outside the workspace (e.g. an unpacked archive with a `.git`): trusted = `workspace.isTrusted` and a workspace folder equals the repository, contains it or lies inside it (real paths). A trusted subfolder thus also trusts the parent repository and its `.git/config` (a deliberate choice: opening a subfolder is common). For an untrusted repository ("Restricted Mode"), difftool and the working tree comparison are blocked, and Git runs with `GIT_NO_LAZY_FETCH=1` and an empty `GIT_ALLOW_PROTOCOL` (which, unlike `protocol.allow`, the repository configuration cannot override). The log, commit diffs and the content provider use no filters or textconv.
- The content provider only reads repositories that have an open view or lie in a workspace folder (the latter covers diff tabs restored after a restart).
- "Copy path" copies the repo-relative path. "Open file in this version" is disabled for deleted files; in a working tree comparison it opens the working file.

## Start flow (URI and `tgit`)

```
tgit log [path]
  └─ root = git rev-parse --show-toplevel; rel = path relative to root
  └─ open "vscode://<publisher>.historian-for-git/log?repo=<root>&path=<rel>"   (values encoded twice)

UriHandler.handleUri(uri)
  └─ req = parseLaunchUri(uri.query)                 (core/launchRequest.ts, validated)
  └─ if workspaceContains(realpath(folders), realpath(req.repo)) → PanelManager.show(req)
     else → globalState.update('historian.pending', {...req, createdAt})
            → vscode.openFolder(repo, { forceNewWindow: true })

activate() (onStartupFinished and onUri)
  └─ { request, discard } = takePending(globalState.get(...), now, workspaceFolders)
         (core, max. 60 s old, max. 5 s in the future, workspace folder = repo or inside the repo)
  └─ if discard → delete globalState entry (before executing)
  └─ if request → PanelManager.show(request)
```

Implementation (T05):

- VS Code decodes the query of an incoming URI completely (`vscode.Uri.query` is decoded; `uri.toString()` encodes differently when re-encoding). Contract: the UriHandler calls `parseLaunchUri(uri.query)`. So that an `&` or `=` in the path remains unambiguous, `buildLaunchUri` and `tgit` (T07) encode each value **twice** (`encodeURIComponent(encodeURIComponent(v))`, space → `%2520`). `parseLaunchUri` splits at `&` and at the first `=`, then decodes once with `decodeURIComponent`; `+` stays a plus.
- `repo` must be absolute (`/…`, `C:\…`, `C:/…`, UNC `\\server\share`); `path` is normalized (`..` resolved, empty or `.` → whole repo) and must not be absolute or lead outside the repo. Backslash and drive prefix (`C:`) count as separators or absolute only for a Windows repo (drive or UNC); on POSIX, `\` and `x:` are legal characters in file names (`a\b.txt` and `a:b.txt` are kept). Only a path starting with `\\` counts as UNC; `//host/dir` is a POSIX path.
- `workspaceContains(folders, repo)` (direct path in the UriHandler): true if a workspace folder equals the repo, lies inside it, or contains it; comparison by whole path segments, Windows paths case-insensitive.
- `takePending` returns `{ request?, discard }`: expired or invalid entries are discarded; valid ones for another window remain until they expire. A request only matches if a workspace folder equals the repo or lies inside it, not if it merely contains the repo (otherwise a window with a parent folder such as `~` would pick up the request meant for the new window).
- Symlinks are not resolved in `core`. The caller passes real paths (`fs.realpathSync.native`) for the repo and the workspace folders, both for `workspaceContains` in the UriHandler and when storing and in `takePending`, because `tgit` supplies the real path; otherwise a repo opened via a symlink would open a second window.

Implementation (T07):

- `bin/tgit` uses the fixed extension ID `hbre.historian-for-git`, and `open` if `uname -s` is `Darwin`, otherwise `xdg-open`. It encodes byte by byte (`od`/`printf`); only `A-Za-z0-9-._~` stay literal.
- The repo is the one containing the current directory. A path is made repo-relative with `git -C <dir> rev-parse --show-toplevel/--show-prefix` (no string prefix comparison), so symlinked directories resolve to real paths. A symlink or nested repository (submodule) named by the last component stays unresolved, as the entry the repo tracks; a symlink pointing to the repo root from outside is followed.
- Paths that do not exist are passed on (deleted files); `..` after a missing directory is an error. Paths in another or nested repository are errors.
- Exit codes: 0 success, 1 runtime error, 2 usage error.
- Tests: `test/shell/tgit_test.sh` (CI job `build-test`), round trip through `parseLaunchUri`.
- `bin/**` is excluded from the `.vsix`; `tgit` is installed by symlink from a clone.

Implementation (T08):

- `LaunchService` and `PanelManager` do not import `vscode` at runtime; `extension.ts` supplies the editor functions.
- URI and stored requests pass `resolveRequest`: the folder must exist and be in a work tree; the real repo root is used, and a subfolder given as `repo` is rebased into `path`.
- `showLog` takes the repo of the active file, otherwise of the first workspace folder that is in a repo. `showFileLog` treats a symlink as the tracked link, unless only its target is in a repo.
- On window focus, `checkPending` runs at once and again after 1 s, because the stored request may reach the other window's `globalState` after the focus event.
- Panels use `retainContextWhenHidden`. Closing a panel aborts its running Git calls.

Restart of the extension host (F-1): VS Code stops the host and starts a new one when Workspace Trust is revoked (also with "Restart Extension Host"). The webviews stay open, but their host is gone, and the API has no way to take over a webview that is already running (a `WebviewPanelSerializer` is only asked for tabs that were restored and not shown yet). `OrphanedLogs` (`src/vscode/orphanedLogs.ts`, no `vscode` import) therefore replaces them:

- The open logs (repository, path) are stored in `workspaceState` (`historian.openLogs`) whenever one is opened or closed, not when the host closes them all.
- A log tab (`TabInputWebview` of our view type) whose title no panel of this host has is orphaned. A visible one is replaced on activation; a hidden one when it is selected (`tabGroups.onDidChangeTabs`) or its log is opened, because a new panel always comes to the front of its group. The new panel opens in the same column, takes the focus only if the group had it, and is not moved by `historian.openInNewWindow`.
- The API tells only the title of a webview tab. If it does not name exactly one stored log (two repositories of the same name), the tab is closed instead of showing a log that may be the wrong one.
- View options are stored anyway; filter, selection and history of the old log are lost.

Activity bar and Source Control (F1.5, F1.6): both call `historian.showRepositoryLog`, hidden in the command palette. It takes the URI of a tree entry or the `SourceControl` that VS Code passes to `scm/title` and `scm/sourceControl`; without an argument it behaves like `showLog`. The menu entries are limited to `scmProvider == git`. The view lists only repositories that contain a workspace folder (no nested repositories or submodules) and reloads when the folders change or the view becomes visible.

Known risk: a URI call goes to the most recently focused window. If the repo is not open there, a new window is created; if the folder is already open in *another* window, VS Code focuses that window (openFolder with an existing window). The request is then not picked up automatically there, because the extension is already active. Solution: additionally check `takePending` on `vscode.window.onDidChangeWindowState` (focused). Implemented in T08 and tested manually in T14.

## Settings

| Key                          | Type                     | Default                  |
| ---------------------------- | ------------------------ | ------------------------ |
| `historian.defaultDiff`      | `internal` \| `external` | `internal`               |
| `historian.externalDiffTool` | string                   | `""` (Git configuration) |
| `historian.openInNewWindow`  | boolean                  | `false`                  |
| `historian.pageSize`         | integer                  | `500`                    |
| `historian.language`         | `auto` \| `en` \| `de`   | `auto`                   |

Keybinding: `historian.showLog` is bound to `Cmd+Alt+L` (macOS) or `Ctrl+Alt+L` with `when: !findWidgetVisible && !inSearchEditor`. On macOS, VS Code uses the same key for "Search in Selection" (find widget) and the context lines in the Search Editor; there the built-in function keeps priority.

## Security

- `execFile`/`spawn` with argument arrays, never a shell. Refs and paths from the webview are validated against known hashes or the most recently delivered file list before they go to Git. Paths are passed after `--`.
- Webview: CSP `default-src 'none'; script-src 'nonce-…'; style-src ${webview.cspSource} 'unsafe-inline'; img-src https://www.gravatar.com` (see "Columns and Gravatar"), `localResourceRoots` only `dist/webview`.
- URI handler: `repo` must be an absolute path that exists and is a Git repo; `path` must not lead outside the repo.

## Notes for wave 2

- `EMPTY_TREE` is the SHA-1 value. For SHA-256 repos, the GitService determines the empty tree via `git hash-object -t tree /dev/null` (once per repo) and uses that instead of the constant.
- Repo configuration can execute code: `difftool.<tool>.cmd`, clean/smudge filters (e.g. for `filesVsWorktree`, which reads the working tree), among others. Therefore respect Workspace Trust (`capabilities.untrustedWorkspaces` in the manifest; in untrusted workspaces, at least block the external diff and the comparison with the working tree).
- `show <rev>:<path>` returns the raw blob without `core.autocrlf` and without filters. On Windows, the internal diff against the working tree can therefore show every line as changed (CRLF vs. LF). Accepted for the MVP.

## Test strategy

- **Unit (Vitest, target ≥ 80 %)**: `logParser`, `diffTreeParser`, `refParser`, `graphLayout` (snapshot cases: linear, branch + merge, octopus, multiple roots, block boundaries), `launchRequest`, `gitArgs`.
- **Fixtures**: `test/fixtures/make-repo.sh` creates deterministic test repos (fixed data via `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`).
- **Integration (@vscode/test-electron)**: activation, command opens panel, `GitService` against fixture repo, ContentProvider delivers content.
- **Manual (T14)**: [ACCEPTANCE.md](ACCEPTANCE.md), the parts of the SPEC that the automated tests do not prove.

Implementation (T12):

- `npm run test:integration` builds, compiles `test/integration/` with `tsconfig.integration.json` to `out/` and runs Mocha in VS Code (`.vscode-test.mjs`). `VSCODE_PATH` names the executable of an installed VS Code (macOS: `/Applications/Visual Studio Code.app/Contents/MacOS/Code`); without it the stable version is downloaded. CI runs the tests in `build-test` (ubuntu with `xvfb-run`, macos).
- `npm run test:ui` runs `test/ui/` with the test runner of Node: a real VS Code with a fresh profile, driven with mouse and keyboard events over the Chrome DevTools Protocol (`test/ui/driver.mjs`, no extra dependency). Unlike the integration tests, the real menus, pickers, modal dialogs and notifications are used, because VS Code does not run in `ExtensionMode.Test`. Dialogs and menus are set to the ones in the page (`window.dialogStyle`, `window.menuStyle`); native ones are not covered. Local only, not in CI yet. A failed test writes a screenshot to `out/ui/`.
- Isolation: the config creates a directory in `/tmp` (short, because of the socket path limit) with two fixture repos (workspace and one outside of it), `HOME`, user data, extensions and shared data directory; installed extensions and Workspace Trust are disabled. It is removed afterwards.
- Test API (addition to the design): in `ExtensionMode.Test` only, `activate` returns `TestApi` (`src/vscode/testApi.ts`): the URI handler, and per panel the messages received from the real webview and posted to it, plus `send` to handle a message as if the webview had sent it (a test cannot click in a webview). `saveDialog` stands in for the "Save as" dialog of the file list (T28): the next dialog returns `saveDialog.target`, or nothing (cancelled). In all other modes `activate` returns `undefined`, nothing is recorded and the real dialog is used.
- Proof that the webview runs: with `historian.pageSize = 3` its script has to send `ready`, render the delivered commits and then request the further blocks by itself.
- Not covered automatically: clicks, keys and rendering inside the webview, opening another window (`openFolder`, stored requests, window focus), delivery of a `vscode://` URI by the operating system, the external diff tool and Restricted Mode.

## Writing actions (iteration 2, SPEC F6 to F8)

### Modules

```
core/gitWriteArgs.ts     argument lists of all writing calls (gitArgs.ts stays read-only)
core/gitActions.ts       GitActions: switch, stash flow, worktree, delete, fetch; typed errors
core/worktreePath.ts     proposed worktree path, sanitized directory name
core/repoParsers.ts      parsers for for-each-ref, remote, worktree list, status, stash list
core/actionErrors.ts     typed errors (would overwrite, checked out elsewhere, not merged, lease)
vscode/actionController.ts  dialogs (QuickPick, InputBox, modal warning), progress, reload
```

`core` decides (what is merged, what needs confirmation), `ActionController` only asks and reports. `ActionController` does not import `vscode` at runtime, like `DetailController`.

### Git calls

Writing calls use their own prefix `-c core.quotepath=off -c color.ui=never -c core.fsmonitor=false`, without `protocol.allow=never`, which stays on all read calls, and without `--literal-pathspecs`: with it, `stash push -u` leaves the stashed untracked files in place, and no writing call passes paths as pathspecs. Runner environment as before (`LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`); timeout 5 minutes (hooks, network).

| Purpose                | Arguments                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| Branches and upstreams | `for-each-ref --format=… refs/heads refs/remotes` (read-only)                            |
| Remote names           | `remote` (read-only; a remote name may contain `/`)                                      |
| Worktrees              | `worktree list --porcelain -z` (read-only, `-z` needs Git 2.36, else parse lines)        |
| Name check             | `check-ref-format --branch <name>` (read-only)                                           |
| Merged check           | `merge-base --is-ancestor <tip> <base>`, `rev-list --count <tip> --not <remaining refs>` |
| Switch                 | `switch --no-guess <branch>`, `switch --track -c <branch> <remote>/<branch>`             |
| Detached / new branch  | `switch --detach <sha>`, `switch -c <name> <sha>`, `branch <name> <sha>`                 |
| Stash                  | `stash push --include-untracked -m <text>`, `stash apply --index <sha>`, `stash drop`    |
| New worktree           | `worktree add <path> <branch>`, `worktree add -b <name> [--track] <path> <start>`        |
| Remove worktree        | `worktree remove <path>`                                                                 |
| Delete local           | `branch -d <name>`, `branch -D <name>`                                                   |
| Delete remote          | `push --force-with-lease=refs/heads/<b>:<sha> <remote> :refs/heads/<b>`                  |
| Fetch                  | `fetch --all --prune`                                                                    |

- Names that start with `-` are rejected before they reach Git.
- The read-only calls of the actions are in `gitArgs.ts` with the read prefix. `check-ignore` goes without `--literal-pathspecs`, which it rejects.
- Every `switch` has `--no-overwrite-ignore`: Git would otherwise silently replace an ignored file (e.g. `.env`) with the tracked file of the target.
- `fetch` has `--no-prune-tags`, so that `fetch.pruneTags` does not delete local tags; `push` has `--no-follow-tags`.
- Deletion is three calls: `deletionCandidates(badge)` (sides of the dialog), `deletionPlan(selection)` (merged state, lost commits, worktree; changes nothing) and `deleteBranch(plan, confirmations)`, which reads the state again and does nothing if it no longer matches. Types in `core/branchDeletion.ts`.
- The branch on the remote comes from the fetch refspecs of the remotes, not from the name of the tracking branch; if they do not give exactly one, the remote side is not offered.
- The plan lists the ignored files of a worktree to remove, because `worktree remove` deletes them without asking. `status` and `worktree remove` override `status.showUntrackedFiles`, which could hide untracked files. A locked worktree and one that contains another worktree are not removed.
- Review R4: `fetch` reads the fetch refspecs first (refused if one can write `refs/heads/` or `refs/tags/`, `--no-prune` if one writes elsewhere outside `refs/remotes/`). New branch names that differ only in case from an existing one are rejected with `core.ignorecase`. Before a worktree is removed, `ls-files -v` finds assume-unchanged and skip-worktree files. In a bare main repository its HEAD branch cannot be deleted. The side of a deletion that was not clicked is preselected only if both branch names match.
- Known limits: between the last tip check and `branch -D` a new commit could still arrive (`-D` takes no expected value); ssh may ask on `/dev/tty` despite `GIT_TERMINAL_PROMPT=0` (only if VS Code was started from a terminal; the 5-minute timeout ends the call).
- Delete order: check merged state for all selected sides, confirm, delete the remote branch, then the local one, so that `-d` no longer sees the removed upstream and a failed push leaves the local branch untouched. `-D` only for a branch the user confirmed.
- Stash flow: restore the stash by the commit id recorded after `stash push`, never blindly `stash@{0}`. `pop` does not take a commit id, therefore `stash apply <sha>` (`--index`, fallback without) and then `stash drop` of the entry that holds this commit; if `drop` hit another entry, `stash store` puts it back. The entry is found by a unique message. The flow refuses to start during a merge, rebase, cherry-pick or revert, whose state a stash would lose.
- Worktree paths are relative to the main worktree (first entry of `worktree list`), and `info/exclude` is found via `rev-parse --git-common-dir`.

### Protocol and trust

Webview → extension additionally:

```ts
  | { type: 'refAction'; action: 'switch' | 'checkoutDetached' | 'newBranch' | 'newWorktree' | 'delete'; hash: string; ref?: Ref }
  | { type: 'fetch' }
```

Extension → webview: `init` gets `canWrite: boolean`; the webview disables the menu items and the fetch button otherwise. The host checks again: trust (as in `trust.ts`), the hash is a delivered commit, the ref is one of its badges; `GitActions` then reads the current state.

Implementation (T19):

- Addition: `{ type: 'repoState'; canWrite; localBranches; remotes }` with every new list (skip 0). The labels of the remote badges (F6.2) need all local branches and the remote names (which may contain `/`), not only those of the loaded rows. It also updates `canWrite` after a later grant of Workspace Trust (on refresh).
- Menus: `src/webview/actionMenu.ts` (pure). A branch or remote badge has its own menu (switch, new worktree, delete), a tag badge detached checkout and new branch, `<remote>/HEAD` none. A commit row (also the HEAD and stash badges) has the MVP entries plus detached checkout, new branch and new worktree. The keyboard menu key opens the row menu only.
- `ActionController` handles `fetch` and `refAction`, `DetailController` the rest. One action per repository (common Git directory) at a time, dialogs included; a second one is refused with a message. After an action that started a writing call, also a failed one, the view is refreshed (`LogSession.reload`).
- Dialogs (T20): after each dialog the action stops if the view was closed meanwhile. A switch is first tried without stash; `WouldOverwrite` leads to the offer of F6.3 (ignored files raise `IgnoredInTheWay` only after that second attempt, which restores the stash). New branch: input box, then a pick "Create and switch to it" (default) or "Create without switching". New worktree: pick of the branch (the clicked one first; a remote branch whose local branch is listed itself is left out) or "New branch…", then the editable path. `worktreeBranches` skips tracking refs of remotes that are no longer configured. The notification of F7.5 is not awaited, so it does not keep the repository busy. Delete: multi-select pick, then one modal dialog each for the worktree, the default branch and "not fully merged"; refusing any of them deletes nothing.
- Writing actions use `createExecRunner()` without the restrictions of the trust runner, after the trust check. `repoState` is read with the trust runner.

### Settings

| Key                                 | Type                            | Default  |
| ----------------------------------- | ------------------------------- | -------- |
| `historian.worktreeLocation`        | `inside` \| `sibling`           | `inside` |
| `historian.openWorktreeAfterCreate` | `ask` \| `newWindow` \| `never` | `ask`    |

Both settings decide where files are written or opened and are restricted configurations.

### Tests

`GitActions` is tested in Vitest against real Git with temporary repositories, including a bare repository as remote (no network).

Implementation (T21): `test/unit/actionController.test.ts` runs the dialog flows against real Git with a stand-in `ActionHost`. `test/integration/actions.test.ts` covers only what needs no dialog (switch, fetch, the refusal outside the workspace). Menus, dialogs and Workspace Trust are checked by hand ([ACCEPTANCE.md](ACCEPTANCE.md), iteration 2).

## Filter, navigation and lookups (iteration 3, SPEC F9 to F13)

All calls are read-only and belong to `gitArgs.ts` with its global prefix.

### Modules

```
core/logFilter.ts          LogFilter and ViewOptions: validation, mapping to log options, "graph visible?"
core/searchQuery.ts        extended: terms, quotes, field, regex, case
vscode/refPicker.ts        QuickPick for "Select…" and "Go to…"
webview/filterModel.ts     filter bar and "View" menu, pure part (labels, fields ⇄ filter, empty message)
webview/filterBar.ts       toolbar controls and "View" menu (DOM)
webview/history.ts         back/forward stack (pure)
```

### Types (`src/shared/types.ts`)

```ts
export interface LogFilter {
  scope:
    | { kind: 'all' }
    | { kind: 'current' }
    | { kind: 'refs'; refs: string[]; range?: 'both' | 'exclude' | 'symmetric' };  // range only with two refs
  since?: number;               // Unix seconds, start of the first day
  until?: number;               // Unix seconds, end of the last day
  search?: { text: string; field: 'message' | 'author' | 'committer'; regex: boolean; matchCase: boolean };
}
export interface ViewOptions {
  firstParent: boolean;
  noMerges: boolean;
  labeledOnly: boolean;
  followRenames: boolean;
  hiddenLabels: ('branch' | 'remote' | 'tag')[];
}
```

`refs` are full names (`refs/heads/…`), so that a branch and a tag of the same name stay distinct.

Implementation (T22): the types live in `src/shared/types.ts` (`LogScope`, `LogSearchInput` are the parts of `LogFilter`). `logFilter.ts` maps filter and view options to `logBlock` options (`logOptions`), builds the `--stdin` start revisions (`startRevisions`, with `mergeBases` from `gitArgs.ts` for `A...B`) and decides the graph (`isGraphVisible`). "Follow renames" is ignored in the log without a path. `logBlock` with `follow` never passes `--skip` and `--parents`; the caller discards delivered records.

Implementation (T23): `BlockQuery.view` takes the result of `logOptions` and is passed to `logBlock`. `GitService.scopeStarts(filter)` resolves a scope to `starts` for `--stdin`: `all` and `current` as `startPoints`; selected refs are resolved to commits (`<ref>^{commit}`, error "Not a commit" otherwise), `A...B` adds the merge bases (`merge-base --all`, none for unrelated histories). The stdin lines are hashes, optionally with `^` (excluded); other lines are rejected. With `view.follow`, `loadBlock` and `openLog` start at record 0 and drop the first `skip` records in the service (`loadBlock` reads `skip + maxCount` records), so callers keep passing `skip` as before. `layoutBlock(state, commits, { firstParent })` follows only the first parent; the commits keep all parents.

### Git calls

| Purpose          | Arguments                                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start commits    | stdin of `log --stdin`: the tips; `A..B` = `<B>`, `^<A>`                                                                                                                           |
| Symmetric range  | `merge-base --all <A> <B>`, then `<A>`, `<B>`, `^<base>` for each base                                                                                                             |
| Date range       | `--since-as-filter=@<n>` (Git 2.37, else `--since=@<n>`), `--until=@<n>`                                                                                                           |
| View options     | `--first-parent`, `--no-merges`, `--simplify-by-decoration`, `--follow`                                                                                                            |
| Search           | one `--grep=` per term with `--all-match`; `--author=` or `--committer=` with the whole text; `--fixed-strings` or `--extended-regexp`; `--regexp-ignore-case` unless "Match case" |
| Working tree     | `status --porcelain=v2 -z --untracked-files=all --renames -- [<path>]` (staged, unstaged, conflicted `u` and untracked `?` entries; never writes the index)                        |
| Contained in     | `for-each-ref --contains=<sha> --format=%(refname) refs/heads refs/remotes refs/tags`                                                                                              |
| Resolve "Go to…" | `rev-parse --verify --quiet <input>^{commit}`; input starting with `-` is rejected                                                                                                 |
| Save version     | `show <sha>:<path>` (as for the diff), written with `workspace.fs`                                                                                                                 |

### Decisions

- **`--follow` cannot be paged with `--skip`** (verified with Git 2.54: `--skip=2` returns other records than the third onwards). With follow, a restarted stream reads from the beginning and discards the records already delivered; `--skip` is never passed. `--follow` needs exactly one path that is a file, and no `--parents`.

- **First parent:** `%P` still lists all parents, so the graph layout gets `parents.slice(0, 1)`; otherwise a lane stays open for every merged branch. The details and diffs keep using all parents.

- **Graph visibility** is decided in one place (`logFilter.ts`): hidden for search, date range, no merges and follow (parents are not rewritten there, or not reliably); shown for scope, first parent and labeled only.

- **R6 review fixes:**

  - The graph is also hidden for the range scopes `exclude` (`A..B`) and `symmetric` (`A...B`): the layout would keep one open lane per excluded parent. `hidesGraph`/`isGraphVisible` take the log `path` (not a `followActive` flag) and apply `canFollow(path)` internally, like `logOptions`.
  - The working tree list (now `parseWorkingTreeStatus`, see R7) keys untracked entries separately from tracked ones, so `git rm --cached f` (still on disk) yields both `D` and untracked `A`, as `git status`. Untracked directories (nested repositories, printed as `dir/`) are skipped: there is nothing to diff, and no `directory` flag is added to `FileChange`.
  - `dateRange` clamps `since` to 0 for days before 1970 and returns `{ empty: true }` (no throw) when "To" ends before the epoch.
  - `loadUntil` does not close the stream on `found`/`notInList`: the caller owns the stream lifetime and may read on (e.g. to continue paging); it is closed only on cancel and on a read error.

- **Preview** in date order (T13) only for the unfiltered list, as today.

- **Hidden labels** are filtered in the webview; "Labeled commits only" always uses all decorations.

- **Working tree row** is requested after the first block and sent in its own message, so that a large `git status` never delays the log. It is not a `Commit`: no hash, no lane, revision `WORKTREE`. Untracked files have status `A` and `untracked: true`; their left side is empty. The diff of this list runs filters, therefore only in trusted repositories (as `filesVsWorktree`).

- **Go to…** reads the stream of the current list on the host until the hash appears, posting the blocks as they come; a new request or "cancel" stops it.

- **Implementation (T24):** `workingTree.ts` built the list from three outputs (`diff HEAD`, `diff --diff-filter=U`, `ls-files --others`); replaced in R7 by one `git status` (`parseWorkingTreeStatus`). Untracked files are `A` with `untracked: true` (new optional field of `FileChange`), sorted by path. `lookups.ts` has `parseContainedIn` (full ref names to short names, `refs/remotes/*/HEAD` skipped) and `loadUntil(stream, hash, …)`, which reads the open log stream block by block, reports each block and returns `found`, `notInList` (end of the filtered list) or `cancelled` (abort signal closes the stream). `GitService.resolveGoTo` returns `undefined` for empty input, input starting with `-` and unknown revisions instead of throwing.

- **Implementation (T26):**

  - `workingTree` (host → webview, `present`) is sent after the first block of every new list (`LogPanel.updateWorkingTree`, never awaited by `load`) and only when it changes. **Deviation (F11.4):** SPEC hides the row only when the current branch is not part of the list; the rule here is stricter and does not compute whether HEAD's commits are reachable from the selected refs. `workingTreeEligible(filter, head)` (`workingTree.ts`) decides from the filter and `GitService.headState()` (HEAD commit, `symbolic-ref` branch): no row for search, date range, an empty repository, ranges `A..B`/`A...B`, a detached HEAD with "Select…", and for "Select…" unless the current branch is among the refs ("All", "Current branch" always). Restricted Mode is `WorkingTreeSource.trusted()` (`PanelManagerDeps.isTrusted`); without that dependency a view has no row. A filter that forbids the row hides it at once, before the new list is loaded.
  - The row is not a `Commit`. The webview keeps `workingTree`/`workingSelected` next to `selected` (which is empty while the row is selected). `CommitList` counts positions (the row is position 0, commits start at `offset()`); `onWindowChanged` still reports commit indexes. The row's context menu (added in R7) has one entry; Cmd/Ctrl-click on a commit replaces the row's selection.
  - `selectWorkingTree` is answered with `files` (`left` = HEAD commit hash, `right` = `WORKTREE`, no `details`; `left` is a hash because content URIs only accept hashes). `LogSession.workingTree()` tells the host whether the row is shown; otherwise and in Restricted Mode the message is dropped (the latter with a `detailError`). The delivered files are keyed by path, untracked ones separately (`fileKey`), so `D` and the untracked `A` of one path stay distinct; `isFileChange` validates `untracked`.
  - Double-click on an untracked file always diffs internally (empty ↔ working file), also with `historian.defaultDiff = external`. An explicit "Diff (external)" is refused with a message; the menu entry is disabled and says "not available for untracked files".
  - File actions (`fileAction`, `DetailController.fileAction`) use `right` of the delivered list as "this version"; `hash` must equal it. "Save this version as…" asks for the target first, then reads `git cat-file blob <right>:<path>` and writes only that file (`DetailHost.writeFile`); disabled for deleted files and in the working tree list. "Compare with working file" is an internal diff `<right>` ↔ working file (same restrictions). "Show log of this file" opens `PanelManager.show({ repo, path })`.
  - **Deviation (F12.4):** the menu cannot know whether the working file exists. "Open working file" and "Reveal in Explorer" are disabled only for deleted files of the working tree list; otherwise the host checks the file system when asked and shows "does not exist in the working tree".

- **Implementation (T27):**

  - **Deviation:** "Go to…" does not use `loadUntil` on a stream of its own. `LogPanel.goTo` reuses the ordinary block loading (`load(skip, …)` with `GO_TO_BLOCK` = 1000 commits per block), so the walk of `createCommitSource`, the graph layout, `delivered` and `loaded` stay consistent and the next `loadMore` continues after the last block. It ends when the hash is in `delivered` (then `reveal`), at the end of the list (`hasMore` false: message "not part of the list with the current filter and view options"), on cancel (at once, see R7), on a new list (`listGeneration` changed) or on a read error (posted by `load`). While it runs, `loadMore` is ignored. A request during the first load waits for it (`inFlight`). `loadUntil` stays in `lookups.ts` for callers that own a stream.
  - Input: `CommitSource.resolve` (`GitService.resolveGoTo`); unknown input gives an information message. `GoToHost` (`ask`, `progress`, `info`) is provided by `extension.ts`: `ask` is a QuickPick (`goToItems` in `refPicker.ts`): the typed text first, then `HEAD`, then the refs by full name; progress is a cancellable notification; its "Cancel" and the `cancelGoTo` message (button "Cancel" in the toolbar, shown while `goToProgress` is active) abort the same controller.
  - Protocol additions: `goToProgress { active }` and `containedIn.error` (host → webview). `goTo.hash` is any text without line breaks up to 256 characters; Git gets it only through `resolveGoTo` (rejects a leading `-`).
  - History (`webview/history.ts`): a stack of hashes, max 200. Every selection of exactly one commit by the user, a parent link or `reveal` is a visit; the working tree row and two selected commits are not recorded. Back from such a selection first returns to the last visited commit. Commits that are not in the current list are skipped, not deleted. Buttons ← →, `Alt+Left`/`Alt+Right`: not a key handler in the webview (the webview host forwards `keydown` to the workbench regardless of `preventDefault`, so the editor's own back navigation would also fire on Windows), but the keybindings of the commands `historian.historyBack`/`historyForward` (`when: activeWebviewPanelId == 'historian.log'`, hidden from the command palette). `PanelManager.navigateHistory` posts `navigateHistory {direction}` to the active view; the webview ignores it while a text field has the focus. The keybinding itself cannot know that, so in a text field the key is consumed without moving the cursor.
  - Parents are links (`<a href="#">`); a parent in the loaded list is selected at once, otherwise `goTo` asks the host. A pasted text that is a hash of 7 to 64 hex digits, while the list has the focus, sends `goTo` (`goToModel.ts`).
  - "Contained in" is requested with a link in the detail area (`containedIn` message, only for commits of the delivered list) and dropped with the selection. The result is lost when another commit is selected before it arrives (the webview checks the hash).
  - Copy: `copyCommitInfo` is answered by `DetailController` (`core/commitInfo.ts`): the message, or hash, author, date (UTC, `+0000`), message and changed files (against the first parent for merges). With two commits the texts are joined in selection order.

- **R7 review fixes:**

  - The working tree list (`GitService.workingTreeFiles`, used for the row's file list and for `hasChanges`) is one `git status --porcelain=v2 -z --untracked-files=all --renames -- [<path>]`. A porcelain `git diff HEAD` (and `git diff --diff-filter=U`) refreshes and rewrites `.git/index` for stat-dirty files even with `GIT_OPTIONAL_LOCKS=0`; `git status` honours it and leaves the index alone (tested: mtime and content of the index are unchanged). `parseWorkingTreeStatus` reads ordinary (`1`), rename/copy (`2`, original path as next record), unmerged (`u` → `U`) and untracked (`?`) records and merges X (staged) and Y (unstaged) into one status against HEAD: `A` unless deleted again (then not listed), any deletion `D`, any type change `T`, else `M`; a staged rename keeps `oldPath` and score, a staged rename deleted in the working tree is `D` of the old path. Known difference: a staged change undone in the working tree is still `M`.
  - **Known issue:** `filesVsWorktree`/`numstatVsWorktree` ("Compare with working tree" of a commit) are still porcelain `git diff <sha>` and may rewrite the index the same way. `git status` only compares with HEAD, and a plumbing `diff-index <sha>` does not refresh, so it would list every stat-dirty file as modified; a temporary index copy (`GIT_INDEX_FILE`) would cost a full index copy per call. Left as is.
  - "Go to…" cancel is immediate: on abort, if the block in flight belongs to the current list, `LogPanel` bumps `generation` (the block is dropped, `busy` released), calls `CommitSource.cancel()` (`createCommitSource`: `stop()` closes the running `git log`, the next block starts a new walk at `gitSkip`) and posts `goToProgress { active: false }` at once. The loop races the block against the abort, so `goToAbort` is released without waiting for Git. A block that was in flight when "Cancel" was pressed is not shown.
  - The webview tracks `loadMorePending` (set by `requestMore`, cleared by `commits`, `error`, `setFilter`, `setLoading`): the end of a "Go to…" clears `loading` only for a `loadMore` the host ignored, not while a new list is loading.
  - `detailError` is shown while the working tree row is selected (Restricted Mode), not only for selected commits.
  - `repoState` is posted when its list (`listGeneration`) is still current; a block of the same list (`loadMore`) no longer drops it.
  - SPEC F11.3: the working tree row has a context menu with "Compare working tree externally (untracked files not included)". It selects the row if needed and, once the row's file list has arrived (`workingTreeDirDiff`), sends `openDirDiff { left: HEAD hash, right: WORKTREE }`, i.e. `difftool --dir-diff <HEAD> --` (only in trusted repositories, like every external diff).

- **View options** are stored in `workspaceState`, keyed by the real repository root.

- **Implementation (T25):**

  - Protocol: `init` no longer carries `allBranches`; the host sends `filter` (filter, view options, `graph = isGraphVisible(…)`) after every `init` and after every change. `setFilter` and `setView` are validated with `parseLogFilter`/`parseViewOptions` (`logFilter.ts`); invalid messages are dropped. A second `ready` (webview reloaded) keeps the filter and sends it again (the MVP cleared the search).
  - `CommitQuery` (LogPanel → CommitSource) replaces `grep`/`author` by `view` (the result of `logOptions`); `CommitSource.snapshot(filter)` is `GitService.scopeStarts`. `allBranches` is only used without `starts`. The hash lookup of the search uses `parseLogSearch(...).revision`. Graph rows only while `isGraphVisible`, laid out with `{ firstParent }`; the date-order preview only with a graph and without a path.
  - `--since-as-filter` or `--since`: `createCommitSource` sets `sinceAsFilter` from `GitService.supportsSinceAsFilter()` (`git version`, read once per service; an unreadable version counts as new enough). New in `gitArgs.ts`: `gitVersion`, `parseGitVersion`.
  - `setView` stores the options (`PanelManagerDeps.storeView`, key `historian.view:<root>` in `workspaceState`) and reloads only if first parent, no merges, labeled only or follow changed. Hidden labels are dropped when a row is drawn (`CommitList.setView`); `data-ref` keeps the index in `commit.refs` for the badge menu.
  - "Select…" sends `pickRefs`; the host shows a QuickPick (`refPicker.ts`: local branches, remote branches, tags under separators, `<remote>/HEAD` left out, current selection preselected) and sets `{ kind: 'refs', refs }` (range "both") keeping date and search. The refs are in the order of the list, so A is the one listed first; the swap button exchanges them. Cancel changes nothing; an error of the picker is posted as `error`.
  - "Show log of <ref>" (badge menu of branches, remote branches and tags, F9.3) sends `setFilter` with that one full ref name and the other fields unchanged.
  - Date fields are `<input type="date">`; malformed days or "To" before "From" mark the fields and are not sent. `dateRange().empty` (a "To" before 1970) is sent as `since = until = 0`, which matches no commit. Fields are rewritten from a `filter` message only if they do not already mean that filter and are not being edited, so the text the user typed stays.
  - An empty list: the host posts its `error` ("no commits yet") only for the scopes "All"/"Current" without date and search. Otherwise the webview shows `#empty` with the active filters and view options (`emptyListMessage`). "Clear" resets the filter to "All branches" without date and search; view options stay.

### Protocol

Webview → extension; `setFilter` replaces `setScope` and `search`:

```ts
  | { type: 'setFilter'; filter: LogFilter }
  | { type: 'setView'; view: ViewOptions }
  | { type: 'pickRefs' }
  | { type: 'goTo'; hash?: string }          // without hash: the host asks
  | { type: 'cancelGoTo' }
  | { type: 'containedIn'; hash: string }
  | { type: 'selectWorkingTree' }
  | { type: 'fileAction'; action: 'log' | 'saveAs' | 'compareWorking' | 'openWorking' | 'reveal'; hash: string; path: string }
  | { type: 'copyCommitInfo'; hashes: [string] | [string, string]; what: 'message' | 'all' }
```

Extension → webview:

```ts
  | { type: 'filter'; filter: LogFilter; view: ViewOptions; graph: boolean }
  | { type: 'workingTree'; present: boolean }
  | { type: 'reveal'; hash: string }
  | { type: 'goToProgress'; active: boolean }
  | { type: 'containedIn'; hash: string; branches: string[]; remotes: string[]; tags: string[]; error?: string }
```

`hash` and `path` of `fileAction` must be those of the file list delivered last (as for `openDiff`).

### Tests

Ranges, view options, follow paging and the working tree list are tested in Vitest against real Git with `make-repo.sh` extended by a rename, a merge and untracked files.

## Cherry-pick, revert, reset, tags (iteration 4, SPEC F14 to F18)

Same split as "Writing actions": `core` decides what needs confirmation, the VS Code side asks and reports. All writes use `WRITE_PREFIX` and the typed errors of `actionErrors.ts`.

### Modules

```
core/operationState.ts     which operation is in progress, unresolved files (read-only)
core/applyActions.ts       cherry-pick, revert, continue/skip/abort
core/resetActions.ts       reset: plan (what each mode loses), stash first, reset (T31)
core/tagActions.ts         create, push, delete
vscode/actionController.ts extended (dialogs); split by topic if it grows too large
webview/operationBar.ts    the bar of F16
```

`gitActions.ts` is already large; the new actions get their own modules and reuse its helpers.

### Git calls

| Purpose                  | Arguments                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Operation state          | `rev-parse --git-path <file>…` (one call) for `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `rebase-merge`, `rebase-apply`, `sequencer`      |
| Cherry-pick              | `cherry-pick [--no-commit] [-x] [-m 1] <sha>…`                                                                                                  |
| Revert                   | `revert --no-edit [--no-commit] [-m 1] <sha>…`, after `--no-commit` also `revert --quit`                                                        |
| Continue, skip, abort    | `cherry-pick\|revert --continue\|--skip\|--abort`; `--continue` with `GIT_EDITOR=true`                                                          |
| Undo after conflicts     | `reset --merge`                                                                                                                                 |
| Lost commits             | `rev-list --count HEAD --not <target> <all branches and tags except the current branch>`                                                        |
| Files a hard reset loses | `diff -z --name-only HEAD --`; `diff -z --name-only --cached --diff-filter=D <target> --` filtered to paths that exist on disk                  |
| Reset                    | `reset --soft\|--mixed\|--hard <sha> --`                                                                                                        |
| Create tag               | `check-ref-format refs/tags/<name>`; `tag --no-sign <name> <sha>` or `tag -a -m <text> <name> <sha>`                                            |
| Tag on a remote          | `ls-remote --tags <remote> refs/tags/<name>` (network, write prefix)                                                                            |
| Push tag                 | `push --no-follow-tags <remote> refs/tags/<name>:refs/tags/<name>`                                                                              |
| Delete tag               | `update-ref --no-deref -d refs/tags/<name> <oid>`; `push --no-follow-tags --force-with-lease=refs/tags/<name>:<oid> <remote> :refs/tags/<name>` |

Implementation (T29), names in `gitWriteArgs.ts`: `cherryPick(shas, {noCommit, recordOrigin, mergeCommit})`, `revert(shas, {noCommit, mergeCommit})`, `revertQuit()`, `operationStep(operation, 'continue' | 'skip' | 'abort')` with `CONTINUE_ENV`, `resetMerge()`, `reset(mode, sha)`, `createTag(name, sha, message?)`, `lsRemoteTag(remote, name)`, `pushTag(remote, name)`, `deleteTag(name, oid)` (R9: leased `update-ref -d`) and `pushDeleteTag(remote, name, oid)`; in `gitArgs.ts`: `unmergedFiles()`, `trackedChanges()`, `trackedOnlyByCommit(target)`, `lostCommits(target, currentRef?)`, `commitParents(sha)` and `checkTagName(name)`. Deviations from the table:

- `lostCommits` is `rev-list --count HEAD --not <target> --exclude=<current branch> --branches --tags --remotes` instead of a list of refs: the argument list cannot grow with the number of refs. Remote-tracking branches keep commits, as in the deletion of branches. Commits that only another worktree's HEAD keeps still count as lost.
- `--continue` needs `GIT_EDITOR=true` per call: `RunOptions` got an `env` field (`run` only), which `CONTINUE_ENV` fills.
- `reset` and `reset --merge` follow the table; `cherry-pick` and `revert` pass no `--` (hashes never start with `-`).
- `operationState.ts` reads the marker files with one `rev-parse --git-path a --git-path b …` (`gitPaths`, `gitDirPaths`; R10: it runs with every list load, so one process instead of six) and the file system, finds a rebase first (it uses `CHERRY_PICK_HEAD` itself), and also recognizes the rest of a multi-commit cherry-pick or revert by the first command of `sequencer/todo` when the user committed the resolved commit by hand and no `CHERRY_PICK_HEAD` is left. The unresolved files come from `unmergedFiles()`.
- Typed errors in `actionErrors.ts`: `OperationInProgress`, `DirtyWorkingTree`, `ApplyConflict` (`stopped` tells "Continue/Skip/Abort" from "Undo"), `EmptyResult`, `UnresolvedFiles`, `HeadMoved`, `TagExists`, `RemoteTagDiffers`, `RemoteTagMoved`; `classifyApplyFailure(stderr)` tells conflict, empty result, overwrite and unresolved files from the output of Git. Conflict lines (`CONFLICT …`) go to stdout, which `GitFailed` does not keep; `error: could not apply` on stderr is enough.

Implementation (T30), `core/applyActions.ts`, class `ApplyActions(root, runner)`:

- `planCherryPick(hashes)` / `planRevert(hashes)` → `ApplyPlan` `{ operation, hashes` (application order), `mergeCommits, alreadyOnBranch` (cherry-pick), `notOnBranch` (revert), `head, branch? }`; they refuse during any operation (F16.4). One or two full hashes; two are ordered by ancestry, otherwise by commit date.
- `cherryPick(hashes, options)` / `revert(hashes, options)` → `ApplyResult` `{ operation, applied, skipped, head, unchanged? }`; `options` `{ mode?: 'commit' | 'recordOrigin' | 'noCommit', confirmed?: { mergeCommit?, notOnBranch? }, expectedHead? }`.
- `abortLoss()` → `AbortLoss` `{ operation, commits, files }` (R10): what "Abort" discards, for its confirmation: the commits made since `sequencer/head` (0 if HEAD is no longer at `sequencer/abort-safety`, because Git does not rewind then) and the files whose index differs from HEAD plus the unresolved ones (`reset --merge` drops the resolutions already staged).
- `continueOperation()`, `skipOperation()`, `abortOperation()` → `{ state? }` (what is still in progress, e.g. the next commit stopped as well is an `ApplyConflict` instead); `undo(actionChanged, expectedHead?)` (`actionChanged` is `ApplyConflict.changed`); `operationState()`.
- New typed errors: `AlreadyOnBranch` (all commits of a cherry-pick are on the branch), `ConfirmationRequired(confirmation, hashes)` (the caller did not pass `confirmed.mergeCommit` / `confirmed.notOnBranch`).

Deviations from the table and the plan above:

- `cherry-pick|revert --quit` is also used (`operationStep(op, 'quit')`, new in `gitWriteArgs.ts`; `sortedByDate(shas)`, new in `gitArgs.ts`, orders unrelated commits). Reason: `cherry-pick --no-commit A B` that stops in B leaves `sequencer/` behind (Git 2.56), `revert --no-commit` leaves `REVERT_HEAD`. After every run without committing, `ApplyActions` removes such state with `--quit`, whether it succeeded or hit a conflict, so no operation is left (acceptance 3) and "Continue" and "Abort" do not exist there (F16.3). Not only `revert --quit` after success, as the table says.
- A failure other than a conflict without committing (untracked file in the way of the second commit, …) is followed by `reset --merge`: the tree was clean, so nothing but the half-applied first commit is dropped.
- Commits already on the branch are left out of a cherry-pick (`ApplyResult.skipped`); `AlreadyOnBranch` only if none is left (F14.4). The confirmations of F14.3, F15.3 and F15.4 are enforced in core: without `confirmed.*` the action throws `ConfirmationRequired` before it writes.
- "Local changes in the way" of a commit-mode run is `DirtyWorkingTree` (tracked changes, named from `diff HEAD`), untracked files are `WouldOverwrite`. An overwrite on the second of two commits leaves the first one committed and the sequencer in progress; the bar shows it.
- An empty result in commit mode (`EmptyResult`) and a conflict (`ApplyConflict.stopped = true`) leave the operation in progress; "Skip" or "Abort" follow. Without committing, an empty result is no error: `ApplyResult.unchanged`.
- `undo` refuses during an operation, if HEAD moved (`expectedHead`) or if there is nothing to undo. `reset --merge` drops the user's own staged changes too, so the UI offers "Undo" only from the message of the conflict that just happened (the tree was clean before, F14.2), never as a standing command. (R9) `ApplyConflict.changed` lists what the action left in the index (`stagedChanges()` plus the unresolved files, right after the action); `undo(actionChanged)` refuses if a file outside it has staged changes now (the user staged it after the conflict), naming the files. Unstaged changes to other files survive `reset --merge` anyway.

Implementation (T31), `core/resetActions.ts`, class `ResetActions(root, runner)`. **Deviation:** its own module instead of `applyActions.ts` (see "Modules"), which is large already.

- `planReset(hash)` → `ResetPlan` `{ target, head, branch?, lostCommits, hardLoses: { tracked, untracked, ignored }, mixedLoses, unresolved }`; refuses during any operation (F16.4), for an unknown commit and an unborn branch. Changes nothing (a porcelain `diff` may refresh the index stat data).
- Pure helpers for the dialogs: `resetLoss(plan, mode, stashFirst?)` → `ResetLoss` `{ commits, files }` (what is lost: commits in every mode, files for mixed and hard; with `stashFirst` only what a stash cannot take), `needsConfirmation(loss)`, `canStash(plan, mode)` (a stash saves files, no unresolved files), `lossCovered(loss, confirmed)`.
- `reset(hash, { mode = 'mixed', stashFirst?, expectedHead?, expectedBranch?, confirmed? })` → `ResetResult` `{ mode, branch?, oldHead, newHead, stash? }` (`stash` is the kept `StashEntry`). It plans again and refuses with `HeadMoved` if HEAD or the branch (`expectedBranch`, `null` = detached) changed, and with `ResetConfirmationRequired(commits, files)` (new in `actionErrors.ts`) unless `confirmed` covers the loss as it is now: not more commits, no file that was not named. The confirmation is enforced in core, as for cherry-pick and revert.
- New read calls in `gitArgs.ts`: `stagedChanges()` (`diff -z --name-only --cached HEAD --`), `unstagedChanges()` (`diff -z --name-only --`), `otherFiles(paths, ignored)` (`ls-files -z --others [--ignored] --exclude-standard -- <paths>`, at most 200 paths per call; `ls-files` has no `--pathspec-from-file`).

What a hard reset loses (verified with Git 2.56, which overwrites all of it without warning):

- `tracked`: `trackedChanges()` (index or working tree against HEAD): staged, unstaged, deleted, staged new, intent-to-add and unresolved files.
- Files in the way of a file of the target that the index does not have (`trackedOnlyByCommit`): `DiskPaths.inTheWay` (`lstat`, no symlinks followed) takes the path itself if something exists there, or the first entry on the way that is not a folder (a file where the target needs a folder). With `core.ignorecase` a name matches an entry that differs only in case or Unicode normalization (R9: HFS+ stores NFD, Git reports NFC), spelled as on disk (`README.md` of the target replaces an untracked `readme.md`). These entries are classified with `otherFiles`: untracked → `untracked`, ignored → `ignored`, so a folder in the way contributes the untracked and ignored files inside it and nothing for tracked ones. A nested repository in the way (`ls-files` prints `dir/`; `reset --hard` deletes it, `.git` included) and a file inside a nested repository (found by a `.git` in a folder above it; `ls-files` does not list it) count as `ignored`, because a stash does not take them either.
- A file tracked only by the commits being left is not a lost file: its content is in those commits, which `lostCommits` counts.
- Files marked assume-unchanged or skip-worktree hide their changes from `diff`; Git refuses `reset --hard` with "not uptodate" when it would overwrite such a changed file, so they are not listed (the refusal is a `GitFailed`).

Further deviations from SPEC F17:

- **Mixed** also asks: it loses staged content that the working tree no longer has (staged, then changed again: in both `stagedChanges` and `unstagedChanges`) and the stages of unresolved files (`mixedLoses`). SPEC F17.2 names only "Hard"; US28 asks to know beforehand what gets lost. "Stash, then reset" may be offered there too (`canStash`).
- Unresolved files outside an operation (e.g. after a conflicting `stash pop`): a soft reset and "Stash, then reset" are refused up front (Git refuses both), mixed and hard list them.
- "Stash, then reset": `stash push --include-untracked` with a unique message, found again in the stash list and kept. Then the loss is computed again; anything left that was not confirmed (the stash did not take it) stops before the reset, with the stash kept. A failed stash (e.g. intent-to-add entries) changes nothing and resets nothing. If the reset itself fails after the stash, the stash is kept and not applied again; the message names it.

Implementation (T32), `core/tagActions.ts`, class `TagActions(root, runner)`:

- `checkName(name)` (valid name, no local tag of that name; for the input box), `createTag(hash, name, { message? })` → `CreatedTag` `{ name, hash, oid, annotated }` (a blank message means lightweight; the oid is the tag object if annotated). It does not push: the dialog calls `pushTag` afterwards, and a failed push leaves the tag.
- `planTag(name, { remotes? })` → `TagPlan` `{ name, local?: { oid, commit?, annotated }, remotes: [{ remote, oid?, sameAsLocal, error? }], defaultRemote?, onlyReachableByTag }`. It asks the remotes with `ls-remote` in parallel (network); one that cannot be asked has an `error` and the others stay usable (F18.4). `defaultRemote` is `origin`, else the only remote. `onlyReachableByTag` counts the commits that a deletion of the local tag makes unreachable (new `tagOnlyCommits` in `gitArgs.ts`; not in SPEC F18, for the confirmation of F18.3). `tagObject(name)` (`rev-parse --verify --quiet refs/tags/<name>`) is new in `gitArgs.ts` too.
- `pushTag(name, remote, { expectedOid? })` → `{ remote, name, oid, upToDate }`: looks the tag up on the remote first; the same object is `upToDate` (nothing pushed), another one `RemoteTagDiffers`; a rejection by the push itself (tag appeared in between) is `RemoteTagDiffers` as well.
- `deleteTag(name, { local?: oid, remotes?: [{ remote, oid }] })` → `{ local, remotes }` (the remotes deleted on). The oids are the leases: the oid of `LocalTag` and of `RemoteTag` that the plan showed. Before anything is deleted, every selected side is read again (a local tag at another oid is an `ActionError`, a remote tag at another oid or gone is `RemoteTagMoved`); then the remotes are deleted with `--force-with-lease`, the local tag last. (R9) The local tag is deleted with `update-ref --no-deref -d refs/tags/<name> <oid>` instead of `tag -d`: leased like the remotes, so a tag that changed while the remotes were deleted stays (`ActionError` naming the remotes done). If a later remote fails after others were deleted, the `ActionError` names the remotes done and the local tag stays.
- New error `NoRemote(remote?)` in `actionErrors.ts`: no remote at all, or none of that name. Invalid names are an `ActionError` ("not a valid tag name"; also `HEAD`, which Git refuses for tags).
- `--exclude` for `--tags` is relative to `refs/tags/` (`--exclude=v1`), as for `--branches` in `lostCommits`.

### Decisions

Verified with Git 2.54:

- A conflicting `cherry-pick --no-commit` leaves no `CHERRY_PICK_HEAD`; `--abort` fails. Therefore "Apply without committing" requires no changes to tracked files, and `reset --merge` is then a safe "Undo".
- `revert --no-commit` leaves `REVERT_HEAD`, so the bar would claim a revert in progress; `revert --quit` removes it and keeps the changes.
- `reset --hard` silently overwrites an untracked file that the target tracks. The check of F17.2 also covers a file in place of an untracked folder and the reverse.
- `-m 1` is accepted for non-merge commits, but it is only passed if one of the commits is a merge.
- `tag --no-sign` avoids that `tag.gpgSign` turns a lightweight tag into a signed one that needs a message. Annotated tags follow the Git configuration.

Further:

- Every action reads the state again directly before writing, as `deleteBranch` does; a reset aborts if HEAD moved since the confirmation.
- `<oid>` for remote tags is the object named by `ls-remote` (the tag object for annotated tags), not the commit.
- The operation state is read together with each new list and after each action.

### Protocol

Webview → extension:

```ts
  | { type: 'commitAction'; action: 'cherryPick' | 'revert' | 'reset' | 'newTag'; hashes: [string] | [string, string] }
  | { type: 'tagAction'; action: 'push' | 'delete'; hash: string; ref: Ref }
  | { type: 'operationAction'; action: 'continue' | 'skip' | 'abort' | 'openScm' }
```

Extension → webview:

```ts
  | { type: 'operation'; operation?: { kind: 'cherry-pick' | 'revert' | 'merge' | 'rebase'; unresolved: number } }
```

The bar offers its buttons only for cherry-pick and revert. Trust and hash checks as for `refAction`.

Implementation (T33):

- Types in `shared/protocol.ts`: `CommitAction`, `TagAction`, `OperationAction`, `OperationInfo`. **Deviation:** `repoState` also carries `currentBranch?` (the branch HEAD points to, missing if detached), which the labels "onto <branch>" / "Reset HEAD" need; `LogPanel` posts `operation` right after `repoState` for every new list (new `RepoState.currentBranch` and `RepoState.operation`, read in `extension.ts` with `GitActions.currentBranch()` and `readOperationState`, a failure of the latter only leaves the bar out). A reload after an action is a refresh, so the bar is up to date after every action, a failed one included.
- Validation (`parseToHost`): `commitAction` takes one or two full hashes, `reset` and `newTag` exactly one; `tagAction` needs a ref of kind `tag`; unknown actions are dropped. `ActionController.handle` checks trust first (Restricted Mode refuses all of them), then that every hash is a delivered commit and the tag a badge of the commit. `operationAction` with `openScm` needs no trust (new `ActionHost.openSourceControl`, command `workbench.view.scm`).
- Menus (`webview/actionMenu.ts`, pure): `operationEntries(context, count)` for the commit menu ("Cherry-pick onto <branch>…" or "… onto HEAD…", "Revert…", "Reset <branch> to this…" or "Reset HEAD to this…", "New tag here…"); with two selected commits the first two say "2 commits" and the last two are disabled. The tag badge menu adds "Push tag to <remote>…" (`origin`, else the only remote, else "Push tag to…" and the host asks; disabled without remotes) and "Delete tag…". `MenuAction` adds `commit:<action>` and `tag:<action>` to `RefAction`; `entryMessage` maps an entry to its message. The entries stay enabled during an operation: F16.4 is refused by core with a message.
- Operation bar (`webview/operationBar.ts`): `operationBarModel(operation, canWrite)` is pure. Cherry-pick and revert: "Open Source Control", "Continue", "Skip", "Abort" (the last three disabled in Restricted Mode); "Continue" stays enabled with unresolved files because the bar is only as fresh as the last refresh, and core refuses with a message. Merge and rebase: text and "Open Source Control" only.
- `ActionController` handlers for `commitAction`, `tagAction` and the three operation buttons are stubs that say "not implemented yet" (T34).

Implementation (T34), `vscode/operationFlows.ts` (class `OperationFlows`; split off `actionController.ts` as "Modules" allows):

- `Job` lives there and carries `apply`, `reset` and `tags` besides `actions`; `ActionController` takes a third factory `createOperations(repo)` (default: the exec runner), which the tests fill with their runner. `fileList` moved there too.
- Notifications with buttons that start further actions (Continue/Skip/Abort after a stop, "Undo", the push offer after creating a tag, "Copy old hash") run as `Job.after`: after the repository is free again and the view is reloaded. A button starts a new action like a message (trust check, one action per repository); "Abort" and "Undo" ask first.
- Cherry-pick and revert: mode pick, then the confirmations of F14.3, F15.3, F15.4 (passed as `confirmed`), `expectedHead` from the plan. Commits already on the branch are named in the title of the pick; if all are, an information says so and nothing is asked. `ApplyConflict` with `stopped` and `EmptyResult` (also from "Continue") show the message with "Open Source Control"/"Continue"/"Skip"/"Abort" or "Skip"/"Abort"; `UnresolvedFiles` lists the files. Without committing, the conflict offers "Undo" from that message only, with `ApplyConflict.changed` and the HEAD of the plan; its confirmation lists the files.
- "Abort" names what is dropped from `ApplyActions.abortLoss()`: the number of commits the operation has made so far and every file whose changes are discarded, resolved ones included (R10: before, only the still unresolved files were listed, so resolutions already staged were lost unnamed).
- Reset: the pick lists **Mixed first** (QuickPick focuses the first entry, so Mixed is the default), then Soft, Hard. The confirmation counts commits and files and lists the files; with `canStash` it has a second button "Stash, then Reset" (new `ActionHost.confirmWith`, a modal with several buttons) and names the ignored files and nested repositories the stash does not take. `confirmed` is the `resetLoss` of the plan shown (with `stashFirst` if chosen). `ResetConfirmationRequired` re-plans and asks again (at most three confirmations); if HEAD or the branch changed meanwhile it is `HeadMoved`.
- Tags: the name input validates with `checkName`, the message input may stay empty (lightweight). Push from a badge: the local tag is read again (`planTag` with no remotes) and must still point to the badge's commit; its oid is `expectedOid`. With one remote it pushes without asking, with several a pick lists the default remote first (also when the menu named `origin`). A failed push after creating says that the local tag is kept. Delete: `planTag` with all remotes (progress notification), multi-select of "local <tag>" (preselected) and "<tag> on <remote>"; remotes that could not be asked are named in the title and their reasons in the confirmation, which also names `onlyReachableByTag`.
- Error texts: typed errors keep their messages; `DirtyWorkingTree` and `WouldOverwrite` add the file list (`describeOperationError`).

Review R10 (decisions):

- Reset pick order: Mixed, Soft, Hard stays (QuickPick has no preselection, the first entry is the default); SPEC F17.1 now says so. Mixed asks before losing staged contents and may offer "Stash, then Reset" (see the Mixed bullet above); SPEC F17.2 and F17.3 now say so, and for Mixed the confirmation adds that the working tree then does not keep the stashed changes.
- The entries of iteration 4 (cherry-pick, revert, reset, new tag) are on the commit row only, not on branch, remote or tag badges, whose menus keep their own actions (F14.1, F15.1, F17.1, F18.1 name the commit context menu).
- The default remote of a tag push (`origin`, else the only remote) is one function, `shared/remotes.ts`, used by the badge label, `OperationFlows` and `TagActions.planTag`.
- `parseToHost` drops a `commitAction` with the same hash twice.
- The operation bar text says that Continue, Skip and Abort are not available in Restricted Mode (a tooltip of a disabled button is not reachable by keyboard).
- After a tag was created, a failure to list the remotes only leaves out the push offer; it is not reported as a failed action.

### Tests

Vitest against real Git: conflicts, empty commits, merge commits, each reset mode with every kind of file of F17.2, tags against a bare remote including a moved tag.

Integration tests (T35), `test/integration/operations.test.ts`, run in a real VS Code on the fixture repo:

- **Deviation (test API):** `TestApi.dialogs` (`ScriptedDialogs`, `scriptedHost` in `src/vscode/testApi.ts`). In `ExtensionMode.Test` only, `activate` wraps the `ActionHost` so that picks, inputs and confirmations take their answers from `dialogs.answers` (a dialog without an answer is dismissed; an answer may be a function that runs when the dialog is asked, which lets a test change the repository while a confirmation is open), notifications are recorded in `dialogs.notifications` and `dialogs.clicks` presses their buttons. Reason: a test cannot answer a QuickPick or a modal warning, and without it only actions without a dialog (iteration 2) could be tested in the real host. Nothing changes outside the test host. The hook is the return value of `activate`, so another extension loaded into the same test host could read it through `extensions.getExtension(...).exports` and answer confirmations; `.vscode-test.mjs` therefore keeps `--disable-extensions`. No webview message reaches `dialogs`.
- The fixture repo is the workspace (the trust rules need that), so each test works on a branch `it4-…`, and `restore` puts the fixture back (abort an operation, reset, clean, delete `it4-*` branches and tags, clear the stash, remove the test remote). The tests need a Git identity, which the test host does not have (`GIT_CONFIG_GLOBAL=/dev/null`): the suite sets `user.name` and `user.email` in the fixture's configuration and removes them afterwards.
- `helpers.git` no longer passes the stderr of Git to the log; a failing call still carries it in the error.
- Covered: cherry-pick (modes, origin, already on the branch, conflict with Continue, Abort, Skip, "Apply without committing" with and without conflict and "Undo"), revert (merge commit and not-on-branch confirmations), an operation started outside and the refusal of F16.4, reset (order of the pick, counted confirmation, Cancel, stash first, notification and "Copy old hash"), tags (create, push offer, push refusal for a moved remote tag, delete with both sides, a tag moved while the confirmation was open, a remote that cannot be asked) and the trust gating. Not covered: the real menus and dialogs, conflict resolution in Source Control (docs/ACCEPTANCE.md).

## Columns and Gravatar (iteration 5, SPEC F19 and F20)

### Types and storage

```ts
export type ColumnId = 'graph' | 'author' | 'date' | 'hash'; // the message has no entry
export interface DisplayOptions {
  widths: Partial<Record<ColumnId, number>>; // CSS pixels; missing = default width
  hiddenColumns: ColumnId[];
  relativeDates: boolean;
  gravatar: boolean;
}
export interface DisplayChange { // what one action changes; a missing field stays as it is
  widths?: Partial<Record<ColumnId, number | null>>; // null = default width
  hidden?: Partial<Record<ColumnId, boolean>>;
  relativeDates?: boolean;
  gravatar?: boolean;
}
```

- `DisplayOptions` is separate from `ViewOptions`: it does not depend on the repository and never reloads the list. `src/core/displayOptions.ts` has `DEFAULT_DISPLAY_OPTIONS`, `normalizeDisplay` (stored, possibly partial data), `parseDisplayChange` (untrusted message; wrong types → `undefined`) and `applyDisplayChange`. Widths are integers from `MIN_COLUMN_WIDTH` (24) to `MAX_COLUMN_WIDTH` (2000).
- Stored under the key `historian.display`: `globalState` in the extension, `localStorage` in the app (`PanelManagerDeps.loadDisplay`, `storeDisplay`).

### Protocol

- `{ type: 'display', display }` (extension → webview): after `init`, and when another view or another window changed the options.
- `{ type: 'setDisplay', change }` (webview → extension): `PanelManager` applies the change to the stored options, stores the result and sends it to the other open views. A drag sends one message, at its end.
- **Deviation (several windows, R15):** the message has only what changed (`DisplayChange`), not all options, and the stored options are read again for every change and every `ready`. Otherwise a window with outdated options would undo the changes of another one. "Reset columns" names all columns for the same reason. A window learns of a change in another one at its next `ready` or `setDisplay`; then its other views get the options too, and the sender as well.
- VS Code reports every `globalState` write back to the window that made it, late, so a read can return an older write of the same window. The stored value therefore names the window and the number of the write (`StampedDisplay`), and an older own write is ignored. Otherwise it would count as a change of another window and undo the last choice (seen on a slow Linux host).

### Webview

- `columnHeader.ts`: header row `#list-header` between the messages and `#list`, outside the scroller. It uses the cell classes of the rows. Its right padding includes the width of the scroll bar, and it follows the horizontal scroll position of the list. The list follows the header only when the focus on a border scrolled it.
- Every border is a `role="separator"` element with `tabindex="0"`. The border right of the graph changes the graph; the borders left of author, date and hash change the column to their right, and the message gives or takes the difference. The nearest visible column counts, so a hidden column has no border.
- Widths are CSS variables on `body` (`--col-author`, …), with the defaults in `styles.css`. Rows are not rendered again during a drag. The graph has its automatic width (lanes, at most 40 %) until the user sets one.
- In a narrow view the author gives way first, then date and hash; the stored widths stay as they are. The columns give way strictly one after the other (author, date, hash, at last the graph): their shrink factors differ by 1000 each, so at most one column has a width in between and a border follows the pointer in a narrow view too. When only the message is left, the list scrolls sideways.
- The default width of the hash is `7.5ch` of the editor font; it no longer depends on the content.
- A drag or key step starts from the width on the screen and can use what the message has above its minimum. Arrow keys move the border by 10 px and are stored when the key is released (or the border loses the focus), so a key that is held down sends one message. `aria-valuenow` of every visible border follows the width on the screen.
- `displayModel.ts` (pure): menu entries, clamping of widths, relative time (`Intl.RelativeTimeFormat`, `numeric: 'always'` except "now"). The texts of the date cells are updated once per minute in place. They are in the language of the page, like the date and time.
- `avatar.ts`: URL `https://www.gravatar.com/avatar/<sha256 of the trimmed, lower-case address>?s=<px>&d=identicon` with `crypto.subtle`, cached per address. One image outside of the page does the request; rows and detail area get an image element when it has loaded (at once if it was loaded before), so an image that fails never appears and is requested once, not per row. The space of the image is reserved, so nothing moves when it arrives. An address whose image failed is not requested again until the option is turned on again or the list is refreshed. Images have an empty `alt` and `referrerPolicy = 'no-referrer'`.

### Security

- The CSP of the webview and of the app (`tauri.conf.json`) allows `img-src https://www.gravatar.com` and nothing else from outside. It is fixed when the page is created, so it does not depend on the option; the option decides whether an image element exists.
- The email address is content of the repository. It only reaches the URL as a hexadecimal hash.

## Localization (iteration 6, SPEC F21)

### Modules (`src/shared/l10n/`)

```
en.ts          the English texts: source of the keys, placeholders and plural texts
de.ts          the German ones, one file per translation
languages.ts   LANGUAGES (the list), choice of the language, locale of the dates
catalog.ts     types: keys, placeholders and values of a text
index.ts       t(key, values), listOf(names), setLanguage, currentLanguage; the only file to import from
```

- Core, extension host, webview and app use the same function. `vscode.l10n` is not used: it does not exist in the webview, the app and `src/core/`, and it knows only the display language of VS Code.
- The language is a state of the module, one per process or page, and starts as English. A function that produces a text does not need it as a parameter, and unit tests stay in English.
- **A new language needs** `<language>.ts` in `src/shared/l10n/`, `package.nls.<language>.json`, an entry in `LANGUAGES`, and its tag and name in `enum` and `enumItemLabels` of `historian.language`. The manifest is static and cannot read the list; `test/unit/l10n.test.ts` fails until both agree and says which texts are missing.

### Texts

```ts
// en.ts
'open.outsideRepository': '"{path}" is outside the repository "{repo}".',
'status.commits': { one: '{count} commit', other: '{count} commits' },

// use
t('open.outsideRepository', { path, repo });
t('status.commits', { count: commits.length });
```

- **Keys** are flat strings `<area>.<what>` in camelCase. `<area>` is the place in the interface (`toolbar`, `status`, `reset`), not the file. A tooltip has the key of its control with `.hint`. A variant is a third part named after the value it stands for, so that the key can be built: `` t(`operation.stopped.${kind}`) `` is checked by the compiler like any other key. A table with keys instead of texts has the type `PlainKey` (texts without placeholders).
- **Placeholders** are `{name}`. Their names and the need to pass them come from the English text at compile time; a missing or misspelled one does not compile. Values are inserted in one pass: `{path}` or `$&` in a file name stays what it is.
- **Plurals**: an object with one text per plural form of the language (`Intl.PluralRules`), chosen by the value `count`. `other` always exists. It has `{count}` where the English one does; `one` may leave the number out ("The commit …"). A text with two numbers becomes two sentences or a text without a plural.
- **Whole sentences.** Never insert a translated word or join fragments: other languages have another order and other endings. Two buttons or operations with different names get two texts. Whole sentences may follow each other. Lists of names use `listOf(names)` (`Intl.ListFormat`).
- **`t` returns plain text.** In the pages it goes into `textContent`, `title` or `aria-label`; where HTML is written (`buildHtml`) it is escaped. No text contains HTML.
- **Never call `t` while a module loads**: the language is not known yet. A constant with texts becomes a function.
- **Buttons are compared by identity, never by their text.** A question with several buttons takes `Button { label, value }` and answers with the `value` (`ActionHost.confirmWith`, `showError`, `showInfo`); `extension.ts` gives VS Code `MessageItem` objects and gets the chosen one back. So the language may change while a question is open, and two buttons may have the same label.
- A missing text of a translation is taken from English, with the plural rules of English.

### Choice of the language

| Where          | Language of the texts                                                            |
| -------------- | -------------------------------------------------------------------------------- |
| Extension host | `chooseLanguage(historian.language, vscode.env.language)`                        |
| Log page       | `<html lang>`, written by the host                                               |
| App: host page | `chooseLanguage(settings.language, navigator.language)`; WebKit knows the system |
| App: pages     | `<html lang>` of the page that the host opens                                    |
| App: Rust      | the language that the host names                                                 |

- `chooseLanguage` takes the exact tag or its primary part (`de-AT` → `de`), else English. An unknown value of the setting counts as `auto`.
- **Dates:** `init` has the field `dates` with the chosen language; it is missing with `auto`. Without it the page formats dates as before, in the locale of the page (`undefined` for `Intl`). With it the page takes the first of `navigator.languages` that belongs to the language (`en-GB` for `en`), else the language itself (`dateLocale`).
- The locale of the page is that of the system on macOS and Linux (there `LANGUAGE`, `LC_ALL`, `LC_MESSAGES` or `LANG`). VS Code also starts its pages with its own display language on Windows and Linux (`--lang`): on Linux this changes `navigator.languages` but not `Intl` (tried with 1.151), on Windows it decides (from the code of VS Code and Chromium, not tried).
- `historian.language` has the scope `application`: the language is a choice of the user, so a repository cannot set it.

### Change while logs are open

The host sets the language and `PanelManager.reloadPages()` loads the page of every open log again (`LogPanel.reloadPage`). Its `ready` brings `init`, `display` and `filter` as after a move into another window, so filter and view options stay; selection, scroll position and a running "Go to…" end (F21.4). The alternative, to replace every text in place, needs a second way for each text. Questions that are open keep their language.

### The log page

`buildHtml` writes the static texts in the current language and `<html lang>`; screen readers and hyphenation depend on it. `main.ts` reads it before anything else, so one bundle has all languages (about 35 to 40 KB each, in every bundle that shows a text; if more languages follow, split the catalog, because the log page needs only a part of it) and no text travels in a message, except those that the host creates (errors).

### App (T53)

- Setting `language` in `src/app/settings.ts`, with the entries of `LANGUAGES` in the settings window under their own names.
- `src/app/buildPages.ts` runs at build time (`esbuild.app.mjs`) and writes one set of pages per language (`log.html` in English, `log.<language>.html`, the same for `settings` and `diff`), all with the same scripts. `log.html` comes from `buildHtml`; `diff.html` and `settings.html` are templates with `%key%` instead of texts, and an unknown key ends the build. `pageFile` names the page of the current language. The CSP stays in `tauri.conf.json`.
- **Change:** the host sets the language, names it to Rust (`language_set`) and loads the page of every open window again (`view_load`, which replaces the entry in the history of the window). Each page gets its content after its `ready`, as after a reload: filter, view options and the shown diff stay. The settings window keeps the focus on the choice, and its notice is kept as a key, so it changes too. A question of a page is cancelled, a native dialog keeps its language.
- Rust has no texts of its own, except for the developer (standard error). The texts `native.*` of the same catalog are written to `dist-app/native.json` and compiled in (`texts.rs`), so `cargo test` needs the pages as well. The host only names the language; the question about trust is still worded by Rust, a page cannot change it. Rust replaces `{path}` with the printable path, in one pass, and takes English for a language it does not know. `git.rs` reports the kind of an error, and `gitRunner.ts` finds the words.
- The menu bar (`menu.rs`) is built again after a change. The predefined items (Copy, Quit, …) need texts of their own, as Tauri has only English ones; the German ones are those of macOS. A chosen language counts from the start. With `auto` the menu bar is English until the host page is there, because only WebKit knows the language of the system.
- File dialogs of the system and what macOS adds to the menus follow the system; `CFBundleAllowMixedLocalizations` in `src-tauri/Info.plist` allows that.
- Monaco has translations of its own (`monaco-editor/esm/vs/nls/lang/`). The build copies the one of the language to `editor.<language>.js`; in a language that it does not have, the editor stays English. The settings window words its own hints for invalid values, because those of WebKit follow the system.

### Manifest

`package.json` has `%key%` for every text; `package.nls.json` is English and `package.nls.<language>.json` a translation. VS Code reads them before the extension runs, in its display language. Names of products ("Historian", "Historian for Git") stay in the manifest.

### What stays English, and why

| Text                                                 | Reason                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| Output of Git (`LC_ALL=C`), also inside our messages | The code evaluates it; it is also easier to look up                             |
| `Log: <name>` (tab title)                            | `OrphanedLogs` compares it with tabs of another extension host                  |
| "Copy commit info"                                   | The format of `git log`; the same text for every reader                         |
| `author:`, names and values of settings              | Input, not text                                                                 |
| Assertions (`gitArgs.ts`, parsers), console          | For developers; the interface never leads there                                 |
| `bin/tgit`, `bin/historian`, `hist.exe`              | Commands of the terminal without access to the catalog, used next to Git        |
| Errors of the operating system ("Permission denied") | Node and Rust have them only in English; our sentence around them is translated |
| Date fields (`<input type="date">`)                  | Drawn by the browser; the page cannot choose their language                     |
| "Cancel" in a question, "OK" of a pick list          | Added by VS Code, in its display language                                       |
| Messages of a stash (`historian: switch to …`)       | Content of the repository, the same for everybody who works in it               |

### Where the texts are

- `package.json` (manifest); `src/extension.ts` (dialogs, messages when a log is opened).
- `src/vscode/`: `actionController.ts`, `operationFlows.ts`, `detailController.ts`, `diffService.ts`, `launchService.ts`, `logPanel.ts`, `refPicker.ts`, `trust.ts`, `gitContentProvider.ts`, `repositoryView.ts`.
- `src/core/` (errors that reach the user): `actionErrors.ts`, `gitActions.ts`, `applyActions.ts`, `resetActions.ts`, `tagActions.ts`, `repository.ts`, `launchRequest.ts`, `exec.ts`, `externalGit.ts`, `gitService.ts`, `logFilter.ts` (`dateRange`).
- `src/webview/`: `main.ts`, `actionMenu.ts`, `operationBar.ts`, `filterModel.ts`, `displayModel.ts`, `columnHeader.ts`, `detailView.ts`, `detailModel.ts`, `commitList.ts`.
- `src/app/`: `host/main.ts`, `host/questions.ts`, `host/launch.ts`, `host/diffTools.ts`, `host/gitRunner.ts`, `host/settingsWindow.ts`, `settingsPage/`, `diff/`, `view/quickPick.ts`. `buildPages.ts` only names the reason for the disabled buttons (`data-unavailable="app"`); its sentences are in the catalog (`operation.unavailable.app`), like the refusal of the working tree in the app (`restricted.workingTree.app`).
- `src-tauri/src/`: `menu.rs`, `trust.rs`, `files.rs`, `settings.rs`; all through `texts.rs`.

### German

- Without address, neither "Sie" nor "du": "Die Konflikte lösen und dann fortsetzen". Buttons and menu entries in the infinitive.
- Terms of Git keep their name and get an article: der Commit, der Branch, das Tag, das Remote, der Worktree, der Merge, der Stash, der Index. Compounds with a hyphen: "Remote-Branch", "Commit-Nachricht". Actions too: the button is "Fetch", not "Abrufen", and "Reset" is not "Zurücksetzen". Where a sentence needs a verb: "Fetch ausführen", "Reset ausführen".
- Working tree: Arbeitsverzeichnis. Staged: gestaget ("gestagete Änderungen", as in VS Code). Untracked: nicht nachverfolgt. Detached: getrennt. Parent: Eltern-Commit. Author: Autor. Check out: auschecken. Switch to X: zu X wechseln. Discard: verwerfen. Undo: rückgängig machen. Diff tool: Diff-Tool.
- Names in VS Code as in its German language pack: eingeschränkter Modus, Arbeitsbereichsvertrauensstellung, Quellcodeverwaltung, Einstellungen.
- Quotation marks „…“.

### Tests

- `test/unit/l10n.test.ts`: for every entry of `LANGUAGES` all keys, the same placeholders and exactly the plural forms of the language; `package.nls*.json` against `package.json`; the `enum` against `LANGUAGES`; choice of language and dates; hostile values. The types are checked with `@ts-expect-error` (`npm run typecheck`).
- `test/ui/language.test.mjs` starts VS Code with `historian.language: de`: texts of the page, menus, operation bar, a pick list and two confirmations, also that nothing is cut off at 1065 and 560 px, except the title of the author at 560 px, as that column gives way first. On Linux the system is German, so that `auto` shows English texts with German dates. It changes the setting while two logs are open, and while a question is open (`app.changeSettings` of the driver). All other tests run in English: a fresh VS Code has no language pack.
- App: `test/unit/appPages.test.ts` builds the pages in all languages (no text of their own in the templates, no placeholder left) and compares the keys and placeholders in `src-tauri/src/` with the catalog. `test/app/language.test.mjs` starts the real app: language of the system, a chosen one in every window, and a change while a log, a diff and the settings are open. A test build prints the menu bar and the question about trust (`HISTORIAN_PROBE_NATIVE`), which no page can read. `driver.mjs` sets the language of the system for each start (`-AppleLanguages`; on Linux the locale, which must be installed for another language than English), so the other tests are in English on every computer.

## Standalone app (prototype)

Historian without VS Code, built with Tauri 2: the log and the diffs in windows of their own. It shares `src/core/`, `src/shared/`, `src/webview/` and the VS Code-free modules of `src/vscode/` with the extension. The prototype only reads.

### Architecture

| Part                    | Runs in                 | Task                                                                                   |
| ----------------------- | ----------------------- | -------------------------------------------------------------------------------------- |
| `src-tauri/`            | Rust process            | Starts Git, reads files, opens windows, passes messages on. No logic of its own        |
| `src/app/host/`         | invisible window `host` | Counterpart of `extension.ts`: wires `PanelManager`, `DetailController`, `DiffService` |
| `src/app/view/`         | windows `log-<n>`       | Bridge that stands in for `acquireVsCodeApi`, theme variables; then `src/webview/`     |
| `src/app/diff/`         | window `diff`           | Monaco, read-only. One window, the next diff replaces its content                      |
| `src/app/settingsPage/` | window `settings`       | Form for the settings; every change counts at once                                     |
| `src/app/shims/`        | bundle of the host      | Replacements for `node:path`, `node:crypto`, `node:fs/promises`                        |

- `esbuild.app.mjs` builds the pages into `dist-app/`, one set per language ("Localization"). `log.html` comes from `buildHtml`, so the two views cannot drift apart.
- `gitRunner.ts` implements `Runner`. A stream is read only on request (`git_read`), so the pipe fills up and Git waits, as with `spawn`.
- Shared modules of the read path use `node:fs/promises`, because a web page has no synchronous file access. The synchronous `node:fs` calls that are left belong to the writing actions; in the app they throw (`shims/unavailable.ts`).
- Questions of the log view ("Go to…", "Select…") are a quick pick in the window that asked (`LogWindow.quickPick`, `src/app/view/quickPick.ts`), with the entries of `refPicker.ts`. The bridge keeps its messages from the webview bundle. The answer is validated (`quickPickAnswer.ts`); closing or reloading the window cancels.
- A question that protects something (trust, later the confirmation of destructive actions) is a native dialog of Rust, never one of a page.
- Messages leave each page one after the other; Tauri commands can overtake each other.
- The menu "File" has "Open Repository…" (`Cmd+O`), a list of favorites and the ten last repositories, and adds or removes the repository of the front window as a favorite. `src-tauri/src/recent.rs` stores both in `recent.json`; the host names what it shows (`recent_opened`). Only folders with `.git` are listed, so a removed worktree disappears. A missing favorite stays stored, as its drive may only be unmounted. An entry opens as a start with that path does, including the question about trust.
- A start without a path outside a repository opens the window `start` (`src/app/startPage/`, `src/app/host/startWindow.ts`) with the same lists; it names only what the user chose, and the host opens only a listed repository. It closes when a log opens.
- `bin/historian [path]` starts the app from the terminal, also under a shorter name (`hist`). It runs the program in the bundle directly, because `open` passes no arguments to a running app. `tgit log` still opens VS Code. The script is also in the bundle (`Contents/Resources/historian`) and then starts the app it belongs to.
- The menu "View" zooms the pages (`Cmd++`, `Cmd+-`, `Cmd+0`; 50 to 200 %). `src-tauri/src/zoom.rs` applies one level to all windows and stores it in `zoom.json` next to `trust.json`. No page takes part, so the views get no new permission.
- `.github/workflows/publish-app.yml` builds a universal `.dmg`, a Windows installer, a `.deb` and an AppImage for tags `v<version>`, the tags of the extension, and releases them as the pre-release `v<version>-beta`. The app has the version of the extension (`tauri.conf.json` reads `package.json`, `Cargo.toml` must match). `minimumSystemVersion` is 14.5: the pages need Safari 17.5 (`light-dark()`).
- The app ends with its last window, and also after a start that opened none (its message was closed, or no folder was chosen). At the end Rust stops the Git processes that still run (`Processes::stop_all`), but not an external diff tool. A second start hands its arguments to the running app.
- `view_open` runs one at a time: Tauri knows a window only after it was created, and two calls for one label would create two.
- `src/app/host/diffWindow.ts`: the newest request wins, also if an older one takes longer to read. The page gets its content after its `ready`, so it is there again after a reload.
- `fs_read` reads only regular files up to 64 MB: a repository can contain links to pipes and devices. `fs_stat` answers "missing" only for what is missing; other errors are shown.
- A path given at the start may be a symlink; it counts as itself, unless only its destination is in a repository (`locateTarget` in the extension follows only links to folders).

### Settings of the app

"Historian > Settings…" (`Cmd+,`; in the menu "Repository" where the app has no menu of its own). A window of its own without a menu bar (except on macOS, where the menu bar belongs to the app), because it belongs to no repository; it also opens, with a notice, when an external diff is asked for and no tool is configured.

| Key (`settings.json`)                         | Values                                       | Default                   |
| --------------------------------------------- | -------------------------------------------- | ------------------------- |
| `language`                                    | `auto` (that of the system), `en`, `de`      | `auto`                    |
| `theme`                                       | `system`, `light`, `dark`                    | `system`                  |
| `fontFamily`, `fontSize`                      | CSS font families, 10 to 16                  | system font, 13           |
| `editorFontFamily`, `editorFontSize`          | CSS font families, 8 to 32                   | system monospace font, 12 |
| `defaultDiff`, `externalDiffTool`, `pageSize` | as in the extension (`pageSize` 50 to 10000) | as in the extension       |

- `src/app/settings.ts` knows the values and validates them, for the file as well as for the window. `src-tauri/src/settings.rs` stores them next to `trust.json`. The other settings of the extension have no meaning in the app yet.
- Rust applies the color theme to the whole app (`set_theme`), before the first window opens. The pages follow by `prefers-color-scheme`, so theme.css and Monaco need no message.
- The host sends the fonts to every log window (`ready`), to the diff window when its page is loaded, and to all of them after a change (`appearance`). `fontSize` ends at 16 because the rows have a fixed height.
- External diff tools (`src/core/diffTools.ts`, `src/app/host/diffTools.ts`): the window offers the known tools that are installed (in `PATH` or as an app) and those that the Git configuration defines. The choice is a setting of the app; the Git configuration is not changed. `git difftool` gets the path of the tool with `-c`, so that a tool without a command in `PATH` works too. The command for an editor first removes the variables that Git sets for the tool; it would keep them, with the network off (`protocol.allow=never`). If the Git configuration defines the chosen tool, nothing is passed.
- A double-click in a repository without trust shows the internal diff, whatever the default is.

### Windows

- Paths have `/` in the pages, as on the other systems. `src-tauri/src/paths.rs` converts them and removes the prefix `\\?\` of real paths; `src/app/shims/path.ts` knows drives and shares (`C:/`, `//server/share`).
- Git is `git.exe` from an absolute folder in `PATH`, as in the extension (`git_program.rs`). Each call runs in a job object (`process_group.rs`), because `cmd\git.exe` is only a wrapper: ending it alone would leave Git and its shells running. The process starts suspended, so that no child is missing in the job. The job does not end what is left when a call is done (the file system monitor of Git).
- WebView2 has its own process for the keyboard, so the menu does not see its keys while a page has the focus. `shortcuts.rs` gets them from WebView2 and runs the menu item on the main thread. A new menu item with a key has to be added there.
- Diff tools: an `.exe`, or a shell script such as `code` of VS Code. Never a `.cmd`: `cmd.exe` would interpret the names of the compared files. The macOS paths of the tool table are skipped: `/Applications` would be a folder in the root of a drive, which every user can create.
- After the start, the app leaves the folder it was started in, because Windows locks the current folder of a process.
- A driver that cannot tell the real path of a file (some RAM disks) gets the full path instead.
- `src-tauri/tauri.windows.conf.json`: NSIS installer for the current user, without administrator rights. It installs WebView2 if it is missing or older than 123 (`light-dark()`).
- `hist.exe` (`src-tauri/src/bin/hist.rs`, feature `hist`, only in the Windows bundle) starts the app from cmd, PowerShell and Git Bash. Not a `.cmd`: `cmd.exe` interprets `&` in file names and looks for `git` in the repository first. Not a `.ps1`: Windows PowerShell does not run scripts by default. The installer does not change `PATH`.

### Linux

- `src-tauri/tauri.linux.conf.json` is merged into `tauri.conf.json`. The program is called `historian-app`, so that `/usr/bin/historian` can be the script `bin/historian`. The `.deb` needs WebKitGTK 2.44 (`light-dark()`).
- Tauri has no function for "Minimize", "Maximize", "Close Window" and "Quit" with GTK 3; the items would always be disabled. There is no menu "Window", and "File" has its own "Close Window" (`Ctrl+W`) and "Quit" (`Ctrl+Q`).
- The window `settings` has no menu bar, so `zoom.rs` also reads `Ctrl+W` and `Ctrl+Q` there.
- A menu item has one key, named by its place on a US keyboard. `zoom.rs` therefore reads the zoom keys from the GTK window: `+`, `=` and `-` of any keyboard layout and the number pad.
- GTK has one color theme for the whole app, and every new window without a theme sets it back to that of the system. `settings::keep_theme` sets the chosen one again, also after a change of the system.
- AppImage (`src-tauri/src/appimage.rs`): it starts the app in its mounted folder, with variables that lead to its libraries.
  - The app goes to the folder of the user (`OWD`, or `PWD` if it was unpacked because there is no FUSE) until the start is read or handed to the running app, then back: the WebKit inside finds its other programs only from there.
  - Git and the diff tools get an environment without the paths of the AppImage. With its `LD_LIBRARY_PATH` or `PYTHONHOME`, a tool such as Meld would not start.
  - `GTK_THEME`, which the AppImage sets, is removed; it would win over the settings. `APPIMAGE_GTK_THEME` still counts.

### Security

- Only the window `settings` can change settings, and it never shows content of a repository. It chooses a tool by name; paths and commands come from the table in `diffTools.ts` or from the Git configuration.
- `src-tauri/capabilities/`: only `host` may start Git or read files. The windows that show repository content can only exchange messages with it, and those are validated as in the extension (`parseToHost`, delivered hashes and paths).
- The label of a sender comes from Rust, not from the message. Navigation away from the own pages is refused.
- Trust per repository (`src-tauri/src/trust.rs`, `src/app/host/trust.ts`):
  - The user is asked when the log of a repository is opened for the first time. The log is there meanwhile, restricted; a changed answer reads it again.
  - Rust shows the question, stores the answer (`trust.json` in the configuration folder of the app) and checks it for every Git process. A page cannot grant trust.
  - The answer counts for exactly one real repository root, not for repositories or worktrees inside it. It is kept by path, as in VS Code: another repository that is later put in the same place has it too. The question says that the answer is kept for the folder.
  - If the answer cannot be stored, a "no" counts until the app ends, a "yes" does not count.
  - Without trust, Git gets the environment of Restricted Mode, and `git_launch` (external diff) is refused. An action that needs trust asks again (`needsTrust`).
  - "Repository > Change Trust…" asks again for the repository of the front window (log or diff), or for the only one that is open; also to withdraw trust.
  - The log stays usable during the question. If something else was selected meanwhile, the waiting request is dropped.
- Only a file that was chosen in the save dialog can be written.

### Open

- Writing actions (their file access has to become asynchronous).
- Text input and confirmations of the writing actions.
- Started from Finder, the app has the short `PATH` of macOS; it adds the folders of Homebrew at the end, for diff tools. Git is the one found first.
- Built and tested on macOS, Windows (x64) and Linux (x86_64, X11); not with Wayland and not on ARM Linux. Not notarized: the app has an ad-hoc signature until the Apple secrets exist (PUBLISHING.md). The Windows installer is not signed.

### Tests

- Vitest: `test/unit/app.test.ts`, `test/unit/appPath.test.ts`, `test/unit/appQuestions.test.ts`, `test/unit/appSettings.test.ts`, `test/unit/appFiles.test.ts`, `test/unit/appPages.test.ts`. Rust: `cargo test` in `src-tauri/`, after `node esbuild.app.mjs`.
- `test/app/probe.js` drives the real windows of a test build (feature `probe`, never in a release build) and prints one JSON line per step: `HISTORIAN_PROBE=test/app/probe.js src-tauri/target/debug/historian <large repository>`.
- `test/app/*.test.mjs` start the real app with a script in its pages (`driver.mjs`, `pageTools.js`). On macOS their windows must stay visible: WebKit draws nothing in a covered window, so do not run them next to the VS Code tests. On Linux every start has a virtual display of its own (`xvfb-run`), so they run at the same time and do not disturb the desktop.
- `settings.test.mjs` starts without a diff tool, chooses one (a fake) and other settings, and starts again with stored ones. The menu item is not covered: a page cannot use the menu.
- `zoom.test.mjs` opens a window with a stored zoom. The menu items are not covered: a page cannot use the menu.
- `keys.test.mjs` (Linux only) presses real keys on a German keyboard and uses the menu (`keys.sh`, `xdotool`).
- `package.sh <package>` (Linux only) starts a finished `.deb` or AppImage with `bin/historian`: folder of the start, environment of Git, second start.
- `dialogs.test.mjs` uses the quick picks with two windows of one repository. `trust.test.mjs` starts the real app with a repository whose configuration runs commands: none may run without trust. `windows.test.mjs` covers a start that fails, the one diff window and the end of the running Git processes.
