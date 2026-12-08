// Parser for `git log -z --format=LOG_FORMAT` and `git show -s -z --format=DETAILS_FORMAT`
// (see src/core/gitArgs.ts and docs/DESIGN.md, table "Git calls").
//
// Decisions:
// - Records: with `--format`, `-z` ends EVERY record with `\0`, including the last one
//   (verified with Git 2.54). The empty remainder after the last `\0` is discarded; likewise a
//   remainder that consists only of line breaks (in case a caller appends `\n`).
// - Fields: the separator is `\n` (`%n`). Fields before the last one cannot contain `\n`
//   (ident fields come from header lines, `%s` joins subject lines with spaces);
//   `\x1f`, on the other hand, can occur in author names and would be an unsafe separator.
//   The last field (subject or body) takes the rest; for the body, all parts from the last
//   field onward are joined again with `\n`.
// - Malformed records (too few fields, invalid hash, invalid time) throw an `Error` with an
//   English message instead of being skipped silently: the output comes from our own format;
//   a deviation is a programming error or a wrong Git version and must not lead to an
//   incomplete history.
// - Hashes: 40 (SHA-1) or 64 (SHA-256) hex characters, lowercase.

import type { Commit, CommitDetails } from '../shared/types';
import { parseRefs } from './refParser';

const FIELD_SEP = '\n';
const RECORD_SEP = '\0';
const HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LOG_FIELDS = 7;
const DETAILS_FIELDS = 9;

/** Splits a record into exactly `count` fields; the last field takes the rest. */
function splitFields(record: string, count: number, what: string): string[] {
  const parts = record.split(FIELD_SEP);
  if (parts.length < count) {
    throw new Error(
      `${what}: expected ${count} fields, but found ${parts.length}: ${JSON.stringify(record.slice(0, 120))}`,
    );
  }
  return [...parts.slice(0, count - 1), parts.slice(count - 1).join(FIELD_SEP)];
}

function parseHash(value: string, what: string): string {
  if (!HASH_RE.test(value)) {
    throw new Error(`${what}: invalid hash ${JSON.stringify(value)}`);
  }
  return value;
}

function parseParents(value: string, what: string): string[] {
  if (value.length === 0) {
    return [];
  }
  return value.split(' ').map((p) => parseHash(p, `${what} (parent)`));
}

function parseTime(value: string, what: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${what}: invalid timestamp ${JSON.stringify(value)}`);
  }
  return Number(value);
}

/**
 * Splits the output of `git log -z --format=%H%n%P%n%an%n%ae%n%at%n%D%n%s`.
 *
 * @param output raw output; empty output → `[]`
 * @param remotes known remote names for `parseRefs` (only relevant for short names)
 * @throws Error on a malformed record
 */
export function parseLog(output: string, remotes: readonly string[] = ['origin']): Commit[] {
  const records = output.split(RECORD_SEP);
  // Discard the remainder after the last `\0` (normally empty).
  const last = records[records.length - 1];
  if (last !== undefined && /^[\r\n]*$/.test(last)) {
    records.pop();
  }
  return records.map((record, index) => {
    const what = `Log record ${index + 1}`;
    const [hash, parents, author, authorEmail, authorDate, decoration, subject] = splitFields(
      record,
      LOG_FIELDS,
      what,
    ) as [string, string, string, string, string, string, string];
    return {
      hash: parseHash(hash, what),
      parents: parseParents(parents, what),
      author,
      authorEmail,
      authorDate: parseTime(authorDate, what),
      subject,
      refs: parseRefs(decoration, remotes),
    };
  });
}

/**
 * Splits the output of
 * `git show -s -z --format=%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B`.
 *
 * Final handling: Git writes `%B` with a trailing `\n` followed by the `\0` of `-z`.
 * The trailing `\0` and all line breaks at the end of the body are removed; otherwise the body
 * keeps all characters unchanged (blank lines between paragraphs, Unicode).
 *
 * @throws Error on empty output, multiple records or malformed fields
 */
export function parseCommitDetails(output: string): CommitDetails {
  const what = 'Commit details';
  let record = output;
  // Remove the trailing `\0` (and any line breaks appended after it).
  record = record.replace(/\0[\r\n]*$/, '');
  if (record.trim().length === 0) {
    throw new Error(`${what}: empty output`);
  }
  if (record.includes(RECORD_SEP)) {
    throw new Error(`${what}: exactly one record expected`);
  }
  const [
    hash,
    parents,
    author,
    authorEmail,
    authorDate,
    committer,
    committerEmail,
    committerDate,
    body,
  ] = splitFields(record, DETAILS_FIELDS, what) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  return {
    hash: parseHash(hash, what),
    parents: parseParents(parents, what),
    author,
    authorEmail,
    authorDate: parseTime(authorDate, what),
    committer,
    committerEmail,
    committerDate: parseTime(committerDate, what),
    body: body.replace(/[\r\n]+$/, ''),
  };
}
