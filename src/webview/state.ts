// Webview state and its reducer. Pure: no DOM, no VS Code API.
import { WORKTREE } from '../core/gitArgs';
import type { OperationInfo, ToHost, ToWebview } from '../shared/protocol';
import { DEFAULT_DISPLAY_OPTIONS } from '../core/displayOptions';
import { DEFAULT_FILTER, DEFAULT_VIEW_OPTIONS } from '../core/logFilter';
import type {
  Commit,
  CommitDetails,
  DisplayOptions,
  FileChange,
  GraphRow,
  LogFilter,
  ViewOptions,
} from '../shared/types';
import { indexOfHash } from './listModel';

/** What the detail area shows for the selection. */
export type Detail =
  | { status: 'none' }
  | { status: 'loading' }
  | {
      status: 'ready';
      left: string;
      right: string;
      details?: CommitDetails;
      files: FileChange[];
    }
  | { status: 'error'; message: string };

/** "Contained in" of the selected commit (SPEC F13.4); asked for on demand. */
export type ContainedInState =
  | { hash: string; status: 'loading' }
  | { hash: string; status: 'ready'; branches: string[]; remotes: string[]; tags: string[] }
  | { hash: string; status: 'error'; message: string };

export interface ListState {
  repoName: string;
  path?: string;
  /** The filter of the list (SPEC F9): sent by the host, or set here before it is sent. */
  filter: LogFilter;
  /** The view options (SPEC F10), likewise. */
  view: ViewOptions;
  /** Columns, relative dates and Gravatar (SPEC F19, F20). */
  display: DisplayOptions;
  /** Whether the host sends graph rows for this filter (SPEC F10.6). */
  graph: boolean;
  /** Writing actions are allowed (SPEC G2). */
  canWrite: boolean;
  /** For the menus of the ref badges. */
  localBranches: string[];
  remotes: string[];
  /** The branch HEAD points to; missing if detached (labels of cherry-pick and reset). */
  currentBranch?: string;
  /** The cherry-pick, revert, merge or rebase in progress (SPEC F16.1). */
  operation?: OperationInfo;
  /** Loaded commits in display order. */
  commits: Commit[];
  /** One graph row per commit (empty while a search filters the list). */
  rows: GraphRow[];
  /** The host reports more commits beyond the loaded ones. */
  hasMore: boolean;
  /** A request to the host is in flight. */
  loading: boolean;
  /** The list is a preview in date order; the topological one has not arrived. */
  preliminary: boolean;
  /** Selected commits of the list (at most two); the last one is where the keyboard is. */
  selected: string[];
  /** The single selected commit is compared with the working tree. */
  worktree: boolean;
  /** The list starts with the row "Working tree changes" (SPEC F11). */
  workingTree: boolean;
  /** That row is selected; then `selected` is empty. */
  workingSelected: boolean;
  detail: Detail;
  /** Set once the user asked; dropped with the selection. */
  containedIn?: ContainedInState;
  /** A "Go to…" is loading the list (SPEC F13.3). */
  goTo: boolean;
  /**
   * `loading` stands for a `loadMore` request (not a new list); the host ignores it during a
   * "Go to…", so its end clears `loading`.
   */
  loadMorePending: boolean;
  /** Last error message from the host, cleared by the next successful block. */
  error?: string;
}

export function initialState(): ListState {
  return {
    repoName: '',
    filter: DEFAULT_FILTER,
    view: DEFAULT_VIEW_OPTIONS,
    display: DEFAULT_DISPLAY_OPTIONS,
    graph: true,
    canWrite: false,
    localBranches: [],
    remotes: [],
    commits: [],
    rows: [],
    hasMore: false,
    loading: false,
    preliminary: false,
    selected: [],
    worktree: false,
    workingTree: false,
    workingSelected: false,
    detail: { status: 'none' },
    goTo: false,
    loadMorePending: false,
  };
}

/**
 * Applies a message from the host.
 *
 * - `init` sets repo name, path and whether writing is allowed.
 * - `filter` sets filter, view options and graph visibility.
 * - `display` sets the display options; the list stays as it is.
 * - `repoState` updates that, the branch and remote names and the current branch.
 * - `operation` sets or clears the operation in progress.
 * - `commits` with `skip === 0` replaces the list (refresh, search, scope change). The selected
 *   commits that still exist stay selected (SPEC F2.6). If the selection changes, the file list
 *   of the old selection is dropped.
 * - `commits` with `skip > 0` appends a block. A block whose `skip` does not match the number of
 *   loaded commits is stale and ignored.
 * - `error` stops loading and shows the message. A preliminary list stays marked as such; a
 *   `loading` detail area is then requested by `requestAfter`.
 * - `files` and `detailError` fill the detail area; a file list that does not belong to the
 *   current selection is stale and ignored.
 */
export function applyMessage(state: ListState, message: ToWebview): ListState {
  switch (message.type) {
    case 'init':
      return {
        ...state,
        repoName: message.repoName,
        path: message.path,
        canWrite: message.canWrite,
      };
    case 'filter':
      return { ...state, filter: message.filter, view: message.view, graph: message.graph };
    case 'display':
      return { ...state, display: message.display };
    case 'workingTree': {
      // The row is gone (changes committed, filter changed, …): so is its selection.
      const lost = !message.present && state.workingSelected;
      return {
        ...state,
        workingTree: message.present,
        workingSelected: state.workingSelected && message.present,
        detail: lost ? { status: 'none' } : state.detail,
        containedIn: lost ? undefined : state.containedIn,
      };
    }
    case 'goToProgress':
      // The list is complete up to what was loaded; a `loadMore` that the host ignored meanwhile
      // must not leave the list "loading". A new list that is still loading keeps it.
      return message.active
        ? { ...state, goTo: true }
        : {
            ...state,
            goTo: false,
            loading: state.loadMorePending ? false : state.loading,
            loadMorePending: false,
          };
    case 'reveal':
      return indexOfHash(state.commits, message.hash) < 0 ? state : select(state, [message.hash]);
    case 'containedIn': {
      const asked = state.containedIn;
      if (asked?.hash !== message.hash || asked.status !== 'loading') {
        return state;
      }
      const { hash, branches, remotes, tags, error } = message;
      return {
        ...state,
        containedIn:
          error === undefined
            ? { hash, status: 'ready', branches, remotes, tags }
            : { hash, status: 'error', message: error },
      };
    }
    case 'repoState': {
      const { canWrite, localBranches, remotes, currentBranch } = message;
      return { ...state, canWrite, localBranches, remotes, currentBranch };
    }
    case 'operation':
      return { ...state, operation: message.operation };
    case 'commits': {
      if (message.skip === 0) {
        const commits = message.commits;
        const kept = state.selected.filter((hash) => indexOfHash(commits, hash) >= 0);
        const unchanged = kept.length === state.selected.length;
        // The row stays selected through a refresh; the host reports it again when it is gone.
        return {
          ...state,
          commits,
          rows: message.rows,
          hasMore: message.hasMore,
          // The final list of a preliminary one is still on its way.
          loading: message.preliminary === true,
          loadMorePending: false,
          preliminary: message.preliminary === true,
          error: undefined,
          selected: kept,
          worktree: unchanged && state.worktree,
          detail: unchanged ? state.detail : { status: kept.length === 0 ? 'none' : 'loading' },
          containedIn: unchanged ? state.containedIn : undefined,
        };
      }
      if (message.skip !== state.commits.length) {
        return state;
      }
      return {
        ...state,
        commits: state.commits.concat(message.commits),
        rows: state.rows.concat(message.rows),
        hasMore: message.hasMore,
        loading: false,
        loadMorePending: false,
        error: undefined,
      };
    }
    case 'navigateHistory':
      // Handled by main.ts (it needs the history); no change of the list.
      return state;
    case 'error':
      return { ...state, loading: false, loadMorePending: false, error: message.message };
    case 'files': {
      if (!belongsToSelection(state, message)) {
        return state;
      }
      const { left, right, details, files } = message;
      return { ...state, detail: { status: 'ready', left, right, details, files } };
    }
    case 'detailError':
      return state.selected.length === 0 && !state.workingSelected
        ? state
        : { ...state, detail: { status: 'error', message: message.message } };
  }
}

function belongsToSelection(
  state: ListState,
  message: Extract<ToWebview, { type: 'files' }>,
): boolean {
  const { left, right, details } = message;
  const [first, second] = state.selected;
  if (state.workingSelected) {
    return right === WORKTREE && details === undefined;
  }
  if (first === undefined) {
    return false;
  }
  if (state.worktree) {
    return left === first && right === WORKTREE;
  }
  if (second === undefined) {
    return right === first && details !== undefined;
  }
  return (left === first && right === second) || (left === second && right === first);
}

/**
 * The request to send after `message` was applied, if any.
 *
 * - After a new list, the kept selection is loaded again (the working tree may differ). Not for a
 *   preliminary list, which is replaced soon.
 * - After an error, a detail area that is still loading may wait for nothing: the preview had
 *   dropped a selected commit, and the final list that would have triggered the request failed.
 */
export function requestAfter(state: ListState, message: ToWebview): ToHost | undefined {
  const needed =
    (message.type === 'commits' && message.skip === 0 && message.preliminary !== true) ||
    (message.type === 'reveal' && state.detail.status === 'loading') ||
    (message.type === 'error' && state.detail.status === 'loading');
  return needed ? detailRequest(state) : undefined;
}

/** Selects commits; unknown hashes are dropped. The file list of the selection is awaited. */
export function select(state: ListState, hashes: readonly string[]): ListState {
  const selected = hashes.filter((hash) => indexOfHash(state.commits, hash) >= 0).slice(0, 2);
  return {
    ...state,
    selected,
    worktree: false,
    workingSelected: false,
    detail: { status: selected.length === 0 ? 'none' : 'loading' },
    containedIn: undefined,
  };
}

/** Selects the row "Working tree changes"; its file list is awaited. */
export function selectWorkingTree(state: ListState): ListState {
  return state.workingTree
    ? {
        ...state,
        selected: [],
        worktree: false,
        workingSelected: true,
        detail: { status: 'loading' },
        containedIn: undefined,
      }
    : state;
}

/** Selects one commit for the comparison with the working tree. */
export function compareWorktree(state: ListState, hash: string): ListState {
  const next = select(state, [hash]);
  return { ...next, worktree: next.selected.length === 1 };
}

/** The message that asks the host for the file list of the selection, if there is one. */
export function detailRequest(state: ListState): ToHost | undefined {
  const [first, second] = state.selected;
  if (state.workingSelected) {
    return { type: 'selectWorkingTree' };
  }
  if (first === undefined) {
    return undefined;
  }
  if (state.worktree) {
    return { type: 'compareWorkingTree', hash: first };
  }
  return { type: 'selectCommits', hashes: second === undefined ? [first] : [first, second] };
}

/** "Contained in" was requested for `hash`; the host's answer follows. */
export function requestContainedIn(state: ListState, hash: string): ListState {
  return { ...state, containedIn: { hash, status: 'loading' } };
}

/** The single selected commit, if exactly one commit (not the working tree row) is selected. */
export function currentCommit(state: ListState): string | undefined {
  return state.selected.length === 1 && !state.workingSelected ? state.selected[0] : undefined;
}

/** A new filter, before it is sent; the host answers with `filter` and the new list. */
export function setFilter(state: ListState, filter: LogFilter): ListState {
  return { ...state, filter, loading: true, loadMorePending: false };
}

/** New view options, before they are sent. */
export function setView(state: ListState, view: ViewOptions): ListState {
  return { ...state, view };
}

/** New display options, before they are sent. The list stays as it is. */
export function setDisplay(state: ListState, display: DisplayOptions): ListState {
  return { ...state, display };
}

/** Marks a request for a new list (refresh, view options) as in flight or finished. */
export function setLoading(state: ListState, loading: boolean): ListState {
  return { ...state, loading, loadMorePending: false };
}

/** A `loadMore` request is in flight. */
export function requestMore(state: ListState): ListState {
  return { ...state, loading: true, loadMorePending: true };
}

/**
 * The external directory comparison of the working tree row (SPEC F11.3): HEAD of the delivered
 * list ↔ working tree. `undefined` unless the row is selected and its file list has arrived.
 */
export function workingTreeDirDiff(state: ListState): ToHost | undefined {
  const detail = state.detail;
  return state.workingSelected &&
    detail.status === 'ready' &&
    detail.right === WORKTREE &&
    detail.left !== ''
    ? { type: 'openDirDiff', left: detail.left, right: detail.right }
    : undefined;
}
