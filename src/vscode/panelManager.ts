// One log view per (repo, path) (SPEC F2.1, F2.2). No runtime `vscode` import: the panel is
// created by a factory (extension.ts), so the bookkeeping is testable with Vitest.
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import type { ToHost, ToWebview } from '../shared/protocol';
import type { Commit, DisplayChange, DisplayOptions, ViewOptions } from '../shared/types';
import { applyDisplayChange, normalizeDisplay, sameDisplay } from '../core/displayOptions';
import type { GitService, LogStream } from '../core/gitService';
import type { LaunchRequest } from '../core/launchRequest';
import { normalizeView } from '../core/logFilter';
import { describeError } from '../core/repository';
import type { HistorianConfig } from './config';
import {
  LogPanel,
  type CommitQuery,
  type CommitSource,
  type DeliveredCommit,
  type GoToHost,
  type PanelWebview,
  type RepoState,
  type WebviewAssets,
} from './logPanel';

/** A webview panel, as far as the manager needs it. */
export interface PanelHandle {
  webview: PanelWebview;
  assets: WebviewAssets;
  reveal(): void;
  /** Whether this is the active editor (the one with the focus in its group). */
  readonly active: boolean;
  /** It took the place of a tab without a host (`OrphanedLogs`) and stays there. */
  readonly inPlace?: boolean;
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
  /** Reads the list again. */
  reload(): Promise<void>;
  /** Whether the list has the row "Working tree changes" (SPEC F11). */
  workingTree(): boolean;
}

/** What is stored: the options, and which write of which window it was. */
export interface StampedDisplay extends DisplayOptions {
  writer: string;
  write: number;
}

export interface PanelManagerDeps {
  createPanel(title: string): PanelHandle;
  createService(repo: string): GitService;
  /** Read for every new panel, and for the language of the dates whenever a page starts. */
  config(): HistorianConfig;
  /** Whether the repository is trusted; without it the log has no row "Working tree changes". */
  isTrusted?: (repo: string) => boolean;
  /** Whether writing actions are allowed in this repository. */
  canWrite?: (repo: string) => boolean;
  repoState?: (repo: string) => Promise<RepoState>;
  /** Messages that LogPanel does not handle (selection, diffs, copy, writing actions). */
  onUnhandled?: (message: ToHost, session: LogSession) => void;
  /** View options stored for a repository (SPEC F10), possibly partial or outdated. */
  loadView?: (repo: string) => Partial<ViewOptions> | undefined;
  storeView?: (repo: string, view: ViewOptions) => void;
  /**
   * The stored display options (SPEC F19.6), for all repositories; validated here. Read again each
   * time, because another window can change them.
   */
  loadDisplay?: () => unknown;
  storeDisplay?: (display: StampedDisplay) => void;
  /** "Select…" of the branch filter of a panel (see `LogPanelOptions.pickRefs`). */
  pickRefs?: (
    repo: string,
    selected: readonly string[],
    panel: PanelHandle,
  ) => Promise<string[] | undefined>;
  /** "Go to…" of a panel (SPEC F13.3). */
  goTo?: (repo: string, panel: PanelHandle) => GoToHost;
  /** A view was opened or closed; not called while all are closed by `dispose`. */
  onOpenChanged?: (open: LaunchRequest[]) => void;
}

/** `Log: <repo-name>` or `Log: <file>` (SPEC F2.1). */
export function panelTitle(request: LaunchRequest): string {
  return `Log: ${basename(request.path ?? request.repo)}`;
}

/**
 * A paused `git log` keeps its walk in memory (hundreds of MB in a very large repository);
 * it is stopped when nothing is read for this long. The next block then starts a new walk.
 */
export const LOG_IDLE_MS = 2 * 60_000;

/**
 * Connects a GitService to the log view; errors are worded for the user.
 *
 * The blocks of one list are read from one running `git log` (`GitService.openLog`), so that the
 * history is walked once. A request that does not continue it (new list, other query) stops it
 * and starts another one with `--skip`.
 */
export function createCommitSource(
  service: GitService,
  signal?: AbortSignal,
  idleMs: number = LOG_IDLE_MS,
): CommitSource {
  const run = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw new Error(describeError(error, service.root), { cause: error });
    }
  };

  interface Walk {
    key: string;
    /** Commits read or skipped so far. */
    position: number;
    log: LogStream;
    idle?: ReturnType<typeof setTimeout>;
  }
  let walk: Walk | undefined;
  const stop = (): void => {
    clearTimeout(walk?.idle);
    walk?.log.close();
    walk = undefined;
  };
  signal?.addEventListener('abort', stop, { once: true });

  // `--since-as-filter` needs Git 2.37; older versions get `--since` (DESIGN "Git calls").
  const withSince = async (query: CommitQuery): Promise<CommitQuery> =>
    query.view?.since === undefined
      ? query
      : {
          ...query,
          view: { ...query.view, sinceAsFilter: await service.supportsSinceAsFilter({ signal }) },
        };

  const read = async (original: CommitQuery): Promise<Commit[]> => {
    const query = await withSince(original);
    const { skip, maxCount, ...rest } = query;
    const key = JSON.stringify(rest);
    // `skip === 0` is a new list, also with the same query: the refs may have changed.
    if (walk === undefined || skip === 0 || walk.key !== key || walk.position !== skip) {
      stop();
      walk = { key, position: skip, log: service.openLog({ ...rest, skip }, { signal }) };
    }
    const current = walk;
    clearTimeout(current.idle);
    try {
      const commits = await current.log.read(maxCount);
      current.position += commits.length;
      if (walk === current) {
        if (commits.length < maxCount) {
          stop();
        } else {
          current.idle = setTimeout(stop, idleMs);
          current.idle.unref?.();
        }
      }
      return commits;
    } catch (error) {
      if (walk === current) {
        stop();
      }
      throw error;
    }
  };

  return {
    loadCommits: (query) => run(() => read(query)),
    preview: (query) =>
      run(async () =>
        service.loadBlock({ ...(await withSince(query)), topoOrder: false }, { signal }),
      ),
    snapshot: (filter) => run(() => service.scopeStarts(filter, { signal })),
    findCommit: (revision, path) => run(() => service.findCommit(revision, path, { signal })),
    resolve: (input) => run(() => service.resolveGoTo(input, { signal })),
    cancel: stop,
  };
}

export class PanelManager {
  private readonly panels = new Map<string, PanelHandle>();
  private readonly requests = new Map<string, LaunchRequest>();
  private readonly logs = new Set<LogPanel>();
  /** The display options that the views of this window show. */
  private display: DisplayOptions | undefined;
  /** Marks what this window stores (see `storedDisplay`). */
  private readonly writer = randomBytes(8).toString('hex');
  private writes = 0;
  private disposing = false;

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
    const { onUnhandled, isTrusted } = this.deps;
    // One object per view: handlers may keep state for it.
    const session: LogSession = {
      repo,
      path,
      service,
      webview: panel.webview,
      signal: abort.signal,
      commit: (hash) => logPanel.commit(hash),
      reload: () => logPanel.reload(),
      workingTree: () => logPanel.hasWorkingTree(),
    };
    const logPanel: LogPanel = new LogPanel({
      webview: panel.webview,
      assets: panel.assets,
      source: createCommitSource(service, abort.signal),
      repoName: basename(repo),
      path,
      pageSize: config.pageSize,
      canWrite: this.deps.canWrite && (() => this.deps.canWrite?.(repo) === true),
      repoState: this.deps.repoState && (async () => this.deps.repoState!(repo)),
      onUnhandled: onUnhandled && ((message) => onUnhandled(message, session)),
      view: normalizeView(this.deps.loadView?.(repo)),
      workingTree: isTrusted && {
        trusted: () => isTrusted(repo),
        head: () => service.headState({ signal: abort.signal }),
        hasChanges: async (changed) =>
          (await service.workingTreeFiles(changed, { signal: abort.signal })).length > 0,
      },
      onViewChanged: (view) => this.deps.storeView?.(repo, view),
      display: () => this.loadDisplay(logPanel),
      dateLanguage: () => {
        const { language } = this.deps.config();
        return language === 'auto' ? undefined : language;
      },
      onDisplayChanged: (change) => this.changeDisplay(change, logPanel),
      goTo: this.deps.goTo && this.deps.goTo(repo, panel),
      pickRefs: this.deps.pickRefs && ((selected) => this.deps.pickRefs!(repo, selected, panel)),
      // Not before: a webview that is moved while it still loads stays blank in the new window.
      onReady:
        config.openInNewWindow && panel.inPlace !== true
          ? () => {
              // The command moves the active editor; another one may have been opened meanwhile.
              panel.reveal();
              void panel.moveToNewWindow();
            }
          : undefined,
    });
    this.panels.set(key, panel);
    this.requests.set(key, path === undefined ? { repo } : { repo, path });
    this.logs.add(logPanel);
    panel.onDidDispose(() => {
      this.panels.delete(key);
      this.requests.delete(key);
      this.logs.delete(logPanel);
      logPanel.dispose();
      abort.abort();
      this.reportOpen();
    });
    this.reportOpen();
  }

  /** The stored options for a page that starts; the other views follow if they were outdated. */
  private loadDisplay(reader: LogPanel): DisplayOptions {
    const display = this.storedDisplay();
    if (this.isOutdated(display)) {
      this.showDisplay(display, reader);
    }
    return display;
  }

  /**
   * Stores the change of one view. That view shows it already, so it gets an answer only if another
   * window had changed something else.
   */
  private changeDisplay(change: DisplayChange, sender: LogPanel): void {
    const stored = this.storedDisplay();
    const display = applyDisplayChange(stored, change);
    this.deps.storeDisplay?.({ ...display, writer: this.writer, write: ++this.writes });
    this.showDisplay(display, this.isOutdated(stored) ? undefined : sender);
  }

  /**
   * The stored options. VS Code reports every write back to the window that made it, late and one
   * after the other, and until then `globalState` can return an older one of them. Taken for a
   * change of another window, it would undo what was chosen since; this window knows better.
   */
  private storedDisplay(): DisplayOptions {
    const stored = this.deps.loadDisplay?.() as Partial<StampedDisplay> | null | undefined;
    const outdated = stored?.writer === this.writer && stored.write !== this.writes;
    return outdated && this.display !== undefined ? this.display : normalizeDisplay(stored);
  }

  private isOutdated(stored: DisplayOptions): boolean {
    return this.display === undefined || !sameDisplay(this.display, stored);
  }

  private showDisplay(display: DisplayOptions, except: LogPanel | undefined): void {
    this.display = display;
    for (const log of this.logs) {
      if (log !== except) {
        log.showDisplay(display);
      }
    }
  }

  private reportOpen(): void {
    if (!this.disposing) {
      this.deps.onOpenChanged?.([...this.requests.values()]);
    }
  }

  /** Sends `Alt+Left`/`Alt+Right` to the active view; without one nothing happens. */
  navigateHistory(direction: 'back' | 'forward'): void {
    const panel = [...this.panels.values()].find((p) => p.active);
    void panel?.webview.postMessage({ type: 'navigateHistory', direction } satisfies ToWebview);
  }

  /** Loads the pages of all views again, after the language was changed (SPEC F21.4). */
  reloadPages(): void {
    for (const log of this.logs) {
      log.reloadPage();
    }
  }

  /** Whether a view of this repository is open. */
  hasRepo(repo: string): boolean {
    return [...this.panels.keys()].some((key) => key.startsWith(`${repo}\0`));
  }

  /** Closes all views. */
  dispose(): void {
    this.disposing = true;
    for (const panel of [...this.panels.values()]) {
      panel.dispose();
    }
  }
}
