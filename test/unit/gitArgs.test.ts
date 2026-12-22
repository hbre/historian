import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SH } from './sh';
import { afterAll, describe, expect, it } from 'vitest';
import {
  commitDetails,
  configuredDiffTool,
  DEFAULT_MAX_COUNT,
  DETAILS_FORMAT,
  difftoolDir,
  difftoolFile,
  EMPTY_TREE,
  filesBetween,
  filesOfCommit,
  filesVsWorktree,
  GLOBAL_PREFIX,
  LOG_FORMAT,
  type LogSearchArgs,
  logBlock,
  mergeBases,
  checkTagName,
  tagObject,
  tagOnlyCommits,
  commitParents,
  sortedByDate,
  lostCommits,
  trackedChanges,
  trackedOnlyByCommit,
  unmergedFiles,
  otherFiles,
  stagedChanges,
  unstagedChanges,
  supportsSinceAsFilter,
  gitVersion,
  parseGitVersion,
  parentOf,
  revParseCommit,
  revParseToplevel,
  showFile,
  startPoints,
  WORKTREE,
} from '../../src/core/gitArgs';

const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const P = [
  '--literal-pathspecs',
  '-c',
  'core.quotepath=off',
  '-c',
  'color.ui=never',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'protocol.allow=never',
  '-c',
  'fetch.bundleURI=',
];

/** All arguments after the prefix that start with `-` must be known options. */
function argsAfterPrefix(args: string[]): string[] {
  expect(args.slice(0, P.length)).toEqual(P);
  return args.slice(P.length);
}

/** Arguments after `--` (paths). */
function pathsOf(args: string[]): string[] {
  const i = args.indexOf('--');
  expect(i).toBeGreaterThan(-1);
  return args.slice(i + 1);
}

const BAD_REVS = ['', '-', '--output=/tmp/x', '-p', 'a\0b', WORKTREE];

describe('constants', () => {
  it('EMPTY_TREE, WORKTREE and prefix', () => {
    expect(EMPTY_TREE).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect(WORKTREE).toBe('WORKTREE');
    expect(GLOBAL_PREFIX).toEqual(P);
    expect(DEFAULT_MAX_COUNT).toBe(500);
    expect(LOG_FORMAT).toBe('%H%n%P%n%an%n%ae%n%at%n%D%n%s');
    expect(DETAILS_FORMAT).toBe('%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B');
  });
});

describe('parentOf', () => {
  it('returns the first parent for merge and non-merge', () => {
    expect(parentOf(SHA, false)).toBe(`${SHA}^1`);
    expect(parentOf(SHA, true)).toBe(`${SHA}^1`);
  });
  it('returns EMPTY_TREE for root commits', () => {
    expect(parentOf(SHA, false, false)).toBe(EMPTY_TREE);
  });
  it('rejects a merge without parent', () => {
    expect(() => parentOf(SHA, true, false)).toThrow();
  });
  it.each(BAD_REVS)('throws on invalid hash %j', (rev) => {
    expect(() => parentOf(rev, false)).toThrow();
  });
});

describe('revParseToplevel', () => {
  it('builds rev-parse --show-toplevel', () => {
    expect(revParseToplevel()).toEqual([...P, 'rev-parse', '--show-toplevel']);
  });
});

describe('logBlock', () => {
  it('HEAD with default values', () => {
    expect(logBlock({ allBranches: false })).toEqual([
      ...P,
      'log',
      'HEAD',
      '--topo-order',
      '--parents',
      '--no-show-signature',
      '--decorate=full',
      '-z',
      `--format=${LOG_FORMAT}`,
      '--skip=0',
      '--max-count=500',
      '--',
    ]);
  });
  it('--all with skip, maxCount and path after --', () => {
    const args = logBlock({ allBranches: true, skip: 1000, maxCount: 250, path: '-weird dir/x' });
    expect(args).toEqual([
      ...P,
      'log',
      '--exclude=refs/notes/*',
      '--exclude=refs/prefetch/*',
      '--all',
      '--topo-order',
      '--parents',
      '--no-show-signature',
      '--decorate=full',
      '-z',
      `--format=${LOG_FORMAT}`,
      '--skip=1000',
      '--max-count=250',
      '--',
      '-weird dir/x',
    ]);
    expect(pathsOf(args)).toEqual(['-weird dir/x']);
  });
  it('search as one argument, fixed text, case-insensitive', () => {
    const args = logBlock({ allBranches: false, grep: '--all' });
    expect(args.slice(-4)).toEqual([
      '--regexp-ignore-case',
      '--fixed-strings',
      '--grep=--all',
      '--',
    ]);
    expect(args).not.toContain('--all');
  });
  it('author search with --fixed-strings', () => {
    const a = logBlock({ allBranches: false, author: '-x Ada' });
    expect(a.slice(-4)).toEqual([
      '--regexp-ignore-case',
      '--fixed-strings',
      '--author=-x Ada',
      '--',
    ]);
    expect(a.some((x) => x.startsWith('--grep'))).toBe(false);
  });
  it('grep and author together are an error (Git combines them with AND)', () => {
    expect(() => logBlock({ allBranches: false, grep: 'fix', author: 'Ada' })).toThrow(/AND/);
  });
  it('empty search terms are ignored', () => {
    const args = logBlock({ allBranches: false, grep: '', author: '' });
    expect(args).not.toContain('--regexp-ignore-case');
    expect(args).not.toContain('--fixed-strings');
    expect(logBlock({ allBranches: false, grep: '', author: 'Ada' })).toContain('--author=Ada');
  });
  it('always sets --parents and --no-show-signature, --exclude only before --all', () => {
    for (const allBranches of [false, true]) {
      const args = logBlock({ allBranches, path: 'a.txt', grep: 'x' });
      expect(args).toContain('--parents');
      expect(args).toContain('--no-show-signature');
      expect(args.includes('--exclude=refs/notes/*')).toBe(allBranches);
      expect(args.includes('--exclude=refs/prefetch/*')).toBe(allBranches);
    }
    const all = logBlock({ allBranches: true });
    expect(all.indexOf('--exclude=refs/notes/*') + 2).toBe(all.indexOf('--all'));
    expect(all.indexOf('--exclude=refs/prefetch/*') + 1).toBe(all.indexOf('--all'));
  });
  it.each([
    { skip: -1 },
    { skip: 1.5 },
    { maxCount: 0 },
    { maxCount: Number.NaN },
    { path: '' },
    { path: 'a\0b' },
  ])('throws on invalid options %j', (opts) => {
    expect(() => logBlock({ allBranches: false, ...opts })).toThrow();
  });
});

describe('logBlock with revision and revParseCommit', () => {
  it('starts at the given revision instead of HEAD or --all', () => {
    const args = logBlock({ allBranches: true, revision: 'abcd1234', maxCount: 1 });
    expect(argsAfterPrefix(args)).toContain('abcd1234');
    expect(argsAfterPrefix(args)).not.toContain('--all');
    expect(argsAfterPrefix(args)).not.toContain('HEAD');
    expect(argsAfterPrefix(args)).toContain('--max-count=1');
  });

  it('rejects an invalid revision', () => {
    expect(() => logBlock({ allBranches: false, revision: '-p' })).toThrow();
  });

  it('builds rev-parse --verify --quiet <rev>^{commit}', () => {
    expect(revParseCommit('abcd')).toEqual([
      ...P,
      'rev-parse',
      '--verify',
      '--quiet',
      'abcd^{commit}',
    ]);
  });

  it('rejects an option-like revision in rev-parse', () => {
    expect(() => revParseCommit('--output=/tmp/x')).toThrow();
  });
});

describe('filesOfCommit', () => {
  it('non-merge: only the commit', () => {
    expect(filesOfCommit(SHA, false)).toEqual([
      ...P,
      'diff-tree',
      '-r',
      '-z',
      '--name-status',
      '-M',
      '--root',
      '--no-commit-id',
      SHA,
      '--',
    ]);
  });
  it('merge: first parent against the commit', () => {
    const args = filesOfCommit(SHA, true);
    expect(args.slice(-3)).toEqual([`${SHA}^1`, SHA, '--']);
  });
  it.each(BAD_REVS)('throws on %j', (rev) => {
    expect(() => filesOfCommit(rev, false)).toThrow();
    expect(() => filesOfCommit(rev, true)).toThrow();
  });
});

describe('filesBetween / filesVsWorktree', () => {
  it('two revisions', () => {
    expect(filesBetween(SHA, EMPTY_TREE)).toEqual([
      ...P,
      'diff',
      '-z',
      '--name-status',
      '-M',
      SHA,
      EMPTY_TREE,
      '--',
    ]);
  });
  it('revision against working tree', () => {
    expect(filesVsWorktree(SHA)).toEqual([...P, 'diff', '-z', '--name-status', '-M', SHA, '--']);
  });
  it.each(BAD_REVS)('throws on %j', (rev) => {
    expect(() => filesBetween(rev, SHA)).toThrow();
    expect(() => filesBetween(SHA, rev)).toThrow();
    expect(() => filesVsWorktree(rev)).toThrow();
  });
});

describe('startPoints and log --stdin', () => {
  it('lists the start commits of the same revisions as the log, without walking', () => {
    expect(startPoints(true)).toEqual([
      ...P,
      'log',
      '--exclude=refs/notes/*',
      '--exclude=refs/prefetch/*',
      '--all',
      '--no-walk=unsorted',
      '--no-show-signature',
      '--format=%H',
      '--',
    ]);
    expect(startPoints(false).slice(P.length, P.length + 2)).toEqual(['log', 'HEAD']);
  });

  it('reads the revisions from stdin instead of naming refs', () => {
    const args = logBlock({ allBranches: true, stdin: true });
    expect(args).toContain('--stdin');
    expect(args).not.toContain('--all');
    expect(args).not.toContain('HEAD');
  });
});

describe('commitDetails / showFile / configuredDiffTool', () => {
  it('commitDetails', () => {
    expect(commitDetails(SHA)).toEqual([
      ...P,
      'show',
      '-s',
      '--no-show-signature',
      '-z',
      `--format=${DETAILS_FORMAT}`,
      SHA,
      '--',
    ]);
  });
  it('showFile with <rev>:<path>', () => {
    expect(showFile(`${SHA}^1`, 'dir/Grüße mit\tTab.txt')).toEqual([
      ...P,
      'cat-file',
      'blob',
      `${SHA}^1:dir/Grüße mit\tTab.txt`,
    ]);
  });
  it.each(BAD_REVS)('showFile/commitDetails throw on %j', (rev) => {
    expect(() => showFile(rev, 'a.txt')).toThrow();
    expect(() => commitDetails(rev)).toThrow();
  });
  it('showFile throws on empty path', () => {
    expect(() => showFile(SHA, '')).toThrow();
  });
  it('configuredDiffTool', () => {
    expect(configuredDiffTool()).toEqual([
      ...P,
      'config',
      '-z',
      '--get-regexp',
      '^(diff\\.(tool|guitool)|merge\\.(tool|guitool)|difftool\\.guidefault)$',
    ]);
  });
});

describe('difftool', () => {
  it('file diff between two revisions without tool', () => {
    expect(difftoolFile(`${SHA}^1`, SHA, 'a b.txt')).toEqual([
      ...P,
      'difftool',
      '--no-prompt',
      `${SHA}^1`,
      SHA,
      '--',
      'a b.txt',
    ]);
  });
  it('file diff with tool and against WORKTREE', () => {
    expect(difftoolFile(SHA, WORKTREE, '-x.txt', { tool: 'bc' })).toEqual([
      ...P,
      'difftool',
      '--no-prompt',
      '--tool=bc',
      SHA,
      '--',
      '-x.txt',
    ]);
  });
  it('empty tool means Git configuration', () => {
    expect(difftoolFile(SHA, SHA2, 'a', { tool: '' })).not.toContain('--tool=');
  });
  it('rename: -M and old + new path after --', () => {
    expect(difftoolFile(`${SHA}^1`, SHA, 'neu.txt', { tool: 'bc', oldPath: '-alt.txt' })).toEqual([
      ...P,
      'difftool',
      '--no-prompt',
      '-M',
      '--tool=bc',
      `${SHA}^1`,
      SHA,
      '--',
      '-alt.txt',
      'neu.txt',
    ]);
    expect(difftoolFile(SHA, WORKTREE, 'neu.txt', { oldPath: 'alt.txt' })).toEqual([
      ...P,
      'difftool',
      '--no-prompt',
      '-M',
      SHA,
      '--',
      'alt.txt',
      'neu.txt',
    ]);
  });
  it('oldPath equal to path is not a rename', () => {
    expect(difftoolFile(SHA, SHA2, 'a', { oldPath: 'a' })).toEqual([
      ...P,
      'difftool',
      '--no-prompt',
      SHA,
      SHA2,
      '--',
      'a',
    ]);
  });
  it('directory diff', () => {
    expect(difftoolDir(EMPTY_TREE, SHA, 'meld')).toEqual([
      ...P,
      'difftool',
      '--dir-diff',
      '--no-prompt',
      '--tool=meld',
      EMPTY_TREE,
      SHA,
      '--',
    ]);
    expect(difftoolDir(SHA, WORKTREE)).toEqual([
      ...P,
      'difftool',
      '--dir-diff',
      '--no-prompt',
      SHA,
      '--',
    ]);
  });
  it.each(BAD_REVS)('throws on %j', (rev) => {
    expect(() => difftoolFile(rev, SHA, 'a')).toThrow();
    expect(() => difftoolFile(SHA, rev === WORKTREE ? '-x' : rev, 'a')).toThrow();
    expect(() => difftoolDir(rev, SHA)).toThrow();
    expect(() => difftoolDir(SHA, rev === WORKTREE ? '-x' : rev)).toThrow();
  });
  it('WORKTREE on the left is invalid', () => {
    expect(() => difftoolFile(WORKTREE, SHA, 'a')).toThrow();
  });
  it('throws on empty path and NUL in tool', () => {
    expect(() => difftoolFile(SHA, SHA2, '')).toThrow();
    expect(() => difftoolFile(SHA, SHA2, 'a', { oldPath: '' })).toThrow();
    expect(() => difftoolFile(SHA, SHA2, 'a', { tool: 'a\0b' })).toThrow();
    expect(() => difftoolDir(SHA, SHA2, 'a\0b')).toThrow();
  });
});

describe('option injection', () => {
  it('before --, only known options start with -', () => {
    const all = [
      revParseToplevel(),
      logBlock({ allBranches: true, grep: '-x', path: '-p' }),
      logBlock({ allBranches: false, author: '-y' }),
      filesOfCommit(SHA, true),
      filesBetween(SHA, SHA2),
      filesVsWorktree(SHA),
      commitDetails(SHA),
      showFile(SHA, '-p'),
      configuredDiffTool(),
      difftoolFile(SHA, WORKTREE, '-p', { tool: 'bc', oldPath: '-o' }),
      difftoolDir(SHA, SHA2, 'bc'),
    ];
    const known = /^(--?[a-z][a-z-]*(=.*)?|-z|-r|-s|-M)$/;
    for (const args of all) {
      const rest = argsAfterPrefix(args);
      const end = rest.indexOf('--');
      const options = (end === -1 ? rest : rest.slice(0, end)).filter((a) => a.startsWith('-'));
      for (const opt of options) {
        expect(opt).toMatch(known);
        // Values in `--x=<v>` are part of one argument; there are no standalone values starting with `-`.
      }
      // Revisions and the subcommand never start with `-`.
      expect(rest[0]?.startsWith('-')).toBe(false);
    }
  });
});

// Integration against real Git: the fixture repo is deterministic, the arguments are executable.
const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGit)('make-repo.sh', () => {
  const script = resolve(__dirname, '../fixtures/make-repo.sh');
  const base = mkdtempSync(join(tmpdir(), 'historian-gitargs-'));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const run = (cwd: string, args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });

  it('creates identical hashes and executable arguments', { timeout: 30_000 }, () => {
    const r1 = join(base, 'r1');
    const r2 = join(base, 'r2');
    execFileSync(SH, [script, r1]);
    execFileSync(SH, [script, r2]);
    const refs1 = run(r1, ['show-ref', '--head']);
    expect(run(r2, ['show-ref', '--head'])).toBe(refs1);
    expect(run(r1, ['symbolic-ref', 'HEAD']).trim()).toBe('refs/heads/main');

    const log = run(r1, logBlock({ allBranches: true }));
    const records = log.split('\0').filter((r) => r.length > 0);
    expect(records.length).toBe(16);
    const fields = records.map((r) => r.split('\n'));
    expect(fields.every((f) => f.length === 7)).toBe(true);
    const octopus = fields.find((f) => f[1]?.split(' ').length === 3);
    expect(octopus).toBeDefined();
    const roots = fields.filter((f) => f[1] === '');
    expect(roots).toHaveLength(2);

    const head = run(r1, ['rev-parse', 'HEAD']).trim();
    expect(run(r1, filesOfCommit(head, false))).toContain('README.md');
    expect(run(r1, filesOfCommit(octopus![0]!, true))).toContain('octo-b.txt');
    expect(run(r1, filesOfCommit(roots[0]![0]!, false)).length).toBeGreaterThan(0);
    expect(run(r1, filesBetween(EMPTY_TREE, head))).toContain('Grüße.txt');
    expect(run(r1, filesVsWorktree(head))).toBe('');
    expect(run(r1, commitDetails(head))).toContain('Umlauts');
    // Windows does not allow tabs in file names
    if (process.platform !== 'win32') {
      expect(run(r1, showFile(parentOf(head, false), 'tab\tname.txt'))).toBe('tab\n');
    }
    expect(run(r1, logBlock({ allBranches: false, author: 'GRACE' })).split('\0')).toHaveLength(3);
    expect(run(r1, ['diff-tree', '-M', '--name-status', '-r', 'HEAD~4'])).toMatch(/^R100/m);
  });

  /** Hashes and parents of all records of a log output. */
  const parseHashes = (log: string): { hash: string; parents: string[] }[] =>
    log
      .split('\0')
      .filter((r) => r.length > 0)
      .map((r) => {
        const [hash = '', parents = ''] = r.split('\n');
        return { hash, parents: parents === '' ? [] : parents.split(' ') };
      });

  const commitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Ada Lovelace',
    GIT_AUTHOR_EMAIL: 'ada@example.com',
    GIT_COMMITTER_NAME: 'Ada Lovelace',
    GIT_COMMITTER_EMAIL: 'ada@example.com',
  };
  const commitAll = (cwd: string, message: string): void => {
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'add', '-A'], { cwd, env: commitEnv });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], {
      cwd,
      env: commitEnv,
    });
  };

  it('path filter: %P refers only to commits of the same output', { timeout: 30_000 }, () => {
    const r = join(base, 'parents');
    execFileSync(SH, [script, r]);
    for (const [allBranches, path] of [
      [false, 'README.md'],
      [true, 'README.md'],
      [true, 'src'],
    ] as const) {
      const commits = parseHashes(run(r, logBlock({ allBranches, path })));
      expect(commits.length).toBeGreaterThan(1);
      const hashes = new Set(commits.map((c) => c.hash));
      for (const c of commits) {
        for (const p of c.parents) {
          expect(hashes.has(p)).toBe(true);
        }
      }
    }
  });

  it('paths are literal: [ab].txt does not match a.txt', { timeout: 30_000 }, () => {
    const r = join(base, 'literal');
    execFileSync(SH, [script, r]);
    writeFileSync(join(r, 'a.txt'), 'a\n');
    commitAll(r, 'only a.txt');
    writeFileSync(join(r, '[ab].txt'), 'ab\n');
    commitAll(r, 'only [ab].txt');
    const subjects = (path: string): string[] =>
      run(r, logBlock({ allBranches: false, path }))
        .split('\0')
        .filter((x) => x.length > 0)
        .map((x) => x.split('\n')[6] ?? '');
    expect(subjects('[ab].txt')).toEqual(['only [ab].txt']);
    expect(subjects('a.txt')).toEqual(['only a.txt']);
    expect(subjects('*.txt')).toEqual([]);
  });

  it('--all does not include notes commits', { timeout: 30_000 }, () => {
    const r = join(base, 'notes');
    execFileSync(SH, [script, r]);
    execFileSync('git', ['notes', 'add', '-m', 'note', 'HEAD'], { cwd: r, env: commitEnv });
    const notesCommit = run(r, ['rev-parse', 'refs/notes/commits']).trim();
    const commits = parseHashes(run(r, logBlock({ allBranches: true })));
    expect(commits).toHaveLength(16);
    expect(commits.some((c) => c.hash === notesCommit)).toBe(false);
  });

  it('--all does not include prefetch refs from git maintenance', { timeout: 30_000 }, () => {
    const r = join(base, 'prefetch');
    execFileSync(SH, [script, r]);
    const tree = run(r, ['rev-parse', 'HEAD^{tree}']).trim();
    const prefetched = execFileSync('git', ['commit-tree', '-m', 'Prefetch', tree], {
      cwd: r,
      env: commitEnv,
      encoding: 'utf8',
    }).trim();
    run(r, ['update-ref', 'refs/prefetch/remotes/origin/main', prefetched]);
    const commits = parseHashes(run(r, logBlock({ allBranches: true })));
    expect(commits).toHaveLength(16);
    expect(commits.some((c) => c.hash === prefetched)).toBe(false);
  });

  it('search with fixed strings', { timeout: 30_000 }, () => {
    const r = join(base, 'search');
    execFileSync(SH, [script, r]);
    // `[x]` would be a character class as a regex and would match every "x".
    const hits = parseHashes(run(r, logBlock({ allBranches: true, grep: '[X]' })));
    expect(hits).toHaveLength(1);
    expect(parseHashes(run(r, logBlock({ allBranches: true, author: 'grace' }))).length).toBe(
      parseHashes(run(r, logBlock({ allBranches: true, author: 'Grace' }))).length,
    );
  });

  it('difftool on rename shows old and new content', { timeout: 30_000 }, () => {
    const r = join(base, 'difftool');
    execFileSync(SH, [script, r]);
    const rename = run(r, ['rev-parse', 'main~4']).trim();
    const status = run(r, filesOfCommit(rename, false)).split('\0');
    expect(status[0]).toMatch(/^R/);
    const [oldPath = '', newPath = ''] = status.slice(1, 3);
    const tool = 'printf "%s|%s" "$(cat "$LOCAL")" "$(cat "$REMOTE")"';
    const out = run(r, [
      '-c',
      `difftool.t.cmd=${tool}`,
      ...difftoolFile(parentOf(rename, false), rename, newPath, { tool: 't', oldPath }),
    ]);
    const [left = '', right = ''] = out.split('|');
    expect(left.length).toBeGreaterThan(0);
    expect(left).toBe(right);
  });
});

describe('logBlock for the streamed log and the preview', () => {
  it('omits --max-count for the whole history', () => {
    const args = logBlock({ allBranches: true, maxCount: null, skip: 500 });
    expect(args.filter((a) => a.startsWith('--max-count'))).toEqual([]);
    expect(args).toContain('--topo-order');
    expect(args).toContain('--skip=500');
  });

  it('omits --topo-order on request', () => {
    const args = logBlock({ allBranches: true, topoOrder: false });
    expect(args).not.toContain('--topo-order');
    expect(args).toContain('--max-count=500');
  });
});

describe('logBlock with filter options (iteration 3)', () => {
  const base = { allBranches: false, stdin: true } as const;
  const tail = ['--'];

  it('maps view options', () => {
    const args = logBlock({
      ...base,
      firstParent: true,
      noMerges: true,
      simplifyByDecoration: true,
    });
    expect(args).toEqual(
      expect.arrayContaining(['--first-parent', '--no-merges', '--simplify-by-decoration']),
    );
    expect(args.slice(-1)).toEqual(tail);
  });

  it('maps the date range, with --since-as-filter by default', () => {
    const args = logBlock({ ...base, since: 100, until: 200 });
    expect(args).toContain('--since-as-filter=@100');
    expect(args).toContain('--until=@200');
    expect(logBlock({ ...base, since: 100, sinceAsFilter: false })).toContain('--since=@100');
    expect(() => logBlock({ ...base, since: -1 })).toThrow();
    expect(() => logBlock({ ...base, until: 1.5 })).toThrow();
  });

  it('knows from which Git version --since-as-filter exists', () => {
    expect(supportsSinceAsFilter([2, 36])).toBe(false);
    expect(supportsSinceAsFilter([2, 37])).toBe(true);
    expect(supportsSinceAsFilter([3, 0])).toBe(true);
    expect(supportsSinceAsFilter([1, 99])).toBe(false);
  });

  it('reads the Git version', () => {
    expect(gitVersion()).toEqual([...GLOBAL_PREFIX, 'version']);
    expect(parseGitVersion('git version 2.39.5 (Apple Git-154)\n')).toEqual([2, 39]);
    expect(parseGitVersion('git version 2.45.1.windows.1\n')).toEqual([2, 45]);
    expect(parseGitVersion('something else')).toBeUndefined();
  });

  it('searches the message with one --grep per term and --all-match', () => {
    const args = logBlock({
      ...base,
      search: { field: 'message', terms: ['fix', 'two words'], regex: false, matchCase: false },
    });
    expect(args).toEqual(
      expect.arrayContaining([
        '--regexp-ignore-case',
        '--fixed-strings',
        '--grep=fix',
        '--grep=two words',
        '--all-match',
      ]),
    );
  });

  it('does not add --all-match for one term', () => {
    const args = logBlock({
      ...base,
      search: { field: 'message', terms: ['fix'], regex: false, matchCase: false },
    });
    expect(args).not.toContain('--all-match');
  });

  it('uses --extended-regexp for regex and drops the case flag for "Match case"', () => {
    const args = logBlock({
      ...base,
      search: { field: 'message', terms: ['a|b'], regex: true, matchCase: true },
    });
    expect(args).toContain('--extended-regexp');
    expect(args).toContain('--grep=a|b');
    expect(args).not.toContain('--fixed-strings');
    expect(args).not.toContain('--regexp-ignore-case');
  });

  it('searches author and committer with the whole text', () => {
    for (const field of ['author', 'committer'] as const) {
      const args = logBlock({
        ...base,
        search: { field, terms: ['Ada Lovelace'], regex: false, matchCase: false },
      });
      expect(args).toContain(`--${field}=Ada Lovelace`);
      expect(args).not.toContain('--all-match');
    }
    expect(() =>
      logBlock({
        ...base,
        search: { field: 'author', terms: ['a', 'b'], regex: false, matchCase: false },
      }),
    ).toThrow();
  });

  it('passes a term that looks like an option as one --grep= argument', () => {
    const args = logBlock({
      ...base,
      search: { field: 'message', terms: ['--all'], regex: false, matchCase: false },
    });
    expect(args).toContain('--grep=--all');
  });

  it('rejects empty terms and combining with grep or author', () => {
    const search: LogSearchArgs = {
      field: 'message',
      terms: [''],
      regex: false,
      matchCase: false,
    };
    expect(() => logBlock({ ...base, search })).toThrow();
    expect(() => logBlock({ ...base, search: { ...search, terms: [] } })).toThrow();
    expect(() => logBlock({ ...base, search: { ...search, terms: ['x'] }, grep: 'y' })).toThrow();
  });

  it('follows with --follow, without --parents and --skip, and needs a path', () => {
    const args = logBlock({ ...base, follow: true, path: 'a.txt' });
    expect(args).toContain('--follow');
    expect(args).not.toContain('--parents');
    expect(args.some((a) => a.startsWith('--skip'))).toBe(false);
    expect(args.slice(-2)).toEqual(['--', 'a.txt']);
    expect(() => logBlock({ ...base, follow: true })).toThrow(/path/);
    expect(() => logBlock({ ...base, follow: true, path: 'a.txt', skip: 3 })).toThrow(/skip/);
  });

  it('keeps the output unchanged without the new options', () => {
    const args = logBlock({ allBranches: false });
    expect(args).toContain('--parents');
    expect(args).toContain('--skip=0');
    expect(args.some((a) => /since|until|follow|first-parent|merges|simplify/.test(a))).toBe(false);
  });

  it('lists merge bases', () => {
    expect(mergeBases('a', 'b')).toEqual([...P, 'merge-base', '--all', 'a', 'b']);
    expect(() => mergeBases('--x', 'b')).toThrow();
  });
});

describe('calls of iteration 4', () => {
  it('lists unresolved and changed files NUL-separated, paths after --', () => {
    expect(unmergedFiles()).toEqual([...P, 'ls-files', '-z', '--unmerged', '--full-name', '--']);
    expect(trackedChanges()).toEqual([...P, 'diff', '-z', '--name-only', 'HEAD', '--']);
    expect(trackedOnlyByCommit(SHA)).toEqual([
      ...P,
      'diff',
      '-z',
      '--name-only',
      '--cached',
      '--diff-filter=D',
      SHA,
      '--',
    ]);
  });

  it('lists staged, unstaged and other files for the reset plan', () => {
    expect(stagedChanges()).toEqual([...P, 'diff', '-z', '--name-only', '--cached', 'HEAD', '--']);
    expect(unstagedChanges()).toEqual([...P, 'diff', '-z', '--name-only', '--']);
    expect(otherFiles(['-a', 'b c'], false)).toEqual([
      ...P,
      'ls-files',
      '-z',
      '--others',
      '--exclude-standard',
      '--',
      '-a',
      'b c',
    ]);
    expect(otherFiles(['x'], true)).toEqual([
      ...P,
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--',
      'x',
    ]);
    expect(() => otherFiles([], false)).toThrow();
    expect(() => otherFiles([''], false)).toThrow();
  });

  it('counts the commits that no other ref keeps', () => {
    expect(lostCommits(SHA, 'refs/heads/feat/a')).toEqual([
      ...P,
      'rev-list',
      '--count',
      'HEAD',
      '--not',
      SHA,
      '--exclude=feat/a',
      '--branches',
      '--tags',
      '--remotes',
    ]);
    expect(lostCommits(SHA).some((a) => a.startsWith('--exclude'))).toBe(false);
    expect(() => lostCommits(SHA, 'main')).toThrow(/full branch name/);
    expect(() => lostCommits(SHA, 'refs/heads/')).toThrow();
    expect(() => lostCommits('--all')).toThrow();
  });

  it('reads parents and checks tag names', () => {
    expect(commitParents(SHA)).toEqual([...P, 'log', '-n', '1', '--format=%P', SHA, '--']);
    expect(sortedByDate([SHA, SHA])).toEqual([
      ...P,
      'rev-list',
      '--no-walk=sorted',
      SHA,
      SHA,
      '--',
    ]);
    expect(() => sortedByDate([])).toThrow();
    expect(checkTagName('v1/a')).toEqual([...P, 'check-ref-format', 'refs/tags/v1/a']);
    expect(() => checkTagName('')).toThrow();
    expect(() => checkTagName('-x')).toThrow();
    expect(() => commitParents('-x')).toThrow();
  });

  it('reads the object of a tag and the commits only it keeps', () => {
    expect(tagObject('v1')).toEqual([...P, 'rev-parse', '--verify', '--quiet', 'refs/tags/v1']);
    expect(tagOnlyCommits('v1')).toEqual([
      ...P,
      'rev-list',
      '--count',
      'refs/tags/v1^{commit}',
      '--not',
      'HEAD',
      '--branches',
      '--exclude=v1',
      '--tags',
      '--remotes',
    ]);
    expect(() => tagObject('-x')).toThrow();
    expect(() => tagOnlyCommits('')).toThrow();
  });
});
