// One log view per (repo, path) (SPEC F2.1, F2.2). No runtime `vscode` import: the panel is
// created by a factory (extension.ts), so the bookkeeping is testable with Vitest.
import { basename } from 'node:path';
import type { ToHost } from '../shared/protocol';
import type { GitService } from '../core/gitService';
import type { LaunchRequest } from '../core/launchRequest';
import { describeError } from '../core/repository';
import type { HistorianConfig } from './config';
import {
  LogPanel,
  type CommitSource,
  type DeliveredCommit,
  type PanelWebview,
  type WebviewAssets,
} from './logPanel';

/** A webview panel, as far as the manager needs it. */
export interface PanelHandle {
  webview: PanelWebview;
  assets: WebviewAssets;
  reveal(): void;
  /** Moves the panel, which must be the active editor, into its own window. */
  moveToNewWindow(): PromiseLike<unknown>;
  onDidDispose(listener: () => void): unknown;
  dispose(): void;
}

/** What a handler of further webview messages needs to know about its view. */
export interface LogSession {
  repo: string;
  path?: string;
  service: GitService;
  webview: PanelWebview;
  /** Aborted when the panel is closed. */
  signal: AbortSignal;
  /** A commit of the list that the webview currently has (validation of its messages). */
  commit(hash: string): DeliveredCommit | undefined;
}

export interface PanelManagerDeps {
  createPanel(title: string): PanelHandle;
  createService(repo: string): GitService;
  /** Read for every new panel. */
  config(): HistorianConfig;
  /** Messages that LogPanel does not handle (selection, diffs, copy). */
  onUnhandled?: (message: ToHost, session: LogSession) => void;
}

/** `Log: <repo-name>` or `Log: <file>` (SPEC F2.1). */
export function panelTitle(request: LaunchRequest): string {
  return `Log: ${basename(request.path ?? request.repo)}`;
}

/** Connects a GitService to the log view; errors are worded for the user. */
export function createCommitSource(service: GitService, signal?: AbortSignal): CommitSource {
  const run = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw new Error(describeError(error, service.root), { cause: error });
    }
  };
  return {
    loadCommits: (query) => run(() => service.loadBlock(query, { signal })),
    snapshot: (allBranches) => run(() => service.startPoints(allBranches, { signal })),
    findCommit: (revision, path) => run(() => service.findCommit(revision, path, { signal })),
  };
}

export class PanelManager {
  private readonly panels = new Map<string, PanelHandle>();

  constructor(private readonly deps: PanelManagerDeps) {}

  /**
   * Focuses the view of this repo and path, or creates it.
   *
   * @param request with the real repository root (see `resolveRequest`)
   */
  async show(request: LaunchRequest): Promise<void> {
    const { repo, path } = request;
    const key = `${repo}\0${path ?? ''}`;
    const existing = this.panels.get(key);
    if (existing !== undefined) {
      existing.reveal();
      return;
    }

    const config = this.deps.config();
    const service = this.deps.createService(repo);
    const panel = this.deps.createPanel(panelTitle(request));
    const abort = new AbortController();
    const { onUnhandled } = this.deps;
    // One object per view: handlers may keep state for it.
    const session: LogSession = {
      repo,
      path,
      service,
      webview: panel.webview,
      signal: abort.signal,
      commit: (hash) => logPanel.commit(hash),
    };
    const logPanel: LogPanel = new LogPanel({
      webview: panel.webview,
      assets: panel.assets,
      source: createCommitSource(service, abort.signal),
      repoName: basename(repo),
      path,
      pageSize: config.pageSize,
      onUnhandled: onUnhandled && ((message) => onUnhandled(message, session)),
    });
    this.panels.set(key, panel);
    panel.onDidDispose(() => {
      this.panels.delete(key);
      logPanel.dispose();
      abort.abort();
    });
    if (config.openInNewWindow) {
      await panel.moveToNewWindow();
    }
  }

  /** Whether a view of this repository is open. */
  hasRepo(repo: string): boolean {
    return [...this.panels.keys()].some((key) => key.startsWith(`${repo}\0`));
  }

  /** Closes all views. */
  dispose(): void {
    for (const panel of [...this.panels.values()]) {
      panel.dispose();
    }
  }
}
