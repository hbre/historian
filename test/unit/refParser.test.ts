import { describe, expect, it } from 'vitest';
import { parseRefs } from '../../src/core/refParser';

describe('parseRefs', () => {
  it('returns no refs for an empty decoration', () => {
    expect(parseRefs('')).toEqual([]);
    expect(parseRefs('  ')).toEqual([]);
  });

  it('maps HEAD -> main to the current branch without its own head ref', () => {
    expect(parseRefs('HEAD -> main')).toEqual([{ kind: 'branch', name: 'main', isCurrent: true }]);
  });

  it('detects detached HEAD', () => {
    expect(parseRefs('HEAD')).toEqual([{ kind: 'head', name: 'HEAD', isCurrent: true }]);
    expect(parseRefs('HEAD, origin/main, origin/HEAD')).toEqual([
      { kind: 'head', name: 'HEAD', isCurrent: true },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'remote', name: 'origin/HEAD' },
    ]);
  });

  it('splits a mixed decoration in Git order', () => {
    expect(parseRefs('HEAD -> main, tag: v1.0, origin/main, feature')).toEqual([
      { kind: 'branch', name: 'main', isCurrent: true },
      { kind: 'tag', name: 'v1.0' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'branch', name: 'feature' },
    ]);
  });

  it('detects tags', () => {
    expect(parseRefs('tag: v1')).toEqual([{ kind: 'tag', name: 'v1' }]);
    expect(parseRefs('tag: release/2024-01')).toEqual([{ kind: 'tag', name: 'release/2024-01' }]);
  });

  it('detects the stash', () => {
    expect(parseRefs('refs/stash')).toEqual([{ kind: 'stash', name: 'stash' }]);
  });

  it('distinguishes local branches with / from remote branches via the remote list for short names', () => {
    expect(parseRefs('feature/x, origin/main, upstream/dev')).toEqual([
      { kind: 'branch', name: 'feature/x' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'branch', name: 'upstream/dev' },
    ]);
    expect(parseRefs('feature/x, origin/main, upstream/dev', ['origin', 'upstream'])).toEqual([
      { kind: 'branch', name: 'feature/x' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'remote', name: 'upstream/dev' },
    ]);
    // A branch that is named like a remote (without /) stays local.
    expect(parseRefs('origin')).toEqual([{ kind: 'branch', name: 'origin' }]);
  });

  it('assigns full ref names (--decorate=full) unambiguously', () => {
    expect(
      parseRefs(
        'HEAD -> refs/heads/main, tag: refs/tags/v1.0, refs/remotes/upstream/dev, refs/heads/origin/x, refs/stash',
      ),
    ).toEqual([
      { kind: 'branch', name: 'main', isCurrent: true },
      { kind: 'tag', name: 'v1.0' },
      { kind: 'remote', name: 'upstream/dev' },
      { kind: 'branch', name: 'origin/x' },
      { kind: 'stash', name: 'stash' },
    ]);
  });

  it('skips unknown entries', () => {
    expect(
      parseRefs('grafted, replaced, refs/bisect/bad, tag: refs/notes/x, HEAD -> refs/odd/y, main'),
    ).toEqual([{ kind: 'branch', name: 'main' }]);
  });

  it('handles Unicode in ref names', () => {
    expect(parseRefs('tag: v1-ü, größe')).toEqual([
      { kind: 'tag', name: 'v1-ü' },
      { kind: 'branch', name: 'größe' },
    ]);
  });
});
