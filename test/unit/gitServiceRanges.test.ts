// Ranges, view options and follow paging of GitService against real Git (temporary repos).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SH } from './sh';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExecRunner } from '../../src/core/exec';
import { GitService } from '../../src/core/gitService';
import { createLayout, laneCount, layoutBlock } from '../../src/core/graphLayout';
import { DEFAULT_VIEW_OPTIONS, logOptions } from '../../src/core/logFilter';
import type { LogFilter } from '../../src/shared/types';

const MAKE_REPO = fileURLToPath(new URL('../fixtures/make-repo.sh', import.meta.url));
const env = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const runner = createExecRunner({ env });

let tmp: string;
let repo: string;
let service: GitService;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, env: { ...process.env, ...env } })
    .toString()
    .trim();
}

function lines(output: string): string[] {
  return output === '' ? [] : output.split('\n');
}

async function hashes(filter: LogFilter, view = DEFAULT_VIEW_OPTIONS): Promise<string[]> {
  const starts = await service.scopeStarts(filter);
  const commits = await service.loadBlock({
    skip: 0,
    maxCount: 1000,
    allBranches: false,
    starts,
    view: logOptions(filter, view, undefined),
  });
  return commits.map((c) => c.hash);
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'historian-t23-'));
  repo = join(tmp, 'fixture');
  execFileSync(SH, [MAKE_REPO, repo], { stdio: 'ignore' });
  service = new GitService(repo, runner);
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('ranges', () => {
  const refs = (range: 'both' | 'exclude' | 'symmetric', a: string, b: string): LogFilter => ({
    scope: { kind: 'refs', refs: [a, b], range },
  });

  it('A..B equals git log A..B', async () => {
    const got = await hashes(refs('exclude', 'refs/heads/feature', 'refs/heads/main'));
    expect(new Set(got)).toEqual(new Set(lines(git('log', '--format=%H', 'feature..main'))));
    expect(got.length).toBeGreaterThan(0);
    const reverse = await hashes(refs('exclude', 'refs/heads/main', 'refs/heads/feature'));
    expect(new Set(reverse)).toEqual(new Set(lines(git('log', '--format=%H', 'main..feature'))));
  });

  it('A...B equals git log A...B', async () => {
    for (const [a, b] of [
      ['refs/heads/feature', 'refs/heads/main'],
      ['refs/heads/octo-a', 'refs/heads/octo-b'],
      ['refs/tags/v1.0', 'refs/heads/feature'],
    ] as const) {
      const got = await hashes(refs('symmetric', a, b));
      const expected = lines(git('log', '--format=%H', `${a}...${b}`));
      expect(new Set(got)).toEqual(new Set(expected));
      expect(got.length).toBe(expected.length);
    }
  });

  it('A...B of unrelated histories is both histories', async () => {
    const got = await hashes(refs('symmetric', 'refs/heads/docs', 'refs/heads/main'));
    expect(new Set(got)).toEqual(
      new Set(lines(git('log', '--format=%H', 'refs/heads/docs', 'refs/heads/main'))),
    );
  });

  it('both histories and a single ref equal git log of the refs', async () => {
    const both = await hashes(refs('both', 'refs/heads/feature', 'refs/heads/docs'));
    expect(new Set(both)).toEqual(new Set(lines(git('log', '--format=%H', 'feature', 'docs'))));
    const one = await hashes({ scope: { kind: 'refs', refs: ['refs/tags/v1.0'] } });
    expect(one).toEqual(lines(git('log', '--format=%H', '--topo-order', 'v1.0')));
  });

  it('rejects an unknown ref; all and current use the snapshot', async () => {
    await expect(
      service.scopeStarts({ scope: { kind: 'refs', refs: ['refs/heads/nope'] } }),
    ).rejects.toThrow('Not a commit');
    expect(await service.scopeStarts({ scope: { kind: 'all' } })).toEqual(
      await service.startPoints(true),
    );
    expect(await service.scopeStarts({ scope: { kind: 'current' } })).toEqual(
      await service.startPoints(false),
    );
  });
});

describe('view options', () => {
  const all: LogFilter = { scope: { kind: 'all' } };

  it('first parent equals git log --first-parent; the graph follows only that parent', async () => {
    const view = { ...DEFAULT_VIEW_OPTIONS, firstParent: true };
    const current: LogFilter = { scope: { kind: 'current' } };
    expect(await hashes(current, view)).toEqual(
      lines(git('log', '--format=%H', '--topo-order', '--first-parent', 'HEAD')),
    );

    const commits = await service.loadBlock({
      skip: 0,
      allBranches: false,
      starts: await service.scopeStarts(current),
      view: logOptions(current, view, undefined),
    });
    // %P still lists all parents.
    expect(commits.some((c) => c.parents.length > 1)).toBe(true);
    const full = layoutBlock(createLayout(), commits);
    const first = layoutBlock(createLayout(), commits, { firstParent: true });
    expect(laneCount(first.rows)).toBe(1);
    expect(laneCount(full.rows)).toBeGreaterThan(1);
  });

  it('no merges and labeled only equal git log', async () => {
    expect(new Set(await hashes(all, { ...DEFAULT_VIEW_OPTIONS, noMerges: true }))).toEqual(
      new Set(lines(git('log', '--format=%H', '--no-merges', '--all'))),
    );
    expect(new Set(await hashes(all, { ...DEFAULT_VIEW_OPTIONS, labeledOnly: true }))).toEqual(
      new Set(lines(git('log', '--format=%H', '--simplify-by-decoration', '--all'))),
    );
  });
});

describe('follow renames paging', () => {
  it('delivers all records in blocks without gaps or duplicates', async () => {
    const path = 'src/main.txt';
    const expected = lines(
      git('log', '--follow', '--format=%H', '--topo-order', 'HEAD', '--', path),
    );
    expect(expected.length).toBeGreaterThan(2);
    const current: LogFilter = { scope: { kind: 'current' } };
    const view = logOptions(current, { ...DEFAULT_VIEW_OPTIONS, followRenames: true }, path);
    const starts = await service.startPoints(false);

    const paged: string[] = [];
    for (let skip = 0; ; skip += 2) {
      const block = await service.loadBlock({
        skip,
        maxCount: 2,
        allBranches: false,
        path,
        starts,
        view,
      });
      paged.push(...block.map((c) => c.hash));
      if (block.length < 2) break;
    }
    expect(paged).toEqual(expected);

    const log = service.openLog({ skip: 1, allBranches: false, path, starts, view });
    const streamed = [...(await log.read(2)), ...(await log.read(100))];
    log.close();
    expect(streamed.map((c) => c.hash)).toEqual(expected.slice(1));
  });
});
