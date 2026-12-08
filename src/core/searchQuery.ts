/**
 * Translates the search field of the log view into the search options of `logBlock`
 * (DESIGN "Message protocol", search semantics of the host).
 *
 * - `author:<q>` → `--author=<q>` (only the author is searched).
 * - anything else → `--grep=<q>` (message), case-insensitive, fixed text.
 * - A hash prefix (4 to 40 hex characters) is additionally reported as `revision`, so that the
 *   host can look up the commit by hash. Git never combines `grep` and `author`, so both are
 *   never set at the same time.
 *
 * Pure function, no `vscode` import.
 */

/** Search options for the log; at most one of `grep` and `author` is set. */
export interface SearchSpec {
  /** Message search (`--grep`). */
  grep?: string;
  /** Author search (`--author`). */
  author?: string;
  /** Lower-case hash prefix (4 to 40 hex characters) to look up as a revision. */
  revision?: string;
}

const AUTHOR_PREFIX = /^author:\s*(.*)$/i;
const HASH_PREFIX = /^[0-9a-f]{4,40}$/i;

/** Parses the text of the search field; an empty text means "no filter". */
export function parseSearchQuery(input: string): SearchSpec {
  const text = input.trim();
  if (text === '') {
    return {};
  }
  const author = AUTHOR_PREFIX.exec(text);
  if (author) {
    const value = (author[1] ?? '').trim();
    return value === '' ? {} : { author: value };
  }
  const spec: SearchSpec = { grep: text };
  if (HASH_PREFIX.test(text)) {
    spec.revision = text.toLowerCase();
  }
  return spec;
}

/** `true` if the spec filters the log (any search term is set). */
export function isFiltered(spec: SearchSpec): boolean {
  return spec.grep !== undefined || spec.author !== undefined || spec.revision !== undefined;
}
