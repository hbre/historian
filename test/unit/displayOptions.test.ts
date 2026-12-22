import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_OPTIONS,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  normalizeDisplay,
  parseDisplayOptions,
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

describe('parseDisplayOptions (untrusted input)', () => {
  it('accepts complete options, rounded, clamped and without unknown fields', () => {
    expect(parseDisplayOptions(FULL)).toEqual(FULL);
    expect(
      parseDisplayOptions({
        ...FULL,
        widths: { graph: 12.2, author: 100.4, message: 'x' },
        hiddenColumns: ['date', 'date'],
        extra: true,
      }),
    ).toEqual({ ...FULL, widths: { graph: 24, author: 100 }, hiddenColumns: ['date'] });
  });

  it('rejects missing fields and wrong types', () => {
    for (const raw of [undefined, null, 'x', [], {}]) {
      expect(parseDisplayOptions(raw)).toBeUndefined();
    }
    for (const key of Object.keys(FULL)) {
      expect(parseDisplayOptions({ ...FULL, [key]: undefined })).toBeUndefined();
    }
    for (const changes of [
      { widths: [] },
      { widths: { author: '100' } },
      { widths: { author: NaN } },
      { widths: { author: null } },
      { hiddenColumns: 'date' },
      { hiddenColumns: ['message'] },
      { hiddenColumns: [1] },
      { relativeDates: 'false' },
      { gravatar: 0 },
    ]) {
      expect(parseDisplayOptions({ ...FULL, ...changes })).toBeUndefined();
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
