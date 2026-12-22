/**
 * Display options of the list (SPEC F19, F20; DESIGN "Columns and Gravatar"): defaults and the
 * validation of stored and received values. Pure functions, no `vscode` import.
 */

import type { ColumnId, DisplayChange, DisplayOptions } from '../shared/types';

export const MIN_COLUMN_WIDTH = 24;
export const MAX_COLUMN_WIDTH = 2000;

export const DEFAULT_DISPLAY_OPTIONS: DisplayOptions = {
  widths: {},
  hiddenColumns: [],
  relativeDates: false,
  gravatar: false,
};

const COLUMNS: readonly ColumnId[] = ['graph', 'author', 'date', 'hash'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Complete display options from stored data, which may be partial, outdated or broken: what
 * cannot be used gets its default. Widths are rounded and clamped, unknown columns dropped.
 */
export function normalizeDisplay(stored: unknown): DisplayOptions {
  const data = isRecord(stored) ? stored : {};
  const given = isRecord(data.widths) ? data.widths : {};
  const widths: DisplayOptions['widths'] = {};
  for (const column of COLUMNS) {
    const width = given[column];
    if (typeof width === 'number' && Number.isFinite(width)) {
      widths[column] = Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
    }
  }
  const hidden: unknown[] = Array.isArray(data.hiddenColumns) ? data.hiddenColumns : [];
  return {
    widths,
    hiddenColumns: COLUMNS.filter((column) => hidden.includes(column)),
    relativeDates: data.relativeDates === true,
    gravatar: data.gravatar === true,
  };
}

/** The options after a change; widths are rounded and clamped. */
export function applyDisplayChange(display: DisplayOptions, change: DisplayChange): DisplayOptions {
  return normalizeDisplay({
    ...display,
    ...change,
    // `null` is no width, so `normalizeDisplay` drops it: the default.
    widths: { ...display.widths, ...change.widths },
    hiddenColumns: COLUMNS.filter(
      (column) => change.hidden?.[column] ?? display.hiddenColumns.includes(column),
    ),
  });
}

/** Whether two results of `normalizeDisplay` are equal. */
export function sameDisplay(a: DisplayOptions, b: DisplayOptions): boolean {
  // It always creates the fields and the columns in the same order.
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The entries of the known columns that have a value, or `undefined` if one is not valid. */
function parseColumns<T>(
  raw: unknown,
  isValid: (value: unknown) => value is T,
): Partial<Record<ColumnId, T>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const result: Partial<Record<ColumnId, T>> = {};
  for (const column of COLUMNS) {
    const value = raw[column];
    if (value === undefined) {
      continue;
    }
    if (!isValid(value)) {
      return undefined;
    }
    result[column] = value;
  }
  return result;
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isWidth = (value: unknown): value is number | null =>
  value === null || Number.isFinite(value);

/**
 * `DisplayChange` from untrusted data (a webview message), or `undefined` if a field has the wrong
 * type. Unknown fields and columns are dropped.
 */
export function parseDisplayChange(raw: unknown): DisplayChange | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const change: DisplayChange = {};
  if (raw.widths !== undefined) {
    change.widths = parseColumns(raw.widths, isWidth);
    if (change.widths === undefined) {
      return undefined;
    }
  }
  if (raw.hidden !== undefined) {
    change.hidden = parseColumns(raw.hidden, isBoolean);
    if (change.hidden === undefined) {
      return undefined;
    }
  }
  for (const key of ['relativeDates', 'gravatar'] as const) {
    const value = raw[key];
    if (value === undefined) {
      continue;
    }
    if (!isBoolean(value)) {
      return undefined;
    }
    change[key] = value;
  }
  return change;
}
