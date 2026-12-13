// Start of the log view from commands, the URI handler and stored requests (SPEC F1, DESIGN
// "Start flow"). No runtime `vscode` import: the editor is passed in as `LaunchHost`.
import type { Runner } from '../core/exec';
import { NotARepository } from '../core/exec';
import {
  parseLaunchUri,
  PENDING_STATE_KEY,
  takePending,
  workspaceContains,
  type LaunchRequest,
  type PendingLaunch,
} from '../core/launchRequest';
import { describeError, locateTarget, realPath, resolveRequest } from '../core/repository';

/** What the service needs from the editor. */
export interface LaunchHost {
  /** `context.globalState`. */
  state: {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void>;
  };
  /** Paths of the local workspace folders of this window. */
  workspaceFolders(): string[];
  openFolderInNewWindow(path: string): PromiseLike<unknown>;
  /** Shows the log view for a resolved request. */
  showPanel(request: LaunchRequest): PromiseLike<void>;
  showError(message: string): void;
}

export class LaunchService {
  constructor(
    private readonly host: LaunchHost,
    private readonly runner: Runner,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * `historian.showLog`: the repository of the active file, otherwise of the first workspace
   * folder that is in one.
   */
  async showLog(activeFile?: string): Promise<void> {
    const candidates = [
      ...(activeFile === undefined ? [] : [activeFile]),
      ...this.host.workspaceFolders(),
    ];
    if (candidates.length === 0) {
      this.host.showError('Open a folder or file of a Git repository to show its log.');
      return;
    }
    for (const [index, candidate] of candidates.entries()) {
      try {
        const { repo } = await locateTarget(candidate, this.runner);
        await this.host.showPanel({ repo });
        return;
      } catch (error) {
        if (!(error instanceof NotARepository) || index === candidates.length - 1) {
          this.report(error, candidate);
          return;
        }
      }
    }
  }

  /** `historian.showFileLog`: the history of one file or folder. */
  async showFileLog(target: string | undefined): Promise<void> {
    if (target === undefined) {
      this.host.showError('Select a local file or folder to show its log.');
      return;
    }
    try {
      await this.host.showPanel(await locateTarget(target, this.runner));
    } catch (error) {
      this.report(error, target);
    }
  }

  /**
   * URI `…/log?repo=…&path=…` (SPEC F1.3): shows the log here if the repository is open in this
   * window, otherwise stores the request and opens the folder in a new window.
   *
   * @param uriPath `uri.path`
   * @param query `uri.query`
   */
  async handleUri(uriPath: string, query: string): Promise<void> {
    if (uriPath !== '/log') {
      this.host.showError(`Historian does not know the link "${uriPath}".`);
      return;
    }
    const parsed = parseLaunchUri(query);
    if (parsed instanceof Error) {
      this.host.showError(parsed.message);
      return;
    }
    try {
      const request = await resolveRequest(parsed, this.runner);
      if (workspaceContains(this.realFolders(), request.repo)) {
        await this.host.showPanel(request);
        return;
      }
      const pending: PendingLaunch = { ...request, createdAt: this.now() };
      await this.host.state.update(PENDING_STATE_KEY, pending);
      await this.host.openFolderInNewWindow(request.repo);
    } catch (error) {
      this.report(error, parsed.repo);
    }
  }

  /** Executes a stored request that is meant for this window (on activation and focus). */
  async checkPending(): Promise<void> {
    let location = '';
    try {
      const { request, discard } = takePending(
        this.host.state.get(PENDING_STATE_KEY),
        this.now(),
        this.realFolders(),
      );
      // Delete before the first `await`, so that a concurrent check does not see it again.
      const deleted = discard ? this.host.state.update(PENDING_STATE_KEY, undefined) : undefined;
      await deleted;
      if (request !== undefined) {
        location = request.repo;
        await this.host.showPanel(await resolveRequest(request, this.runner));
      }
    } catch (error) {
      this.report(error, location);
    }
  }

  private realFolders(): string[] {
    return this.host.workspaceFolders().map(realPath);
  }

  private report(error: unknown, location: string): void {
    this.host.showError(describeError(error, location));
  }
}
