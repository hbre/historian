import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseNameStatus } from '../../src/core/diffTreeParser';

/** Liest eine mit test/fixtures/record.sh aufgezeichnete Git-Ausgabe. */
function fixture(name: string): string {
  return readFileSync(resolve(__dirname, '../fixtures/git', name), 'utf8');
}

describe('parseNameStatus mit aufgezeichneten Ausgaben', () => {
  it('Root-Commit (--root)', () => {
    expect(parseNameStatus(fixture('diff-tree-root.txt'))).toEqual([
      { status: 'A', path: 'README.md' },
      { status: 'A', path: 'obsolete.txt' },
      { status: 'A', path: 'src/app.txt' },
    ]);
  });

  it('Pfade mit Leerzeichen, Tab und Umlaut', () => {
    expect(parseNameStatus(fixture('diff-tree-special.txt'))).toEqual([
      { status: 'A', path: 'Grüße.txt' },
      { status: 'A', path: 'file with spaces.txt' },
      { status: 'A', path: 'tab\tname.txt' },
    ]);
  });

  it('reine Umbenennung R100', () => {
    expect(parseNameStatus(fixture('diff-tree-rename.txt'))).toEqual([
      { status: 'R', path: 'src/main.txt', oldPath: 'src/app.txt', similarity: 100 },
    ]);
  });

  it('Umbenennung mit Änderung (R090) in einen Pfad mit Leerzeichen und Umlaut', () => {
    expect(parseNameStatus(fixture('diff-tree-similar.txt'))).toEqual([
      {
        status: 'R',
        path: 'Neuer Ordner/längere Datei.txt',
        oldPath: 'lang.txt',
        similarity: 90,
      },
    ]);
  });

  it('Löschung, Binärdatei und Typänderung', () => {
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

  it('Merge und Octopus-Merge gegen den ersten Parent', () => {
    expect(parseNameStatus(fixture('diff-tree-merge.txt'))).toEqual([
      { status: 'A', path: 'feature.txt' },
    ]);
    expect(parseNameStatus(fixture('diff-tree-octopus.txt'))).toEqual([
      { status: 'A', path: 'octo-a.txt' },
      { status: 'A', path: 'octo-b.txt' },
    ]);
  });

  it('git diff zwischen zwei Commits', () => {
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

describe('parseNameStatus mit Inline-Ausgaben', () => {
  it('leere Ausgabe', () => {
    expect(parseNameStatus('')).toEqual([]);
    expect(parseNameStatus('\n')).toEqual([]);
  });

  it('Umbenennung R087 und Kopie C100', () => {
    expect(parseNameStatus('R087\0a b.txt\0c\td.txt\0C100\0x.txt\0y.txt\0')).toEqual([
      { status: 'R', path: 'c\td.txt', oldPath: 'a b.txt', similarity: 87 },
      { status: 'C', path: 'y.txt', oldPath: 'x.txt', similarity: 100 },
    ]);
  });

  it('R ohne Score lässt similarity weg', () => {
    expect(parseNameStatus('R\0alt\0neu\0')).toEqual([
      { status: 'R', path: 'neu', oldPath: 'alt' },
    ]);
  });

  it('Status T, U und M; Score bei M wird ignoriert', () => {
    expect(parseNameStatus('T\0link\0U\0konflikt.txt\0M050\0x\0')).toEqual([
      { status: 'T', path: 'link' },
      { status: 'U', path: 'konflikt.txt' },
      { status: 'M', path: 'x' },
    ]);
  });

  it('Ausgabe ohne abschließendes NUL und mit angehängtem Zeilenumbruch', () => {
    expect(parseNameStatus('M\0a.txt')).toEqual([{ status: 'M', path: 'a.txt' }]);
    expect(parseNameStatus('M\0a.txt\0\n')).toEqual([{ status: 'M', path: 'a.txt' }]);
  });

  it('Pfade, die nur aus Leerzeichen bestehen oder mit Leerzeichen enden, bleiben erhalten', () => {
    expect(parseNameStatus('A\0 \0A\0x \0')).toEqual([
      { status: 'A', path: ' ' },
      { status: 'A', path: 'x ' },
    ]);
  });

  it('wirft bei unbekanntem Status', () => {
    expect(() => parseNameStatus('X\0a.txt\0')).toThrow('unbekannter Status "X"');
    expect(() => parseNameStatus('B\0a.txt\0')).toThrow('unbekannter Status');
    expect(() => parseNameStatus('a.txt\0')).toThrow('unbekannter Status');
  });

  it('wirft bei fehlendem Pfad', () => {
    expect(() => parseNameStatus('M\0')).toThrow('Pfad fehlt');
    expect(() => parseNameStatus('R100\0alt\0')).toThrow('neuer Pfad fehlt');
    expect(() => parseNameStatus('A\0\0')).toThrow('Pfad fehlt');
  });
});
