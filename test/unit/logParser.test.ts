import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCommitDetails, parseLog } from '../../src/core/logParser';

/** Reads a Git output recorded with test/fixtures/record.sh. */
function fixture(name: string): string {
  return readFileSync(resolve(__dirname, '../fixtures/git', name), 'utf8');
}

// Deterministic hashes from test/fixtures/make-repo.sh.
const H = {
  docsTip: 'd53ae926e0ddd62d68f1b62b080a3828964bfc7d',
  docsRoot: 'aa47140dca1e5e7b200b2d332a8411f70ab2cf87',
  main: '2392007c89a3c8fd487d702437236f2eb8264fbd',
  octopus: 'd7e745f455801ee231d572286d6338348a827a12',
  octoB: '47f3dc382c5f979a6eb753b640a5f63f500adf0a',
  octoA: '588604071c8e14785e8a7816c52976f509e2ad49',
  binary: 'f94479027d5257f06114305fed4a501e95975c18',
  remove: 'aea176c56df6d702fcbfa8e7d2136ba9dcf55321',
  rename: '56eb1039d9234d6060ea7f485702fb2ae930849b',
  merge: 'e72248bb5ee3ef2b11bd3bc1ab7e31ffb0170b0f',
  feature2: '81937219171c2bb4eb7127c7baddf4b9605ec806',
  feature1: '7d0f367185bd7907010f3c6b6caf89ae6001cf04',
  readme: '7023a6f259b2da5da28b732ffdcac625788d105d',
  special: 'bca88a2271f817b96e427bef36266c200f35e9a6',
  second: '013282807aaf4e6090bafe777932e4105aa49dbd',
  root: '642ebab5720cc88fc246abc30d9c48e9c701a63f',
} as const;

const UNICODE_SUBJECT = 'Umlauts „quote“ <tag> & 100% | ✓ 🎉 ; [x] \\ end';

describe('parseLog with recorded outputs', () => {
  it('log --all: all commits in topological order', () => {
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

  it('log --all: fields, Unicode subject and HEAD -> main', () => {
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

  it('log --all: octopus merge, merge, root commits, refs', () => {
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
      subject: 'Feature: extended',
      refs: [{ kind: 'branch', name: 'feature' }],
    });
    expect(byHash.get(H.binary)?.refs).toEqual([]);
  });

  it('log HEAD, block with --skip/--max-count and path', () => {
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
    // `--parents`: rewritten parents refer only to commits of the file log.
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
    // main is no longer the current branch.
    expect(commits.find((c) => c.hash === H.main)?.refs).toEqual([
      { kind: 'branch', name: 'main' },
    ]);
    expect(commits.filter((c) => c.refs.some((r) => r.isCurrent))).toHaveLength(1);
  });
});

describe('parseLog with inline outputs', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const C = 'c'.repeat(40);
  const rec = (...fields: string[]): string => fields.join('\n') + '\0';

  it('empty output', () => {
    expect(parseLog('')).toEqual([]);
    expect(parseLog('\n')).toEqual([]);
  });

  it('with and without trailing NUL, with an appended line break', () => {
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

  it('octopus, refs, empty subject and subject with unit separator', () => {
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

  it('control characters \\x1f in author and email do not shift fields', () => {
    const out =
      rec(A, '', 'Evil\x1fName', 'e\x1f@x', '7', '', 's') + rec(B, '', 'B', 'b@b', '0', '', 't');
    expect(parseLog(out).map((c) => [c.author, c.authorEmail, c.authorDate, c.subject])).toEqual([
      ['Evil\x1fName', 'e\x1f@x', 7, 's'],
      ['B', 'b@b', 0, 't'],
    ]);
  });

  it('passes the remote list on to parseRefs', () => {
    const out = rec(A, '', 'X', 'x@y', '1', 'upstream/main', 's');
    expect(parseLog(out)[0]?.refs).toEqual([{ kind: 'branch', name: 'upstream/main' }]);
    expect(parseLog(out, ['upstream'])[0]?.refs).toEqual([
      { kind: 'remote', name: 'upstream/main' },
    ]);
  });

  it('accepts SHA-256 hashes', () => {
    const h = 'f'.repeat(64);
    expect(parseLog(rec(h, h, 'X', 'x@y', '1', '', 's'))[0]?.parents).toEqual([h]);
  });

  it('throws on malformed records', () => {
    expect(() => parseLog(rec(A, '', 'X', 'x@y', '1', ''))).toThrow(
      'Log record 1: expected 7 fields, but found 6',
    );
    expect(() => parseLog(rec(A, '', 'X', 'x@y', '1', '', 's') + 'broken\0')).toThrow(
      'Log record 2',
    );
    expect(() => parseLog(rec('xyz', '', 'X', 'x@y', '1', '', 's'))).toThrow('invalid hash');
    expect(() => parseLog(rec(A, 'zz', 'X', 'x@y', '1', '', 's'))).toThrow('invalid hash');
    expect(() => parseLog(rec(A, '', 'X', 'x@y', '-1', '', 's'))).toThrow('invalid timestamp');
    expect(() => parseLog(rec(A.toUpperCase(), '', 'X', 'x@y', '1', '', 's'))).toThrow(
      'invalid hash',
    );
  });
});

describe('parseCommitDetails', () => {
  it('commit with Unicode subject', () => {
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

  it('merge commit and root commit', () => {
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

  it('multi-line message: paragraphs are preserved, trailing line break is removed', () => {
    expect(parseCommitDetails(fixture('show-details-multiline.txt'))).toEqual({
      hash: '9418b1c21497479f5e82613377c8f5cd7b0628ab',
      parents: ['508f6e9dec78ea4775a2207d3df965f7ade1714d'],
      author: 'Ada Lovelace',
      authorEmail: 'ada@example.com',
      authorDate: 1800000240,
      committer: 'Ada Lovelace',
      committerEmail: 'ada@example.com',
      committerDate: 1800000240,
      body:
        'Extra: subject with umlaut\n\nFirst paragraph\nspans two lines.\n\n' +
        '- point one\n- point „two“ ✓',
    });
  });

  const A = 'a'.repeat(40);
  const details = (body: string): string =>
    [A, '', 'X', 'x@y', '1', 'C', 'c@y', '2', body].join('\n');

  it('final handling: with/without NUL, trailing line breaks, \\x1f in body', () => {
    expect(parseCommitDetails(details('s\n') + '\0').body).toBe('s');
    expect(parseCommitDetails(details('s\n\n')).body).toBe('s');
    expect(parseCommitDetails(details('s\r\n') + '\0\n').body).toBe('s');
    expect(parseCommitDetails(details('  indented\na\x1fb\n') + '\0')).toMatchObject({
      committer: 'C',
      committerEmail: 'c@y',
      committerDate: 2,
      body: '  indented\na\x1fb',
    });
    expect(parseCommitDetails(details('') + '\0').body).toBe('');
  });

  it('throws on empty or malformed output', () => {
    expect(() => parseCommitDetails('')).toThrow('Commit details: empty output');
    expect(() => parseCommitDetails('\0')).toThrow('empty output');
    expect(() => parseCommitDetails(details('a') + '\0' + details('b') + '\0')).toThrow(
      'exactly one record',
    );
    expect(() => parseCommitDetails([A, '', 'X'].join('\n'))).toThrow('9 fields, but found 3');
    expect(() =>
      parseCommitDetails([A, '', 'X', 'x@y', '1', 'C', 'c@y', 'yesterday', 'b'].join('\n')),
    ).toThrow('invalid timestamp');
  });
});
