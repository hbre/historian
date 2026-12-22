// Webview host of the log view (DESIGN "Architecture", "Message protocol").
//
// LogPanel routes the messages between the webview and the commit source, loads commits in
// blocks and computes the graph rows per block. It does not import `vscode` at runtime: the panel
// is passed in as `PanelWebview` (a subset of vscode.Webview), the commit source as
// `CommitSource` (backed by GitService). That keeps the routing testable with Vitest.
import { randomBytes } from 'node:crypto';
import type {
  CommitAction,
  FileAction,
  OperationAction,
  OperationInfo,
  RefAction,
  TagAction,
  ToHost,
  ToWebview,
} from '../shared/protocol';
import type {
  ChangeStatus,
  Commit,
  DisplayChange,
  DisplayOptions,
  FileChange,
  GraphRow,
  LogFilter,
  Ref,
  RefKind,
  ViewOptions,
} from '../shared/types';
import { currentLanguage, t, type Language, type PlainKey } from '../shared/l10n';
import { WEBVIEW_IDS as ids } from '../shared/webviewIds';
import { DEFAULT_DISPLAY_OPTIONS, parseDisplayChange } from '../core/displayOptions';
import { WORKTREE } from '../core/gitArgs';
import { createLayout, layoutBlock, type LayoutState } from '../core/graphLayout';
import {
  DEFAULT_FILTER,
  DEFAULT_VIEW_OPTIONS,
  isGraphVisible,
  logOptions,
  parseLogFilter,
  parseViewOptions,
} from '../core/logFilter';
import { parseLogSearch } from '../core/searchQuery';
import { filterAllowsWorkingTree, workingTreeEligible, type HeadState } from '../core/workingTree';

/** Parameters of one block request. Matches `logBlock` in src/core/gitArgs.ts. */
export interface CommitQuery {
  /** Number of commits to skip (`--skip`). */
  skip: number;
  /** Block size (`--max-count`). */
  maxCount: number;
  /** `--all` instead of `HEAD`; only used without `starts`. */
  allBranches: boolean;
  /** Only commits touching this path (file log). */
  path?: string;
  /** Snapshot of the start commits (`CommitSource.snapshot`) that all blocks of a list walk from. */
  starts?: readonly string[];
  /** Date range, search and view options (`logOptions` in src/core/logFilter.ts). */
  view?: ReturnType<typeof logOptions>;
}

/**
 * Source of commits, backed by GitService (see panelManager.ts): `loadCommits` runs `logBlock`
 * and returns the parsed commits (`parseLog`). It must reject on errors.
 */
export interface CommitSource {
  loadCommits(query: CommitQuery): Promise<Commit[]>;
  /**
   * The commits the log of the filter's scope starts from now (`GitService.scopeStarts`), taken
   * for every new list. Rejects if a selected ref is not a commit.
   */
  snapshot?(filter: LogFilter): Promise<string[]>;
  /** The commit named by a hash prefix, `undefined` if there is none (for the search). */
  findCommit?(revision: string, path?: string): Promise<Commit | undefined>;
  /**
   * The block in date order, which Git delivers without walking the whole history first. Shown
   * while the first `--topo-order` block of a new list takes long.
   */
  preview?(query: CommitQuery): Promise<Commit[]>;
  /** The full hash of the commit that "Go to…" input names; `undefined` if there is none. */
  resolve?(input: string): Promise<string | undefined>;
  /** Stops the running read of `loadCommits` (its promise rejects); the next call starts anew. */
  cancel?(): void;
}

/** What "Go to…" needs from VS Code (SPEC F13.3). */
export interface GoToHost {
  /** Asks for a hash, branch, tag or `HEAD`; `undefined` if cancelled. */
  ask(): Promise<string | undefined>;
  /** Runs `run` with a progress display whose "Cancel" aborts the signal. */
  progress<T>(title: string, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Tells the user something that is not an error. */
  info(message: string): void;
}

/** Commits per block while "Go to…" loads the list up to a commit. */
export const GO_TO_BLOCK = 1000;

/** What the row "Working tree changes" needs to know (SPEC F11); backed by GitService. */
export interface WorkingTreeSource {
  /** `false` in Restricted Mode: reading the working tree may run filters of the repository. */
  trusted(): boolean;
  head(): Promise<HeadState>;
  /** Whether there are changes (staged, unstaged, untracked) under `path`. */
  hasChanges(path?: string): Promise<boolean>;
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
  /** The branch HEAD points to; missing if detached. */
  currentBranch?: string;
  /** The operation in progress (SPEC F16.1), if any. */
  operation?: OperationInfo;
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
  /** The stored view options of the repository (SPEC F10); default: all off. */
  view?: ViewOptions;
  /** Stores changed view options. */
  onViewChanged?: (view: ViewOptions) => void;
  /** The current display options (SPEC F19), read on every `ready`; default: the defaults. */
  display?: () => DisplayOptions;
  /** The chosen language, for the dates; missing: that of the user (SPEC F21.5). Read on `ready`. */
  dateLanguage?: () => Language | undefined;
  /** The webview of this view changed the display options. */
  onDisplayChanged?: (change: DisplayChange) => void;
  /**
   * "Select…" of the branch filter: asks for refs (full names), `selected` preselected.
   * `undefined` or no refs: cancelled.
   */
  pickRefs?: (selected: readonly string[]) => Promise<string[] | undefined>;
  /** Without it the list has no row "Working tree changes". */
  workingTree?: WorkingTreeSource;
  /** Without it "Go to…" does nothing. */
  goTo?: GoToHost;
  /** Nonce for the script tag; generated if omitted. */
  nonce?: string;
  /** Default `PREVIEW_DELAY_MS`. */
  previewDelayMs?: number;
}

/** Random nonce for the CSP (hex, so it is safe in an attribute). */
export function createNonce(): string {
  return randomBytes(16).toString('hex');
}

/** Escapes text for an attribute in double quotes and for the content of an element. */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * HTML of the webview, in the current language, with the CSP from DESIGN "Security":
 * `default-src 'none'; script-src 'nonce-…'; style-src <cspSource> 'unsafe-inline';
 * img-src https://www.gravatar.com`.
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
    // For every view: the CSP is fixed with the page, the option decides about image elements.
    'img-src https://www.gravatar.com',
  ].join('; ');
  const text = (key: PlainKey): string => escapeHtml(t(key));
  return `<!DOCTYPE html>
<html lang="${currentLanguage()}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${escapeHtml(input.styleUri)}">
<title>Historian</title>
</head>
<body>
<header id="${ids.toolbar}">
<span id="${ids.title}"></span>
<select id="${ids.scope}" aria-label="${text('toolbar.scope')}" title="${text('toolbar.scope.hint')}">
<option value="all">${text('toolbar.scope.all')}</option>
<option value="current">${text('toolbar.scope.current')}</option>
<option value="refs" hidden></option>
<option value="pick">${text('toolbar.scope.pick')}</option>
</select>
<select id="${ids.range}" aria-label="${text('toolbar.range')}" hidden></select>
<button id="${ids.swap}" type="button" title="${text('toolbar.swap')}" aria-label="${text('toolbar.swap')}" hidden>⇄</button>
<label title="${text('toolbar.since.hint')}">${text('toolbar.since')} <input id="${ids.since}" type="date"></label>
<label title="${text('toolbar.until.hint')}">${text('toolbar.until')} <input id="${ids.until}" type="date"></label>
<select id="${ids.searchField}" aria-label="${text('toolbar.searchField')}">
<option value="message">${text('toolbar.searchField.message')}</option>
<option value="author">${text('toolbar.searchField.author')}</option>
<option value="committer">${text('toolbar.searchField.committer')}</option>
</select>
<input id="${ids.search}" type="search" placeholder="${text('toolbar.search')}" aria-label="${text('toolbar.search.hint')}">
<button id="${ids.regex}" class="toggle" type="button" aria-pressed="false" title="${text('toolbar.regex')}">.*</button>
<button id="${ids.matchCase}" class="toggle" type="button" aria-pressed="false" title="${text('toolbar.matchCase')}">Aa</button>
<button id="${ids.clearFilters}" type="button" title="${text('toolbar.clearFilters.hint')}" disabled>${text('toolbar.clearFilters')}</button>
<button id="${ids.viewMenu}" type="button" aria-haspopup="menu" title="${text('toolbar.view.hint')}">${text('toolbar.view')}</button>
<button id="${ids.back}" type="button" title="${text('toolbar.back.hint')}" aria-label="${text('toolbar.back')}" disabled>←</button>
<button id="${ids.forward}" type="button" title="${text('toolbar.forward.hint')}" aria-label="${text('toolbar.forward')}" disabled>→</button>
<button id="${ids.goTo}" type="button" title="${text('toolbar.goTo.hint')}">${text('toolbar.goTo')}</button>
<button id="${ids.refresh}" type="button" title="${text('toolbar.refresh.hint')}">${text('toolbar.refresh')}</button>
<button id="${ids.fetch}" type="button" title="${text('toolbar.fetch.hint')}" disabled>${text('toolbar.fetch')}</button>
<span id="${ids.status}" aria-live="polite"></span>
<button id="${ids.goToCancel}" type="button" title="${text('toolbar.goToCancel.hint')}" hidden>${text('toolbar.goToCancel')}</button>
</header>
<div id="${ids.operationBar}" class="operation-bar" role="status" hidden></div>
<div id="${ids.error}" class="error" hidden></div>
<div id="${ids.empty}" class="empty" role="status" hidden></div>
<div id="${ids.listHeader}" class="list-header" role="group" aria-label="${text('list.columns')}"></div>
<main id="${ids.list}" class="commit-list"></main>
<div id="${ids.splitter}" role="separator" aria-orientation="horizontal" aria-label="${text('detail.resize')}" tabindex="0"></div>
<section id="${ids.detail}" aria-label="${text('detail.title')}">
<div id="${ids.commitInfo}"></div>
<div id="${ids.fileList}"></div>
</section>
<script nonce="${input.nonce}" src="${escapeHtml(input.scriptUri)}"></script>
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

const COMMIT_ACTIONS: ReadonlySet<string> = new Set<CommitAction>([
  'cherryPick',
  'revert',
  'reset',
  'newTag',
]);
const TAG_ACTIONS: ReadonlySet<string> = new Set<TagAction>(['push', 'delete']);
const OPERATION_ACTIONS: ReadonlySet<string> = new Set<OperationAction>([
  'continue',
  'skip',
  'abort',
  'openScm',
]);

const REF_ACTIONS: ReadonlySet<string> = new Set<RefAction>([
  'switch',
  'checkoutDetached',
  'newBranch',
  'newWorktree',
  'delete',
]);
const FILE_ACTIONS: ReadonlySet<string> = new Set<FileAction>([
  'log',
  'saveAs',
  'compareWorking',
  'openWorking',
  'reveal',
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
    (value.similarity === undefined || typeof value.similarity === 'number') &&
    (value.untracked === undefined || typeof value.untracked === 'boolean')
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
    case 'setFilter': {
      const filter = parseLogFilter(raw.filter);
      return filter === undefined ? undefined : { type: 'setFilter', filter };
    }
    case 'setView': {
      const view = parseViewOptions(raw.view);
      return view === undefined ? undefined : { type: 'setView', view };
    }
    case 'setDisplay': {
      const change = parseDisplayChange(raw.change);
      return change === undefined ? undefined : { type: 'setDisplay', change };
    }
    case 'pickRefs':
      return { type: 'pickRefs' };
    case 'fetch':
      return { type: 'fetch' };
    case 'selectWorkingTree':
      return { type: 'selectWorkingTree' };
    case 'cancelGoTo':
      return { type: 'cancelGoTo' };
    case 'goTo':
      if (raw.hash === undefined) {
        return { type: 'goTo' };
      }
      return typeof raw.hash === 'string' && raw.hash.length <= 256 && !/[\0\r\n]/.test(raw.hash)
        ? { type: 'goTo', hash: raw.hash }
        : undefined;
    case 'containedIn':
      return typeof raw.hash === 'string' && HASH.test(raw.hash)
        ? { type: 'containedIn', hash: raw.hash }
        : undefined;
    case 'copyCommitInfo': {
      const { hashes, what } = raw;
      if ((what !== 'message' && what !== 'all') || !Array.isArray(hashes)) {
        return undefined;
      }
      if (hashes.length < 1 || hashes.length > 2) {
        return undefined;
      }
      if (!hashes.every((hash) => typeof hash === 'string' && HASH.test(hash))) {
        return undefined;
      }
      return hashes.length === 1
        ? { type: 'copyCommitInfo', hashes: [hashes[0] as string], what }
        : { type: 'copyCommitInfo', hashes: [hashes[0] as string, hashes[1] as string], what };
    }
    case 'fileAction':
      return typeof raw.action === 'string' &&
        FILE_ACTIONS.has(raw.action) &&
        typeof raw.hash === 'string' &&
        (raw.hash === WORKTREE || HASH.test(raw.hash)) &&
        typeof raw.path === 'string'
        ? { type: 'fileAction', action: raw.action as FileAction, hash: raw.hash, path: raw.path }
        : undefined;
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
    case 'commitAction': {
      const { action, hashes } = raw;
      if (typeof action !== 'string' || !COMMIT_ACTIONS.has(action)) {
        return undefined;
      }
      if (!Array.isArray(hashes) || hashes.length < 1 || hashes.length > 2) {
        return undefined;
      }
      if (!hashes.every((hash) => typeof hash === 'string' && HASH.test(hash))) {
        return undefined;
      }
      // Reset and a new tag are about one commit; two selected commits are two different ones.
      if (
        hashes.length === 2 &&
        (action === 'reset' || action === 'newTag' || hashes[0] === hashes[1])
      ) {
        return undefined;
      }
      return hashes.length === 1
        ? { type: 'commitAction', action: action as CommitAction, hashes: [hashes[0] as string] }
        : {
            type: 'commitAction',
            action: action as CommitAction,
            hashes: [hashes[0] as string, hashes[1] as string],
          };
    }
    case 'tagAction': {
      const { action, hash, ref } = raw;
      if (typeof action !== 'string' || !TAG_ACTIONS.has(action)) {
        return undefined;
      }
      if (typeof hash !== 'string' || !HASH.test(hash)) {
        return undefined;
      }
      if (!isRef(ref) || ref.kind !== 'tag') {
        return undefined;
      }
      return {
        type: 'tagAction',
        action: action as TagAction,
        hash,
        ref: { kind: 'tag', name: ref.name },
      };
    }
    case 'operationAction':
      return typeof raw.action === 'string' && OPERATION_ACTIONS.has(raw.action)
        ? { type: 'operationAction', action: raw.action as OperationAction }
        : undefined;
    default:
      return undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether the list depends on more than the scope "All branches"/"Current branch". */
function narrowed(filter: LogFilter): boolean {
  return (
    filter.scope.kind === 'refs' ||
    filter.since !== undefined ||
    filter.until !== undefined ||
    parseLogSearch(filter.search) !== undefined
  );
}

/** View options that change which commits are listed (not only the badges). */
function listKey(view: ViewOptions): string {
  return [view.firstParent, view.noMerges, view.labeledOnly, view.followRenames].join();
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
 * `setFilter`, `setView` and `pickRefs` replace the list (skip 0) and take a new snapshot of the
 * start commits,
 * which the later blocks use: commits made meanwhile do not shift `--skip`. `refresh` loads as
 * many commits as were loaded before in one block, so that the selection survives (SPEC F2.6).
 *
 * A search for a hash prefix puts the matching commit first. It does not count for `--skip`, and
 * it is dropped from later blocks, so `loaded` (shown) and `gitSkip` (read from Git) can differ.
 *
 * The filter (SPEC F9) lives only here, as long as the view is open; the view options (SPEC F10)
 * come from `options.view` and are reported to `onViewChanged`. Both are sent to the webview with
 * the `filter` message, after `init` and after every change. A second `ready` means the webview
 * was reloaded (e.g. moved into its own window): it gets `init`, `display` and `filter` again.
 * The display options (SPEC F19) belong to all views, not to this one: `options.display` has the
 * current ones.
 *
 * Responses of superseded requests are dropped (generation counter), so a slow old response
 * cannot overwrite the result of a newer search.
 */
export class LogPanel {
  private readonly webview: PanelWebview;
  private readonly subscription: { dispose(): unknown };
  private filter: LogFilter = DEFAULT_FILTER;
  private view: ViewOptions;
  private generation = 0;
  /** Counts the new lists (`skip === 0`) only; a block of the same list does not supersede it. */
  private listGeneration = 0;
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
  /** The row "Working tree changes" is shown (SPEC F11). */
  private workingTreeShown = false;
  /** More commits follow the loaded ones (as of the last block). */
  private hasMore = false;
  /** The last block request; "Go to…" waits for it. */
  private inFlight: Promise<void> | undefined;
  /** The running "Go to…", if any. */
  private goToAbort: AbortController | undefined;

  constructor(private readonly options: LogPanelOptions) {
    this.webview = options.webview;
    this.view = options.view ?? DEFAULT_VIEW_OPTIONS;
    this.writePage();
    this.subscription = this.webview.onDidReceiveMessage((raw) => {
      void this.handleMessage(raw);
    });
  }

  private writePage(): void {
    this.webview.html = buildHtml({
      cspSource: this.webview.cspSource,
      nonce: this.options.nonce ?? createNonce(),
      ...this.options.assets,
    });
  }

  /**
   * Loads the page again, for texts in another language (SPEC F21.4). Its `ready` starts the list
   * anew with the filter and the view options of this view; until then nothing is read.
   */
  reloadPage(): void {
    this.goToAbort?.abort();
    this.generation++;
    this.listGeneration++;
    this.busy = false;
    this.started = false;
    this.options.source.cancel?.();
    this.writePage();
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
        this.started = true;
        // The page starts without the row, also when it was loaded again.
        this.workingTreeShown = false;
        this.post({
          type: 'init',
          repoName: this.options.repoName,
          path: this.options.path,
          canWrite: this.options.canWrite?.() ?? false,
          dates: this.options.dateLanguage?.(),
        });
        this.post({
          type: 'display',
          display: this.options.display?.() ?? DEFAULT_DISPLAY_OPTIONS,
        });
        this.postFilter();
        await this.load(0, this.options.pageSize, true);
        return;
      }
      case 'loadMore':
        // Ignore a request while another one is in flight or if the skip does not match what is loaded.
        if (this.busy || this.goToAbort !== undefined || message.skip !== this.loaded) {
          return;
        }
        await this.load(message.skip);
        return;
      case 'refresh':
        await this.load(0, Math.max(this.options.pageSize, this.loaded));
        return;
      case 'setFilter':
        await this.applyFilter(message.filter);
        return;
      case 'setView': {
        const reload = listKey(message.view) !== listKey(this.view);
        this.view = message.view;
        this.options.onViewChanged?.(message.view);
        this.postFilter();
        // Hidden labels only change the badges, which the webview filters itself.
        if (reload) {
          await this.load(0, this.options.pageSize, true);
        }
        return;
      }
      case 'setDisplay':
        this.options.onDisplayChanged?.(message.change);
        return;
      case 'goTo':
        await this.goTo(message.hash);
        return;
      case 'cancelGoTo':
        this.goToAbort?.abort();
        return;
      case 'pickRefs': {
        const current = this.filter.scope.kind === 'refs' ? this.filter.scope.refs : [];
        let refs: string[] | undefined;
        try {
          refs = await this.options.pickRefs?.(current);
        } catch (error) {
          this.post({ type: 'error', message: errorMessage(error) });
          return;
        }
        if (this.disposed || refs === undefined || refs.length === 0) {
          return;
        }
        // Read after the pick: the other fields may have changed meanwhile.
        await this.applyFilter({ ...this.filter, scope: { kind: 'refs', refs } });
        return;
      }
      default:
        this.options.onUnhandled?.(message);
    }
  }

  /**
   * "Go to…" (SPEC F13.3): resolves the input, loads the list block by block until the commit is
   * in it (progress, can be cancelled) and tells the webview to select it. A new list (filter,
   * refresh) or closing the panel ends it.
   */
  private async goTo(input: string | undefined): Promise<void> {
    const host = this.options.goTo;
    if (host === undefined || this.goToAbort !== undefined) {
      return;
    }
    // Claimed before the first await: a second request while the first asks is dropped.
    const abort = new AbortController();
    this.goToAbort = abort;
    try {
      // A list that is still loading (also its first block) ends first.
      for (let i = 0; this.busy && i < 10; i++) {
        await this.inFlight;
      }
      if (this.busy || this.disposed) {
        return;
      }
      let text: string | undefined;
      try {
        text = input ?? (await host.ask());
        text = text?.trim();
        if (text === undefined || text === '' || this.disposed || abort.signal.aborted) {
          return;
        }
        const hash = await this.options.source.resolve?.(text);
        if (this.disposed || abort.signal.aborted) {
          return;
        }
        if (hash === undefined) {
          host.info(`"${text}" is not a commit of this repository.`);
          return;
        }
        await this.loadUntil(host, hash, abort);
      } catch (error) {
        if (!this.disposed) {
          this.post({ type: 'error', message: errorMessage(error) });
        }
      }
    } finally {
      this.goToAbort = undefined;
      this.post({ type: 'goToProgress', active: false });
    }
  }

  private async loadUntil(host: GoToHost, hash: string, abort: AbortController): Promise<void> {
    const list = this.listGeneration;
    const current = (): boolean =>
      !this.disposed && !abort.signal.aborted && list === this.listGeneration;
    if (!this.delivered.has(hash)) {
      this.post({ type: 'goToProgress', active: true });
      // Cancel is prompt: the block in flight is dropped and its read stopped at once.
      let cancelled: () => void = () => undefined;
      const aborted = new Promise<void>((resolve) => (cancelled = resolve));
      const onAbort = (): void => {
        if (!this.disposed && list === this.listGeneration && this.busy) {
          this.generation++;
          this.busy = false;
          this.options.source.cancel?.();
        }
        this.post({ type: 'goToProgress', active: false });
        cancelled();
      };
      abort.signal.addEventListener('abort', onAbort, { once: true });
      try {
        await host.progress(`Loading the log up to ${hash.slice(0, 7)}…`, async (signal) => {
          const stop = (): void => abort.abort();
          signal.addEventListener('abort', stop, { once: true });
          try {
            while (current() && !this.delivered.has(hash) && this.hasMore) {
              const before = this.loaded;
              await Promise.race([
                this.load(before, Math.max(this.options.pageSize, GO_TO_BLOCK)),
                aborted,
              ]);
              // No progress: a read error (posted by `load`), a newer list or a cancel.
              if (this.loaded === before) {
                return;
              }
            }
          } finally {
            signal.removeEventListener('abort', stop);
          }
        });
      } finally {
        abort.signal.removeEventListener('abort', onAbort);
      }
    }
    if (!current()) {
      return;
    }
    if (this.delivered.has(hash)) {
      this.post({ type: 'reveal', hash });
    } else if (!this.hasMore) {
      host.info(
        `Commit ${hash.slice(0, 7)} is not part of the list with the current filter and view options.`,
      );
    }
  }

  /** Takes over a new filter (already validated) and loads the list for it. */
  private async applyFilter(filter: LogFilter): Promise<void> {
    const checked = parseLogFilter(filter);
    if (checked === undefined) {
      return;
    }
    this.filter = checked;
    this.postFilter();
    await this.load(0, this.options.pageSize, true);
  }

  private postFilter(): void {
    this.post({
      type: 'filter',
      filter: this.filter,
      view: this.view,
      graph: isGraphVisible(this.filter, this.view, this.options.path),
    });
  }

  /**
   * Another view or another window changed the display options. A page that has not said `ready`
   * yet gets the current ones then.
   */
  showDisplay(display: DisplayOptions): void {
    if (this.started) {
      this.post({ type: 'display', display });
    }
  }

  /** The commit with this hash in the list that the webview has, if any. */
  commit(hash: string): DeliveredCommit | undefined {
    return this.delivered.get(hash);
  }

  /** Whether the webview has the row "Working tree changes" (as far as it was reported). */
  hasWorkingTree(): boolean {
    return this.workingTreeShown;
  }

  /** Reads the list again, keeping the selection (after a writing action). */
  async reload(): Promise<void> {
    await this.handleMessage({ type: 'refresh' });
  }

  /** Sends branch and remote names for the list `list`, unless a newer list was started. */
  private async postRepoState(list: number): Promise<void> {
    try {
      const state = await this.options.repoState?.();
      if (state !== undefined && !this.disposed && list === this.listGeneration) {
        const { operation, ...rest } = state;
        this.post({
          type: 'repoState',
          canWrite: this.options.canWrite?.() ?? false,
          ...rest,
        });
        this.post({ type: 'operation', operation });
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
   * Loads one block and sends it. `skip === 0` starts a new list: the graph layout is reset.
   * While `isGraphVisible` says no (search, date range, …) no graph rows are produced.
   *
   * With `preview`, a new list of the whole repository with a graph shows the date-ordered block
   * first if the topological one takes long (no commit-graph, DESIGN "Performance").
   */
  private load(skip: number, maxCount = this.options.pageSize, preview = false): Promise<void> {
    const run = this.loadBlock(skip, maxCount, preview);
    this.inFlight = run;
    return run;
  }

  private async loadBlock(skip: number, maxCount: number, preview: boolean): Promise<void> {
    const generation = ++this.generation;
    const list = skip === 0 ? ++this.listGeneration : this.listGeneration;
    this.busy = true;
    if (skip === 0) {
      void this.postRepoState(list);
    }
    try {
      const { filter, view } = this;
      const path = this.options.path;
      if (skip === 0 && this.workingTreeShown && !filterAllowsWorkingTree(filter)) {
        this.setWorkingTree(false);
      }
      const search = parseLogSearch(filter.search);
      const graph = isGraphVisible(filter, view, path);
      const gitSkip = skip === 0 ? 0 : this.gitSkip;
      const starts = skip === 0 ? await this.options.source.snapshot?.(filter) : this.starts;
      if (this.disposed || generation !== this.generation) {
        return;
      }
      const query: CommitQuery = {
        skip: gitSkip,
        maxCount,
        starts,
        allBranches: filter.scope.kind !== 'current',
        path,
        view: logOptions(filter, view, path),
      };
      const loading = Promise.all([
        this.options.source.loadCommits(query),
        skip === 0 && search?.revision !== undefined
          ? this.options.source.findCommit?.(search.revision, path)
          : undefined,
      ]);
      // A search, date range or path filter has to walk far in any order, so a preview would not
      // help; without a graph it would not show anything new.
      if (preview && graph && path === undefined) {
        this.schedulePreview(query, generation, loading, view.firstParent);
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
      if (graph) {
        if (skip === 0) {
          this.layout = createLayout();
        }
        const result = layoutBlock(this.layout, commits, { firstParent: view.firstParent });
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
      this.hasMore = block.length >= maxCount;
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
      if (skip === 0) {
        void this.updateWorkingTree(list);
      }
      // A narrowed empty list is explained by the webview, which knows the active filters.
      if (skip === 0 && commits.length === 0 && !narrowed(filter)) {
        // After `commits`, which clears the error box of the webview.
        this.post({ type: 'error', message: emptyMessage(filter.scope.kind === 'all', path) });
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

  private setWorkingTree(present: boolean): void {
    if (present !== this.workingTreeShown) {
      this.workingTreeShown = present;
      this.post({ type: 'workingTree', present });
    }
  }

  /**
   * Finds out whether the row "Working tree changes" belongs to the new list and tells the
   * webview. Runs after the first block was sent, so it never delays it (SPEC F11.5); only a
   * refresh, a new filter or new view options ask again.
   */
  private async updateWorkingTree(list: number): Promise<void> {
    const source = this.options.workingTree;
    if (source === undefined) {
      return;
    }
    let present = false;
    try {
      const { filter } = this;
      if (source.trusted() && filterAllowsWorkingTree(filter)) {
        const head = await source.head();
        if (this.disposed || list !== this.listGeneration) {
          return;
        }
        present = workingTreeEligible(filter, head) && (await source.hasChanges(this.options.path));
      }
    } catch {
      // The row is an extra; errors of Git show up with the list.
    }
    if (!this.disposed && list === this.listGeneration) {
      this.setWorkingTree(present);
    }
  }

  /** Shows the preview of `query` unless the real block (`loading`) arrives first. */
  private schedulePreview(
    query: CommitQuery,
    generation: number,
    loading: Promise<unknown>,
    firstParent: boolean,
  ): void {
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
        rows: layoutBlock(createLayout(), commits, { firstParent }).rows,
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
