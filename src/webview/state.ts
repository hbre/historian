// Webview state and its reducer. Pure: no DOM, no VS Code API.
import type { ToWebview } from '../shared/protocol';
import type { Commit, GraphRow } from '../shared/types';
import { indexOfHash } from './listModel';

export interface ListState {
  repoName: string;
  path?: string;
  allBranches: boolean;
  /** Loaded commits in display order. */
  commits: Commit[];
  /** One graph row per commit (empty while a search filters the list). */
  rows: GraphRow[];
  /** The host reports more commits beyond the loaded ones. */
  hasMore: boolean;
  /** A request to the host is in flight. */
  loading: boolean;
  /** Hash of the selected commit, if it is in the list. */
  selectedHash?: string;
  /** Last error message from the host, cleared by the next successful block. */
  error?: string;
}

export function initialState(): ListState {
  return {
    repoName: '',
    allBranches: true,
    commits: [],
    rows: [],
    hasMore: false,
    loading: false,
  };
}

/**
 * Applies a message from the host.
 *
 * - `init` sets repo name, path and scope.
 * - `commits` with `skip === 0` replaces the list (refresh, search, scope change). The selection
 *   is kept if the commit still exists (SPEC F2.6), otherwise it is cleared.
 * - `commits` with `skip > 0` appends a block. A block whose `skip` does not match the number of
 *   loaded commits is stale and ignored.
 * - `error` stops loading and shows the message.
 * - `files` belongs to the detail view (T11) and does not change the list state.
 */
export function applyMessage(state: ListState, message: ToWebview): ListState {
  switch (message.type) {
    case 'init':
      return {
        ...state,
        repoName: message.repoName,
        path: message.path,
        allBranches: message.allBranches,
      };
    case 'commits': {
      if (message.skip === 0) {
        const commits = message.commits;
        const kept =
          state.selectedHash !== undefined && indexOfHash(commits, state.selectedHash) >= 0
            ? state.selectedHash
            : undefined;
        return {
          ...state,
          commits,
          rows: message.rows,
          hasMore: message.hasMore,
          loading: false,
          error: undefined,
          selectedHash: kept,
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
        error: undefined,
      };
    }
    case 'error':
      return { ...state, loading: false, error: message.message };
    case 'files':
      return state;
  }
}

/** Selects the commit with this hash; an unknown hash clears the selection. */
export function selectHash(state: ListState, hash: string | undefined): ListState {
  if (hash === undefined || indexOfHash(state.commits, hash) < 0) {
    return { ...state, selectedHash: undefined };
  }
  return { ...state, selectedHash: hash };
}

/** Marks a request as in flight or finished. */
export function setLoading(state: ListState, loading: boolean): ListState {
  return { ...state, loading };
}
