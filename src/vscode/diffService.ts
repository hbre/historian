// Internal diffs (vscode.diff) and external diffs (git difftool), SPEC F3/F4. No runtime `vscode`
// import: the editor is passed in as `DiffHost`. The callers pass only validated revisions and
// files of a delivered file list.
import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { EMPTY_REF, type ContentTarget } from '../core/contentUri';
import {
  difftoolDir,
  difftoolFile,
  EMPTY_TREE,
  EMPTY_TREE_SHA256,
  WORKTREE,
} from '../core/gitArgs';
import type { GitService } from '../core/gitService';
import type { FileChange } from '../shared/types';
import type { HistorianConfig } from './config';
import { RESTRICTED_REASON } from './trust';

/** One side of an internal diff: a revision (`historian-git:`) or a file of the working tree. */
export type DiffSide = ({ kind: 'git' } & ContentTarget) | { kind: 'file'; fsPath: string };

export interface DiffHost {
  isTrusted(repo: string): boolean;
  /** Read for every diff. */
  config(): HistorianConfig;
  openDiff(left: DiffSide, right: DiffSide, title: string): PromiseLike<unknown>;
  openDocument(side: DiffSide): PromiseLike<unknown>;
  /** `git <args>` as a detached process in `cwd` (see core/externalGit.ts). */
  launch(args: string[], cwd: string, onError: (message: string) => void): void;
  showError(message: string): void;
  /** Hint that no external tool is configured, with a link to the setting. */
  showMissingTool(): void;
  /** Something that Restricted Mode does not allow, with a link to Workspace Trust. */
  showRestricted(message: string): void;
}

/** A file of a comparison; `left` and `right` as in the `files` message. */
export interface FileComparison {
  left: string;
  right: string;
  file: FileChange;
}

/**
 * Tool names that are safe for `--tool=`: Git's mergetool scripts read a file named after the
 * tool, so a name must not contain a path.
 */
const TOOL_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;

function isEmptyTree(revision: string): boolean {
  return revision === EMPTY_TREE || revision === EMPTY_TREE_SHA256;
}

/** Label of a revision in the title of the diff editor. */
function label(revision: string): string {
  if (revision === WORKTREE) {
    return 'working tree';
  }
  if (isEmptyTree(revision)) {
    return 'empty';
  }
  return revision.endsWith('^1') ? `${revision.slice(0, 7)}^1` : revision.slice(0, 7);
}

/** For `stat`: a missing entry is `undefined`, any other error stays one. */
export function missingAsUndefined(error: unknown): undefined {
  const { code } = error as NodeJS.ErrnoException;
  if (code !== 'ENOENT' && code !== 'ENOTDIR') {
    throw error;
  }
  return undefined;
}

export class DiffService {
  constructor(private readonly host: DiffHost) {}

  /** `vscode.diff` of one file. */
  async internal(repo: string, comparison: FileComparison): Promise<void> {
    const { left, right, file } = comparison;
    const empty = (path: string): DiffSide => ({ kind: 'git', repo, ref: EMPTY_REF, path });
    const oldPath = file.oldPath ?? file.path;
    const leftSide: DiffSide =
      file.status === 'A' || isEmptyTree(left)
        ? empty(oldPath)
        : { kind: 'git', repo, ref: left, path: oldPath };
    let rightSide: DiffSide;
    if (file.status === 'D') {
      rightSide = empty(file.path);
    } else if (right === WORKTREE) {
      const side = await this.worktreeSide(repo, file.path);
      if (side === undefined) {
        return;
      }
      rightSide = side;
    } else {
      rightSide = { kind: 'git', repo, ref: right, path: file.path };
    }
    const title = `${basename(file.path)} (${label(left)} ↔ ${label(right)})`;
    await this.host.openDiff(leftSide, rightSide, title);
  }

  /** The file as it is on the right side of the comparison (SPEC F3.3). */
  async openFile(repo: string, right: string, file: FileChange): Promise<void> {
    if (file.status === 'D') {
      this.host.showError(`"${file.path}" was deleted and does not exist in this version.`);
      return;
    }
    const side: DiffSide | undefined =
      right === WORKTREE
        ? await this.worktreeSide(repo, file.path)
        : { kind: 'git', repo, ref: right, path: file.path };
    if (side !== undefined) {
      await this.host.openDocument(side);
    }
  }

  /** `git difftool` of one file, or of all files (`--dir-diff`) without `file`. */
  async external(
    service: GitService,
    comparison: { left: string; right: string; file?: FileChange },
    signal?: AbortSignal,
  ): Promise<void> {
    // difftool runs commands from the repository configuration.
    if (!this.host.isTrusted(service.root)) {
      this.host.showRestricted(`The external diff tool is not available ${RESTRICTED_REASON}`);
      return;
    }
    const tool = this.host.config().externalDiffTool;
    if (tool === '') {
      if ((await service.configuredDiffTool({ signal })) === undefined) {
        this.host.showMissingTool();
        return;
      }
    } else if (!TOOL_NAME_RE.test(tool)) {
      this.host.showError(`"${tool}" is not a valid diff tool name.`);
      return;
    }
    const { left, right, file } = comparison;
    const args =
      file === undefined
        ? difftoolDir(left, right, tool)
        : difftoolFile(left, right, file.path, { tool, oldPath: file.oldPath });
    this.host.launch(args, service.root, (message) =>
      this.host.showError(`External diff failed: ${message}`),
    );
  }

  /** The working tree file, empty if it is gone; `undefined` for a folder (submodule). */
  private async worktreeSide(repo: string, path: string): Promise<DiffSide | undefined> {
    const fsPath = join(repo, path);
    const entry = await stat(fsPath).catch(missingAsUndefined);
    if (entry === undefined) {
      return { kind: 'git', repo, ref: EMPTY_REF, path };
    }
    if (entry.isDirectory()) {
      this.host.showError(`"${path}" is a folder (submodule); there is no file to show.`);
      return undefined;
    }
    return { kind: 'file', fsPath };
  }
}
