import { describe, expect, it } from 'vitest';
import {
  formatCommitInfo,
  formatCommitMessage,
  formatFileChange,
  formatUtcDate,
  joinCommitTexts,
} from '../../src/core/commitInfo';
import { goToItems } from '../../src/vscode/refPicker';
import type { CommitDetails } from '../../src/shared/types';
import type { RefEntry } from '../../src/core/repoParsers';

const details: CommitDetails = {
  hash: 'a'.repeat(40),
  parents: [],
  author: 'Ada',
  authorEmail: 'ada@example.com',
  authorDate: 1_700_000_000,
  committer: 'Ada',
  committerEmail: 'ada@example.com',
  committerDate: 1_700_000_000,
  body: 'Subject\n\nBody line\n',
};

describe('commit info text', () => {
  it('formats UTC dates', () => {
    expect(formatUtcDate(1_700_000_000)).toBe('2023-11-14 22:13:20 +0000');
  });

  it('copies the message without trailing blank lines', () => {
    expect(formatCommitMessage(details)).toBe('Subject\n\nBody line');
  });

  it('formats file changes with renames', () => {
    expect(formatFileChange({ status: 'M', path: 'a.txt' })).toBe('M\ta.txt');
    expect(formatFileChange({ status: 'R', path: 'b.txt', oldPath: 'a.txt', similarity: 90 })).toBe(
      'R90\ta.txt -> b.txt',
    );
  });

  it('has hash, author, date, message and files', () => {
    const text = formatCommitInfo(details, [
      { status: 'A', path: 'new.txt' },
      { status: 'D', path: 'old.txt' },
    ]);
    expect(text).toBe(
      [
        `commit ${'a'.repeat(40)}`,
        'Author: Ada <ada@example.com>',
        'Date:   2023-11-14 22:13:20 +0000',
        '',
        '    Subject',
        '',
        '    Body line',
        '',
        '2 changed files:',
        'A\tnew.txt',
        'D\told.txt',
      ].join('\n'),
    );
  });

  it('says so when no file changed', () => {
    expect(formatCommitInfo(details, [])).toContain('No changed files.');
  });

  it('joins two commits', () => {
    expect(joinCommitTexts(['one', 'two'], 'message')).toBe('one\n\ntwo');
    expect(joinCommitTexts(['one', 'two'], 'all')).toContain(
      '\n\n----------------------------------------\n\n',
    );
    expect(joinCommitTexts(['one'], 'all')).toBe('one');
  });
});

describe('goToItems', () => {
  const refs: RefEntry[] = [
    { kind: 'local', refName: 'refs/heads/main', name: 'main', sha: 'abcdef0123' },
    { kind: 'tag', refName: 'refs/tags/v1', name: 'v1', sha: '1234567890' },
  ];

  it('offers the typed text first, then HEAD and the refs', () => {
    const items = goToItems(refs, ' abc123 ');
    expect(items[0]).toMatchObject({ label: 'abc123', value: 'abc123', alwaysShow: true });
    expect(items.map((item) => item.value ?? item.label)).toEqual([
      'abc123',
      'HEAD',
      'Local branches',
      'refs/heads/main',
      'Tags',
      'refs/tags/v1',
    ]);
  });

  it('has no typed entry for empty input', () => {
    expect(goToItems(refs, '  ')[0]?.value).toBe('HEAD');
  });
});
