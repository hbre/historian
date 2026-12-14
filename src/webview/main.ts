// Webview entry point (bundle dist/webview/main.js, iife). Knows only the message protocol
// from src/shared/protocol.ts; no vscode import.
import './styles.css';
import { WORKTREE } from '../core/gitArgs';
import type { ToHost, ToWebview } from '../shared/protocol';
import type { FileChange, Ref } from '../shared/types';
import { WEBVIEW_IDS as ids } from '../shared/webviewIds';
import { commitActions, refActions, type ActionMenuEntry } from './actionMenu';
import { CommitList } from './commitList';
import { showContextMenu, type MenuItem } from './contextMenu';
import { DetailView } from './detailView';
import { shouldLoadMore } from './listModel';
import { createSplitter } from './splitter';
import {
  applyMessage,
  compareWorktree,
  detailRequest,
  initialState,
  requestAfter,
  select,
  setLoading,
  setScope,
  type ListState,
} from './state';

/** Debounce for the search field in milliseconds. */
const SEARCH_DEBOUNCE_MS = 250;

/** Provided by the VS Code webview runtime. */
declare function acquireVsCodeApi(): {
  postMessage(message: ToHost): void;
  getState(): unknown;
  setState(state: { detailHeight: number }): void;
};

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
  fetch: byId<HTMLButtonElement>(ids.fetch),
  status: byId<HTMLElement>(ids.status),
  error: byId<HTMLElement>(ids.error),
  list: byId<HTMLElement>(ids.list),
  splitter: byId<HTMLElement>(ids.splitter),
  detail: byId<HTMLElement>(ids.detail),
  commitInfo: byId<HTMLElement>(ids.commitInfo),
  fileList: byId<HTMLElement>(ids.fileList),
};

let state: ListState = initialState();
let searchTimer: number | undefined;

const list = new CommitList(elements.list, {
  onSelect: (hashes) => requestDetail(select(state, hashes)),
  onActivate: () => requestDetail(state),
  onContextMenu: showCommitMenu,
  onWindowChanged: (lastVisibleIndex) => requestMoreIfNeeded(lastVisibleIndex),
});

const detailView = new DetailView(elements.commitInfo, elements.fileList, {
  onOpen: openWithDefaultTool,
  onContextMenu: showFileMenu,
});

const stored = vscodeApi.getState() as { detailHeight?: unknown } | undefined;
createSplitter({
  splitter: elements.splitter,
  list: elements.list,
  detail: elements.detail,
  height: typeof stored?.detailHeight === 'number' ? stored.detailHeight : undefined,
  onResized: (detailHeight) => vscodeApi.setState({ detailHeight }),
});

/** Takes over the new selection and asks the host for its file list. */
function requestDetail(next: ListState): void {
  setState(next);
  const request = detailRequest(next);
  if (request !== undefined) {
    post(request);
  }
}

function showCommitMenu(hash: string, x: number, y: number, ref?: Ref): void {
  // A right click outside the selection selects the commit first.
  if (!state.selected.includes(hash)) {
    requestDetail(select(state, [hash]));
  }
  const toItem = (entry: ActionMenuEntry, badge?: Ref): MenuItem => ({
    label: entry.label,
    disabled: entry.disabled,
    run: () => post({ type: 'refAction', action: entry.action, hash, ref: badge }),
  });
  const own = ref === undefined ? undefined : refActions(ref, state);
  if (own !== undefined) {
    if (own.length > 0) {
      showContextMenu(
        document,
        x,
        y,
        own.map((entry) => toItem(entry, ref)),
      );
    }
    return;
  }
  const items: MenuItem[] = [
    {
      label: 'Compare with working tree',
      run: () => requestDetail(compareWorktree(state, hash)),
    },
    { label: 'Copy hash', run: () => post({ type: 'copy', text: hash }) },
    {
      label: 'Compare entire commit externally',
      run: () => post({ type: 'compareCommit', hash }),
    },
  ];
  const detail = state.detail;
  if (state.selected.length === 2 && detail.status === 'ready') {
    const { left, right } = detail;
    items.push({
      label: 'Compare selected commits externally',
      run: () => post({ type: 'openDirDiff', left, right }),
    });
  }
  items.push(...commitActions(state).map((entry) => toItem(entry)));
  showContextMenu(document, x, y, items);
}

function openWithDefaultTool(file: FileChange): void {
  if (state.detail.status === 'ready') {
    const { left, right } = state.detail;
    post({ type: 'openDiff', mode: 'default', left, right, file });
  }
}

function showFileMenu(file: FileChange, x: number, y: number): void {
  if (state.detail.status !== 'ready') {
    return;
  }
  // The revisions of the list the file is in; the host drops the message if they are outdated.
  const { left, right } = state.detail;
  const diff = (mode: 'internal' | 'external'): void =>
    post({ type: 'openDiff', mode, left, right, file });
  showContextMenu(document, x, y, [
    { label: 'Diff (internal)', run: () => diff('internal') },
    { label: 'Diff (external)', run: () => diff('external') },
    {
      label: right === WORKTREE ? 'Open file in the working tree' : 'Open file in this version',
      disabled: file.status === 'D',
      run: () => post({ type: 'openFileAtRevision', hash: right, path: file.path }),
    },
    { label: 'Copy path', run: () => post({ type: 'copy', text: file.path }) },
  ]);
}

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
    list.setCommits(next.commits, next.rows, next.selected);
  } else if (next.selected !== previous.selected) {
    list.setSelection(next.selected);
  }
  if (next.detail !== previous.detail) {
    detailView.show(next.detail, next.commits);
  }
  renderChrome();
}

function renderChrome(): void {
  const { repoName, path, commits, hasMore, loading, preliminary, error } = state;
  elements.title.textContent = path === undefined ? repoName : `${repoName} · ${path}`;
  elements.scope.checked = state.allBranches;
  elements.fetch.disabled = !state.canWrite;
  elements.error.textContent = error ?? '';
  elements.error.hidden = error === undefined;

  let status: string;
  if (loading) {
    // With commits of a preliminary list: the final order is still being computed.
    status = commits.length === 0 ? 'Loading…' : `${commits.length} commits, loading…`;
  } else if (commits.length === 0) {
    status = 'No commits';
  } else if (preliminary) {
    // The topological list failed; this is what there is.
    status = `${commits.length} commits, preliminary order`;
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
  const allBranches = elements.scope.checked;
  // Before `reload`, which redraws the checkbox from the state.
  state = setScope(state, allBranches);
  reload({ type: 'setScope', allBranches });
});

elements.refresh.addEventListener('click', () => {
  reload({ type: 'refresh' });
});

elements.fetch.addEventListener('click', () => {
  post({ type: 'fetch' });
});

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  // VS Code delivers the messages of the extension with the origin of the webview itself.
  if (event.origin !== window.origin) {
    return;
  }
  const data = event.data;
  if (typeof data !== 'object' || data === null || !('type' in data)) {
    return;
  }
  const message = data as ToWebview;
  setState(applyMessage(state, message));
  const request = requestAfter(state, message);
  if (request !== undefined) {
    post(request);
  }
});

detailView.show(state.detail, state.commits);
setState(setLoading(state, true));
post({ type: 'ready' });
