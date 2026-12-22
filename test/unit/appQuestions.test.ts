// The quick pick of the app: rows for a filter text, the answer of a window and its validation.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickPick } from '../../src/app/messages';
import { setLanguage } from '../../src/shared/l10n';
import { MAX_ROWS, nextRow, TYPED, visibleRows } from '../../src/app/view/quickPickModel';

const posted: { label: string; message: { type: string; id: number } & QuickPick }[] = [];
const views: [string, unknown][] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: never) => {
    if (command === 'view_post') posted.push(args);
    if (command.startsWith('view_')) views.push([command, args]);
    return undefined;
  },
}));

const { parseAnswer } = await import('../../src/app/host/quickPickAnswer');
const { askGoTo, askRefs } = await import('../../src/app/host/questions');
const { LogWindow } = await import('../../src/app/host/viewWindow');
const { GitActions } = await import('../../src/core/gitActions');

const ITEMS = [
  { label: 'HEAD' },
  { label: 'Branches', separator: true },
  { label: 'main', description: 'abc1234' },
  { label: 'Topic/One', description: 'def5678' },
  { label: 'Tags', separator: true },
  { label: 'v1.0', description: 'abc1234' },
];
const labels = (text: string, typed?: string) =>
  visibleRows(ITEMS, text, typed).rows.map((row) => row.label);

describe('visibleRows', () => {
  it('shows everything without a text', () => {
    expect(labels('')).toEqual(ITEMS.map((item) => item.label));
    expect(labels('  ', 'Go')).toEqual(ITEMS.map((item) => item.label));
  });

  it('finds words in label and description and drops empty groups', () => {
    expect(labels('ONE top')).toEqual(['Branches', 'Topic/One']);
    expect(labels('abc1')).toEqual(['Branches', 'main', 'Tags', 'v1.0']);
    expect(labels('nothing')).toEqual([]);
  });

  it('puts the typed text first', () => {
    const { rows } = visibleRows(ITEMS, ' main ', 'Go');
    expect(rows[0]).toEqual({ index: TYPED, label: 'main', description: 'Go' });
    expect(rows[2]).toMatchObject({ index: 2, label: 'main' });
  });

  it('limits the rows and counts the rest', () => {
    const many = Array.from({ length: MAX_ROWS + 7 }, (_, i) => ({ label: `t${i}` }));
    const { rows, hidden } = visibleRows(many, '');
    expect([rows.length, hidden]).toEqual([MAX_ROWS, 7]);
  });
});

describe('nextRow', () => {
  it('skips headings and goes around the ends', () => {
    const { rows } = visibleRows(ITEMS, '');
    expect(nextRow(rows, -1, 1)).toBe(0);
    expect(nextRow(rows, 0, 1)).toBe(2);
    expect(nextRow(rows, 5, 1)).toBe(0);
    expect(nextRow(rows, 0, -1)).toBe(5);
    expect(nextRow([], -1, 1)).toBe(-1);
  });
});

describe('parseAnswer', () => {
  const one: QuickPick = { title: '', placeholder: '', items: ITEMS, typed: 'Go' };
  const many: QuickPick = { title: '', placeholder: '', items: ITEMS, many: true };

  it('accepts what fits the question', () => {
    expect(parseAnswer({ chosen: [2] }, one)).toEqual({ chosen: [2] });
    expect(parseAnswer({ typed: ' v1 ' }, one)).toEqual({ typed: 'v1' });
    expect(parseAnswer({ chosen: [5, 2, 5] }, many)).toEqual({ chosen: [5, 2] });
  });

  it.each([
    [{}, one],
    [{ chosen: [2, 3] }, one],
    [{ chosen: [1] }, many],
    [{ chosen: [6] }, many],
    [{ chosen: [-1] }, many],
    [{ chosen: ['2'] }, many],
    [{ typed: 'x' }, many],
    [{ typed: 'a\nb' }, one],
    [{ typed: 'x'.repeat(257) }, one],
    [{ typed: 5 }, one],
  ])('refuses %j', (answer, pick) => {
    expect(parseAnswer(answer, pick)).toBeUndefined();
  });
});

describe('LogWindow.quickPick', () => {
  const pick: QuickPick = { title: 'T', placeholder: 'P', items: ITEMS };
  const open = () => new LogWindow('log-1', 'Log', '/repo', () => undefined);
  const lastId = async () => {
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0));
    return posted.at(-1)?.message.id;
  };
  beforeEach(() => {
    posted.length = 0;
  });

  it('takes only the answer to the open question and keeps it from the log view', async () => {
    const window = open();
    const listener = vi.fn();
    window.webview.onDidReceiveMessage(listener);
    const picked = window.quickPick(pick);
    const id = (await lastId()) ?? 0;
    window.receive({ type: 'quickPickAnswer', id: id + 1, chosen: [0] });
    window.receive({ type: 'quickPickAnswer', id, chosen: [2] });
    expect(await picked).toEqual({ chosen: [2] });
    window.receive({ type: 'quickPickAnswer', id, chosen: [3] });
    expect(listener).not.toHaveBeenCalled();
  });

  it.each([
    ['closing the window', (w: InstanceType<typeof LogWindow>) => w.dispose()],
    ['a new page', (w: InstanceType<typeof LogWindow>) => w.receive({ type: 'ready' })],
    ['another question', (w: InstanceType<typeof LogWindow>) => void w.quickPick(pick)],
  ])('is cancelled by %s', async (_name, act) => {
    const window = open();
    const picked = window.quickPick(pick);
    act(window);
    expect(await picked).toBeUndefined();
  });
});

describe('page of a LogWindow', () => {
  afterEach(() => setLanguage('en'));

  it('opens with the first page and loads that of another language', async () => {
    views.length = 0;
    const window = new LogWindow('log-7', 'Log: a', '/repo', () => undefined);
    expect(views).toEqual([]);
    window.webview.html = 'not used';
    setLanguage('de');
    window.webview.html = 'not used';
    window.reveal();
    const args = { label: 'log-7', title: 'Log: a' };
    await vi.waitFor(() => expect(views).toHaveLength(3));
    expect(views).toEqual([
      ['view_open', { ...args, page: 'log.html' }],
      ['view_load', { ...args, page: 'log.de.html' }],
      ['view_open', { ...args, page: 'log.de.html' }],
    ]);
  });
});

describe('questions', () => {
  const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
  beforeEach(() => {
    vi.spyOn(GitActions.prototype, 'refs').mockResolvedValue([
      { kind: 'tag', name: 'v1', refName: 'refs/tags/v1', sha: SHA },
      { kind: 'local', name: 'main', refName: 'refs/heads/main', sha: SHA },
    ]);
  });

  it('"Go to…" returns the full name of a ref or the typed text', async () => {
    const ask = (label: string) =>
      askGoTo('/repo', {
        quickPick: async ({ items }) => ({ chosen: [items.findIndex((i) => i.label === label)] }),
      });
    expect(await ask('main')).toBe('refs/heads/main');
    expect(await ask('HEAD')).toBe('HEAD');
    expect(await askGoTo('/repo', { quickPick: async () => ({ typed: 'abc' }) })).toBe('abc');
    expect(await askGoTo('/repo', { quickPick: async () => undefined })).toBeUndefined();
  });

  it('"Select…" preselects and returns the refs in the order of the list', async () => {
    let shown: QuickPick | undefined;
    const chosen = await askRefs('/repo', ['refs/tags/v1'], {
      quickPick: async (pick) => {
        shown = pick;
        return { chosen: [3, 1] };
      },
    });
    expect(shown?.items.map((item) => item.picked)).toEqual([undefined, false, undefined, true]);
    expect(chosen).toEqual(['refs/heads/main', 'refs/tags/v1']);
  });
});
