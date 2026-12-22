// The row "Working tree changes" (SPEC F11) and the file menu (SPEC F12): pure logic, state and
// the routing of LogPanel.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORKTREE } from '../../src/core/gitArgs';
import { GitService } from '../../src/core/gitService';
import { filterAllowsWorkingTree, workingTreeEligible } from '../../src/core/workingTree';
import type { ToWebview } from '../../src/shared/protocol';
import type { Commit, FileChange, LogFilter } from '../../src/shared/types';
import { externalDiffEntry, fileMenuEntries } from '../../src/webview/detailModel';
import {
  applyMessage,
  compareWorktree,
  detailRequest,
  initialState,
  requestAfter,
  select,
  selectWorkingTree,
  workingTreeDirDiff,
  type ListState,
} from '../../src/webview/state';
import { LogPanel, parseToHost, type WorkingTreeSource } from '../../src/vscode/logPanel';
import { git, makeRepos, runner, type Repos } from './actionRepo';

const ALL: LogFilter = { scope: { kind: 'all' } };
const HEAD = { hash: 'a'.repeat(40), branch: 'refs/heads/main' };
const search = { text: 'x', field: 'message', regex: false, matchCase: false } as const;

describe('workingTreeEligible (SPEC F11.4)', () => {
  it('shows the row for "All" and "Current branch"', () => {
    expect(workingTreeEligible(ALL, HEAD)).toBe(true);
    expect(workingTreeEligible({ scope: { kind: 'current' } }, HEAD)).toBe(true);
    expect(workingTreeEligible(ALL, { hash: HEAD.hash })).toBe(true);
  });

  it('hides it in an empty repository', () => {
    expect(workingTreeEligible(ALL, { branch: 'refs/heads/main' })).toBe(false);
  });

  it('hides it during a search or a date range', () => {
    expect(workingTreeEligible({ ...ALL, search }, HEAD)).toBe(false);
    expect(workingTreeEligible({ ...ALL, since: 1 }, HEAD)).toBe(false);
    expect(workingTreeEligible({ ...ALL, until: 1 }, HEAD)).toBe(false);
    expect(filterAllowsWorkingTree({ ...ALL, search: { ...search, text: '  ' } })).toBe(true);
  });

  it('needs the current branch among the selected refs', () => {
    const refs = (list: string[], range?: 'both' | 'exclude' | 'symmetric'): LogFilter => ({
      scope: { kind: 'refs', refs: list, range },
    });
    expect(workingTreeEligible(refs(['refs/heads/main']), HEAD)).toBe(true);
    expect(workingTreeEligible(refs(['refs/heads/main', 'refs/tags/v1'], 'both'), HEAD)).toBe(true);
    expect(workingTreeEligible(refs(['refs/heads/other']), HEAD)).toBe(false);
    expect(workingTreeEligible(refs(['refs/tags/main']), HEAD)).toBe(false);
    expect(workingTreeEligible(refs(['refs/heads/main', 'refs/heads/b'], 'exclude'), HEAD)).toBe(
      false,
    );
    expect(workingTreeEligible(refs(['refs/heads/main']), { hash: HEAD.hash })).toBe(false);
  });
});

describe('GitService.headState', () => {
  let repos: Repos;
  beforeEach(() => {
    repos = makeRepos();
  });
  afterEach(() => repos.cleanup());

  it('reports the commit and the branch, and no branch when detached', async () => {
    const service = new GitService(repos.repo, runner);
    const hash = git(repos.repo, 'rev-parse', 'HEAD').trim();
    expect(await service.headState()).toEqual({ hash, branch: 'refs/heads/main' });
    git(repos.repo, 'checkout', '-q', '--detach');
    expect(await service.headState()).toEqual({ hash, branch: undefined });
  });

  it('reports an empty repository', async () => {
    const empty = makeRepos();
    try {
      git(empty.repo, 'checkout', '-q', '--orphan', 'unborn');
      const state = await new GitService(empty.repo, runner).headState();
      expect(state.hash).toBeUndefined();
    } finally {
      empty.cleanup();
    }
  });
});

describe('state of the working tree row', () => {
  const files = (): Extract<ToWebview, { type: 'files' }> => ({
    type: 'files',
    left: 'b'.repeat(40),
    right: WORKTREE,
    files: [],
  });
  const base = (): ListState =>
    applyMessage(initialState(), { type: 'workingTree', present: true });

  it('knows whether the row is present', () => {
    expect(base().workingTree).toBe(true);
    expect(initialState().workingTree).toBe(false);
  });

  it('selects the row, asks for its list and accepts the answer', () => {
    const state = selectWorkingTree(base());
    expect(state).toMatchObject({ selected: [], workingSelected: true });
    expect(detailRequest(state)).toEqual({ type: 'selectWorkingTree' });
    expect(applyMessage(state, files()).detail.status).toBe('ready');
  });

  it('does not select a row that is not there', () => {
    const state = initialState();
    expect(selectWorkingTree(state)).toBe(state);
  });

  it('ignores a commit file list while the row is selected', () => {
    const state = selectWorkingTree(base());
    const stale: ToWebview = { ...files(), right: 'c'.repeat(40), details: undefined };
    expect(applyMessage(state, stale)).toBe(state);
  });

  it('is left by selecting a commit or comparing one with the working tree', () => {
    const commits = {
      ...base(),
      commits: [{ hash: 'c'.repeat(40) } as Commit],
    };
    const selected = selectWorkingTree(commits);
    expect(select(selected, ['c'.repeat(40)])).toMatchObject({ workingSelected: false });
    expect(compareWorktree(selected, 'c'.repeat(40))).toMatchObject({ workingSelected: false });
  });

  it('keeps the selection through a new list and asks for the files again', () => {
    const selected = applyMessage(selectWorkingTree(base()), files());
    const message: ToWebview = { type: 'commits', skip: 0, commits: [], rows: [], hasMore: false };
    const next = applyMessage(selected, message);
    expect(next.workingSelected).toBe(true);
    expect(requestAfter(next, message)).toEqual({ type: 'selectWorkingTree' });
  });

  it('compares HEAD with the working tree externally once the list has arrived', () => {
    const selected = selectWorkingTree(base());
    expect(workingTreeDirDiff(selected)).toBeUndefined();
    expect(workingTreeDirDiff(applyMessage(selected, files()))).toEqual({
      type: 'openDirDiff',
      left: 'b'.repeat(40),
      right: WORKTREE,
    });
    const commits = {
      ...applyMessage(selected, files()),
      commits: [{ hash: 'c'.repeat(40) } as Commit],
    };
    expect(workingTreeDirDiff(select(commits, ['c'.repeat(40)]))).toBeUndefined();
  });

  it('drops the selection when the row disappears', () => {
    const selected = applyMessage(selectWorkingTree(base()), files());
    const gone = applyMessage(selected, { type: 'workingTree', present: false });
    expect(gone).toMatchObject({ workingTree: false, workingSelected: false });
    expect(gone.detail.status).toBe('none');
  });
});

describe('file menu (SPEC F12, F11.3)', () => {
  const rev = 'd'.repeat(40);
  const entry = (file: FileChange, right: string, action: string) =>
    fileMenuEntries(file, right).find((e) => e.action === action);

  it('offers all five actions, enabled for a file of a commit', () => {
    const entries = fileMenuEntries({ status: 'M', path: 'a.txt' }, rev);
    expect(entries.map((e) => [e.action, e.disabled])).toEqual([
      ['log', false],
      ['saveAs', false],
      ['compareWorking', false],
      ['openWorking', false],
      ['reveal', false],
    ]);
  });

  it('disables "Save this version as…" and the comparison for a deleted file', () => {
    const file: FileChange = { status: 'D', path: 'a.txt' };
    expect(entry(file, rev, 'saveAs')?.disabled).toBe(true);
    expect(entry(file, rev, 'compareWorking')?.disabled).toBe(true);
    expect(entry(file, rev, 'log')?.disabled).toBe(false);
  });

  it('has no version of its own in the working tree list, and no file if deleted there', () => {
    const file: FileChange = { status: 'M', path: 'a.txt' };
    expect(entry(file, WORKTREE, 'saveAs')?.disabled).toBe(true);
    expect(entry(file, WORKTREE, 'openWorking')?.disabled).toBe(false);
    expect(entry({ status: 'D', path: 'a.txt' }, WORKTREE, 'reveal')?.disabled).toBe(true);
  });

  it('says that the external diff does not exist for untracked files', () => {
    expect(externalDiffEntry({ status: 'A', path: 'n.txt', untracked: true })).toMatchObject({
      disabled: true,
      label: expect.stringContaining('untracked'),
    });
    expect(externalDiffEntry({ status: 'A', path: 'n.txt' }).disabled).toBe(false);
  });
});

describe('parseToHost for iteration 3 file messages', () => {
  it('accepts selectWorkingTree and fileAction', () => {
    expect(parseToHost({ type: 'selectWorkingTree' })).toEqual({ type: 'selectWorkingTree' });
    const message = { type: 'fileAction', action: 'saveAs', hash: 'e'.repeat(40), path: 'a b.txt' };
    expect(parseToHost(message)).toEqual(message);
    expect(parseToHost({ ...message, hash: WORKTREE })).toMatchObject({ hash: WORKTREE });
  });

  it('rejects an unknown action, a bad hash or a missing path', () => {
    const ok = { type: 'fileAction', action: 'log', hash: 'e'.repeat(40), path: 'a' };
    expect(parseToHost({ ...ok, action: 'delete' })).toBeUndefined();
    expect(parseToHost({ ...ok, hash: 'HEAD' })).toBeUndefined();
    expect(parseToHost({ ...ok, path: 1 })).toBeUndefined();
  });

  it('validates the untracked flag of a file', () => {
    const open = (file: unknown) =>
      parseToHost({ type: 'openDiff', mode: 'default', left: 'l', right: 'r', file });
    expect(open({ status: 'A', path: 'n', untracked: true })).toBeDefined();
    expect(open({ status: 'A', path: 'n', untracked: 'yes' })).toBeUndefined();
  });
});

describe('LogPanel and the working tree row', () => {
  const commits: Commit[] = [
    {
      hash: '1'.repeat(40),
      parents: [],
      author: 'Ada',
      authorEmail: 'a@e',
      authorDate: 1,
      subject: 's',
      refs: [],
    },
  ];

  function open(overrides: Partial<WorkingTreeSource> = {}, calls: string[] = []) {
    const posted: ToWebview[] = [];
    let receive: (raw: unknown) => void = () => undefined;
    const workingTree: WorkingTreeSource = {
      trusted: () => true,
      head: async () => HEAD,
      hasChanges: async (path) => {
        calls.push(`changes:${path ?? ''}`);
        return true;
      },
      ...overrides,
    };
    const panel = new LogPanel({
      webview: {
        html: '',
        cspSource: '',
        postMessage: async (message) => Boolean(posted.push(message as ToWebview)),
        onDidReceiveMessage: (listener) => {
          receive = listener;
          return { dispose: () => undefined };
        },
      },
      source: { loadCommits: async () => commits },
      repoName: 'r',
      pageSize: 10,
      assets: { scriptUri: 's', styleUri: 'c' },
      workingTree,
      path: 'src',
    });
    const send = async (raw: unknown): Promise<void> => {
      receive(raw);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const present = (): boolean[] =>
      posted.flatMap((m) => (m.type === 'workingTree' ? [m.present] : []));
    return { panel, posted, send, present, calls };
  }

  it('reports the row after the first block, for the path of the view', async () => {
    const { panel, posted, send, present, calls } = open();
    await send({ type: 'ready' });
    const types = posted.map((m) => m.type);
    expect(types.indexOf('workingTree')).toBeGreaterThan(types.indexOf('commits'));
    expect(present()).toEqual([true]);
    expect(calls).toEqual(['changes:src']);
    expect(panel.hasWorkingTree()).toBe(true);
  });

  it('asks again only on refresh and reports only changes', async () => {
    let changes = true;
    const { send, present, calls } = open({
      hasChanges: async () => {
        calls.push('asked');
        return changes;
      },
    });
    await send({ type: 'ready' });
    await send({ type: 'loadMore', skip: 1 });
    expect(calls).toEqual(['asked']);
    await send({ type: 'refresh' });
    expect(calls).toEqual(['asked', 'asked']);
    expect(present()).toEqual([true]);
    changes = false;
    await send({ type: 'refresh' });
    expect(present()).toEqual([true, false]);
  });

  it('reports the row although further blocks were loaded meanwhile', async () => {
    let answer: (value: boolean) => void = () => undefined;
    const { send, present } = open({
      hasChanges: () => new Promise<boolean>((resolve) => (answer = resolve)),
    });
    await send({ type: 'ready' });
    await send({ type: 'loadMore', skip: 1 });
    answer(true);
    await send({ type: 'noop' });
    expect(present()).toEqual([true]);
  });

  it('reports the row again to a page that was loaded again', async () => {
    const { send, present } = open();
    await send({ type: 'ready' });
    await send({ type: 'ready' });
    expect(present()).toEqual([true, true]);
  });

  it('does not show the row in Restricted Mode or without changes', async () => {
    const restricted = open({ trusted: () => false });
    await restricted.send({ type: 'ready' });
    expect(restricted.present()).toEqual([]);
    expect(restricted.calls).toEqual([]);
    const clean = open({ hasChanges: async () => false });
    await clean.send({ type: 'ready' });
    expect(clean.present()).toEqual([]);
  });

  it('hides the row while a search or date range is active, without asking Git', async () => {
    const { send, present, calls, panel } = open();
    await send({ type: 'ready' });
    await send({ type: 'setFilter', filter: { scope: { kind: 'all' }, since: 100 } });
    expect(present()).toEqual([true, false]);
    expect(panel.hasWorkingTree()).toBe(false);
    expect(calls).toEqual(['changes:src']);
    await send({ type: 'setFilter', filter: { scope: { kind: 'all' } } });
    expect(present()).toEqual([true, false, true]);
  });

  it('keeps going if Git fails', async () => {
    const { send, present, posted } = open({
      head: async () => {
        throw new Error('boom');
      },
    });
    await send({ type: 'ready' });
    expect(present()).toEqual([]);
    expect(posted.some((m) => m.type === 'error')).toBe(false);
  });
});
