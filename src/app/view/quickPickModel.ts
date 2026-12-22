// Which entries of a quick pick are shown for a filter text. No DOM, tested with Vitest.
import type { PickItem } from '../messages';

/** Rows that are shown at most; a repository can have many thousand tags. */
export const MAX_ROWS = 300;

export interface Row {
  /** Position in the items; `TYPED` for the entry of the typed text. */
  index: number;
  label: string;
  description?: string;
  separator?: boolean;
}

export const TYPED = -1;

/** Every word of the text has to be in the label or the description, in any case. */
function matcher(text: string): (item: PickItem) => boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return ({ label, description }) => {
    const haystack = `${label}\n${description ?? ''}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
}

/**
 * The rows for `text`, without the headings of groups that have no match, and the number of
 * matches that did not fit into `MAX_ROWS`.
 *
 * @param typed description of the entry of the typed text, which comes first
 */
export function visibleRows(
  items: readonly PickItem[],
  text: string,
  typed?: string,
): { rows: Row[]; hidden: number } {
  const rows: Row[] = [];
  const input = text.trim();
  if (typed !== undefined && input !== '') {
    rows.push({ index: TYPED, label: input, description: typed });
  }
  const matches = matcher(text);
  let heading: Row | undefined;
  let hidden = 0;
  items.forEach((item, index) => {
    const row = { index, label: item.label, description: item.description };
    if (item.separator === true) {
      heading = { ...row, separator: true };
    } else if (matches(item)) {
      if (rows.length >= MAX_ROWS) {
        hidden++;
        return;
      }
      if (heading !== undefined) {
        rows.push(heading);
        heading = undefined;
      }
      rows.push(row);
    }
  });
  return { rows, hidden };
}

/** The next row that can be chosen, from `from` in direction `step`, around the ends. */
export function nextRow(rows: readonly Row[], from: number, step: 1 | -1): number {
  for (let i = 1; i <= rows.length; i++) {
    const at = (((from + i * step) % rows.length) + rows.length) % rows.length;
    if (rows[at]?.separator !== true) {
      return at;
    }
  }
  return -1;
}
