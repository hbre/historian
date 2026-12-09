import { describe, expect, it } from 'vitest';
import type { ToWebview } from '../../src/shared/protocol';
import type { Commit, GraphRow } from '../../src/shared/types';
import {
  applyMessage,
  initialState,
  selectHash,
  setLoading,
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
      allBranches: false,
    });
    expect(state.repoName).toBe('historian');
    expect(state.path).toBe('src/core');
    expect(state.allBranches).toBe(false);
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
    state = selectHash(state, hash(1));
    state = applyMessage(state, commitsMessage(0, 2));
    expect(state.selectedHash).toBe(hash(1));
  });

  it('clears the selection after a replace if the commit is gone', () => {
    let state = applyMessage(initialState(), commitsMessage(0, 3));
    state = selectHash(state, hash(2));
    state = applyMessage(state, commitsMessage(0, 2));
    expect(state.selectedHash).toBeUndefined();
  });

  it('stores errors and stops loading', () => {
    const state = applyMessage(setLoading(initialState(), true), {
      type: 'error',
      message: 'git failed',
    });
    expect(state.error).toBe('git failed');
    expect(state.loading).toBe(false);
  });

  it('ignores files messages (detail view, later task)', () => {
    const state = initialState();
    expect(applyMessage(state, { type: 'files', left: 'a', right: 'b', files: [] })).toBe(state);
  });
});

describe('selectHash and setLoading', () => {
  it('selects a loaded commit and ignores unknown hashes', () => {
    const state = applyMessage(initialState(), commitsMessage(0, 2));
    expect(selectHash(state, hash(1)).selectedHash).toBe(hash(1));
    expect(selectHash(state, hash(9)).selectedHash).toBeUndefined();
    expect(selectHash(state, undefined).selectedHash).toBeUndefined();
  });

  it('toggles the loading flag', () => {
    expect(setLoading(initialState(), true).loading).toBe(true);
    expect(setLoading(setLoading(initialState(), true), false).loading).toBe(false);
  });
});
