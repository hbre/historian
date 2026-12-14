// Webview host of the log view (DESIGN "Architecture", "Message protocol").
//
// LogPanel routes the messages between the webview and the commit source, loads commits in
// blocks and computes the graph rows per block. It does not import `vscode` at runtime: the panel
// is passed in as `PanelWebview` (a subset of vscode.Webview), the commit source as
// `CommitSource` (backed by GitService). That keeps the routing testable with Vitest.
import { randomBytes } from 'node:crypto';
import type { RefAction, ToHost, ToWebview } from '../shared/protocol';
import type { ChangeStatus, Commit, FileChange, GraphRow, Ref, RefKind } from '../shared/types';
import { WEBVIEW_IDS as ids } from '../shared/webviewIds';
import { WORKTREE } from '../core/gitArgs';
import { createLayout, layoutBlock, type LayoutState } from '../core/graphLayout';
import { isFiltered, parseSearchQuery, type SearchSpec } from '../core/searchQuery';

/** Parameters of one block request. Matches `logBlock` in src/core/gitArgs.ts. */
export interface CommitQuery {
  /** Number of commits to skip (`--skip`). */
  skip: number;
  /** Block size (`--max-count`). */
  maxCount: number;
  /** `--all` instead of `HEAD`. */
  allBranches: boolean;
  /** Only commits touching this path (file log). */
  path?: string;
  /** Message search (`--grep`); never together with `author`. */
  grep?: string;
  /** Author search (`--author`); never together with `grep`. */
  author?: string;
  /** Snapshot of the start commits (`CommitSource.snapshot`) that all blocks of a list walk from. */
  starts?: readonly string[];
}

/**
 * Source of commits, backed by GitService (see panelManager.ts): `loadCommits` runs `logBlock`
 * and returns the parsed commits (`parseLog`). It must reject on errors.
 */
export interface CommitSource {
  loadCommits(query: CommitQuery): Promise<Commit[]>;
  /** The commits the log of this scope starts from now, taken for every new list. */
  snapshot?(allBranches: boolean): Promise<string[]>;
  /** The commit named by a hash prefix, `undefined` if there is none (for the search). */
  findCommit?(revision: string, path?: string): Promise<Commit | undefined>;
  /**
   * The block in date order, which Git delivers without walking the whole history first. Shown
   * while the first `--topo-order` block of a new list takes long.
   */
  preview?(query: CommitQuery): Promise<Commit[]>;
}

/** How long a new list waits for its first block before the preview is shown. */
export const PREVIEW_DELAY_MS = 300;

/** The part of vscode.Webview that LogPanel uses. */
export interface PanelWebview {
  html: string;
  readonly cspSource: string;
  postMessage(message: unknown): PromiseLike<boolean>;
  onDidReceiveMessage(listener: (message: unknown) => void): { dispose(): unknown };
}

/** A commit that was sent to the webview. */
export interface DeliveredCommit {
  /** Position in the list (newer commits come first, `--topo-order`). */
  index: number;
  /** The search hit that was put first, out of the Git order. */
  pinned: boolean;
  /** The ref badges of the row. */
  refs: readonly Ref[];
}

/** What the writing actions of a view depend on (DESIGN "Protocol and trust"). */
export interface RepoState {
  localBranches: string[];
  remotes: string[];
}

/** Resource URIs of the webview bundle, already converted with `asWebviewUri`. */
export interface WebviewAssets {
  scriptUri: string;
  styleUri: string;
}

export interface LogPanelOptions {
  webview: PanelWebview;
  source: CommitSource;
  repoName: string;
  /** Path of a file log, relative to the repo root. */
  path?: string;
  /** Block size (setting `historian.pageSize`). */
  pageSize: number;
  assets: WebviewAssets;
  /**
   * Called once, after the first list was posted (a preview counts), or the error instead of it.
   * The webview has finished loading by then.
   */
  onReady?: () => void;
  /** Whether writing actions are allowed for this repository (SPEC G2); default: no. */
  canWrite?: () => boolean;
  /** Read for every new list. */
  repoState?: () => Promise<RepoState>;
  /** Messages that are not handled here (selection, diffs, copy, writing actions). */
  onUnhandled?: (message: ToHost) => void;
  /** Nonce for the script tag; generated if omitted. */
  nonce?: string;
  /** Default `PREVIEW_DELAY_MS`. */
  previewDelayMs?: number;
}

/** Random nonce for the CSP (hex, so it is safe in an attribute). */
export function createNonce(): string {
  return randomBytes(16).toString('hex');
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * HTML of the webview with the CSP from DESIGN "Security":
 * `default-src 'none'; script-src 'nonce-…'; style-src <cspSource> 'unsafe-inline'`.
 */
export function buildHtml(input: {
  cspSource: string;
  nonce: string;
  scriptUri: string;
  styleUri: string;
}): string {
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${input.nonce}'`,
    `style-src ${input.cspSource} 'unsafe-inline'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${escapeAttribute(input.styleUri)}">
<title>Historian</title>
</head>
<body>
<header id="${ids.toolbar}">
<span id="${ids.title}"></span>
<input id="${ids.search}" type="search" placeholder="Search message, author:name or hash" aria-label="Search commits">
<label><input id="${ids.scope}" type="checkbox" checked> All branches</label>
<button id="${ids.refresh}" type="button" title="Reload the log">Refresh</button>
<button id="${ids.fetch}" type="button" title="Fetch all remotes and remove stale remote branches" disabled>Fetch</button>
<span id="${ids.status}" aria-live="polite"></span>
</header>
<div id="${ids.error}" class="error" hidden></div>
<main id="${ids.list}" class="commit-list"></main>
<div id="${ids.splitter}" role="separator" aria-orientation="horizontal" aria-label="Resize the detail area" tabindex="0"></div>
<section id="${ids.detail}" aria-label="Commit details">
<div id="${ids.commitInfo}"></div>
<div id="${ids.fileList}"></div>
</section>
<script nonce="${input.nonce}" src="${escapeAttribute(input.scriptUri)}"></script>
</body>
</html>
`;
}

const HASH = /^[0-9a-f]{40,64}$/;
const CHANGE_STATUSES: ReadonlySet<string> = new Set<ChangeStatus>([
  'A',
  'M',
  'D',
  'R',
  'C',
  'T',
  'U',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const REF_ACTIONS: ReadonlySet<string> = new Set<RefAction>([
  'switch',
  'checkoutDetached',
  'newBranch',
  'newWorktree',
  'delete',
]);
const REF_KINDS: ReadonlySet<string> = new Set<RefKind>([
  'head',
  'branch',
  'remote',
  'tag',
  'stash',
]);

function isRef(value: unknown): value is Ref {
  return (
    isRecord(value) &&
    typeof value.kind === 'string' &&
    REF_KINDS.has(value.kind) &&
    typeof value.name === 'string'
  );
}

function isFileChange(value: unknown): value is FileChange {
  return (
    isRecord(value) &&
    typeof value.status === 'string' &&
    CHANGE_STATUSES.has(value.status) &&
    typeof value.path === 'string' &&
    (value.oldPath === undefined || typeof value.oldPath === 'string') &&
    (value.similarity === undefined || typeof value.similarity === 'number')
  );
}

/**
 * Validates a message from the webview and returns it typed, or `undefined` if it does not
 * match the protocol. Nothing from the webview is trusted: unknown types and malformed fields are dropped.
 */
export function parseToHost(raw: unknown): ToHost | undefined {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return undefined;
  }
  switch (raw.type) {
    case 'ready':
      return { type: 'ready' };
    case 'refresh':
      return { type: 'refresh' };
    case 'loadMore':
      return Number.isSafeInteger(raw.skip) && (raw.skip as number) >= 0
        ? { type: 'loadMore', skip: raw.skip as number }
        : undefined;
    case 'selectCommits': {
      const hashes = raw.hashes;
      if (!Array.isArray(hashes) || hashes.length < 1 || hashes.length > 2) {
        return undefined;
      }
      if (!hashes.every((hash) => typeof hash === 'string' && HASH.test(hash))) {
        return undefined;
      }
      return hashes.length === 1
        ? { type: 'selectCommits', hashes: [hashes[0] as string] }
        : { type: 'selectCommits', hashes: [hashes[0] as string, hashes[1] as string] };
    }
    case 'compareWorkingTree':
      return typeof raw.hash === 'string' && HASH.test(raw.hash)
        ? { type: 'compareWorkingTree', hash: raw.hash }
        : undefined;
    case 'openDiff':
      return typeof raw.left === 'string' &&
        typeof raw.right === 'string' &&
        (raw.mode === 'internal' || raw.mode === 'external' || raw.mode === 'default') &&
        isFileChange(raw.file)
        ? { type: 'openDiff', mode: raw.mode, left: raw.left, right: raw.right, file: raw.file }
        : undefined;
    case 'openDirDiff':
      return typeof raw.left === 'string' && typeof raw.right === 'string'
        ? { type: 'openDirDiff', left: raw.left, right: raw.right }
        : undefined;
    case 'openFileAtRevision':
      return typeof raw.hash === 'string' &&
        (raw.hash === WORKTREE || HASH.test(raw.hash)) &&
        typeof raw.path === 'string'
        ? { type: 'openFileAtRevision', hash: raw.hash, path: raw.path }
        : undefined;
    case 'compareCommit':
      return typeof raw.hash === 'string' && HASH.test(raw.hash)
        ? { type: 'compareCommit', hash: raw.hash }
        : undefined;
    case 'copy':
      return typeof raw.text === 'string' ? { type: 'copy', text: raw.text } : undefined;
    case 'setScope':
      return typeof raw.allBranches === 'boolean'
        ? { type: 'setScope', allBranches: raw.allBranches }
        : undefined;
    case 'search':
      return typeof raw.query === 'string' ? { type: 'search', query: raw.query } : undefined;
    case 'fetch':
      return { type: 'fetch' };
    case 'refAction': {
      const { action, hash, ref } = raw;
      if (typeof action !== 'string' || !REF_ACTIONS.has(action)) {
        return undefined;
      }
      if (typeof hash !== 'string' || !HASH.test(hash)) {
        return undefined;
      }
      if (ref !== undefined && !isRef(ref)) {
        return undefined;
      }
      return {
        type: 'refAction',
        action: action as RefAction,
        hash,
        ...(ref === undefined ? {} : { ref: { kind: ref.kind, name: ref.name } }),
      };
    }
    default:
      return undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Message for an unfiltered log without any commit (SPEC F5). */
function emptyMessage(allBranches: boolean, path: string | undefined): string {
  if (path !== undefined) {
    return `No commits found for "${path}".`;
  }
  return allBranches
    ? 'This repository has no commits yet.'
    : 'The current branch has no commits yet.';
}

/**
 * One log view. Commits are loaded in blocks of `pageSize`: the first block on `ready`, further
 * blocks on `loadMore` (which must name the number of commits already loaded). `refresh`,
 * `setScope` and `search` replace the list (skip 0) and take a new snapshot of the start commits,
 * which the later blocks use: commits made meanwhile do not shift `--skip`. `refresh` loads as
 * many commits as were loaded before in one block, so that the selection survives (SPEC F2.6).
 *
 * A search for a hash prefix puts the matching commit first. It does not count for `--skip`, and
 * it is dropped from later blocks, so `loaded` (shown) and `gitSkip` (read from Git) can differ.
 *
 * A second `ready` means the webview was reloaded (e.g. moved into its own window): the view
 * starts over with an empty search field.
 *
 * Responses of superseded requests are dropped (generation counter), so a slow old response
 * cannot overwrite the result of a newer search.
 */
export class LogPanel {
  private readonly webview: PanelWebview;
  private readonly subscription: { dispose(): unknown };
  private readonly nonce: string;
  private allBranches = true;
  private search: SearchSpec = {};
  private generation = 0;
  private busy = false;
  private loaded = 0;
  private gitSkip = 0;
  private pinned: string | undefined;
  private starts: readonly string[] | undefined;
  /** The commits of the current list; only these may be named by the webview. */
  private readonly delivered = new Map<string, DeliveredCommit>();
  private layout: LayoutState = createLayout();
  private started = false;
  private readyReported = false;
  private disposed = false;

  constructor(private readonly options: LogPanelOptions) {
    this.webview = options.webview;
    this.nonce = options.nonce ?? createNonce();
    this.webview.html = buildHtml({
      cspSource: this.webview.cspSource,
      nonce: this.nonce,
      scriptUri: options.assets.scriptUri,
      styleUri: options.assets.styleUri,
    });
    this.subscription = this.webview.onDidReceiveMessage((raw) => {
      void this.handleMessage(raw);
    });
  }

  /** Routes one message from the webview. Invalid messages are ignored. */
  async handleMessage(raw: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }
    const message = parseToHost(raw);
    if (message === undefined) {
      return;
    }
    switch (message.type) {
      case 'ready': {
        const reloaded = this.started;
        if (reloaded) {
          this.search = {};
        }
        this.started = true;
        this.post({
          type: 'init',
          repoName: this.options.repoName,
          path: this.options.path,
          allBranches: this.allBranches,
          canWrite: this.options.canWrite?.() ?? false,
        });
        await this.load(0, this.options.pageSize, true);
        return;
      }
      case 'loadMore':
        // Ignore a request while another one is in flight or if the skip does not match what is loaded.
        if (this.busy || message.skip !== this.loaded) {
          return;
        }
        await this.load(message.skip);
        return;
      case 'refresh':
        await this.load(0, Math.max(this.options.pageSize, this.loaded));
        return;
      case 'setScope':
        this.allBranches = message.allBranches;
        await this.load(0, this.options.pageSize, true);
        return;
      case 'search':
        this.search = parseSearchQuery(message.query);
        await this.load(0, this.options.pageSize, true);
        return;
      default:
        this.options.onUnhandled?.(message);
    }
  }

  /** The commit with this hash in the list that the webview has, if any. */
  commit(hash: string): DeliveredCommit | undefined {
    return this.delivered.get(hash);
  }

  /** Reads the list again, keeping the selection (after a writing action). */
  async reload(): Promise<void> {
    await this.handleMessage({ type: 'refresh' });
  }

  private async postRepoState(generation: number): Promise<void> {
    try {
      const state = await this.options.repoState?.();
      if (state !== undefined && generation === this.generation) {
        this.post({
          type: 'repoState',
          canWrite: this.options.canWrite?.() ?? false,
          ...state,
        });
      }
    } catch {
      // Only the menu labels depend on it; errors of Git show up with the list.
    }
  }

  /** Stops responding and releases the message listener. */
  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.subscription.dispose();
  }

  /**
   * Loads one block and sends it. `skip === 0` starts a new list: the graph layout is reset,
   * and with an active search no graph rows are produced (the parents are not rewritten by the search).
   *
   * With `preview`, a new unfiltered list of the whole repository shows the date-ordered block
   * first if the topological one takes long (no commit-graph, DESIGN "Performance").
   */
  private async load(
    skip: number,
    maxCount = this.options.pageSize,
    preview = false,
  ): Promise<void> {
    const generation = ++this.generation;
    this.busy = true;
    if (skip === 0) {
      void this.postRepoState(generation);
    }
    try {
      const search = this.search;
      const allBranches = this.allBranches;
      const gitSkip = skip === 0 ? 0 : this.gitSkip;
      const starts = skip === 0 ? await this.options.source.snapshot?.(allBranches) : this.starts;
      if (this.disposed || generation !== this.generation) {
        return;
      }
      const query: CommitQuery = {
        skip: gitSkip,
        maxCount,
        starts,
        allBranches,
        path: this.options.path,
        grep: search.grep,
        author: search.author,
      };
      const loading = Promise.all([
        this.options.source.loadCommits(query),
        skip === 0 && search.revision !== undefined
          ? this.options.source.findCommit?.(search.revision, this.options.path)
          : undefined,
      ]);
      // A search or a path filter has to walk far in any order, so a preview would not help.
      if (preview && !isFiltered(search) && this.options.path === undefined) {
        this.schedulePreview(query, generation, loading);
      }
      const [block, hit] = await loading;
      if (this.disposed || generation !== this.generation) {
        return;
      }
      const pinned = skip === 0 ? hit?.hash : this.pinned;
      let commits = pinned === undefined ? block : block.filter((c) => c.hash !== pinned);
      if (hit !== undefined) {
        commits = [hit, ...commits];
      }
      let rows: GraphRow[] = [];
      if (!isFiltered(search)) {
        if (skip === 0) {
          this.layout = createLayout();
        }
        const result = layoutBlock(this.layout, commits);
        this.layout = result.state;
        rows = result.rows;
      }
      if (skip === 0) {
        this.delivered.clear();
      }
      commits.forEach((commit, i) => {
        this.delivered.set(commit.hash, {
          index: skip + i,
          pinned: commit.hash === pinned,
          refs: commit.refs,
        });
      });
      this.loaded = skip + commits.length;
      this.gitSkip = gitSkip + block.length;
      this.pinned = pinned;
      this.starts = starts;
      this.post({
        type: 'commits',
        skip,
        commits,
        rows,
        hasMore: block.length >= maxCount,
      });
      if (skip === 0 && commits.length === 0 && !isFiltered(search)) {
        // After `commits`, which clears the error box of the webview.
        this.post({ type: 'error', message: emptyMessage(this.allBranches, this.options.path) });
      }
    } catch (error) {
      if (!this.disposed && generation === this.generation) {
        this.post({ type: 'error', message: errorMessage(error) });
      }
    } finally {
      if (generation === this.generation) {
        this.busy = false;
      }
    }
  }

  /** Shows the preview of `query` unless the real block (`loading`) arrives first. */
  private schedulePreview(query: CommitQuery, generation: number, loading: Promise<unknown>): void {
    const { source, previewDelayMs = PREVIEW_DELAY_MS } = this.options;
    if (source.preview === undefined) {
      return;
    }
    let settled = false;
    const show = async (): Promise<void> => {
      const commits = await source.preview?.(query);
      if (settled || this.disposed || generation !== this.generation || !commits?.length) {
        return;
      }
      this.delivered.clear();
      commits.forEach((commit, index) => {
        this.delivered.set(commit.hash, { index, pinned: false, refs: commit.refs });
      });
      this.post({
        type: 'commits',
        skip: 0,
        commits,
        rows: layoutBlock(createLayout(), commits).rows,
        hasMore: false,
        preliminary: true,
      });
    };
    // Errors are those of the real block, which reports them.
    const timer = setTimeout(() => void show().catch(() => undefined), previewDelayMs);
    const done = (): void => {
      settled = true;
      clearTimeout(timer);
    };
    void loading.then(done, done);
  }

  private post(message: ToWebview): void {
    if (this.disposed) {
      return;
    }
    void this.webview.postMessage(message);
    // Only a `ready` of the webview leads here, so its script runs.
    if (!this.readyReported && (message.type === 'commits' || message.type === 'error')) {
      this.readyReported = true;
      this.options.onReady?.();
    }
  }
}
