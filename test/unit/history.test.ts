import { describe, expect, it } from 'vitest';
import { parsePastedHash, historyKey } from '../../src/webview/goToModel';
import {
  emptyHistory,
  MAX_HISTORY,
  stepBack,
  stepForward,
  visit,
  type History,
} from '../../src/webview/history';

const all = (): boolean => true;

function visited(...hashes: string[]): History {
  return hashes.reduce(visit, emptyHistory());
}

describe('history', () => {
  it('records visits and ignores a repeat of the current commit', () => {
    const h = visited('a', 'b', 'b');
    expect(h).toEqual({ entries: ['a', 'b'], index: 1 });
  });

  it('goes back and forward', () => {
    let h = visited('a', 'b', 'c');
    const back = stepBack(h, 'c', all);
    expect(back?.hash).toBe('b');
    h = back!.history;
    expect(stepBack(h, 'b', all)?.hash).toBe('a');
    expect(stepForward(h, all)?.hash).toBe('c');
  });

  it('has nothing before the first or after the last entry', () => {
    const h = visited('a');
    expect(stepBack(h, 'a', all)).toBeUndefined();
    expect(stepForward(h, all)).toBeUndefined();
    expect(stepBack(emptyHistory(), undefined, all)).toBeUndefined();
  });

  it('drops the forward entries on a new visit', () => {
    const back = stepBack(visited('a', 'b', 'c'), 'c', all)!;
    const h = visit(back.history, 'd');
    expect(h.entries).toEqual(['a', 'b', 'd']);
    expect(stepForward(h, all)).toBeUndefined();
  });

  it('skips commits that are not in the list', () => {
    const h = visited('a', 'b', 'c');
    expect(stepBack(h, 'c', (hash) => hash !== 'b')?.hash).toBe('a');
    const first = stepBack(h, 'c', all)!.history;
    expect(stepForward(first, (hash) => hash !== 'c')).toBeUndefined();
  });

  it('returns to the last commit first when something else is selected (working tree row)', () => {
    const h = visited('a', 'b');
    const step = stepBack(h, undefined, all);
    expect(step).toEqual({ history: h, hash: 'b' });
    // Then Back continues with the one before.
    expect(stepBack(step!.history, 'b', all)?.hash).toBe('a');
  });

  it('keeps at most MAX_HISTORY entries', () => {
    const h = visited(...Array.from({ length: MAX_HISTORY + 5 }, (_, i) => String(i)));
    expect(h.entries).toHaveLength(MAX_HISTORY);
    expect(h.entries.at(-1)).toBe(String(MAX_HISTORY + 4));
    expect(h.index).toBe(MAX_HISTORY - 1);
  });
});

describe('parsePastedHash', () => {
  it('accepts full and abbreviated hashes, trimmed and lower-cased', () => {
    expect(parsePastedHash('  ABCDEF1\n')).toBe('abcdef1');
    expect(parsePastedHash('a'.repeat(40))).toBe('a'.repeat(40));
  });

  it('rejects everything else', () => {
    for (const text of [
      '',
      'abc12',
      'main',
      'HEAD',
      'commit abcdef1',
      'xyz1234',
      'a'.repeat(65),
      '-abcdef1',
    ]) {
      expect(parsePastedHash(text)).toBeUndefined();
    }
  });
});

describe('historyKey', () => {
  const key = (
    k: string,
    mods: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>>,
  ) =>
    historyKey({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

  it('maps Alt+Left and Alt+Right only', () => {
    expect(key('ArrowLeft', { altKey: true })).toBe('back');
    expect(key('ArrowRight', { altKey: true })).toBe('forward');
    expect(key('ArrowLeft', {})).toBeUndefined();
    expect(key('ArrowLeft', { altKey: true, shiftKey: true })).toBeUndefined();
    expect(key('ArrowLeft', { altKey: true, ctrlKey: true })).toBeUndefined();
    expect(key('ArrowUp', { altKey: true })).toBeUndefined();
  });
});
