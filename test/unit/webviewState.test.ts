import { describe, expect, it } from 'vitest';
import type { ToWebview } from '../../src/shared/protocol';
import type { Commit, CommitDetails, GraphRow, LogFilter } from '../../src/shared/types';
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
  setLoading,
  setFilter,
  setView,
  type ListState,
} from '../../src/webview/state';

function hash(i: number): string {
  return i.toString(16).padStart(40, '0');
}

function commit(i: number): Commit {
  return {
    hash: hash(i),
    parents: [],
    author: 'Ada',
    authorEmail: 'ada@example.com',
    authorDate: 0,
    subject: `commit ${i}`,
    refs: [],
  };
}

function row(): GraphRow {
  return { lane: 0, color: 0, lines: [] };
}

function commitsMessage(
  skip: number,
  count: number,
  hasMore = true,
): Extract<ToWebview, { type: 'commits' }> {
  const commits = Array.from({ length: count }, (_, i) => commit(skip + i));
  return { type: 'commits', skip, commits, rows: commits.map(row), hasMore };
}

describe('applyMessage', () => {
  it('stores the repo name, path and scope from init', () => {
    const state = applyMessage(initialState(), {
      type: 'init',
      repoName: 'historian',
      path: 'src/core',
      canWrite: true,
    });
    expect(state.repoName).toBe('historian');
    expect(state.path).toBe('src/core');
    expect(state.canWrite).toBe(true);
  });

  it('stores filter, view options and graph visibility from filter', () => {
    const filter: LogFilter = { scope: { kind: 'current' }, since: 5 };
    const view = { ...initialState().view, noMerges: true };
    const state = applyMessage(initialState(), { type: 'filter', filter, view, graph: false });
    expect(state).toMatchObject({ filter, view, graph: false });
  });

  it('stores the display options from display and keeps the list and the selection', () => {
    expect(initialState().display).toEqual({
      widths: {},
      hiddenColumns: [],
      relativeDates: false,
      gravatar: false,
    });
    const start = select(applyMessage(initialState(), commitsMessage(0, 2)), [hash(1)]);
    const display = {
      widths: { author: 200 },
      hiddenColumns: ['graph' as const],
      relativeDates: true,
      gravatar: true,
    };
    const state = applyMessage(start, { type: 'display', display });
    expect(state).toEqual({ ...start, display });
    expect(requestAfter(state, { type: 'display', display })).toBeUndefined();
  });

  it('replaces the list on skip 0 and clears loading and error', () => {
    const start: ListState = { ...initialState(), loading: true, error: 'old' };
    const state = applyMessage(start, commitsMessage(0, 3));
    expect(state.commits.map((c) => c.hash)).toEqual([hash(0), hash(1), hash(2)]);
    expect(state.rows).toHaveLength(3);
    expect(state.hasMore).toBe(true);
    expect(state.loading).toBe(false);
    expect(state.error).toBeUndefined();
  });

  it('appends a block when skip matches the loaded count', () => {
    let state = applyMessage(initialState(), commitsMessage(0, 2));
    state = applyMessage(state, commitsMessage(2, 2, false));
    expect(state.commits).toHaveLength(4);
    expect(state.rows).toHaveLength(4);
    expect(state.hasMore).toBe(false);
  });

  it('ignores a stale block whose skip does not match', () => {
    const state = applyMessage(initialState(), commitsMessage(0, 2));
    expect(applyMessage(state, commitsMessage(5, 2))).toBe(state);
    expect(applyMessage(state, commitsMessage(1, 2))).toBe(state);
  });

  it('keeps the selection after a replace if the commit still exists', () => {
    let state = applyMessage(initialState(), commitsMessage(0, 3));
    state = select(state, [hash(1)]);
    state = applyMessage(state, commitsMessage(0, 2));
    expect(state.selected).toEqual([hash(1)]);
  });

  it('clears the selection after a replace if the commit is gone', () => {
    let state = applyMessage(initialState(), commitsMessage(0, 3));
    state = select(state, [hash(2)]);
    state = applyMessage(state, commitsMessage(0, 2));
    expect(state.selected).toEqual([]);
  });

  it('stores errors and stops loading', () => {
    const state = applyMessage(setLoading(initialState(), true), {
      type: 'error',
      message: 'git failed',
    });
    expect(state.error).toBe('git failed');
    expect(state.loading).toBe(false);
  });

  it('keeps the remaining commit of a pair and clears the detail', () => {
    let state = applyMessage(initialState(), commitsMessage(0, 3));
    state = select(state, [hash(0), hash(2)]);
    state = applyMessage(state, commitsMessage(0, 2));
    expect(state.selected).toEqual([hash(0)]);
    expect(state.detail).toEqual({ status: 'loading' });
  });

  it('takes only the file list of the current selection', () => {
    let state = select(applyMessage(initialState(), commitsMessage(0, 3)), [hash(1)]);
    const details = { hash: hash(1) } as CommitDetails;
    const single: ToWebview = {
      type: 'files',
      left: `${hash(1)}^1`,
      right: hash(1),
      details,
      files: [],
    };
    const range: ToWebview = { type: 'files', left: hash(2), right: hash(0), files: [] };
    const tree: ToWebview = { ...single, left: hash(1), right: 'WORKTREE' };

    expect(applyMessage(state, single).detail.status).toBe('ready');
    expect(applyMessage(state, range)).toBe(state);
    expect(applyMessage(state, tree)).toBe(state);

    state = select(state, [hash(0), hash(2)]);
    expect(applyMessage(state, single)).toBe(state);
    expect(applyMessage(state, range).detail.status).toBe('ready');

    state = compareWorktree(state, hash(1));
    expect(applyMessage(state, single)).toBe(state);
    expect(applyMessage(state, tree).detail.status).toBe('ready');
  });

  it('shows a detail error only while something is selected', () => {
    const start = applyMessage(initialState(), commitsMessage(0, 2));
    const message: ToWebview = { type: 'detailError', message: 'no' };
    expect(applyMessage(start, message)).toBe(start);
    expect(applyMessage(select(start, [hash(0)]), message).detail).toEqual({
      status: 'error',
      message: 'no',
    });
    // The working tree row (e.g. Restricted Mode): `selected` is empty, the error still shows.
    const row = selectWorkingTree(applyMessage(start, { type: 'workingTree', present: true }));
    expect(applyMessage(row, message).detail).toEqual({ status: 'error', message: 'no' });
  });
});

describe('select, detailRequest and setLoading', () => {
  it('selects loaded commits and drops unknown hashes', () => {
    const state = applyMessage(initialState(), commitsMessage(0, 2));
    expect(select(state, [hash(1)]).selected).toEqual([hash(1)]);
    expect(select(state, [hash(9)]).detail).toEqual({ status: 'none' });
    expect(select(state, [hash(9)]).selected).toEqual([]);
  });

  it('asks the host for what is selected', () => {
    const state = applyMessage(initialState(), commitsMessage(0, 2));
    expect(detailRequest(state)).toBeUndefined();
    expect(detailRequest(select(state, [hash(0), hash(1)]))).toEqual({
      type: 'selectCommits',
      hashes: [hash(0), hash(1)],
    });
    expect(detailRequest(compareWorktree(state, hash(1)))).toEqual({
      type: 'compareWorkingTree',
      hash: hash(1),
    });
  });

  it('toggles the loading flag', () => {
    expect(setLoading(initialState(), true).loading).toBe(true);
    expect(setLoading(setLoading(initialState(), true), false).loading).toBe(false);
  });
});

describe('setFilter and setView', () => {
  it('keep the chosen filter across blocks until the host sends another one', () => {
    const filter: LogFilter = { scope: { kind: 'current' } };
    let state = setFilter(initialState(), filter);
    expect(state.loading).toBe(true);
    state = applyMessage(state, commitsMessage(0, 2));
    expect(state.filter).toBe(filter);
    const view = { ...state.view, hiddenLabels: ['tag' as const] };
    expect(setView(state, view).view).toBe(view);
  });
});

describe('preliminary list', () => {
  it('keeps loading until the final list replaces it', () => {
    let state = applyMessage(initialState(), {
      ...commitsMessage(0, 2, false),
      preliminary: true,
    });
    expect(state.commits).toHaveLength(2);
    expect(state.loading).toBe(true);
    state = select(state, [hash(1)]);
    state = applyMessage(state, commitsMessage(0, 3));
    expect(state.loading).toBe(false);
    expect(state.selected).toEqual([hash(1)]);
  });
});

describe('failed topological list after a preview', () => {
  const failed: ToWebview = { type: 'error', message: 'boom' };

  it('requests the loading detail again and keeps the list marked as preliminary', () => {
    let state = applyMessage(initialState(), commitsMessage(0, 3));
    state = select(state, [hash(0), hash(2)]);
    const preview: ToWebview = { ...commitsMessage(0, 2, false), preliminary: true };
    state = applyMessage(state, preview);
    expect(state.detail).toEqual({ status: 'loading' });
    expect(requestAfter(state, preview)).toBeUndefined();

    state = applyMessage(state, failed);
    expect(state).toMatchObject({ loading: false, preliminary: true, error: 'boom' });
    expect(requestAfter(state, failed)).toEqual({ type: 'selectCommits', hashes: [hash(0)] });
  });

  it('requests nothing without a loading detail, and the final list ends the preview', () => {
    const preview: ToWebview = { ...commitsMessage(0, 2, false), preliminary: true };
    let state = applyMessage(initialState(), preview);
    expect(requestAfter(applyMessage(state, failed), failed)).toBeUndefined();
    const final = commitsMessage(0, 2);
    state = applyMessage(state, final);
    expect(state.preliminary).toBe(false);
    state = select(state, [hash(1)]);
    expect(requestAfter(state, final)).toEqual({ type: 'selectCommits', hashes: [hash(1)] });
  });
});

describe('repoState', () => {
  it('stores what the menus of the ref badges need', () => {
    const state = applyMessage(initialState(), {
      type: 'repoState',
      canWrite: true,
      localBranches: ['main'],
      remotes: ['origin'],
    });
    expect(state).toMatchObject({ canWrite: true, localBranches: ['main'], remotes: ['origin'] });
  });
});

describe('operation and current branch (iteration 4)', () => {
  it('stores the current branch; none means detached', () => {
    let state = applyMessage(initialState(), {
      type: 'repoState',
      canWrite: true,
      localBranches: ['main'],
      remotes: [],
      currentBranch: 'main',
    });
    expect(state.currentBranch).toBe('main');
    state = applyMessage(state, {
      type: 'repoState',
      canWrite: true,
      localBranches: ['main'],
      remotes: [],
    });
    expect(state.currentBranch).toBeUndefined();
  });

  it('sets and clears the operation', () => {
    let state = applyMessage(initialState(), {
      type: 'operation',
      operation: { kind: 'cherry-pick', unresolved: 1 },
    });
    expect(state.operation).toEqual({ kind: 'cherry-pick', unresolved: 1 });
    state = applyMessage(state, { type: 'operation' });
    expect(state.operation).toBeUndefined();
  });

  it('keeps the operation through a new list', () => {
    let state = applyMessage(initialState(), {
      type: 'operation',
      operation: { kind: 'revert', unresolved: 0 },
    });
    state = applyMessage(state, commitsMessage(0, 3));
    expect(state.operation).toEqual({ kind: 'revert', unresolved: 0 });
  });
});

describe('navigation state (SPEC F13)', () => {
  const loaded = (): ListState => applyMessage(initialState(), commitsMessage(0, 5));

  it('reveal selects a loaded commit and asks for its details', () => {
    const state = applyMessage(loaded(), { type: 'reveal', hash: hash(3) });
    expect(state.selected).toEqual([hash(3)]);
    expect(state.detail).toEqual({ status: 'loading' });
    expect(requestAfter(state, { type: 'reveal', hash: hash(3) })).toEqual({
      type: 'selectCommits',
      hashes: [hash(3)],
    });
  });

  it('ignores a reveal of a commit that is not loaded', () => {
    const state = loaded();
    expect(applyMessage(state, { type: 'reveal', hash: hash(9) })).toBe(state);
  });

  it('reveal replaces the working tree row selection', () => {
    let state = applyMessage(loaded(), { type: 'workingTree', present: true });
    state = selectWorkingTree(state);
    state = applyMessage(state, { type: 'reveal', hash: hash(1) });
    expect(state.workingSelected).toBe(false);
    expect(state.selected).toEqual([hash(1)]);
  });

  it('tracks a running "Go to…" and ends a stuck loading flag', () => {
    let state = requestMore(loaded());
    state = applyMessage(state, { type: 'goToProgress', active: true });
    expect(state).toMatchObject({ goTo: true, loading: true });
    state = applyMessage(state, { type: 'goToProgress', active: false });
    expect(state).toMatchObject({ goTo: false, loading: false, loadMorePending: false });
  });

  it('keeps loading when a new list is on its way as "Go to…" ends', () => {
    const progress = applyMessage(requestMore(loaded()), { type: 'goToProgress', active: true });
    const end: ToWebview = { type: 'goToProgress', active: false };
    for (const state of [
      setFilter(progress, { scope: { kind: 'current' } }),
      setLoading(progress, true),
    ]) {
      expect(applyMessage(state, end)).toMatchObject({ goTo: false, loading: true });
    }
    // A block that answered the `loadMore` leaves nothing to clear.
    const answered = applyMessage(requestMore(loaded()), commitsMessage(5, 1));
    expect(answered.loadMorePending).toBe(false);
  });

  it('shows "contained in" only for the commit it was asked for, and drops it with the selection', () => {
    let state = select(loaded(), [hash(1)]);
    state = requestContainedIn(state, hash(1));
    const answer: ToWebview = {
      type: 'containedIn',
      hash: hash(1),
      branches: ['main'],
      remotes: [],
      tags: ['v1'],
    };
    expect(applyMessage(state, { ...answer, hash: hash(2) })).toBe(state);
    state = applyMessage(state, answer);
    expect(state.containedIn).toEqual({
      hash: hash(1),
      status: 'ready',
      branches: ['main'],
      remotes: [],
      tags: ['v1'],
    });
    expect(applyMessage(state, answer)).toBe(state);
    expect(select(state, [hash(2)]).containedIn).toBeUndefined();
  });

  it('keeps an error of the lookup', () => {
    let state = requestContainedIn(select(loaded(), [hash(1)]), hash(1));
    state = applyMessage(state, {
      type: 'containedIn',
      hash: hash(1),
      branches: [],
      remotes: [],
      tags: [],
      error: 'boom',
    });
    expect(state.containedIn).toEqual({ hash: hash(1), status: 'error', message: 'boom' });
  });

  it('currentCommit is only a single commit, not the working tree row or two commits', () => {
    expect(currentCommit(select(loaded(), [hash(1)]))).toBe(hash(1));
    expect(currentCommit(select(loaded(), [hash(1), hash(2)]))).toBeUndefined();
    const withRow = selectWorkingTree(
      applyMessage(loaded(), { type: 'workingTree', present: true }),
    );
    expect(currentCommit(withRow)).toBeUndefined();
  });
});
