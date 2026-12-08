import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCommitDetails, parseLog } from '../../src/core/logParser';

/** Liest eine mit test/fixtures/record.sh aufgezeichnete Git-Ausgabe. */
function fixture(name: string): string {
  return readFileSync(resolve(__dirname, '../fixtures/git', name), 'utf8');
}

// Deterministische Hashes aus test/fixtures/make-repo.sh.
const H = {
  docsTip: 'd3da6a01a008d080b30064f271480d43017bc31d',
  docsRoot: '0c3b52ca3391ab54d0340a173a17e029121779af',
  main: '4f06a6b3d703cd3533a0bc7b77234cde3f982928',
  octopus: '826a38094908c9fac060fd2c0788c1af9291ad99',
  octoB: '9ffcecb9b5390d5ddc71e5ed7e8cbc59b2870e6d',
  octoA: '8912271ffbfd9172226c9f99f4d6b851fcd83a5f',
  binary: 'b6b0f47874a17eae6a775679f586f3734ba585a1',
  remove: 'f09bb4036f82a9954cfc71324fd3e83ba6430de5',
  rename: 'f0a23eea799bd2d6e1f14fc19d3dadae87ea9503',
  merge: 'ee812f3dee28ff8d01c35e30652cc28203fd4f8d',
  feature2: 'c209d910eadc5fa984000c04d310824eb4923d80',
  feature1: '798cebbf6dac3daa258404e11341b51a7fdd9f0c',
  readme: '835820d4135b00c5d07ca704f0bf905b071e285d',
  special: 'e0102757be1c2d4dbe5471086f2ba7ec8eb6e496',
  second: '6319bddbf06a0393d012286bba4f22acf12fba12',
  root: 'baae4d1c90c227999464fd12c8f2faed052b8f7e',
} as const;

const UNICODE_SUBJECT = 'Ümläute „Zitat“ <tag> & 100% | ✓ 🎉 ; [x] \\ ende';

describe('parseLog mit aufgezeichneten Ausgaben', () => {
  it('log --all: alle Commits in topologischer Reihenfolge', () => {
    const commits = parseLog(fixture('log-all.txt'));
    expect(commits.map((c) => c.hash)).toEqual([
      H.docsTip,
      H.docsRoot,
      H.main,
      H.octopus,
      H.octoB,
      H.octoA,
      H.binary,
      H.remove,
      H.rename,
      H.merge,
      H.feature2,
      H.feature1,
      H.readme,
      H.special,
      H.second,
      H.root,
    ]);
  });

  it('log --all: Felder, Unicode-Subject und HEAD -> main', () => {
    const commits = parseLog(fixture('log-all.txt'));
    expect(commits[2]).toEqual({
      hash: H.main,
      parents: [H.octopus],
      author: 'Ada Lovelace',
      authorEmail: 'ada@example.com',
      authorDate: 1700000900,
      subject: UNICODE_SUBJECT,
      refs: [{ kind: 'branch', name: 'main', isCurrent: true }],
    });
  });

  it('log --all: Octopus-Merge, Merge, Root-Commits, Refs', () => {
    const byHash = new Map(parseLog(fixture('log-all.txt')).map((c) => [c.hash, c]));
    expect(byHash.get(H.octopus)?.parents).toEqual([H.binary, H.octoA, H.octoB]);
    expect(byHash.get(H.octopus)?.refs).toEqual([{ kind: 'remote', name: 'origin/main' }]);
    expect(byHash.get(H.merge)?.parents).toEqual([H.readme, H.feature2]);
    expect(byHash.get(H.merge)?.refs).toEqual([{ kind: 'tag', name: 'v1.0' }]);
    expect(byHash.get(H.special)?.refs).toEqual([{ kind: 'tag', name: 'v0.1' }]);
    expect(byHash.get(H.root)?.parents).toEqual([]);
    expect(byHash.get(H.docsRoot)?.parents).toEqual([]);
    expect(byHash.get(H.docsTip)?.refs).toEqual([{ kind: 'branch', name: 'docs' }]);
    expect(byHash.get(H.feature2)).toMatchObject({
      author: 'Grace Hopper',
      authorEmail: 'grace@example.com',
      subject: 'Feature: erweitert',
      refs: [{ kind: 'branch', name: 'feature' }],
    });
    expect(byHash.get(H.binary)?.refs).toEqual([]);
  });

  it('log HEAD, Block mit --skip/--max-count und Pfad', () => {
    const head = parseLog(fixture('log-head.txt'));
    expect(head).toHaveLength(14);
    expect(head[0]?.hash).toBe(H.main);
    expect(head[13]?.hash).toBe(H.root);
    expect(parseLog(fixture('log-head-block.txt')).map((c) => c.hash)).toEqual([
      H.octoA,
      H.binary,
      H.remove,
      H.rename,
    ]);
    expect(parseLog(fixture('log-path.txt')).map((c) => c.hash)).toEqual([
      H.main,
      H.readme,
      H.root,
    ]);
    // `--parents`: umgeschriebene Parents verweisen nur auf Commits des Datei-Logs.
    expect(parseLog(fixture('log-path.txt')).map((c) => c.parents)).toEqual([
      [H.readme],
      [H.root],
      [],
    ]);
    expect(parseLog(fixture('log-path-empty.txt'))).toEqual([]);
  });

  it('detached HEAD', () => {
    const commits = parseLog(fixture('log-detached.txt'));
    const head = commits.find((c) => c.hash === H.binary);
    expect(head?.refs).toEqual([{ kind: 'head', name: 'HEAD', isCurrent: true }]);
    // main ist nicht mehr der aktuelle Branch.
    expect(commits.find((c) => c.hash === H.main)?.refs).toEqual([
      { kind: 'branch', name: 'main' },
    ]);
    expect(commits.filter((c) => c.refs.some((r) => r.isCurrent))).toHaveLength(1);
  });
});

describe('parseLog mit Inline-Ausgaben', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const C = 'c'.repeat(40);
  const rec = (...fields: string[]): string => fields.join('\n') + '\0';

  it('leere Ausgabe', () => {
    expect(parseLog('')).toEqual([]);
    expect(parseLog('\n')).toEqual([]);
  });

  it('mit und ohne abschließendes NUL, mit angehängtem Zeilenumbruch', () => {
    const one = rec(A, '', 'X', 'x@y', '1', '', 's');
    const expected = [
      {
        hash: A,
        parents: [],
        author: 'X',
        authorEmail: 'x@y',
        authorDate: 1,
        subject: 's',
        refs: [],
      },
    ];
    expect(parseLog(one)).toEqual(expected);
    expect(parseLog(one.slice(0, -1))).toEqual(expected);
    expect(parseLog(one + '\n')).toEqual(expected);
  });

  it('Octopus, Refs, leeres Subject und Subject mit Unit Separator', () => {
    const out =
      rec(A, `${B} ${C} ${B}`, 'Ä', 'a@b', '42', 'HEAD -> main, tag: v1', 'x\x1fy') +
      rec(B, '', 'B', 'b@b', '0', 'HEAD', '');
    expect(parseLog(out)).toEqual([
      {
        hash: A,
        parents: [B, C, B],
        author: 'Ä',
        authorEmail: 'a@b',
        authorDate: 42,
        subject: 'x\x1fy',
        refs: [
          { kind: 'branch', name: 'main', isCurrent: true },
          { kind: 'tag', name: 'v1' },
        ],
      },
      {
        hash: B,
        parents: [],
        author: 'B',
        authorEmail: 'b@b',
        authorDate: 0,
        subject: '',
        refs: [{ kind: 'head', name: 'HEAD', isCurrent: true }],
      },
    ]);
  });

  it('Steuerzeichen \\x1f in Autor und E-Mail verschieben keine Felder', () => {
    const out =
      rec(A, '', 'Evil\x1fName', 'e\x1f@x', '7', '', 's') + rec(B, '', 'B', 'b@b', '0', '', 't');
    expect(parseLog(out).map((c) => [c.author, c.authorEmail, c.authorDate, c.subject])).toEqual([
      ['Evil\x1fName', 'e\x1f@x', 7, 's'],
      ['B', 'b@b', 0, 't'],
    ]);
  });

  it('gibt die Remote-Liste an parseRefs weiter', () => {
    const out = rec(A, '', 'X', 'x@y', '1', 'upstream/main', 's');
    expect(parseLog(out)[0]?.refs).toEqual([{ kind: 'branch', name: 'upstream/main' }]);
    expect(parseLog(out, ['upstream'])[0]?.refs).toEqual([
      { kind: 'remote', name: 'upstream/main' },
    ]);
  });

  it('akzeptiert SHA-256-Hashes', () => {
    const h = 'f'.repeat(64);
    expect(parseLog(rec(h, h, 'X', 'x@y', '1', '', 's'))[0]?.parents).toEqual([h]);
  });

  it('wirft bei fehlerhaften Datensätzen', () => {
    expect(() => parseLog(rec(A, '', 'X', 'x@y', '1', ''))).toThrow(
      'Log-Datensatz 1: 7 Felder erwartet, aber 6 gefunden',
    );
    expect(() => parseLog(rec(A, '', 'X', 'x@y', '1', '', 's') + 'kaputt\0')).toThrow(
      'Log-Datensatz 2',
    );
    expect(() => parseLog(rec('xyz', '', 'X', 'x@y', '1', '', 's'))).toThrow('ungültiger Hash');
    expect(() => parseLog(rec(A, 'zz', 'X', 'x@y', '1', '', 's'))).toThrow('ungültiger Hash');
    expect(() => parseLog(rec(A, '', 'X', 'x@y', '-1', '', 's'))).toThrow('ungültiger Zeitstempel');
    expect(() => parseLog(rec(A.toUpperCase(), '', 'X', 'x@y', '1', '', 's'))).toThrow(
      'ungültiger Hash',
    );
  });
});

describe('parseCommitDetails', () => {
  it('Commit mit Unicode-Subject', () => {
    expect(parseCommitDetails(fixture('show-details.txt'))).toEqual({
      hash: H.main,
      parents: [H.octopus],
      author: 'Ada Lovelace',
      authorEmail: 'ada@example.com',
      authorDate: 1700000900,
      committer: 'Ada Lovelace',
      committerEmail: 'ada@example.com',
      committerDate: 1700000900,
      body: UNICODE_SUBJECT,
    });
  });

  it('Merge-Commit und Root-Commit', () => {
    expect(parseCommitDetails(fixture('show-details-merge.txt'))).toMatchObject({
      hash: H.merge,
      parents: [H.readme, H.feature2],
      body: "Merge branch 'feature'",
    });
    expect(parseCommitDetails(fixture('show-details-root.txt'))).toMatchObject({
      hash: H.root,
      parents: [],
      body: 'Initial commit',
    });
  });

  it('mehrzeilige Message: Absätze bleiben erhalten, Zeilenumbruch am Ende entfällt', () => {
    expect(parseCommitDetails(fixture('show-details-multiline.txt'))).toEqual({
      hash: 'b86dbf27374db2167078e9092cae2ca60c6a9363',
      parents: ['c13e8de903f0e212317ac73802cba5eed50208f4'],
      author: 'Ada Lovelace',
      authorEmail: 'ada@example.com',
      authorDate: 1800000240,
      committer: 'Ada Lovelace',
      committerEmail: 'ada@example.com',
      committerDate: 1800000240,
      body:
        'Extra: Betreff mit Ümlaut\n\nErster Absatz\nüber zwei Zeilen.\n\n' +
        '- Punkt eins\n- Punkt „zwei“ ✓',
    });
  });

  const A = 'a'.repeat(40);
  const details = (body: string): string =>
    [A, '', 'X', 'x@y', '1', 'C', 'c@y', '2', body].join('\n');

  it('Endbehandlung: mit/ohne NUL, Zeilenumbrüche am Ende, \\x1f im Body', () => {
    expect(parseCommitDetails(details('s\n') + '\0').body).toBe('s');
    expect(parseCommitDetails(details('s\n\n')).body).toBe('s');
    expect(parseCommitDetails(details('s\r\n') + '\0\n').body).toBe('s');
    expect(parseCommitDetails(details('  eingerückt\na\x1fb\n') + '\0')).toMatchObject({
      committer: 'C',
      committerEmail: 'c@y',
      committerDate: 2,
      body: '  eingerückt\na\x1fb',
    });
    expect(parseCommitDetails(details('') + '\0').body).toBe('');
  });

  it('wirft bei leerer oder fehlerhafter Ausgabe', () => {
    expect(() => parseCommitDetails('')).toThrow('Commit-Details: leere Ausgabe');
    expect(() => parseCommitDetails('\0')).toThrow('leere Ausgabe');
    expect(() => parseCommitDetails(details('a') + '\0' + details('b') + '\0')).toThrow(
      'genau ein Datensatz',
    );
    expect(() => parseCommitDetails([A, '', 'X'].join('\n'))).toThrow(
      '9 Felder erwartet, aber 3 gefunden',
    );
    expect(() =>
      parseCommitDetails([A, '', 'X', 'x@y', '1', 'C', 'c@y', 'gestern', 'b'].join('\n')),
    ).toThrow('ungültiger Zeitstempel');
  });
});
