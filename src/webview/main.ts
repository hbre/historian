// Webview entry point (bundle dist/webview/main.js, iife). Knows only the message protocol
// from src/shared/protocol.ts; no vscode import.
import './styles.css';
import type { ToHost, ToWebview } from '../shared/protocol';
import { WEBVIEW_IDS as ids } from '../shared/webviewIds';
import { CommitList } from './commitList';
import { shouldLoadMore } from './listModel';
import { applyMessage, initialState, selectHash, setLoading, type ListState } from './state';

/** Debounce for the search field in milliseconds. */
const SEARCH_DEBOUNCE_MS = 250;

/** Provided by the VS Code webview runtime. */
declare function acquireVsCodeApi(): { postMessage(message: ToHost): void };

const vscodeApi = acquireVsCodeApi();

function post(message: ToHost): void {
  vscodeApi.postMessage(message);
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id} in the log view.`);
  }
  return element as T;
}

const elements = {
  title: byId<HTMLElement>(ids.title),
  search: byId<HTMLInputElement>(ids.search),
  scope: byId<HTMLInputElement>(ids.scope),
  refresh: byId<HTMLButtonElement>(ids.refresh),
  status: byId<HTMLElement>(ids.status),
  error: byId<HTMLElement>(ids.error),
  list: byId<HTMLElement>(ids.list),
};

let state: ListState = initialState();
let searchTimer: number | undefined;

const list = new CommitList(elements.list, {
  onSelect: (hash) => {
    state = selectHash(state, hash);
    post({ type: 'selectCommits', hashes: [hash] });
  },
  onActivate: (hash) => {
    state = selectHash(state, hash);
    post({ type: 'selectCommits', hashes: [hash] });
  },
  onWindowChanged: (lastVisibleIndex) => requestMoreIfNeeded(lastVisibleIndex),
});

/** Requests the next block when the user is near the loaded end (SPEC F2.4). */
function requestMoreIfNeeded(lastVisibleIndex: number): void {
  const needed = shouldLoadMore({
    hasMore: state.hasMore,
    loading: state.loading,
    loaded: state.commits.length,
    lastVisibleIndex,
  });
  if (needed) {
    setState(setLoading(state, true));
    post({ type: 'loadMore', skip: state.commits.length });
  }
}

/** Requests a fresh list from the top (refresh, search, scope change). */
function reload(message: Extract<ToHost, { type: 'refresh' | 'search' | 'setScope' }>): void {
  setState(setLoading(state, true));
  post(message);
}

function setState(next: ListState): void {
  const previous = state;
  state = next;
  if (next.commits !== previous.commits) {
    // setCommits may call onWindowChanged, which reads the state set above.
    list.setCommits(next.commits, next.rows, next.selectedHash);
  } else if (next.selectedHash !== previous.selectedHash) {
    list.setSelectedHash(next.selectedHash);
  }
  renderChrome();
}

function renderChrome(): void {
  const { repoName, path, commits, hasMore, loading, error } = state;
  elements.title.textContent = path === undefined ? repoName : `${repoName} · ${path}`;
  elements.scope.checked = state.allBranches;
  elements.error.textContent = error ?? '';
  elements.error.hidden = error === undefined;

  let status: string;
  if (loading) {
    status = commits.length === 0 ? 'Loading…' : `${commits.length} commits, loading…`;
  } else if (commits.length === 0) {
    status = 'No commits';
  } else {
    status = `${commits.length} commits${hasMore ? ' (more on scroll)' : ''}`;
  }
  elements.status.textContent = status;
}

elements.search.addEventListener('input', () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    reload({ type: 'search', query: elements.search.value });
  }, SEARCH_DEBOUNCE_MS);
});

elements.scope.addEventListener('change', () => {
  reload({ type: 'setScope', allBranches: elements.scope.checked });
});

elements.refresh.addEventListener('click', () => {
  reload({ type: 'refresh' });
});

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const data = event.data;
  if (typeof data !== 'object' || data === null || !('type' in data)) {
    return;
  }
  setState(applyMessage(state, data as ToWebview));
});

setState(setLoading(state, true));
post({ type: 'ready' });
