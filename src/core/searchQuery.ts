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

import type { LogSearchInput, SearchField } from '../shared/types';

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

/** The search of the filter bar, ready for `logBlock` (SPEC F9.5). */
export interface LogSearch {
  field: SearchField;
  /**
   * Message search without regex: every term must occur (`--grep` per term with `--all-match`).
   * Otherwise exactly one entry: the whole text.
   */
  terms: string[];
  regex: boolean;
  matchCase: boolean;
  /** Lower-case hash prefix (4 to 40 hex characters) to look up as a revision. */
  revision?: string;
}

/**
 * Splits text into words at white space; "double quoted" words are one term. An unclosed quote
 * runs to the end of the text; empty terms are dropped.
 */
export function splitTerms(text: string): string[] {
  const terms: string[] = [];
  let current = '';
  let quoted = false;
  let started = false;
  const flush = (): void => {
    if (started && current !== '') {
      terms.push(current);
    }
    current = '';
    started = false;
  };
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(ch)) {
      flush();
    } else {
      current += ch;
      started = true;
    }
  }
  flush();
  return terms;
}

/**
 * Turns the search of a `LogFilter` into terms. The prefix `author:` (also in the "Message"
 * field) switches to the author search, as before. A hash prefix is reported as `revision` only
 * for a plain message search. Returns `undefined` for an empty search.
 */
export function parseLogSearch(search: LogSearchInput | undefined): LogSearch | undefined {
  if (search === undefined) {
    return undefined;
  }
  let text = search.text.trim();
  let field = search.field;
  const prefix = AUTHOR_PREFIX.exec(text);
  if (field === 'message' && prefix) {
    field = 'author';
    text = (prefix[1] ?? '').trim();
  }
  if (text === '') {
    return undefined;
  }
  const result: LogSearch = {
    field,
    terms: field === 'message' && !search.regex ? splitTerms(text) : [text],
    regex: search.regex,
    matchCase: search.matchCase,
  };
  if (result.terms.length === 0) {
    return undefined;
  }
  if (field === 'message' && !search.regex && HASH_PREFIX.test(text)) {
    result.revision = text.toLowerCase();
  }
  return result;
}
