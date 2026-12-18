// Text for "Copy message" and "Copy commit info" (SPEC F13.5). Pure.
//
// Decisions:
// - Dates are UTC (`YYYY-MM-DD HH:MM:SS +0000`): the details carry no time zone, and the text is
//   the same on every machine.
// - Several commits are separated by one blank line (message) or a line of dashes (info), in the
//   order given.
import type { CommitDetails, FileChange } from '../shared/types';

const SEPARATOR = '-'.repeat(40);

/** `2024-01-02 03:04:05 +0000` for a Unix timestamp in seconds. */
export function formatUtcDate(unixSeconds: number): string {
  return `${new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ')} +0000`;
}

/** The full message of a commit without trailing blank lines. */
export function formatCommitMessage(details: Pick<CommitDetails, 'body'>): string {
  return details.body.replace(/\s+$/, '');
}

/** One line of the file list: `M\tpath`, `R100\told -> new`. */
export function formatFileChange(file: FileChange): string {
  const status =
    file.oldPath !== undefined && file.similarity !== undefined
      ? `${file.status}${file.similarity}`
      : file.status;
  const path = file.oldPath === undefined ? file.path : `${file.oldPath} -> ${file.path}`;
  return `${status}\t${path}`;
}

/** Hash, author, date, message and changed files of one commit. */
export function formatCommitInfo(details: CommitDetails, files: readonly FileChange[]): string {
  const lines = [
    `commit ${details.hash}`,
    `Author: ${details.author} <${details.authorEmail}>`,
    `Date:   ${formatUtcDate(details.authorDate)}`,
    '',
    ...formatCommitMessage(details)
      .split('\n')
      .map((line) => (line === '' ? '' : `    ${line}`)),
    '',
    files.length === 0
      ? 'No changed files.'
      : `${files.length} changed ${files.length === 1 ? 'file' : 'files'}:`,
    ...files.map(formatFileChange),
  ];
  return lines.join('\n');
}

/** Joins the texts of several commits (two selected commits: both). */
export function joinCommitTexts(texts: readonly string[], what: 'message' | 'all'): string {
  return texts.join(what === 'message' ? '\n\n' : `\n\n${SEPARATOR}\n\n`);
}
