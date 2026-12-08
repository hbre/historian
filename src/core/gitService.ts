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
// - Empty repository (no commits): `loadCommits` returns `[]` instead of an error.
// - `configuredDiffTool` returns `undefined` if `diff.tool` is not set (exit code 1).

import type { Commit, CommitDetails, FileChange } from '../shared/types';
import { parseNameStatus } from './diffTreeParser';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import {
  commitDetails as commitDetailsArgs,
  configuredDiffTool as configuredDiffToolArgs,
  filesBetween as filesBetweenArgs,
  filesOfCommit as filesOfCommitArgs,
  filesVsWorktree as filesVsWorktreeArgs,
  logBlock,
  revParseCommit,
  revParseToplevel,
  showFile as showFileArgs,
} from './gitArgs';
import { parseCommitDetails, parseLog } from './logParser';

export interface CallOptions {
  /** Cancellation of the Git call. */
  signal?: AbortSignal;
  /** Timeout in milliseconds (default see `exec.ts`). */
  timeoutMs?: number;
}

/** Interpretation of the search field of the log view. */
export interface SearchQuery {
  /** Text for `--grep` (message). */
  grep?: string;
  /** Text for `--author`. */
  author?: string;
  /** Lowercase hash prefix (4–40 hex characters) that is additionally searched as a revision. */
  revision?: string;
}

const HASH_PREFIX_RE = /^[0-9a-f]{4,40}$/i;
const AUTHOR_PREFIX_RE = /^author:/i;
// Git's wording for an unborn HEAD differs between versions ("ambiguous argument", "bad revision", …).
const EMPTY_REPO_RE =
  /(?:bad|unknown) revision 'HEAD'|ambiguous argument 'HEAD'|does not have any commits yet/i;

/**
 * Splits the search text into the parts that are passed to `logBlock`.
 *
 * - `author:<q>` → `author` (empty `<q>` → no search)
 * - otherwise `grep` (fixed text, case-insensitive)
 * - a hash prefix (not in `author:` form) is additionally `revision`
 */
export function parseSearchQuery(query: string): SearchQuery {
  const text = query.trim();
  if (text.length === 0) {
    return {};
  }
  if (AUTHOR_PREFIX_RE.test(text)) {
    const author = text.replace(AUTHOR_PREFIX_RE, '').trim();
    return author.length > 0 ? { author } : {};
  }
  const result: SearchQuery = { grep: text };
  if (HASH_PREFIX_RE.test(text)) {
    result.revision = text.toLowerCase();
  }
  return result;
}

function decode(buffer: Buffer): string {
  return buffer.toString('utf8');
}

export class GitService {
  private readonly runner: Runner;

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
   * One block of the log (`logBlock`). Empty repository → `[]`.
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
    const pathArg = path === undefined || path.length === 0 ? undefined : path;
    const search = parseSearchQuery(query ?? '');
    let commits: Commit[];
    try {
      commits = parseLog(
        await this.text(
          logBlock({
            allBranches,
            skip,
            path: pathArg,
            grep: search.grep,
            author: search.author,
          }),
          options,
        ),
      );
    } catch (error) {
      if (error instanceof GitFailed && EMPTY_REPO_RE.test(error.stderr)) {
        return [];
      }
      throw error;
    }

    if (search.revision !== undefined && skip === 0) {
      const hash = await this.resolveCommit(search.revision, options);
      if (hash !== undefined) {
        const [hit] = parseLog(
          await this.text(
            logBlock({ allBranches: false, revision: hash, maxCount: 1, path: pathArg }),
            options,
          ),
        );
        if (hit !== undefined) {
          commits = [hit, ...commits.filter((c) => c.hash !== hit.hash)];
        }
      }
    }
    return commits;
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
    return parseNameStatus(await this.text(filesOfCommitArgs(sha, isMerge), options));
  }

  /** Files between two revisions (`filesBetween`), order `a` → `b`. */
  async filesBetween(a: string, b: string, options: CallOptions = {}): Promise<FileChange[]> {
    return parseNameStatus(await this.text(filesBetweenArgs(a, b), options));
  }

  /**
   * Files between a revision and the working tree (`filesVsWorktree`).
   * Untracked files are not included (not in the MVP). Note: this call reads the working tree
   * and may run clean filters configured in the repository (see DESIGN, Workspace Trust).
   */
  async filesVsWorktree(sha: string, options: CallOptions = {}): Promise<FileChange[]> {
    return parseNameStatus(await this.text(filesVsWorktreeArgs(sha), options));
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
   * Configured diff tool (`config --get diff.tool`), `undefined` if not set.
   */
  async configuredDiffTool(options: CallOptions = {}): Promise<string | undefined> {
    try {
      const value = decode(
        await this.runner.run(configuredDiffToolArgs(), runOptions(options, this.root)),
      ).trim();
      return value.length > 0 ? value : undefined;
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) {
        return undefined;
      }
      throw error;
    }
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

  private async text(args: readonly string[], options: CallOptions): Promise<string> {
    return decode(await this.runner.run(args, runOptions(options, this.root)));
  }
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
