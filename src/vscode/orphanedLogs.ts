// Log tabs without an extension host (DESIGN "Restart of the extension host"). VS Code restarts the
// host when Workspace Trust is revoked; the webviews of the old host stay open, but nothing answers
// them any more, and the new host cannot take them over. So the open logs are remembered, and the
// new host puts a new log in the place of each such tab. No runtime `vscode` import.
import type { LaunchRequest } from '../core/launchRequest';

/** A tab with a log view, of this host or of an earlier one. */
export interface LogTab {
  /** The title of the panel (`panelTitle`); VS Code tells nothing else about a webview tab. */
  title: string;
  /** The tab is the visible one of its group. */
  visible: boolean;
  /** Its group has the focus. */
  focused: boolean;
  viewColumn: number;
  close(): PromiseLike<unknown>;
}

export interface OrphanedLogsHost {
  tabs(): LogTab[];
  /** The logs that were open last, as `store` got them; not trusted to be well-formed. */
  load(): unknown;
  store(requests: LaunchRequest[]): void;
  titleOf(request: LaunchRequest): string;
  /** Opens the log; has to create its panel with `takePlace`. */
  show(request: LaunchRequest): PromiseLike<void>;
}

/** Where the new panel belongs. */
export interface Place {
  viewColumn: number;
  preserveFocus: boolean;
}

function isRequest(value: unknown): value is LaunchRequest {
  if (typeof value !== 'object' || value === null) return false;
  const { repo, path } = value as Record<string, unknown>;
  return typeof repo === 'string' && (path === undefined || typeof path === 'string');
}

/**
 * A title never belongs to a panel of this host and to an orphaned tab at the same time: a new
 * panel takes the place of the orphaned tabs with its title. So every other log tab is orphaned.
 */
export class OrphanedLogs {
  /** Titles of the panels of this host, with their number. */
  private readonly own = new Map<string, number>();
  /** The logs of the earlier host that have not been replaced yet. */
  private earlier: LaunchRequest[];

  constructor(private readonly host: OrphanedLogsHost) {
    const stored = host.load();
    this.earlier = Array.isArray(stored) ? stored.filter(isRequest) : [];
  }

  /**
   * Announces a new panel of this host and closes the orphaned tabs with its title. Returns the
   * place of the first one, `undefined` if there is none.
   */
  takePlace(title: string): Place | undefined {
    const tabs = this.orphans().filter((tab) => tab.title === title);
    this.own.set(title, (this.own.get(title) ?? 0) + 1);
    this.earlier = this.earlier.filter((request) => this.host.titleOf(request) !== title);
    const tab = tabs.find((candidate) => candidate.visible) ?? tabs[0];
    tabs.forEach(close);
    return tab && { viewColumn: tab.viewColumn, preserveFocus: !tab.focused };
  }

  /** A panel of this host was closed. */
  closed(title: string): void {
    const left = (this.own.get(title) ?? 0) - 1;
    if (left > 0) {
      this.own.set(title, left);
    } else {
      this.own.delete(title);
    }
  }

  /** Remembers the open logs of this host, and those that still wait for their replacement. */
  remember(open: readonly LaunchRequest[]): void {
    const titles = new Set(this.orphans().map((tab) => tab.title));
    const waiting = this.earlier.filter((request) => titles.has(this.host.titleOf(request)));
    this.host.store([...open, ...waiting]);
  }

  /**
   * Replaces the orphaned tabs that are visible; the others follow when they are selected, because
   * a new panel always comes to the front of its group. A tab whose log is not known for sure (two
   * repositories of the same name) is closed instead.
   */
  async replaceVisible(): Promise<void> {
    for (const tab of this.orphans().filter((candidate) => candidate.visible)) {
      // Replaced meanwhile by the one before it.
      if (this.own.has(tab.title)) continue;
      const requests = this.earlier.filter((r) => this.host.titleOf(r) === tab.title);
      const [request] = requests;
      if (request !== undefined && requests.length === 1) {
        await this.host.show(request);
      } else {
        close(tab);
      }
    }
  }

  private orphans(): LogTab[] {
    return this.host.tabs().filter((tab) => !this.own.has(tab.title));
  }
}

/** The tab may be gone already; then there is nothing to close. */
function close(tab: LogTab): void {
  void tab.close().then(undefined, () => undefined);
}
