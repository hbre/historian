import { describe, expect, it } from 'vitest';
import { DEFAULT_DISPLAY_OPTIONS } from '../../src/core/displayOptions';
import type { DisplayOptions } from '../../src/shared/types';
import {
  displayMenuEntries,
  relativeTimeFormatter,
  resizedWidth,
  withColumnWidth,
} from '../../src/webview/displayModel';

const display = (more: Partial<DisplayOptions> = {}): DisplayOptions => ({
  ...DEFAULT_DISPLAY_OPTIONS,
  ...more,
});

describe('displayMenuEntries', () => {
  const choose = (label: string, from: DisplayOptions): DisplayOptions => {
    const entry = displayMenuEntries(from).find((e) => e.label === label);
    if (entry === undefined) throw new Error(`No entry ${label}`);
    return entry.apply(from);
  };

  it('lists the columns, the switches and "Reset columns" in groups', () => {
    const entries = displayMenuEntries(display({ hiddenColumns: ['date'], gravatar: true }));
    expect(entries.map((e) => [e.label, e.checked, e.separated])).toEqual([
      ['Show graph', true, true],
      ['Show author', true, false],
      ['Show date', false, false],
      ['Show hash', true, false],
      ['Relative dates', false, true],
      ['Gravatar images', true, false],
      ['Reset columns', undefined, true],
    ]);
  });

  it('hides and shows one column and leaves the rest', () => {
    const start = display({ widths: { date: 90 }, hiddenColumns: ['hash'] });
    const hidden = choose('Show author', start);
    expect(hidden).toEqual({ ...start, hiddenColumns: ['hash', 'author'] });
    expect(choose('Show author', hidden)).toEqual(start);
  });

  it('toggles relative dates and the images', () => {
    expect(choose('Relative dates', display())).toEqual(display({ relativeDates: true }));
    expect(choose('Gravatar images', display({ gravatar: true }))).toEqual(display());
  });

  it('resets widths and hidden columns only', () => {
    const start = display({
      widths: { graph: 80, hash: 30 },
      hiddenColumns: ['author'],
      relativeDates: true,
      gravatar: true,
    });
    expect(choose('Reset columns', start)).toEqual(
      display({ relativeDates: true, gravatar: true }),
    );
  });
});

describe('withColumnWidth', () => {
  it('sets one width or removes it, without changing the original', () => {
    const start = display({ widths: { author: 100 } });
    expect(withColumnWidth(start, 'date', 80).widths).toEqual({ author: 100, date: 80 });
    expect(withColumnWidth(start, 'author', undefined).widths).toEqual({});
    expect(start.widths).toEqual({ author: 100 });
  });
});

describe('resizedWidth', () => {
  it('follows the pointer in whole pixels', () => {
    expect(resizedWidth(130.4, 100, 500)).toBe(130);
    expect(resizedWidth(60, 100.5, 0)).toBe(60);
  });

  it('leaves the message its minimum', () => {
    expect(resizedWidth(400, 100.5, 50.2)).toBe(150);
    expect(resizedWidth(400, 100.5, 0)).toBeUndefined();
    // The message is at its minimum and has no room to give, not negative room.
    expect(resizedWidth(400, 100, -20)).toBeUndefined();
  });

  it('stays between the smallest and the largest width', () => {
    expect(resizedWidth(-50, 100, 500)).toBe(24);
    expect(resizedWidth(5000, 100, 9000)).toBe(2000);
  });

  it('reports no change for a pointer that did not move', () => {
    expect(resizedWidth(100, 100, 500)).toBeUndefined();
    expect(resizedWidth(136.5, 136.5, 500)).toBeUndefined();
  });

  it('does not make a graph of one lane wider when it is dragged narrower', () => {
    expect(resizedWidth(10, 14, 500)).toBeUndefined();
    expect(resizedWidth(16, 14, 500)).toBe(24);
  });

  it('leaves a column alone that a narrow view has squeezed to nothing', () => {
    expect(resizedWidth(10, 0, 0)).toBeUndefined();
  });
});

describe('relativeTimeFormatter', () => {
  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  const relative = relativeTimeFormatter('en');
  const ago = (seconds: number): string => relative(now / 1000 - seconds, now);
  const [minute, hour, day] = [60, 3600, 86400];

  it('says "now" under one minute, in both directions', () => {
    expect([ago(0), ago(59), ago(-59)]).toEqual(['now', 'now', 'now']);
  });

  it.each([
    [minute, '1 minute ago'],
    [59 * minute + 59, '59 minutes ago'],
    [hour, '1 hour ago'],
    [3.9 * hour, '3 hours ago'],
    [day - 1, '23 hours ago'],
    // Not "yesterday": always a number.
    [day, '1 day ago'],
    [30 * day, '30 days ago'],
    [31 * day, '1 month ago'],
    [365 * day, '11 months ago'],
    [366 * day, '1 year ago'],
    [20 * 366 * day, '20 years ago'],
  ])('rounds %d seconds down to "%s"', (seconds, text) => {
    expect(ago(seconds)).toBe(text);
  });

  it('handles dates in the future', () => {
    expect(ago(-5 * minute - 30)).toBe('in 5 minutes');
    expect(ago(-2 * day)).toBe('in 2 days');
  });

  it('uses the language of the page like the dates', () => {
    expect(relativeTimeFormatter('de')(now / 1000 - 3 * hour, now)).toBe('vor 3 Stunden');
  });
});
