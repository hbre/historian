/**
 * Display options of the list (SPEC F19, F20; DESIGN "Columns and Gravatar"): defaults and the
 * validation of stored and received values. Pure functions, no `vscode` import.
 */

import type { ColumnId, DisplayOptions } from '../shared/types';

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

/**
 * `DisplayOptions` from untrusted data (a webview message), or `undefined` if a field is missing
 * or has the wrong type. Unknown fields are dropped, widths rounded and clamped.
 */
export function parseDisplayOptions(raw: unknown): DisplayOptions | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const { widths, hiddenColumns, relativeDates, gravatar } = raw;
  if (
    !isRecord(widths) ||
    !COLUMNS.every((column) => widths[column] === undefined || Number.isFinite(widths[column])) ||
    !Array.isArray(hiddenColumns) ||
    !hiddenColumns.every((column) => COLUMNS.includes(column as ColumnId)) ||
    typeof relativeDates !== 'boolean' ||
    typeof gravatar !== 'boolean'
  ) {
    return undefined;
  }
  return normalizeDisplay(raw);
}
