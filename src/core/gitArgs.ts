// Argument lists for all Git calls (table "Git calls" in docs/DESIGN.md).
// Each function returns the complete list for `execFile('git', args)`, including
// the global prefixes before the subcommand. No shell, no VS Code dependency.

/**
 * Hash of the empty tree (`git hash-object -t tree /dev/null`), left side for the root commit.
 * Only valid for SHA-1 repos, see `emptyTreeFor`.
 */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** The empty tree of SHA-256 repositories. */
export const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

/** The empty tree that matches the object format of this repository, told by one of its hashes. */
export function emptyTreeFor(hash: string): string {
  return hash.length === EMPTY_TREE_SHA256.length ? EMPTY_TREE_SHA256 : EMPTY_TREE;
}

/** Pseudo-revision for the working tree; never passed to Git as a revision. */
export const WORKTREE = 'WORKTREE';

/**
 * Global options before every subcommand:
 * - `--literal-pathspecs`: paths after `--` are literal (no glob, no `:(magic)` prefixes),
 *   so `[ab].txt` does not match `a.txt`. Via the environment this also applies to subprocesses
 *   (`difftool` → `diff`).
 * - `core.quotepath=off`: paths unchanged (UTF-8).
 * - `color.ui=never`: no color codes.
 * - `core.fsmonitor=false`: no start of a fsmonitor hook configured in the repo configuration.
 * - `protocol.allow=never`: no network access (SPEC N1), e.g. no lazy fetch of a partial clone,
 *   also with a Git that does not know `GIT_NO_LAZY_FETCH` (< 2.44).
 * - `fetch.bundleURI=` (none): such a Git would start the transport for it without asking
 *   `protocol.allow`, and with it the credential helper of the repository configuration.
 */
export const GLOBAL_PREFIX: readonly string[] = [
  '--literal-pathspecs',
  '-c',
  'core.quotepath=off',
  '-c',
  'color.ui=never',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.allow=never',
  '-c',
  'fetch.bundleURI=',
];

/** Default block size when loading the log. */
export const DEFAULT_MAX_COUNT = 500;

/**
 * Field separator in `--format`: line break (`%n`); records are separated by `-z` with `\0`.
 * None of the fields before the last one can contain a `\n` (hashes, timestamps, ident fields
 * from the header lines of the commit object, `%D`, `%s`). Other control characters such as `\x1f`
 * can occur in author names and emails and are therefore unsuitable as separators.
 */
const SEP = '%n';

/** Log format: hash, parents, author, email, author date, refs, subject. */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%D', '%s'].join(SEP);

/** Commit details format: matches `CommitDetails` in src/shared/types.ts. */
export const DETAILS_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join(
  SEP,
);

function git(...args: string[]): string[] {
  return [...GLOBAL_PREFIX, ...args];
}

/**
 * Checks a revision (hash, ref, `<sha>^1`, `EMPTY_TREE`) against option injection.
 * Empty values, a leading `-` and NUL characters are forbidden. `WORKTREE` is also forbidden
 * here, because it is not a real revision.
 */
function assertRevision(rev: string, what = 'Revision'): string {
  if (rev.length === 0) {
    throw new Error(`${what} must not be empty`);
  }
  if (rev.startsWith('-')) {
    throw new Error(`${what} must not start with "-": ${rev}`);
  }
  if (rev.includes('\0')) {
    throw new Error(`${what} contains a NUL character`);
  }
  if (rev === WORKTREE) {
    throw new Error(`${what} must not be ${WORKTREE}`);
  }
  return rev;
}

/** Checks a path (relative to the repo root). Paths always come after `--`. */
function assertPath(path: string): string {
  if (path.length === 0) {
    throw new Error('Path must not be empty');
  }
  if (path.includes('\0')) {
    throw new Error('Path contains a NUL character');
  }
  return path;
}

function assertCount(value: number, name: string, min: number): number {
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer ≥ ${min}: ${value}`);
  }
  return value;
}

/** `--tool=<t>` as one argument; empty or missing value → Git configuration. */
function toolArgs(tool: string | undefined): string[] {
  if (tool === undefined || tool.length === 0) {
    return [];
  }
  if (tool.includes('\0')) {
    throw new Error('Diff tool contains a NUL character');
  }
  return [`--tool=${tool}`];
}

/**
 * Left side of the diff of a single commit.
 *
 * Decision: for merge and non-merge commits the result is `<sha>^1`; for a merge the comparison
 * is thus against the first parent, as in `filesOfCommit`. `isMerge` remains part of the
 * signature (TASKS T02) and serves as a plausibility check. For commits without a parent
 * (root, also the second root of an orphan branch) `<sha>^1` does not exist; therefore there is
 * the parameter `hasParent`, which then returns `EMPTY_TREE`. This way the caller can use the
 * result directly as `left` (protocol) or for `git show`/`difftool`.
 *
 * @param sha hash of the commit
 * @param isMerge commit has at least two parents
 * @param hasParent `false` for root commits (default `true`)
 */
export function parentOf(sha: string, isMerge: boolean, hasParent = true): string {
  assertRevision(sha, 'Hash');
  if (!hasParent) {
    if (isMerge) {
      throw new Error('A merge commit always has parents');
    }
    return EMPTY_TREE;
  }
  return `${sha}^1`;
}

/** Repo root: `rev-parse --show-toplevel`. */
export function revParseToplevel(): string[] {
  return git('rev-parse', '--show-toplevel');
}

export interface LogBlockOptions {
  /** `--all` instead of `HEAD`. Ignored if `revision` is set. */
  allBranches: boolean;
  /** Start revision instead of `HEAD`/`--all` (e.g. a resolved hash for the search by hash). */
  revision?: string;
  /** Start revisions are read from stdin (`--stdin`, see `startPoints`), instead of the above. */
  stdin?: boolean;
  /** Number of skipped commits (`--skip`), default 0. */
  skip?: number;
  /** Block size (`--max-count`), default 500; `null` for the whole history (read as a stream). */
  maxCount?: number | null;
  /** `--topo-order` (default). Without it Git's date order, which needs no walk up front. */
  topoOrder?: boolean;
  /** Only commits that touch this path (after `--`). */
  path?: string;
  /** Search in the message (`--grep=<q>`, fixed text, case-insensitive). Not with `author`. */
  grep?: string;
  /** Search by author (`--author=<q>`, fixed text, case-insensitive). Not with `grep`. */
  author?: string;
  /** Filter bar search (iteration 3); replaces `grep` and `author`, not combinable with them. */
  search?: LogSearchArgs;
  /** Only commits from this time on (Unix seconds). */
  since?: number;
  /** Only commits up to this time (Unix seconds). */
  until?: number;
  /** `--since-as-filter` (Git 2.37) instead of `--since`; default `true`. */
  sinceAsFilter?: boolean;
  /** `--first-parent`. */
  firstParent?: boolean;
  /** `--no-merges`. */
  noMerges?: boolean;
  /** `--simplify-by-decoration`: commits with a branch or tag. */
  simplifyByDecoration?: boolean;
  /** `--follow`: needs a `path`, no `skip` and drops `--parents`. */
  follow?: boolean;
}

/** Search of the filter bar: see `LogSearch` in searchQuery.ts. */
export interface LogSearchArgs {
  field: 'message' | 'author' | 'committer';
  terms: string[];
  regex: boolean;
  matchCase: boolean;
}

/** `--since-as-filter` is known from this Git version on. */
export const SINCE_AS_FILTER_VERSION: readonly [number, number] = [2, 37];

/** Whether a Git version (`[major, minor]`) knows `--since-as-filter`. */
export function supportsSinceAsFilter(version: readonly [number, number]): boolean {
  const [major, minor] = version;
  return (
    major > SINCE_AS_FILTER_VERSION[0] ||
    (major === SINCE_AS_FILTER_VERSION[0] && minor >= SINCE_AS_FILTER_VERSION[1])
  );
}

/** `git version` (prints `git version 2.39.5 …`). */
export function gitVersion(): string[] {
  return git('version');
}

/** `[major, minor]` from the output of `gitVersion`, `undefined` if it cannot be read. */
export function parseGitVersion(output: string): [number, number] | undefined {
  const match = /git version (\d+)\.(\d+)/.exec(output);
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

function assertTime(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer: ${value}`);
  }
  return value;
}

function assertTerm(term: string): string {
  if (term.length === 0) {
    throw new Error('Search term must not be empty');
  }
  if (term.includes('\0')) {
    throw new Error('Search term contains a NUL character');
  }
  return term;
}

/** The search options of `logBlock` for the filter bar search. */
function searchArgs(search: LogSearchArgs): string[] {
  const terms = search.terms.map(assertTerm);
  if (terms.length === 0) {
    throw new Error('Search needs at least one term');
  }
  const flag = search.field === 'message' ? 'grep' : search.field;
  const args = [
    ...(search.matchCase ? [] : ['--regexp-ignore-case']),
    search.regex ? '--extended-regexp' : '--fixed-strings',
  ];
  if (search.field !== 'message' && terms.length > 1) {
    throw new Error('Author and committer search take the whole text as one term');
  }
  for (const term of terms) {
    args.push(`--${flag}=${term}`);
  }
  if (terms.length > 1) {
    args.push('--all-match');
  }
  return args;
}

/** The start revisions of the log: all branches (without notes and prefetch refs) or `HEAD`. */
function scopeRevisions(allBranches: boolean): string[] {
  return allBranches ? ['--exclude=refs/notes/*', '--exclude=refs/prefetch/*', '--all'] : ['HEAD'];
}

/**
 * The commits the log of this scope starts from, one hash per line: `log --no-walk=unsorted
 * --format=%H <revisions> --`. Same revisions and order as `logBlock`, so the blocks of one view
 * can walk from the same snapshot with `--stdin`. Covers what `--all` covers (peeled tags,
 * detached HEADs, also of other worktrees).
 */
export function startPoints(allBranches: boolean): string[] {
  return git(
    'log',
    ...scopeRevisions(allBranches),
    '--no-walk=unsorted',
    '--no-show-signature',
    '--format=%H',
    '--',
  );
}

/**
 * Log block: `log --exclude=refs/notes/* --exclude=refs/prefetch/* --all|HEAD --topo-order --parents --no-show-signature
 * --decorate=full -z --format=… --skip=<n> --max-count=<m> [--regexp-ignore-case --fixed-strings
 * --grep=<q>|--author=<q>] -- [<path>]`.
 *
 * - `--exclude=refs/notes/* --exclude=refs/prefetch/*` directly before `--all`: notes commits and the
 *   refs created by `git maintenance` (prefetch) do not belong in the history; otherwise not yet
 *   fetched remote commits would appear as branch heads without a badge.
 * - `--parents`: `%P` yields the rewritten parents (with a path filter only commits that
 *   also appear in the output); without the option, the file log would create a new graph
 *   lane for every commit.
 * - `--no-show-signature`: `log.showSignature` from the configuration would disturb the format.
 * - `--decorate=full` ensures full ref names in `%D` (`refs/heads/…`, `refs/remotes/…`), so that
 *   local branches with `/` are clearly distinguishable from remote branches.
 *
 * Search: Git combines `--grep` and `--author` with AND; therefore at most one of them is
 * allowed (both set → error). The search term is passed as `--grep=<q>` or `--author=<q>` in
 * a single argument and is therefore never read as a separate option; `--fixed-strings` and
 * `--regexp-ignore-case` apply to both.
 */
export function logBlock(options: LogBlockOptions): string[] {
  const skip = assertCount(options.skip ?? 0, 'skip', 0);
  const maxCount =
    options.maxCount === null
      ? null
      : assertCount(options.maxCount ?? DEFAULT_MAX_COUNT, 'maxCount', 1);
  const grep = options.grep !== undefined && options.grep.length > 0 ? options.grep : undefined;
  const author =
    options.author !== undefined && options.author.length > 0 ? options.author : undefined;
  if (grep !== undefined && author !== undefined) {
    throw new Error('Search: only grep or author, not both (Git combines them with AND)');
  }
  if (options.search !== undefined && (grep !== undefined || author !== undefined)) {
    throw new Error('Search: "search" replaces "grep" and "author"');
  }
  if (options.follow === true) {
    if (options.path === undefined) {
      throw new Error('--follow needs exactly one path');
    }
    if (skip !== 0) {
      throw new Error('--follow cannot be paged with --skip');
    }
  }
  const args = git(
    'log',
    ...(options.stdin === true
      ? ['--stdin']
      : options.revision !== undefined
        ? [assertRevision(options.revision)]
        : scopeRevisions(options.allBranches)),
    ...(options.topoOrder === false ? [] : ['--topo-order']),
    ...(options.follow === true ? ['--follow'] : ['--parents']),
    '--no-show-signature',
    '--decorate=full',
    '-z',
    `--format=${LOG_FORMAT}`,
    // `--skip` breaks `--follow` (DESIGN "Decisions"): the caller discards records instead.
    ...(options.follow === true ? [] : [`--skip=${skip}`]),
    ...(maxCount === null ? [] : [`--max-count=${maxCount}`]),
  );
  if (options.firstParent === true) {
    args.push('--first-parent');
  }
  if (options.noMerges === true) {
    args.push('--no-merges');
  }
  if (options.simplifyByDecoration === true) {
    args.push('--simplify-by-decoration');
  }
  if (options.since !== undefined) {
    const since = assertTime(options.since, 'since');
    args.push(
      options.sinceAsFilter === false ? `--since=@${since}` : `--since-as-filter=@${since}`,
    );
  }
  if (options.until !== undefined) {
    args.push(`--until=@${assertTime(options.until, 'until')}`);
  }
  if (options.search !== undefined) {
    args.push(...searchArgs(options.search));
  }
  if (grep !== undefined) {
    args.push('--regexp-ignore-case', '--fixed-strings', `--grep=${grep}`);
  } else if (author !== undefined) {
    args.push('--regexp-ignore-case', '--fixed-strings', `--author=${author}`);
  }
  args.push('--');
  if (options.path !== undefined) {
    args.push(assertPath(options.path));
  }
  return args;
}

/** Merge bases of two revisions, one hash per line (`merge-base --all`; exit code 1 if none). */
export function mergeBases(a: string, b: string): string[] {
  return git('merge-base', '--all', assertRevision(a), assertRevision(b));
}

/**
 * Files of a commit: `diff-tree -r -z --name-status -M --root --no-commit-id <sha>`,
 * for a merge against the first parent (`<sha>^1 <sha>`).
 */
export function filesOfCommit(sha: string, isMerge: boolean): string[] {
  assertRevision(sha, 'Hash');
  const revs = isMerge ? [parentOf(sha, true), sha] : [sha];
  return git(
    'diff-tree',
    '-r',
    '-z',
    '--name-status',
    '-M',
    '--root',
    '--no-commit-id',
    ...revs,
    '--',
  );
}

/** Files between two revisions: `diff -z --name-status -M <a> <b>`. */
export function filesBetween(a: string, b: string): string[] {
  return git('diff', '-z', '--name-status', '-M', assertRevision(a), assertRevision(b), '--');
}

/** Files between a revision and the working tree: `diff -z --name-status -M <sha>`. */
export function filesVsWorktree(sha: string): string[] {
  return git('diff', '-z', '--name-status', '-M', assertRevision(sha), '--');
}

/**
 * The working tree list (SPEC F11): staged, unstaged, conflicted and untracked entries,
 * `status --porcelain=v2 -z --untracked-files=all --renames -- [<path>]`.
 * `git status` with `GIT_OPTIONAL_LOCKS=0` never writes the index; a porcelain `git diff HEAD`
 * refreshes it even then (stat-dirty files). Reads the working tree and may run clean filters.
 */
export function workingTreeStatus(path?: string): string[] {
  return git(
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--renames',
    '--',
    ...optionalPath(path),
  );
}

function optionalPath(path: string | undefined): string[] {
  return path === undefined || path.length === 0 ? [] : [assertPath(path)];
}

/**
 * Branches, remote branches and tags that contain a commit:
 * `for-each-ref --contains=<sha> --format=%(refname) refs/heads refs/remotes refs/tags`.
 */
export function containedIn(sha: string): string[] {
  return git(
    'for-each-ref',
    `--contains=${assertRevision(sha, 'Hash')}`,
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  );
}

const NUMSTAT = ['-z', '--numstat', '-M'] as const;

/** Line counts of a commit (`-` for binary files), same revisions as `filesOfCommit`. */
export function numstatOfCommit(sha: string, isMerge: boolean): string[] {
  assertRevision(sha, 'Hash');
  const revs = isMerge ? [parentOf(sha, true), sha] : [sha];
  return git('diff-tree', '-r', ...NUMSTAT, '--root', '--no-commit-id', ...revs, '--');
}

/** Line counts between two revisions, same as `filesBetween`. */
export function numstatBetween(a: string, b: string): string[] {
  return git(
    'diff',
    ...NUMSTAT,
    '--no-ext-diff',
    '--no-textconv',
    assertRevision(a),
    assertRevision(b),
    '--',
  );
}

/** Line counts between a revision and the working tree, same as `filesVsWorktree`. */
export function numstatVsWorktree(sha: string): string[] {
  return git('diff', ...NUMSTAT, '--no-ext-diff', '--no-textconv', assertRevision(sha), '--');
}

/** Commit details: `show -s --no-show-signature -z --format=… <sha>`. */
export function commitDetails(sha: string): string[] {
  return git(
    'show',
    '-s',
    '--no-show-signature',
    '-z',
    `--format=${DETAILS_FORMAT}`,
    assertRevision(sha, 'Hash'),
    '--',
  );
}

/**
 * File content at a revision: `cat-file blob <rev>:<path>`. The path is relative to the repo root
 * (Git always resolves `<rev>:<path>` without `./` against the root). Not `show`: for a submodule
 * entry it shows the commit, with the `textconv` commands of the repository configuration.
 */
export function showFile(rev: string, path: string): string[] {
  return git('cat-file', 'blob', `${assertRevision(rev)}:${assertPath(path)}`);
}

/**
 * Resolves a revision to a full commit hash: `rev-parse --verify --quiet <rev>^{commit}`
 * (exit code 1 if the revision does not exist; used for the search by hash prefix).
 */
export function revParseCommit(rev: string): string[] {
  return git('rev-parse', '--verify', '--quiet', `${assertRevision(rev)}^{commit}`);
}

/**
 * The settings that decide which tool `git difftool` starts without `--tool`: `diff.tool`, then
 * `merge.tool`; with `difftool.guiDefault` first `diff.guitool` and `merge.guitool`
 * (`config -z --get-regexp`, exit code 1 if none is set).
 */
export function configuredDiffTool(): string[] {
  return git(
    'config',
    '-z',
    '--get-regexp',
    '^(diff\\.(tool|guitool)|merge\\.(tool|guitool)|difftool\\.guidefault)$',
  );
}

/**
 * Names of the settings that define a diff tool (`config -z --name-only`, exit code 1 if none).
 * `git difftool` also uses the merge tools.
 */
export function definedDiffTools(): string[] {
  return git('config', '-z', '--name-only', '--get-regexp', '^(diff|merge)tool\\..+\\.(cmd|path)$');
}

export interface DifftoolFileOptions {
  /** Name for `--tool=<t>`; empty or missing → Git configuration. */
  tool?: string;
  /** Old path on rename/copy (`FileChange.oldPath`). */
  oldPath?: string;
}

/**
 * External file diff: `difftool --no-prompt [-M] [--tool=<t>] <a> <b> -- [<oldPath>] <path>`.
 * If `b` equals `WORKTREE`, the right revision is omitted (`difftool <a> -- <path>`).
 * On rename (`oldPath` set and different from `path`), `-M` and both paths are in the list;
 * only then does the tool show the old content on the left and the new content on the right.
 */
export function difftoolFile(
  a: string,
  b: string,
  path: string,
  options: DifftoolFileOptions = {},
): string[] {
  const revs = b === WORKTREE ? [assertRevision(a)] : [assertRevision(a), assertRevision(b)];
  const newPath = assertPath(path);
  const oldPath = options.oldPath === undefined ? undefined : assertPath(options.oldPath);
  const renamed = oldPath !== undefined && oldPath !== newPath;
  return git(
    'difftool',
    '--no-prompt',
    ...(renamed ? ['-M'] : []),
    ...toolArgs(options.tool),
    ...revs,
    '--',
    ...(renamed ? [oldPath, newPath] : [newPath]),
  );
}

/**
 * External directory diff: `difftool --dir-diff --no-prompt [--tool=<t>] <a> <b>`.
 * If `b` equals `WORKTREE`, the right revision is omitted (comparison with the working tree).
 */
export function difftoolDir(a: string, b: string, tool?: string): string[] {
  const revs = b === WORKTREE ? [assertRevision(a)] : [assertRevision(a), assertRevision(b)];
  return git('difftool', '--dir-diff', '--no-prompt', ...toolArgs(tool), ...revs, '--');
}

// Read-only calls of the writing actions (DESIGN "Writing actions").

/** Fields of `branchRefs`, separated by NUL; one ref per line (ref names have no line breaks). */
export const REF_FORMAT = [
  '%(refname)',
  '%(objectname)',
  '%(upstream)',
  '%(upstream:remotename)',
  '%(upstream:remoteref)',
  '%(symref)',
].join('%00');

/** Local branches, remote-tracking branches and tags with their upstream. */
export function branchRefs(): string[] {
  return git('for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags');
}

/** Remote names, one per line. */
export function remoteNames(): string[] {
  return git('remote');
}

/** Fetch refspecs of a remote (`config`, exit code 1 if it has none). */
export function fetchRefspecs(remote: string): string[] {
  return git('config', '-z', '--get-all', `remote.${assertRevision(remote, 'Remote')}.fetch`);
}

/** All worktrees, main worktree first. `-z` needs Git 2.36. */
export function worktreeList(nulTerminated = true): string[] {
  return git('worktree', 'list', '--porcelain', ...(nulTerminated ? ['-z'] : []));
}

/** Whether `name` is a valid branch name; prints it (expanded, for `@{-1}` and the like). */
export function checkBranchName(name: string): string[] {
  return git('check-ref-format', '--branch', assertRevision(name, 'Branch name'));
}

/** Exit code 0 if `tip` is reachable from `base`, 1 if not. */
export function isAncestor(tip: string, base: string): string[] {
  return git('merge-base', '--is-ancestor', assertRevision(tip), assertRevision(base));
}

/** Number of commits reachable from the revisions on stdin (`<sha>` and `^<sha>` lines). */
export function countRevisions(): string[] {
  return git('rev-list', '--count', '--stdin');
}

/** The `.git` directory shared by all worktrees; may be relative to the cwd. */
export function gitCommonDir(): string[] {
  return git('rev-parse', '--git-common-dir');
}

/** Path of a file inside the Git directory of this worktree, e.g. `MERGE_HEAD`. */
export function gitPath(name: string): string[] {
  return gitPaths([name]);
}

/** Paths of several files inside the Git directory of this worktree, one line each, in order. */
export function gitPaths(names: readonly string[]): string[] {
  return git('rev-parse', ...names.flatMap((name) => ['--git-path', assertRevision(name, 'Name')]));
}

/**
 * Exit code 0 if `path` is ignored, 1 if not. `check-ignore` rejects `--literal-pathspecs`,
 * so this call goes without it.
 */
export function checkIgnore(path: string): string[] {
  const prefix = GLOBAL_PREFIX.filter((arg) => arg !== '--literal-pathspecs');
  return [...prefix, 'check-ignore', '-q', '--', assertPath(path)];
}

/**
 * Changed, untracked and ignored entries of a worktree (`XY <path>`, NUL-separated; ignored
 * directories are one entry). Explicit options, because `status.showUntrackedFiles=no` or
 * `diff.ignoreSubmodules` would hide files that a removal deletes.
 */
export function statusEntries(): string[] {
  return git(
    'status',
    '--porcelain',
    '-z',
    '--untracked-files=normal',
    '--ignored',
    '--ignore-submodules=none',
    '--no-renames',
  );
}

/** `core.ignorecase` as `true`/`false` (exit code 1 if unset). */
export function ignoreCase(): string[] {
  return git('config', '--type=bool', '--get', 'core.ignorecase');
}

/** The branch HEAD points to, full name (exit code 1 if detached). */
export function headRef(): string[] {
  return git('symbolic-ref', '-q', 'HEAD');
}

/** Index entries with their tag: lowercase = assume-unchanged, `S` = skip-worktree. */
export function indexFlags(): string[] {
  return git('ls-files', '-v', '-z');
}

/** The stash list: commit id, `stash@{n}` and subject, separated by NUL, one entry per line. */
export function stashList(): string[] {
  return git('stash', 'list', '--no-show-signature', '--format=%H%x00%gd%x00%gs');
}

/**
 * The index entries of files with unresolved conflicts, NUL-separated (`parseUnmerged` in
 * operationState.ts). Works in the middle of a merge, rebase, cherry-pick or revert (SPEC F16.2).
 * Not `diff --diff-filter=U`: it compares the working tree, which runs the clean filters of the
 * repository configuration, and this is also read in Restricted Mode.
 */
export function unmergedFiles(): string[] {
  return git('ls-files', '-z', '--unmerged', '--full-name', '--');
}

/**
 * Tracked files whose content differs from HEAD in the index or the working tree, NUL-separated.
 * A hard reset loses these changes (SPEC F17.2); "Apply without committing" requires none (F14.2).
 * Fails in an empty repository (no HEAD).
 */
export function trackedChanges(): string[] {
  return git('diff', '-z', '--name-only', 'HEAD', '--');
}

/**
 * Paths that `target` has but the index does not (`diff --cached --diff-filter=D <target>`),
 * NUL-separated. Filtered to those that exist on disk, these are the untracked or ignored files
 * that `reset --hard <target>` overwrites without warning (SPEC F17.2). Staged deletions are
 * included; so are paths whose file or folder kind differs, which the caller must check.
 */
export function trackedOnlyByCommit(target: string): string[] {
  return git(
    'diff',
    '-z',
    '--name-only',
    '--cached',
    '--diff-filter=D',
    assertRevision(target, 'Target'),
    '--',
  );
}

/**
 * Number of commits that only HEAD reaches once the current branch moves to `target`: reachable
 * from HEAD, but from neither `target` nor any other local branch, remote-tracking branch or tag
 * (SPEC F17.2). `currentRef` is the full name of the current branch (`refs/heads/<name>`), left
 * out of the other refs; omit it for a detached HEAD.
 *
 * `--exclude` before `--branches` keeps the list of refs out of the arguments, which could
 * otherwise exceed the limit of the operating system. Ref names cannot contain glob characters.
 */
export function lostCommits(target: string, currentRef?: string): string[] {
  const exclude: string[] = [];
  if (currentRef !== undefined) {
    const prefix = 'refs/heads/';
    if (!currentRef.startsWith(prefix) || currentRef.length === prefix.length) {
      throw new Error(`Current branch must be a full branch name: ${currentRef}`);
    }
    exclude.push(`--exclude=${assertRevision(currentRef.slice(prefix.length), 'Branch')}`);
  }
  return git(
    'rev-list',
    '--count',
    'HEAD',
    '--not',
    assertRevision(target, 'Target'),
    ...exclude,
    '--branches',
    '--tags',
    '--remotes',
  );
}

/** Files whose index differs from HEAD (staged changes), NUL-separated. Needs a HEAD. */
export function stagedChanges(): string[] {
  return git('diff', '-z', '--name-only', '--cached', 'HEAD', '--');
}

/** Files whose working tree differs from the index (unstaged changes, unresolved files). */
export function unstagedChanges(): string[] {
  return git('diff', '-z', '--name-only', '--');
}

/**
 * Untracked files at or below `paths` (`ls-files --others --exclude-standard`), NUL-separated;
 * with `ignored` only the ignored ones. A nested repository is one entry ending in `/`. The read
 * prefix makes the paths literal.
 */
export function otherFiles(paths: readonly string[], ignored: boolean): string[] {
  if (paths.length === 0) {
    throw new Error('At least one path is required');
  }
  return git(
    'ls-files',
    '-z',
    '--others',
    ...(ignored ? ['--ignored'] : []),
    '--exclude-standard',
    '--',
    ...paths.map((path) => assertPath(path)),
  );
}

/** The parents of a commit, space-separated (empty for a root commit). */
export function commitParents(sha: string): string[] {
  return git('log', '-n', '1', '--format=%P', assertRevision(sha, 'Hash'), '--');
}

/**
 * The given commits, newest commit date first (`rev-list --no-walk=sorted`); orders commits that
 * have no ancestry between them.
 */
export function sortedByDate(shas: readonly string[]): string[] {
  if (shas.length === 0) {
    throw new Error('At least one commit is required');
  }
  return git(
    'rev-list',
    '--no-walk=sorted',
    ...shas.map((sha) => assertRevision(sha, 'Hash')),
    '--',
  );
}

/** Whether `name` is a valid tag name (exit code 1 if not). */
export function checkTagName(name: string): string[] {
  return git('check-ref-format', `refs/tags/${assertRevision(name, 'Tag name')}`);
}

/** The object a local tag points to: the tag object if annotated, else the commit (exit 1 if none). */
export function tagObject(name: string): string[] {
  return git('rev-parse', '--verify', '--quiet', `refs/tags/${assertRevision(name, 'Tag name')}`);
}

/**
 * Commits that only the tag `name` keeps alive: reachable from it, but from no other tag, branch,
 * remote-tracking branch or HEAD. `--exclude` (relative to `refs/tags/`) before `--tags` keeps the
 * list of refs out of the arguments (as in `lostCommits`).
 */
export function tagOnlyCommits(name: string): string[] {
  const tag = assertRevision(name, 'Tag name');
  return git(
    'rev-list',
    '--count',
    `refs/tags/${tag}^{commit}`,
    '--not',
    'HEAD',
    '--branches',
    `--exclude=${tag}`,
    '--tags',
    '--remotes',
  );
}
