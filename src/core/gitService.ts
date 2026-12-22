// GitService: typed access to the read-only Git calls (see docs/DESIGN.md, table "Git calls").
//
// Decisions:
// - Lives in `src/core/` (not `src/vscode/` as in the first DESIGN draft): no `vscode` import,
//   so it is tested with Vitest against the fixture repo. The VS Code adapter (T08, T11) wraps it.
// - Every instance is bound to one repository root (cwd of all calls). `findRoot` is static,
//   because the root is not known before the call.
// - Each method accepts optional `CallOptions` (AbortSignal, timeout) as its last parameter.
// - Argument lists come from `gitArgs.ts` only; this file contains no Git argument strings.
// - Search (`loadCommits`): `author:<q>` → author search, otherwise message search. A hash prefix
//   (4–40 hex characters) is additionally resolved as a revision and prepended, if it exists.
//   The parsing lives in `searchQuery.ts`. The log view uses the two halves separately
//   (`loadBlock` and `findCommit`), because it has to page without counting the prepended hit.
// - Empty repository (no commits): `loadCommits` returns `[]` instead of an error.
// - `startPoints` takes a snapshot of the start revisions of a scope; `loadBlock` with `starts`
//   walks from it (`--stdin`), so that new commits do not shift the blocks of an open view.
// - `configuredDiffTool` returns the tool `git difftool` would start, `undefined` if none.

import { t } from '../shared/l10n';
import type { Commit, CommitDetails, FileChange, LogFilter } from '../shared/types';
import { parseBinaryPaths, parseNameStatus } from './diffTreeParser';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import {
  commitDetails as commitDetailsArgs,
  containedIn as containedInArgs,
  configuredDiffTool as configuredDiffToolArgs,
  definedDiffTools as definedDiffToolsArgs,
  DEFAULT_MAX_COUNT,
  filesBetween as filesBetweenArgs,
  filesOfCommit as filesOfCommitArgs,
  filesVsWorktree as filesVsWorktreeArgs,
  gitVersion,
  headRef,
  logBlock,
  mergeBases as mergeBasesArgs,
  numstatBetween,
  numstatOfCommit,
  numstatVsWorktree,
  parseGitVersion,
  revParseCommit,
  revParseToplevel,
  showFile as showFileArgs,
  startPoints as startPointsArgs,
  supportsSinceAsFilter as versionSupportsSinceAsFilter,
  workingTreeStatus as workingTreeStatusArgs,
} from './gitArgs';
import { startRevisions, type logOptions } from './logFilter';
import { parseCommitDetails, parseLog } from './logParser';
import { parseContainedIn, type ContainedIn } from './lookups';
import { parseWorkingTreeStatus, type HeadState } from './workingTree';
import { parseSearchQuery } from './searchQuery';

export { parseSearchQuery };

export interface CallOptions {
  /** Cancellation of the Git call. */
  signal?: AbortSignal;
  /** Timeout in milliseconds (default see `exec.ts`). */
  timeoutMs?: number;
}

/** One block of the log, search text already interpreted (see `logBlock`). */
export interface BlockQuery {
  /** Number of commits to skip (paging). */
  skip: number;
  /** Block size; default of `logBlock` if omitted. */
  maxCount?: number;
  /** `--all` instead of `HEAD`. */
  allBranches: boolean;
  /** Only commits that touch this path (relative to the root). */
  path?: string;
  /** Message search; never together with `author`. */
  grep?: string;
  /** Author search; never together with `grep`. */
  author?: string;
  /** Start commits of an earlier `startPoints`, instead of the current refs. */
  starts?: readonly string[];
  /** `false`: date order, which starts at once but may put a parent above its child. */
  topoOrder?: boolean;
  /**
   * Filter and view options as `logOptions` maps them (date range, search, first parent, no
   * merges, labeled only, follow). With `follow`, `skip` is never passed to Git: the records
   * before it are read and discarded (DESIGN "Filter, navigation and lookups", Decisions).
   */
  view?: ReturnType<typeof logOptions>;
}

/** A log that is walked once and read block by block (`openLog`). */
export interface LogStream {
  /** The next `count` commits, fewer only at the end of the history. */
  read(count: number): Promise<Commit[]>;
  /** Stops Git. */
  close(): void;
}

// Git's wording for an unborn HEAD differs between versions ("ambiguous argument", "bad revision", …).
const EMPTY_REPO_RE =
  /(?:bad|unknown) revision 'HEAD'|ambiguous argument 'HEAD'|does not have any commits yet/i;

const FULL_HASH = /^\^?(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Stdin of `log --stdin`; only hashes, optionally with `^` (excluded), a line starting with `-`
 * would be read as an option.
 */
function revisionLines(starts: readonly string[]): string {
  if (!starts.every((start) => FULL_HASH.test(start))) {
    throw new Error('Start revisions must be full commit hashes (optionally prefixed with ^)');
  }
  return starts.map((start) => `${start}\n`).join('');
}

/** Whether `difftool` uses the GUI tool without `--gui` (`difftool.guiDefault`). */
function isGuiDefault(value: string | undefined): boolean {
  const flag = value?.toLowerCase();
  if (flag === 'auto') {
    return (process.env.DISPLAY ?? '') !== '';
  }
  return flag !== undefined && ['true', 'yes', 'on', '1'].includes(flag);
}

function decode(buffer: Buffer): string {
  return buffer.toString('utf8');
}

export class GitService {
  private readonly runner: Runner;
  private sinceAsFilter: Promise<boolean> | undefined;

  /**
   * @param root repository root (work tree); cwd of all Git calls
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    runner: Runner = createExecRunner(),
  ) {
    this.runner = runner;
  }

  /**
   * Repository root of `startPath` (`rev-parse --show-toplevel`).
   *
   * @throws NotARepository if `startPath` is not inside a work tree
   * @throws GitNotFound if the `git` executable is missing
   */
  static async findRoot(
    startPath: string,
    runner: Runner = createExecRunner(),
    options: CallOptions = {},
  ): Promise<string> {
    const out = await runner.run(revParseToplevel(), runOptions(options, startPath));
    const root = decode(out).replace(/\r?\n$/, '');
    if (root.length === 0) {
      throw new GitFailed('rev-parse returned no repository root', [], 0, '');
    }
    return root;
  }

  /**
   * The commits the log of this scope currently starts from (`startPoints`), for the `starts`
   * of `loadBlock`. Empty repository → `[]`.
   */
  async startPoints(allBranches: boolean, options: CallOptions = {}): Promise<string[]> {
    try {
      const out = await this.text(startPointsArgs(allBranches), options);
      return out.split('\n').filter((line) => line !== '');
    } catch (error) {
      if (error instanceof GitFailed && EMPTY_REPO_RE.test(error.stderr)) {
        return [];
      }
      throw error;
    }
  }

  /**
   * Whether this Git knows `--since-as-filter` (2.37); read once. An unreadable version counts
   * as new enough, a failed call is not cached.
   */
  supportsSinceAsFilter(options: CallOptions = {}): Promise<boolean> {
    this.sinceAsFilter ??= this.text(gitVersion(), options).then(
      (out) => {
        const version = parseGitVersion(out);
        return version === undefined || versionSupportsSinceAsFilter(version);
      },
      (error: unknown) => {
        this.sinceAsFilter = undefined;
        throw error;
      },
    );
    return this.sinceAsFilter;
  }

  /**
   * Start revisions for `loadBlock`/`openLog` (`starts`) of any filter scope: `all` and `current`
   * as `startPoints`; selected refs resolved to commits (`A..B` as `<B>`, `^<A>`; `A...B` with
   * the merge bases). Empty repository → `[]`.
   *
   * @throws Error if a selected ref is not a commit
   */
  async scopeStarts(filter: LogFilter, options: CallOptions = {}): Promise<string[]> {
    const scope = filter.scope;
    if (scope.kind !== 'refs') {
      return this.startPoints(scope.kind === 'all', options);
    }
    const hashes = await Promise.all(scope.refs.map((ref) => this.resolveCommit(ref, options)));
    const missing = scope.refs.filter((_, i) => hashes[i] === undefined);
    if (missing.length > 0) {
      throw new Error(t('commit.missing', { refs: missing.join(', ') }));
    }
    const refs = hashes as string[];
    let bases: string[] = [];
    if (scope.range === 'symmetric' && refs.length === 2) {
      bases = await this.mergeBases(refs[0] as string, refs[1] as string, options);
    }
    const starts = startRevisions({ ...filter, scope: { ...scope, refs } }, bases);
    return [...new Set(starts)];
  }

  /** Merge bases of two commits (none for unrelated histories). */
  private async mergeBases(a: string, b: string, options: CallOptions): Promise<string[]> {
    try {
      return (await this.text(mergeBasesArgs(a, b), options)).split('\n').filter((l) => l !== '');
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) {
        return [];
      }
      throw error;
    }
  }

  /**
   * The log from `query.skip` on as one running `git log`: the history is walked once, further
   * blocks come out of the pipe, instead of one walk per `--skip` (DESIGN "Git calls"). The
   * caller must `close` it (or abort `options.signal`). Empty repository → no commits.
   */
  openLog(query: Omit<BlockQuery, 'maxCount'>, options: CallOptions = {}): LogStream {
    const { starts, view, ...block } = query;
    if (starts !== undefined && starts.length === 0) {
      return { read: async () => [], close: () => undefined };
    }
    const input = starts === undefined ? undefined : revisionLines(starts);
    // `--follow` cannot be skipped: the records before `skip` are read and dropped.
    let toDiscard = view?.follow === true ? block.skip : 0;
    const args = logBlock({
      ...view,
      ...block,
      skip: view?.follow === true ? 0 : block.skip,
      maxCount: null,
      path: nonEmpty(query.path),
      stdin: input !== undefined,
    });
    const run = runOptions(options, this.root);
    const stream = this.runner.stream(args, input === undefined ? run : { ...run, input });
    return {
      read: async (count) => {
        try {
          const dropped = toDiscard;
          toDiscard = 0;
          return parseLog(decode(await stream.read(count + dropped))).slice(dropped);
        } catch (error) {
          if (error instanceof GitFailed && EMPTY_REPO_RE.test(error.stderr)) {
            return [];
          }
          throw error;
        }
      },
      close: () => stream.close(),
    };
  }

  /** One block of the log (`logBlock`). Empty repository → `[]`. */
  async loadBlock(query: BlockQuery, options: CallOptions = {}): Promise<Commit[]> {
    const { starts, view, ...block } = query;
    // Without any revision on stdin, `log` would fall back to HEAD.
    if (starts !== undefined && starts.length === 0) {
      return [];
    }
    const input = starts === undefined ? undefined : revisionLines(starts);
    // `--follow` cannot be skipped: read from the start and drop the first `skip` records.
    const dropped = view?.follow === true ? block.skip : 0;
    const args = logBlock({
      ...view,
      ...block,
      ...(dropped > 0
        ? { skip: 0, maxCount: dropped + (block.maxCount ?? DEFAULT_MAX_COUNT) }
        : {}),
      path: nonEmpty(query.path),
      stdin: input !== undefined,
    });
    try {
      return parseLog(await this.text(args, options, input)).slice(dropped);
    } catch (error) {
      if (error instanceof GitFailed && EMPTY_REPO_RE.test(error.stderr)) {
        return [];
      }
      throw error;
    }
  }

  /**
   * The commit named by a revision (hash prefix), or `undefined` if it is unknown, ambiguous or,
   * with a path, does not touch that path.
   */
  async findCommit(
    revision: string,
    path?: string,
    options: CallOptions = {},
  ): Promise<Commit | undefined> {
    const hash = await this.resolveCommit(revision, options);
    if (hash === undefined) {
      return undefined;
    }
    const [hit] = parseLog(
      await this.text(
        logBlock({ allBranches: false, revision: hash, maxCount: 1, path: nonEmpty(path) }),
        options,
      ),
    );
    // With a path, `log` walks on to the nearest ancestor that touches it; that is not a hit.
    return hit?.hash === hash ? hit : undefined;
  }

  /**
   * One block of the log for a search text. Empty repository → `[]`.
   *
   * @param skip number of commits to skip (paging)
   * @param allBranches `--all` instead of `HEAD`
   * @param path only commits that touch this path (relative to the root)
   * @param query search text, see `parseSearchQuery`
   */
  async loadCommits(
    skip: number,
    allBranches: boolean,
    path?: string,
    query?: string,
    options: CallOptions = {},
  ): Promise<Commit[]> {
    const search = parseSearchQuery(query ?? '');
    const commits = await this.loadBlock(
      { skip, allBranches, path, grep: search.grep, author: search.author },
      options,
    );
    if (search.revision === undefined || skip !== 0) {
      return commits;
    }
    const hit = await this.findCommit(search.revision, path, options);
    return hit === undefined ? commits : [hit, ...commits.filter((c) => c.hash !== hit.hash)];
  }

  /**
   * Files of a commit (`filesOfCommit`). For merges, the comparison is against the first parent.
   *
   * @param isMerge the commit has at least two parents
   */
  async filesOfCommit(
    sha: string,
    isMerge: boolean,
    options: CallOptions = {},
  ): Promise<FileChange[]> {
    return this.files(filesOfCommitArgs(sha, isMerge), numstatOfCommit(sha, isMerge), options);
  }

  /** Files between two revisions (`filesBetween`), order `a` → `b`. */
  async filesBetween(a: string, b: string, options: CallOptions = {}): Promise<FileChange[]> {
    return this.files(filesBetweenArgs(a, b), numstatBetween(a, b), options);
  }

  /**
   * Files between a revision and the working tree (`filesVsWorktree`).
   * Untracked files are not included (not in the MVP). Note: this call reads the working tree
   * and may run clean filters configured in the repository (see DESIGN, Workspace Trust).
   */
  async filesVsWorktree(sha: string, options: CallOptions = {}): Promise<FileChange[]> {
    return this.files(filesVsWorktreeArgs(sha), numstatVsWorktree(sha), options);
  }

  /** Commit details (`commitDetails`), fields as in `CommitDetails`. */
  async commitDetails(sha: string, options: CallOptions = {}): Promise<CommitDetails> {
    return parseCommitDetails(await this.text(commitDetailsArgs(sha), options));
  }

  /**
   * Raw content of a file at a revision (`showFile`, `<rev>:<path>`). Returns a Buffer, so
   * binary files are not altered.
   *
   * A path that does not exist at the revision (added or deleted file) causes `GitFailed`;
   * the caller delivers empty content in that case.
   */
  async showFile(rev: string, path: string, options: CallOptions = {}): Promise<Buffer> {
    return this.runner.run(showFileArgs(rev, path), runOptions(options, this.root));
  }

  /**
   * The tool `git difftool` starts without `--tool` (see `configuredDiffTool` in gitArgs.ts),
   * `undefined` if none is configured.
   */
  async configuredDiffTool(options: CallOptions = {}): Promise<string | undefined> {
    let out: string;
    try {
      out = await this.text(configuredDiffToolArgs(), options);
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) {
        return undefined;
      }
      throw error;
    }
    // `key\nvalue\0` per entry, keys in lower case; the last value of a key wins.
    const config = new Map<string, string>();
    for (const entry of out.split('\0').filter((e) => e !== '')) {
      const [key = '', ...value] = entry.split('\n');
      // A boolean without value is true.
      config.set(key, value.length === 0 ? 'true' : value.join('\n').trim());
    }
    const gui = isGuiDefault(config.get('difftool.guidefault'));
    const keys = [...(gui ? ['diff.guitool', 'merge.guitool'] : []), 'diff.tool', 'merge.tool'];
    return keys.map((key) => config.get(key)).find((tool) => tool !== undefined && tool !== '');
  }

  /** Names of the diff tools that the Git configuration defines (`difftool.<name>.cmd|path`, or `mergetool`). */
  async definedDiffTools(options: CallOptions = {}): Promise<string[]> {
    try {
      const out = await this.text(definedDiffToolsArgs(), options);
      // Only the name between the dots keeps its case, and it can contain dots.
      const names = out.split('\0').filter((key) => key !== '');
      return [...new Set(names.map((key) => key.replace(/^[^.]*\.(.*)\.[^.]*$/s, '$1')))];
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) {
        return [];
      }
      throw error;
    }
  }

  /**
   * The file list of the "Working tree changes" row (SPEC F11): staged and unstaged changes
   * against HEAD, untracked files (`untracked: true`), conflicted files as `U`. Read-only: one
   * `git status`, which does not write the index (unlike a porcelain `git diff`).
   * Runs filters like `filesVsWorktree`, so call it in trusted repositories only.
   *
   * @param path only changes under this path (relative to the root)
   */
  async workingTreeFiles(path?: string, options: CallOptions = {}): Promise<FileChange[]> {
    return parseWorkingTreeStatus(await this.text(workingTreeStatusArgs(nonEmpty(path)), options));
  }

  /** HEAD as a commit and, unless detached, the branch it points to (SPEC F11.4). */
  async headState(options: CallOptions = {}): Promise<HeadState> {
    const [hash, branch] = await Promise.all([
      this.resolveCommit('HEAD', options),
      this.text(headRef(), options).then(
        (out) => out.trim() || undefined,
        (error: unknown) => {
          // Exit code 1: detached HEAD.
          if (error instanceof GitFailed && error.exitCode === 1) {
            return undefined;
          }
          throw error;
        },
      ),
    ]);
    return { hash, branch };
  }

  /** Branches, remote branches and tags that contain a commit (SPEC F13.4). */
  async containedIn(sha: string, options: CallOptions = {}): Promise<ContainedIn> {
    return parseContainedIn(await this.text(containedInArgs(sha), options));
  }

  /**
   * Resolves the input of "Go to…" (hash or prefix, branch, tag, `HEAD`) to a full commit hash;
   * `undefined` if unknown, ambiguous, not a commit or the input is empty or starts with `-`.
   */
  async resolveGoTo(input: string, options: CallOptions = {}): Promise<string | undefined> {
    const text = input.trim();
    if (text === '' || text.startsWith('-') || text.includes('\0')) {
      return undefined;
    }
    return this.resolveCommit(text, options);
  }

  /** Full hash of a revision (prefix or ref) if it is a commit; otherwise `undefined`. */
  private async resolveCommit(rev: string, options: CallOptions): Promise<string | undefined> {
    try {
      const hash = decode(
        await this.runner.run(revParseCommit(rev), runOptions(options, this.root)),
      ).trim();
      return hash.length > 0 ? hash : undefined;
    } catch (error) {
      // Exit code 1: unknown revision (`--quiet`). Ambiguous prefixes also count as "not found".
      // Timeouts and killed processes (exit code null) are real errors and are rethrown.
      if (error instanceof GitFailed && error.exitCode !== null) {
        return undefined;
      }
      throw error;
    }
  }

  /** File list with binary files marked (a second call, `--name-status` does not tell). */
  private async files(
    nameStatus: readonly string[],
    numstat: readonly string[],
    options: CallOptions,
  ): Promise<FileChange[]> {
    const [status, counts] = await Promise.all([
      this.text(nameStatus, options),
      this.text(numstat, options),
    ]);
    const binary = parseBinaryPaths(counts);
    return parseNameStatus(status).map((file) =>
      binary.has(file.path) ? { ...file, binary: true } : file,
    );
  }

  private async text(
    args: readonly string[],
    options: CallOptions,
    input?: string,
  ): Promise<string> {
    const run = runOptions(options, this.root);
    return decode(await this.runner.run(args, input === undefined ? run : { ...run, input }));
  }
}

function nonEmpty(path: string | undefined): string | undefined {
  return path === undefined || path.length === 0 ? undefined : path;
}

function runOptions(options: CallOptions, cwd: string): RunOptions {
  const result: RunOptions = { cwd };
  if (options.signal !== undefined) {
    result.signal = options.signal;
  }
  if (options.timeoutMs !== undefined) {
    result.timeoutMs = options.timeoutMs;
  }
  return result;
}
