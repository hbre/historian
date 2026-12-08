# DESIGN: Historian (MVP)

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
  core/
    gitArgs.ts               builds all git argument lists
    logParser.ts             parser for git log output
    diffTreeParser.ts        parser for --name-status -z output
    refParser.ts             parser for %D / for-each-ref
    graphLayout.ts           lane assignment (incremental)
    launchRequest.ts         URI parsing, pending request, expiry, workspace matching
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
  fixtures/                  recorded git output + script to create test repos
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

All calls run without a shell, with the global prefix `--literal-pathspecs -c core.quotepath=off -c color.ui=never -c core.fsmonitor=false` before the subcommand, and the equivalent of `--no-pager` (`execFile` provides no TTY anyway).

| Purpose                 | Arguments                                                                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo root               | `rev-parse --show-toplevel`                                                                                                                                                                                                                                                                                    |
| Log block               | `log --exclude=refs/notes/* --exclude=refs/prefetch/* --all\|HEAD --topo-order --parents --no-show-signature --decorate=full -z --format=%H%n%P%n%an%n%ae%n%at%n%D%n%s --skip=<n> --max-count=500 [--regexp-ignore-case --fixed-strings --grep=<q>\|--author=<q>] -- [<path>]` (`--exclude` only with `--all`) |
| Files of a commit       | `diff-tree -r -z --name-status -M --root --no-commit-id <sha> --` (merge: `<sha>^1 <sha>`)                                                                                                                                                                                                                     |
| Two commits             | `diff -z --name-status -M <a> <b> --`                                                                                                                                                                                                                                                                          |
| Commit ↔ working tree   | `diff -z --name-status -M <sha> --` (plus untracked files, not in the MVP)                                                                                                                                                                                                                                     |
| Commit details          | `show -s --no-show-signature -z --format=%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B <sha> --`                                                                                                                                                                                                                    |
| File content            | `show <sha>:<path> --`                                                                                                                                                                                                                                                                                         |
| Determine diff tool     | `config --get diff.tool`                                                                                                                                                                                                                                                                                       |
| External file diff      | `difftool --no-prompt [-M] [--tool=<t>] <a> [<b>] -- [<alt>] <path>` (`-M` and `<alt>` only on rename)                                                                                                                                                                                                         |
| External directory diff | `difftool --dir-diff --no-prompt [--tool=<t>] <a> [<b>] --`                                                                                                                                                                                                                                                    |

Implementation (T02):

- Every function returns the complete argument list including `GLOBAL_PREFIX` (`--literal-pathspecs -c core.quotepath=off -c color.ui=never -c core.fsmonitor=false`). `--literal-pathspecs` makes paths literal (`[ab].txt` does not match `a.txt`, no `:(magic)` prefixes) and, via the environment, also applies to subprocesses of `difftool`; `core.fsmonitor=false` prevents a fsmonitor hook configured in the repo from starting.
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

Field separator `%n` (line break), record separator `\0` via `-z`. No field before the last one can contain `\n` (ident fields come from header lines of the commit object; `%s` joins subject lines with spaces). `%x1f` was unsuitable because author names and emails may contain control characters such as `\x1f`, and a single such commit made the whole log unreadable (review R1). `--skip` is slow for very large repos; alternative (later): stream with `git log` without `--max-count`, read output line by line and pause as needed. For the MVP, `--skip` with blocks of 500 is sufficient, measured in T13.

Empty tree for the root commit: `4b825dc642cb6eb9a060e54bf8d69288fbee4904`, or `git hash-object -t tree /dev/null`; `diff-tree --root` covers the file list, and for the diff content the left side is delivered empty.

## Write operations (`src/core/syncPlan.ts`, `src/vscode/gitService.ts`)

Historian has two write paths. Both run only after an explicit user action in the extension, never from `bin/tgit`, and never in an untrusted workspace (`capabilities.untrustedWorkspaces`).

**Commit** runs no Git command in Historian. The URI route `commit` opens the repo and focuses the Source Control view (`workbench.view.scm`). VS Code's built-in Git extension performs the commit.

**Sync** (`tgit sync`, URI route `sync`) runs these steps in order. It stops at the first failure.

| Step             | Arguments                                                          | Writes? |
| ---------------- | ------------------------------------------------------------------ | ------- |
| Current branch   | `symbolic-ref --short -q HEAD` (empty = detached → refuse)         | no      |
| Upstream         | `rev-parse --abbrev-ref --symbolic-full-name @{u}` (none → refuse) | no      |
| Remote and merge | `config --get branch.<b>.remote`, `config --get branch.<b>.merge`  | no      |
| Ahead/behind     | `rev-list --left-right --count HEAD...@{u}`                        | no      |
| Confirmation     | modal dialog with branch, upstream, behind and ahead counts        | –       |
| Pull (if behind) | `pull --ff-only`                                                   | yes     |
| Push (if ahead)  | `push <remote> HEAD:<merge-ref>`                                   | yes     |

Rules:

- The pull is fast-forward only. If it is not possible, the sync stops with an error; there is no merge, no rebase and no `--no-ff` fallback.
- The push names the remote and the ref explicitly, so no `push.default` setting can push other branches. Never `--force`, `--force-with-lease`, `--mirror`, `--delete` or `--tags`.
- All write calls run with `GIT_TERMINAL_PROMPT=0` and a timeout of 120 s. They are started through `execFile` without a shell, like all other calls.
- `syncPlan` in `core` builds the plan from the read-only results (pull yes/no, push yes/no, counts, refusal reasons). It is pure logic and is tested with Vitest.
- Hooks: `pull` and `push` can run repository hooks (`post-merge`, `pre-push`). This is the reason for the untrusted-workspace rule above.
- Historian never runs `add`, `commit`, `reset`, `rebase`, `merge` (other than the fast-forward pull), `stash`, `checkout`, `branch`, `tag`, or any force operation.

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

Rendering in the webview: one small inline SVG per visible row (width = `laneCount(rows) * 14px`). With a virtualized list, only about 50 rows are in the DOM at a time, which is fast enough. Canvas only if T13 shows problems.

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

`left`/`right` are revisions (`<sha>`, `<sha>^1`, `EMPTY_TREE` or `WORKTREE`). In the MVP, search runs on the host and replaces the list: input `author:<q>` → `git log --author=<q>`, otherwise `--grep=<q>` (never both, Git combines them with AND; fixed text, case-insensitive); a hash prefix (4–40 hex characters) is additionally searched as a revision. In search mode the graph is hidden (`rows` empty, no lanes), because `--grep`/`--author` do not rewrite the parents, and the lines would otherwise lead nowhere.

## Diffs

- **Internal**: `vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title)`. URIs in our own scheme `historian-git:/<path>?repo=<root>&ref=<rev>`; the `GitContentProvider` delivers the content via `git show`. `WORKTREE` → normal `file:` URI. If the file is missing on one side (A/D), empty content is delivered.
- **External**: `DiffService` builds the arguments via `gitArgs`, starts `git` with `spawn(..., { detached: true, stdio: 'ignore' })` and `unref()`. For `WORKTREE` the right revision is dropped (`git difftool <a> -- <p>`).

## Start flow (URI and `tgit`)

```
tgit log [path]
  └─ root = git rev-parse --show-toplevel; rel = path relative to root
  └─ open "vscode://<publisher>.historian/log?repo=<root>&path=<rel>"   (values encoded twice)

tgit commit
  └─ root = git rev-parse --show-toplevel
  └─ open "vscode://<publisher>.historian/commit?repo=<root>"          (value encoded twice, no path)

tgit sync
  └─ root = git rev-parse --show-toplevel
  └─ open "vscode://<publisher>.historian/sync?repo=<root>"           (value encoded twice, no path)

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

Implementation (T07, `bin/tgit`):

- The repo root comes from `git rev-parse --show-toplevel`. A relative path argument is prefixed with `git rev-parse --show-prefix` (the position of the current directory in the repo) and then normalized lexically (`.` and `..`). This way the script needs no symlink resolution. A path that leaves the repo is rejected. An absolute path must lie below the root.
- `path` is always passed; if it is empty, it means the whole repo. The parser accepts this.
- Encoding in `bin/tgit` runs via `od -tu1` and `printf`, byte by byte, with the same unreserved characters as `encodeURIComponent`. The tests compare the result with `encodeURIComponent(encodeURIComponent(...))`.
- Apart from `git rev-parse`, the script calls no Git command.
- The `commit` and `sync` routes (T15) use only `rev-parse` and the URI, like `log`. A `path` argument is an error for both.
- `parseLaunchUri` (T16) reads the route (`log`, `commit` or `sync`) from the path. `commit` focuses the SCM view after the repo is opened. `sync` does not open a panel; it starts the sync flow of T17, and only after its confirmation are write calls made.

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
- A URI can start a sync, so the `sync` route never performs a pull or push on its own. The modal confirmation (SPEC F6.3) is mandatory and cannot be skipped by a URI parameter. Any link can open the sync dialog, but nothing is sent or pulled without the user clicking confirm.
- Write operations run only in trusted workspaces (SPEC F6.5), and sync is refused for a detached HEAD or a missing upstream.

## Notes for wave 2

- `EMPTY_TREE` is the SHA-1 value. For SHA-256 repos, the GitService determines the empty tree via `git hash-object -t tree /dev/null` (once per repo) and uses that instead of the constant.
- Repo configuration can execute code: `difftool.<tool>.cmd`, clean/smudge filters (e.g. for `filesVsWorktree`, which reads the working tree), among others. Therefore respect Workspace Trust (`capabilities.untrustedWorkspaces` in the manifest; in untrusted workspaces, at least block the external diff and the comparison with the working tree).
- `show <rev>:<path>` returns the raw blob without `core.autocrlf` and without filters. On Windows, the internal diff against the working tree can therefore show every line as changed (CRLF vs. LF). Accepted for the MVP.

## Test strategy

- **Unit (Vitest, target ≥ 80 %)**: `logParser`, `diffTreeParser`, `refParser`, `graphLayout` (snapshot cases: linear, branch + merge, octopus, multiple roots, block boundaries), `launchRequest`, `gitArgs`.
- **Fixtures**: `test/fixtures/make-repo.sh` creates deterministic test repos (fixed data via `GIT_AUTHOR_DATE`/`GIT_COMMITTER_DATE`).
- **Integration (@vscode/test-electron)**: activation, command opens panel, `GitService` against fixture repo, ContentProvider delivers content.
- **Shell (`bin/tgit`, T07)**: deviation from the original plan: the tests are a Vitest file `test/unit/tgit.test.ts`, not a bats suite. They run the script via `sh` and replace `open` and `xdg-open` via PATH with stubs that only log the URI. This way they run in CI with `npm test`, without additional tools.
- **Manual (T14)**: checklist from the acceptance criteria of the SPEC.
