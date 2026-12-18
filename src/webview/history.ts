// Back/forward through the selected commits (SPEC F13.2). Pure: no DOM.
//
// The stack holds hashes. Commits that are not in the current list any more (new filter) are
// skipped, not removed, so they are back when the filter is cleared.

export const MAX_HISTORY = 200;

export interface History {
  readonly entries: readonly string[];
  /** Position of the commit the user is at; -1 while empty. */
  readonly index: number;
}

export interface Step {
  history: History;
  hash: string;
}

export function emptyHistory(): History {
  return { entries: [], index: -1 };
}

/** The user selected `hash` (not by going back or forward): drops everything after the position. */
export function visit(history: History, hash: string): History {
  if (history.entries[history.index] === hash) {
    return history;
  }
  const entries = [...history.entries.slice(0, history.index + 1), hash].slice(-MAX_HISTORY);
  return { entries, index: entries.length - 1 };
}

/**
 * The commit "Back" goes to. `current` is the commit that is selected now (`undefined` for the
 * working tree row, two commits or nothing): if it is not the one at the position, Back returns to
 * that one first.
 */
export function stepBack(
  history: History,
  current: string | undefined,
  exists: (hash: string) => boolean,
): Step | undefined {
  const here = history.entries[history.index];
  if (here !== undefined && current !== here && exists(here)) {
    return { history, hash: here };
  }
  for (let i = history.index - 1; i >= 0; i--) {
    const hash = history.entries[i];
    if (hash !== undefined && exists(hash)) {
      return { history: { ...history, index: i }, hash };
    }
  }
  return undefined;
}

/** The commit "Forward" goes to. */
export function stepForward(history: History, exists: (hash: string) => boolean): Step | undefined {
  for (let i = history.index + 1; i < history.entries.length; i++) {
    const hash = history.entries[i];
    if (hash !== undefined && exists(hash)) {
      return { history: { ...history, index: i }, hash };
    }
  }
  return undefined;
}
