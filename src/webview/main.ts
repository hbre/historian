// Webview entry point (bundle dist/webview/main.js, iife). Knows only the message protocol
// from src/shared/protocol.ts; no vscode import.
import './styles.css';
import { applyDisplayChange } from '../core/displayOptions';
import { WORKTREE } from '../core/gitArgs';
import type { ToHost, ToWebview } from '../shared/protocol';
import { chooseLanguage, dateLocale, setLanguage, t } from '../shared/l10n';
import type { DisplayChange, FileChange, LogFilter, Ref, ViewOptions } from '../shared/types';
import { WEBVIEW_IDS as ids } from '../shared/webviewIds';
import {
  commitActions,
  entryMessage,
  operationEntries,
  refActions,
  type ActionMenuEntry,
} from './actionMenu';
import { Avatars } from './avatar';
import { ColumnHeader } from './columnHeader';
import { CommitList } from './commitList';
import { showContextMenu, type MenuItem } from './contextMenu';
import { setDateLocale } from './dates';
import { DetailView } from './detailView';
import { displayMenuEntries } from './displayModel';
import { externalDiffEntry, fileMenuEntries } from './detailModel';
import { FilterBar } from './filterBar';
import { parsePastedHash } from './goToModel';
import { emptyHistory, stepBack, stepForward, visit, type History } from './history';
import { emptyListMessage, showLogOf } from './filterModel';
import { shouldLoadMore } from './listModel';
import { OperationBar } from './operationBar';
import { createSplitter } from './splitter';
import {
  applyMessage,
  compareWorktree,
  currentCommit,
  detailRequest,
  initialState,
  requestAfter,
  requestContainedIn,
  requestMore,
  select,
  selectWorkingTree,
  setDisplay,
  setFilter,
  setLoading,
  setView,
  workingTreeDirDiff,
  type ListState,
} from './state';

/** Provided by the VS Code webview runtime. */
declare function acquireVsCodeApi(): {
  postMessage(message: ToHost): void;
  getState(): unknown;
  setState(state: { detailHeight: number }): void;
};

// Before anything that has a text: the host wrote the page in the language that it chose.
setLanguage(chooseLanguage('auto', document.documentElement.lang));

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
  back: byId<HTMLButtonElement>(ids.back),
  forward: byId<HTMLButtonElement>(ids.forward),
  goTo: byId<HTMLButtonElement>(ids.goTo),
  goToCancel: byId<HTMLButtonElement>(ids.goToCancel),
  refresh: byId<HTMLButtonElement>(ids.refresh),
  fetch: byId<HTMLButtonElement>(ids.fetch),
  status: byId<HTMLElement>(ids.status),
  operationBar: byId<HTMLElement>(ids.operationBar),
  error: byId<HTMLElement>(ids.error),
  empty: byId<HTMLElement>(ids.empty),
  listHeader: byId<HTMLElement>(ids.listHeader),
  list: byId<HTMLElement>(ids.list),
  splitter: byId<HTMLElement>(ids.splitter),
  detail: byId<HTMLElement>(ids.detail),
  commitInfo: byId<HTMLElement>(ids.commitInfo),
  fileList: byId<HTMLElement>(ids.fileList),
};

let state: ListState = initialState();
/** The commits the user visited (SPEC F13.2). */
let history: History = emptyHistory();

const filterBar = new FilterBar(
  {
    scope: byId<HTMLSelectElement>(ids.scope),
    range: byId<HTMLSelectElement>(ids.range),
    swap: byId<HTMLButtonElement>(ids.swap),
    since: byId<HTMLInputElement>(ids.since),
    until: byId<HTMLInputElement>(ids.until),
    searchField: byId<HTMLSelectElement>(ids.searchField),
    search: byId<HTMLInputElement>(ids.search),
    regex: byId<HTMLButtonElement>(ids.regex),
    matchCase: byId<HTMLButtonElement>(ids.matchCase),
    clear: byId<HTMLButtonElement>(ids.clearFilters),
    view: byId<HTMLButtonElement>(ids.viewMenu),
  },
  {
    current: () => ({ filter: state.filter, view: state.view, path: state.path }),
    onFilter: changeFilter,
    onPickRefs: () => post({ type: 'pickRefs' }),
    onView: changeView,
    displayItems,
  },
);

const operationBar = new OperationBar(elements.operationBar, (action) =>
  post({ type: 'operationAction', action }),
);

const avatars = new Avatars(document);

const list = new CommitList(elements.list, avatars, {
  onSelect: (hashes) => requestDetail(select(state, hashes)),
  onSelectWorkingTree: () => requestDetail(selectWorkingTree(state)),
  onActivate: () => requestDetail(state),
  onContextMenu: showCommitMenu,
  onWorkingTreeContextMenu: showWorkingTreeMenu,
  onWindowChanged: (lastVisibleIndex) => requestMoreIfNeeded(lastVisibleIndex),
});

const columnHeader = new ColumnHeader(elements.listHeader, elements.list, {
  onWidth: (column, width) => changeDisplay({ widths: { [column]: width ?? null } }),
  onContextMenu: (x, y) => {
    const [first, ...others] = displayItems();
    if (first !== undefined) {
      showContextMenu(document, x, y, [{ ...first, separated: false }, ...others]);
    }
  },
});

const detailView = new DetailView(elements.commitInfo, elements.fileList, avatars, {
  onOpen: openWithDefaultTool,
  onContextMenu: showFileMenu,
  onParent: goToCommit,
  onContainedIn: (hash) => {
    setState(requestContainedIn(state, hash));
    post({ type: 'containedIn', hash });
  },
});

const stored = vscodeApi.getState() as { detailHeight?: unknown } | undefined;
createSplitter({
  splitter: elements.splitter,
  list: elements.list,
  detail: elements.detail,
  height: typeof stored?.detailHeight === 'number' ? stored.detailHeight : undefined,
  onResized: (detailHeight) => vscodeApi.setState({ detailHeight }),
});

/**
 * Takes over the new selection and asks the host for its file list. A single selected commit
 * becomes a step of the history unless `record` is false (going back or forward). The working
 * tree row and two commits are not recorded.
 */
function requestDetail(next: ListState, record = true): void {
  setState(next);
  const hash = currentCommit(next);
  if (record && hash !== undefined) {
    history = visit(history, hash);
    renderChrome();
  }
  const request = detailRequest(next);
  if (request !== undefined) {
    post(request);
  }
}

/** Selects a commit of the list and scrolls to it; the host is asked if it is not loaded yet. */
function goToCommit(hash: string, record = true): void {
  if (state.commits.some((commit) => commit.hash === hash)) {
    requestDetail(select(state, [hash]), record);
    list.reveal(hash);
  } else {
    post({ type: 'goTo', hash });
  }
}

const isLoaded = (hash: string): boolean => state.commits.some((commit) => commit.hash === hash);

function navigate(direction: 'back' | 'forward'): void {
  const step =
    direction === 'back'
      ? stepBack(history, currentCommit(state), isLoaded)
      : stepForward(history, isLoaded);
  if (step !== undefined) {
    history = step.history;
    goToCommit(step.hash, false);
  }
}

function showCommitMenu(hash: string, x: number, y: number, ref?: Ref): void {
  // A right click outside the selection selects the commit first.
  if (!state.selected.includes(hash)) {
    requestDetail(select(state, [hash]));
  }
  const targets = copyTargets(hash);
  const toItem = (entry: ActionMenuEntry, badge?: Ref): MenuItem => ({
    label: entry.label,
    disabled: entry.disabled,
    run: () => {
      const message = entryMessage(entry, hash, targets, badge);
      if (message !== undefined) {
        post(message);
      }
    },
  });
  const own = ref === undefined ? undefined : refActions(ref, state);
  if (own !== undefined) {
    const items = own.map((entry) => toItem(entry, ref));
    // SPEC F9.3; not for `<remote>/HEAD`, which has no menu.
    const next = ref === undefined ? undefined : showLogOf(state.filter, ref);
    if (ref !== undefined && next !== undefined && own.length > 0) {
      items.unshift({
        label: t('menu.showLogOf', { ref: ref.name }),
        run: () => changeFilter(next),
      });
    }
    if (items.length > 0) {
      showContextMenu(document, x, y, items);
    }
    return;
  }
  const items: MenuItem[] = [
    {
      label: t('menu.compareWorkingTree'),
      run: () => requestDetail(compareWorktree(state, hash)),
    },
    { label: t('menu.copyHash'), run: () => post({ type: 'copy', text: hash }) },
    {
      label: t('menu.copyMessage'),
      run: () => post({ type: 'copyCommitInfo', hashes: copyTargets(hash), what: 'message' }),
    },
    {
      label: t('menu.copyCommitInfo'),
      run: () => post({ type: 'copyCommitInfo', hashes: copyTargets(hash), what: 'all' }),
    },
    {
      label: t('menu.compareCommit'),
      run: () => post({ type: 'compareCommit', hash }),
    },
  ];
  const detail = state.detail;
  if (state.selected.length === 2 && detail.status === 'ready') {
    const { left, right } = detail;
    items.push({
      label: t('menu.compareSelected'),
      run: () => post({ type: 'openDirDiff', left, right }),
    });
  }
  items.push(...commitActions(state).map((entry) => toItem(entry)));
  items.push(
    ...operationEntries(state, targets.length).map((entry, i) => ({
      ...toItem(entry),
      separated: i === 0,
    })),
  );
  showContextMenu(document, x, y, items);
}

/**
 * The external directory comparison HEAD ↔ working tree (SPEC F11.3), asked for in the menu of
 * the working tree row. It needs the HEAD hash of the delivered list, so it waits for that.
 */
let dirDiffPending = false;

function runPendingDirDiff(): void {
  if (!dirDiffPending || state.detail.status === 'loading') {
    return;
  }
  dirDiffPending = false;
  const request = workingTreeDirDiff(state);
  if (request !== undefined) {
    post(request);
  }
}

function showWorkingTreeMenu(x: number, y: number): void {
  if (!state.workingSelected) {
    requestDetail(selectWorkingTree(state));
  }
  showContextMenu(document, x, y, [
    {
      label: t('menu.compareWorkingTreeRow'),
      run: () => {
        dirDiffPending = true;
        runPendingDirDiff();
      },
    },
  ]);
}

/** The commits a copy action is about: both selected commits, else the one clicked. */
function copyTargets(hash: string): [string] | [string, string] {
  const [first, second] = state.selected;
  return first !== undefined && second !== undefined && state.selected.includes(hash)
    ? [first, second]
    : [hash];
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
  const external = externalDiffEntry(file);
  const actions: MenuItem[] = fileMenuEntries(file, right).map((entry, i) => ({
    label: entry.label,
    disabled: entry.disabled,
    separated: i === 0,
    run: () => post({ type: 'fileAction', action: entry.action, hash: right, path: file.path }),
  }));
  showContextMenu(document, x, y, [
    { label: t('fileMenu.diffInternal'), run: () => diff('internal') },
    { ...external, run: () => diff('external') },
    {
      label: t(right === WORKTREE ? 'fileMenu.open.workingTree' : 'fileMenu.open.commit'),
      disabled: file.status === 'D',
      run: () => post({ type: 'openFileAtRevision', hash: right, path: file.path }),
    },
    { label: t('fileMenu.copyPath'), run: () => post({ type: 'copy', text: file.path }) },
    ...actions,
  ]);
}

/** Requests the next block when the user is near the loaded end (SPEC F2.4). */
function requestMoreIfNeeded(lastVisibleIndex: number): void {
  if (state.goTo) {
    return;
  }
  const needed = shouldLoadMore({
    hasMore: state.hasMore,
    loading: state.loading,
    loaded: state.commits.length,
    lastVisibleIndex,
  });
  if (needed) {
    setState(requestMore(state));
    post({ type: 'loadMore', skip: state.commits.length });
  }
}

/** A new filter from the filter bar or a badge menu; the host loads the list for it. */
function changeFilter(filter: LogFilter): void {
  setState(setFilter(state, filter));
  post({ type: 'setFilter', filter });
}

/** View options from the View menu; the host stores them and reloads if commits change. */
function changeView(view: ViewOptions): void {
  const { firstParent, noMerges, labeledOnly, followRenames } = state.view;
  const reloads =
    view.firstParent !== firstParent ||
    view.noMerges !== noMerges ||
    view.labeledOnly !== labeledOnly ||
    view.followRenames !== followRenames;
  const next = setView(state, view);
  setState(reloads ? setLoading(next, true) : next);
  post({ type: 'setView', view });
}

/** Display options from a menu or the header; the host stores them for all repositories. */
function changeDisplay(change: DisplayChange): void {
  setState(setDisplay(state, applyDisplayChange(state.display, change)));
  post({ type: 'setDisplay', change });
}

/** The display entries of the View menu and of the menu of the header (SPEC F19.3). */
function displayItems(): MenuItem[] {
  return displayMenuEntries(state.display).map((entry) => ({
    label: entry.label,
    checked: entry.checked,
    separated: entry.separated,
    run: () => changeDisplay(entry.change),
  }));
}

function setState(next: ListState): void {
  const previous = state;
  state = next;
  if (next.display !== previous.display) {
    if (next.display.gravatar !== avatars.enabled) {
      avatars.setEnabled(next.display.gravatar);
      detailView.updateAvatar();
    }
    list.setDisplay(next.display);
  }
  if (next.commits !== previous.commits) {
    // setCommits may call onWindowChanged, which reads the state set above.
    list.setCommits(next.commits, next.rows, next.selected);
  } else if (next.selected !== previous.selected) {
    list.setSelection(next.selected);
  }
  if (next.detail !== previous.detail || next.containedIn !== previous.containedIn) {
    detailView.show(next.detail, next.commits, next.containedIn);
  }
  list.setView(next.view);
  if (
    next.workingTree !== previous.workingTree ||
    next.workingSelected !== previous.workingSelected
  ) {
    list.setWorkingTree(next.workingTree, next.workingSelected);
  }
  // After the list, which knows the lanes of the graph.
  columnHeader.update(next.display, list.laneCount);
  renderChrome();
}

function renderChrome(): void {
  const { repoName, path, commits, hasMore, loading, preliminary, error } = state;
  elements.title.textContent = path === undefined ? repoName : `${repoName} · ${path}`;
  filterBar.render(state.filter);
  elements.fetch.disabled = !state.canWrite;
  operationBar.render(state.operation, state.canWrite);
  elements.back.disabled = stepBack(history, currentCommit(state), isLoaded) === undefined;
  elements.forward.disabled = stepForward(history, isLoaded) === undefined;
  elements.goToCancel.hidden = !state.goTo;
  elements.error.textContent = error ?? '';
  elements.error.hidden = error === undefined;
  const empty =
    !loading && commits.length === 0 && error === undefined
      ? emptyListMessage(state.filter, state.view)
      : undefined;
  elements.empty.textContent = empty ?? '';
  elements.empty.hidden = empty === undefined;

  const count = commits.length;
  let status: string;
  if (state.goTo) {
    status = t('status.commits.searching', { count });
  } else if (loading) {
    // With commits of a preliminary list: the final order is still being computed.
    status = count === 0 ? t('status.loading') : t('status.commits.loading', { count });
  } else if (count === 0) {
    status = t('status.none');
  } else if (preliminary) {
    // The topological list failed; this is what there is.
    status = t('status.commits.preliminary', { count });
  } else {
    status = t(hasMore ? 'status.commits.more' : 'status.commits', { count });
  }
  elements.status.textContent = status;
}

elements.refresh.addEventListener('click', () => {
  setState(setLoading(state, true));
  post({ type: 'refresh' });
});

elements.back.addEventListener('click', () => navigate('back'));
elements.forward.addEventListener('click', () => navigate('forward'));
elements.goTo.addEventListener('click', () => post({ type: 'goTo' }));
elements.goToCancel.addEventListener('click', () => post({ type: 'cancelGoTo' }));

// Pasting a hash while the list has the focus does the same as "Go to…".
document.addEventListener('paste', (event) => {
  if (!(event.target instanceof Node) || !elements.list.contains(event.target)) {
    return;
  }
  const hash = parsePastedHash(event.clipboardData?.getData('text/plain') ?? '');
  if (hash !== undefined) {
    event.preventDefault();
    post({ type: 'goTo', hash });
  }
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
  if (message.type === 'navigateHistory') {
    // From the keybindings `Alt+Left`/`Alt+Right`; in a text field they are cursor keys.
    const target = document.activeElement;
    const editing =
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
    if (!editing) {
      navigate(message.direction);
    }
    return;
  }
  if (message.type === 'commits' && message.skip === 0 && message.preliminary !== true) {
    avatars.retryFailed();
  }
  if (message.type === 'init') {
    setDateLocale(dateLocale(message.dates, navigator.languages));
  }
  setState(applyMessage(state, message));
  runPendingDirDiff();
  const request = requestAfter(state, message);
  if (request !== undefined) {
    post(request);
  }
  if (message.type === 'reveal' && currentCommit(state) === message.hash) {
    history = visit(history, message.hash);
    list.reveal(message.hash);
    renderChrome();
  }
});

detailView.show(state.detail, state.commits);
setState(setLoading(state, true));
post({ type: 'ready' });
