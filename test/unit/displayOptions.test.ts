import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_OPTIONS,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  applyDisplayChange,
  normalizeDisplay,
  parseDisplayChange,
  sameDisplay,
} from '../../src/core/displayOptions';
import type { DisplayOptions } from '../../src/shared/types';

const FULL: DisplayOptions = {
  widths: { graph: 80, author: 160, date: 140, hash: 70 },
  hiddenColumns: ['date', 'hash'],
  relativeDates: true,
  gravatar: true,
};

describe('normalizeDisplay (stored data)', () => {
  it('keeps complete options', () => {
    expect(normalizeDisplay(FULL)).toEqual(FULL);
    expect(normalizeDisplay(DEFAULT_DISPLAY_OPTIONS)).toEqual(DEFAULT_DISPLAY_OPTIONS);
  });

  it('gives the defaults for anything that is not an object', () => {
    for (const stored of [undefined, null, 0, 'x', true, [], [FULL]]) {
      expect(normalizeDisplay(stored)).toEqual(DEFAULT_DISPLAY_OPTIONS);
    }
  });

  it('completes partial data', () => {
    expect(normalizeDisplay({ gravatar: true })).toEqual({
      ...DEFAULT_DISPLAY_OPTIONS,
      gravatar: true,
    });
  });

  it('replaces fields of the wrong type with their default', () => {
    const stored = { widths: [100], hiddenColumns: 'date', relativeDates: 'true', gravatar: 1 };
    expect(normalizeDisplay(stored)).toEqual(DEFAULT_DISPLAY_OPTIONS);
    expect(normalizeDisplay({ widths: null, hiddenColumns: {} })).toEqual(DEFAULT_DISPLAY_OPTIONS);
  });

  it('rounds and clamps finite widths and drops the others', () => {
    expect(normalizeDisplay({ widths: { graph: 80.6, author: 1, date: 1e9 } }).widths).toEqual({
      graph: 81,
      author: MIN_COLUMN_WIDTH,
      date: MAX_COLUMN_WIDTH,
    });
    expect(normalizeDisplay({ widths: { graph: -5 } }).widths).toEqual({ graph: 24 });
    const broken = { graph: NaN, author: Infinity, date: '100', hash: null };
    expect(normalizeDisplay({ widths: broken }).widths).toEqual({});
  });

  it('drops unknown keys and columns and names each hidden column once', () => {
    const display = normalizeDisplay({
      ...FULL,
      widths: { message: 100, hash: 70 },
      hiddenColumns: ['hash', 'message', 3, null, 'hash', 'graph'],
      extra: 1,
    });
    expect(display).toEqual({ ...FULL, widths: { hash: 70 }, hiddenColumns: ['graph', 'hash'] });
    expect(Object.keys(display)).toEqual(['widths', 'hiddenColumns', 'relativeDates', 'gravatar']);
  });
});

describe('applyDisplayChange', () => {
  it('changes only the given fields, and not the original', () => {
    const before = structuredClone(FULL);
    expect(applyDisplayChange(FULL, {})).toEqual(FULL);
    expect(applyDisplayChange(FULL, { widths: { author: 200, hash: null } })).toEqual({
      ...FULL,
      widths: { graph: 80, author: 200, date: 140 },
    });
    expect(applyDisplayChange(FULL, { hidden: { graph: true, hash: false } })).toEqual({
      ...FULL,
      hiddenColumns: ['graph', 'date'],
    });
    expect(applyDisplayChange(FULL, { relativeDates: false })).toEqual({
      ...FULL,
      relativeDates: false,
    });
    expect(applyDisplayChange(FULL, { gravatar: false })).toEqual({ ...FULL, gravatar: false });
    expect(FULL).toEqual(before);
  });

  it('rounds and clamps widths', () => {
    const { widths } = applyDisplayChange(DEFAULT_DISPLAY_OPTIONS, {
      widths: { graph: 1, author: 100.4, date: 1e9 },
    });
    expect(widths).toEqual({ graph: MIN_COLUMN_WIDTH, author: 100, date: MAX_COLUMN_WIDTH });
  });
});

describe('sameDisplay', () => {
  it('compares the contents, whatever the order of the changes was', () => {
    const one = applyDisplayChange(DEFAULT_DISPLAY_OPTIONS, { widths: { hash: 60 } });
    const both = applyDisplayChange(one, { widths: { author: 200 } });
    const author = applyDisplayChange(DEFAULT_DISPLAY_OPTIONS, { widths: { author: 200 } });
    expect(sameDisplay(both, applyDisplayChange(author, { widths: { hash: 60 } }))).toBe(true);
    expect(sameDisplay(both, one)).toBe(false);
    expect(sameDisplay(one, { ...one, gravatar: true })).toBe(false);
  });
});

describe('parseDisplayChange (untrusted input)', () => {
  it('accepts any part of a change, without unknown fields and columns', () => {
    const change = {
      widths: { graph: 80, author: null },
      hidden: { date: true, hash: false },
      relativeDates: false,
      gravatar: true,
    };
    expect(parseDisplayChange(change)).toEqual(change);
    expect(parseDisplayChange({})).toEqual({});
    expect(
      parseDisplayChange({
        widths: { graph: undefined, message: 'x', hash: 70 },
        hidden: { message: true },
        gravatar: undefined,
        extra: 1,
      }),
    ).toEqual({ widths: { hash: 70 }, hidden: {} });
  });

  it('rejects wrong types', () => {
    for (const raw of [
      undefined,
      null,
      'x',
      [],
      { widths: [] },
      { widths: null },
      { widths: { author: '100' } },
      { widths: { author: NaN } },
      { hidden: ['date'] },
      { hidden: { date: 1 } },
      { hidden: { date: null } },
      { relativeDates: 'false' },
      { gravatar: 0 },
      { gravatar: null },
    ]) {
      expect(parseDisplayChange(raw)).toBeUndefined();
    }
  });
});

describe('Content Security Policy of the app', () => {
  it('allows images of Gravatar and nothing else from outside', () => {
    const config = JSON.parse(
      readFileSync(join(__dirname, '../../src-tauri/tauri.conf.json'), 'utf8'),
    ) as { app: { security: { csp: string } } };
    const directives = config.app.security.csp.split('; ');
    expect(directives).toContain("img-src 'self' data: https://www.gravatar.com");
    expect(directives.filter((d) => d.includes('https:'))).toHaveLength(1);
  });
});
