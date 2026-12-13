// GitActions: the writing actions of one repository (DESIGN "Writing actions", SPEC F6 to F8).
//
// Decisions:
// - `core` decides (what is merged, what needs confirmation); the VS Code side only asks and
//   reports. No `vscode` import.
// - Reads use the argument lists of gitArgs.ts, writes those of gitWriteArgs.ts.
// - Every action reads the current state itself and does not trust what the view showed.

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import { branchRefs, checkBranchName, remoteNames, worktreeList } from './gitArgs';
import { ActionError } from './actionErrors';
import { WRITE_TIMEOUT_MS } from './gitWriteArgs';
import {
  parseBranchRefs,
  parseRemoteNames,
  parseWorktrees,
  type RefEntry,
  type Worktree,
} from './repoParsers';

export * from './actionErrors';

/** Real path, or the absolute path if it does not exist. */
export function samePath(a: string, b: string): boolean {
  return realPathOrSelf(a) === realPathOrSelf(b);
}

function realPathOrSelf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export class GitActions {
  /**
   * @param root work tree of the view (cwd of all calls); may be a linked worktree
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    private readonly runner: Runner = createExecRunner(),
  ) {}

  /** Local branches, remote-tracking branches and tags. */
  async refs(): Promise<RefEntry[]> {
    return parseBranchRefs(await this.read(branchRefs()));
  }

  async remotes(): Promise<string[]> {
    return parseRemoteNames(await this.read(remoteNames()));
  }

  /** All worktrees, the main worktree first. */
  async worktrees(): Promise<Worktree[]> {
    try {
      return parseWorktrees(await this.read(worktreeList()), '\0');
    } catch (error) {
      // Git < 2.36 does not know `-z` (usage error).
      if (!(error instanceof GitFailed && error.exitCode === 129)) {
        throw error;
      }
      return parseWorktrees(await this.read(worktreeList(false)), '\n');
    }
  }

  /**
   * Rejects what Git would not accept as a new branch name, and what it would expand (`@{-1}`).
   */
  async assertNewBranchName(name: string): Promise<void> {
    const invalid = new ActionError(`"${name}" is not a valid branch name.`);
    if (name === '' || name.startsWith('-') || name.includes('@{') || name === 'HEAD') {
      throw invalid;
    }
    try {
      await this.read(checkBranchName(name));
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode !== null) throw invalid;
      throw error;
    }
    if ((await this.refs()).some((ref) => ref.kind === 'local' && ref.name === name)) {
      throw new ActionError(`A branch named "${name}" already exists.`);
    }
  }

  /** A read-only call. */
  private async read(args: readonly string[], options: RunOptions = {}): Promise<string> {
    return (await this.runner.run(args, { cwd: this.root, ...options })).toString('utf8');
  }

  /** A writing call, with the longer timeout. */
  private async write(args: readonly string[], cwd = this.root): Promise<string> {
    const out = await this.runner.run(args, { cwd, timeoutMs: WRITE_TIMEOUT_MS });
    return out.toString('utf8');
  }
}
