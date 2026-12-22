// Columns and relative dates (SPEC F19): the pure part. No DOM, so it is testable with Vitest.
import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from '../core/displayOptions';
import type { ColumnId, DisplayChange, DisplayOptions } from '../shared/types';

/** Titles of the columns, in the order of the list; the message cannot be hidden or resized. */
export const COLUMN_TITLES: readonly (readonly [ColumnId | 'message', string])[] = [
  ['graph', 'Graph'],
  ['message', 'Message'],
  ['author', 'Author'],
  ['date', 'Date'],
  ['hash', 'Hash'],
];

/** One of the display entries of the View menu and of the menu of the header. */
export interface DisplayMenuEntry {
  label: string;
  /** Missing for "Reset columns", which is not a switch. */
  checked?: boolean;
  /** Starts a new group (a line above it). */
  separated: boolean;
  /** What choosing this entry changes. */
  change: DisplayChange;
}

/** The entries for columns, dates and avatars (SPEC F19.3 to F19.5, F20.1). */
export function displayMenuEntries(display: DisplayOptions): DisplayMenuEntry[] {
  const shown = (column: ColumnId) => !display.hiddenColumns.includes(column);
  return [
    {
      label: 'Show graph',
      checked: shown('graph'),
      separated: true,
      change: { hidden: { graph: shown('graph') } },
    },
    {
      label: 'Show author',
      checked: shown('author'),
      separated: false,
      change: { hidden: { author: shown('author') } },
    },
    {
      label: 'Show date',
      checked: shown('date'),
      separated: false,
      change: { hidden: { date: shown('date') } },
    },
    {
      label: 'Show hash',
      checked: shown('hash'),
      separated: false,
      change: { hidden: { hash: shown('hash') } },
    },
    {
      label: 'Relative dates',
      checked: display.relativeDates,
      separated: true,
      change: { relativeDates: !display.relativeDates },
    },
    {
      label: 'Gravatar images',
      checked: display.gravatar,
      separated: false,
      change: { gravatar: !display.gravatar },
    },
    {
      label: 'Reset columns',
      separated: true,
      // All columns, also those with the default here: another window may have changed them.
      change: {
        widths: { graph: null, author: null, date: null, hash: null },
        hidden: { graph: false, author: false, date: false, hash: false },
      },
    },
  ];
}

/**
 * New width of a column that is `current` pixels wide on the screen, while the message can give
 * `room` pixels. `undefined` if nothing changes: at a limit, or if the limit lies on the other
 * side (a graph of one lane is narrower than the minimum and must not grow when it is dragged
 * narrower).
 */
export function resizedWidth(wanted: number, current: number, room: number): number | undefined {
  const max = Math.min(MAX_COLUMN_WIDTH, Math.floor(current + Math.max(0, room)));
  if (max < MIN_COLUMN_WIDTH) {
    return undefined;
  }
  const width = Math.min(max, Math.max(MIN_COLUMN_WIDTH, Math.round(wanted)));
  const change = width - current;
  return Math.abs(change) < 1 || change > 0 !== wanted > current ? undefined : width;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Average lengths in the Gregorian calendar. */
const MONTH = 30.436875 * DAY;
const YEAR = 365.2425 * DAY;

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', YEAR],
  ['month', MONTH],
  ['day', DAY],
  ['hour', HOUR],
  ['minute', MINUTE],
];

/**
 * Formats Unix timestamps in seconds relative to `now` (milliseconds): "3 hours ago", "now" under
 * one minute, "in 5 minutes" for a date in the future. In whole units, rounded down. Creating the
 * formats is slow, so one function serves many rows. Without `locale` the one of the page is used,
 * as for the dates.
 */
export function relativeTimeFormatter(
  locale?: string,
): (unixSeconds: number, now: number) => string {
  const exact = new Intl.RelativeTimeFormat(locale, { numeric: 'always' });
  const nowText = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second');
  return (unixSeconds, now) => {
    const seconds = unixSeconds - now / 1000;
    for (const [unit, length] of UNITS) {
      const count = Math.trunc(seconds / length);
      if (count !== 0) {
        return exact.format(count, unit);
      }
    }
    return nowText;
  };
}
