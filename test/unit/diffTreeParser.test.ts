import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBinaryPaths, parseNameStatus } from '../../src/core/diffTreeParser';

/** Reads a Git output recorded with test/fixtures/record.sh. */
function fixture(name: string): string {
  return readFileSync(resolve(__dirname, '../fixtures/git', name), 'utf8');
}

describe('parseNameStatus with recorded outputs', () => {
  it('root commit (--root)', () => {
    expect(parseNameStatus(fixture('diff-tree-root.txt'))).toEqual([
      { status: 'A', path: 'README.md' },
      { status: 'A', path: 'obsolete.txt' },
      { status: 'A', path: 'src/app.txt' },
    ]);
  });

  it('paths with spaces, tab and umlaut', () => {
    expect(parseNameStatus(fixture('diff-tree-special.txt'))).toEqual([
      { status: 'A', path: 'Grüße.txt' },
      { status: 'A', path: 'file with spaces.txt' },
      { status: 'A', path: 'tab\tname.txt' },
    ]);
  });

  it('pure rename R100', () => {
    expect(parseNameStatus(fixture('diff-tree-rename.txt'))).toEqual([
      { status: 'R', path: 'src/main.txt', oldPath: 'src/app.txt', similarity: 100 },
    ]);
  });

  it('rename with change (R090) to a path with spaces and umlaut', () => {
    expect(parseNameStatus(fixture('diff-tree-similar.txt'))).toEqual([
      {
        status: 'R',
        path: 'New folder/longer file.txt',
        oldPath: 'lang.txt',
        similarity: 90,
      },
    ]);
  });

  it('deletion, binary file and type change', () => {
    expect(parseNameStatus(fixture('diff-tree-delete.txt'))).toEqual([
      { status: 'D', path: 'obsolete.txt' },
    ]);
    expect(parseNameStatus(fixture('diff-tree-binary.txt'))).toEqual([
      { status: 'A', path: 'logo.bin' },
    ]);
    expect(parseNameStatus(fixture('diff-tree-typechange.txt'))).toEqual([
      { status: 'T', path: 'logo.bin' },
    ]);
  });

  it('merge and octopus merge against the first parent', () => {
    expect(parseNameStatus(fixture('diff-tree-merge.txt'))).toEqual([
      { status: 'A', path: 'feature.txt' },
    ]);
    expect(parseNameStatus(fixture('diff-tree-octopus.txt'))).toEqual([
      { status: 'A', path: 'octo-a.txt' },
      { status: 'A', path: 'octo-b.txt' },
    ]);
  });

  it('git diff between two commits', () => {
    expect(parseNameStatus(fixture('diff-between.txt'))).toEqual([
      { status: 'M', path: 'README.md' },
      { status: 'A', path: 'feature.txt' },
      { status: 'A', path: 'logo.bin' },
      { status: 'D', path: 'obsolete.txt' },
      { status: 'A', path: 'octo-a.txt' },
      { status: 'A', path: 'octo-b.txt' },
      { status: 'R', path: 'src/main.txt', oldPath: 'src/app.txt', similarity: 100 },
    ]);
  });
});

describe('parseNameStatus with inline outputs', () => {
  it('empty output', () => {
    expect(parseNameStatus('')).toEqual([]);
    expect(parseNameStatus('\n')).toEqual([]);
  });

  it('rename R087 and copy C100', () => {
    expect(parseNameStatus('R087\0a b.txt\0c\td.txt\0C100\0x.txt\0y.txt\0')).toEqual([
      { status: 'R', path: 'c\td.txt', oldPath: 'a b.txt', similarity: 87 },
      { status: 'C', path: 'y.txt', oldPath: 'x.txt', similarity: 100 },
    ]);
  });

  it('R without score omits similarity', () => {
    expect(parseNameStatus('R\0old\0new\0')).toEqual([
      { status: 'R', path: 'new', oldPath: 'old' },
    ]);
  });

  it('status T, U and M; score on M is ignored', () => {
    expect(parseNameStatus('T\0link\0U\0conflict.txt\0M050\0x\0')).toEqual([
      { status: 'T', path: 'link' },
      { status: 'U', path: 'conflict.txt' },
      { status: 'M', path: 'x' },
    ]);
  });

  it('output without trailing NUL and with an appended line break', () => {
    expect(parseNameStatus('M\0a.txt')).toEqual([{ status: 'M', path: 'a.txt' }]);
    expect(parseNameStatus('M\0a.txt\0\n')).toEqual([{ status: 'M', path: 'a.txt' }]);
  });

  it('paths consisting only of spaces or ending with a space are preserved', () => {
    expect(parseNameStatus('A\0 \0A\0x \0')).toEqual([
      { status: 'A', path: ' ' },
      { status: 'A', path: 'x ' },
    ]);
  });

  it('throws on unknown status', () => {
    expect(() => parseNameStatus('X\0a.txt\0')).toThrow('unknown status "X"');
    expect(() => parseNameStatus('B\0a.txt\0')).toThrow('unknown status');
    expect(() => parseNameStatus('a.txt\0')).toThrow('unknown status');
  });

  it('throws on missing path', () => {
    expect(() => parseNameStatus('M\0')).toThrow('path missing');
    expect(() => parseNameStatus('R100\0old\0')).toThrow('new path missing');
    expect(() => parseNameStatus('A\0\0')).toThrow('path missing');
  });
});

describe('parseBinaryPaths', () => {
  it('returns the paths without line counts, the new one for renames', () => {
    const output =
      '-\t-\tlogo.bin\x003\t1\ta\tb.txt\x00-\t-\t\x00old.png\x00new.png\x000\t0\t\x00x\x00y\x00';
    expect([...parseBinaryPaths(output)]).toEqual(['logo.bin', 'new.png']);
    expect(parseBinaryPaths('').size).toBe(0);
  });
});
