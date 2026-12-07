import { describe, expect, it } from 'vitest';
import { parseRefs } from '../../src/core/refParser';

describe('parseRefs', () => {
  it('liefert für eine leere Dekoration keine Refs', () => {
    expect(parseRefs('')).toEqual([]);
    expect(parseRefs('  ')).toEqual([]);
  });

  it('bildet HEAD -> main auf den aktuellen Branch ohne eigenen head-Ref ab', () => {
    expect(parseRefs('HEAD -> main')).toEqual([{ kind: 'branch', name: 'main', isCurrent: true }]);
  });

  it('erkennt detached HEAD', () => {
    expect(parseRefs('HEAD')).toEqual([{ kind: 'head', name: 'HEAD', isCurrent: true }]);
    expect(parseRefs('HEAD, origin/main, origin/HEAD')).toEqual([
      { kind: 'head', name: 'HEAD', isCurrent: true },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'remote', name: 'origin/HEAD' },
    ]);
  });

  it('zerlegt eine gemischte Dekoration in Git-Reihenfolge', () => {
    expect(parseRefs('HEAD -> main, tag: v1.0, origin/main, feature')).toEqual([
      { kind: 'branch', name: 'main', isCurrent: true },
      { kind: 'tag', name: 'v1.0' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'branch', name: 'feature' },
    ]);
  });

  it('erkennt Tags', () => {
    expect(parseRefs('tag: v1')).toEqual([{ kind: 'tag', name: 'v1' }]);
    expect(parseRefs('tag: release/2024-01')).toEqual([{ kind: 'tag', name: 'release/2024-01' }]);
  });

  it('erkennt den Stash', () => {
    expect(parseRefs('refs/stash')).toEqual([{ kind: 'stash', name: 'stash' }]);
  });

  it('unterscheidet bei Kurznamen lokale Branches mit / von Remote-Branches über die Remote-Liste', () => {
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
    // Ein Branch, der nur so heißt wie ein Remote (ohne /), bleibt lokal.
    expect(parseRefs('origin')).toEqual([{ kind: 'branch', name: 'origin' }]);
  });

  it('ordnet volle Refnamen (--decorate=full) eindeutig zu', () => {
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

  it('überspringt unbekannte Einträge', () => {
    expect(
      parseRefs('grafted, replaced, refs/bisect/bad, tag: refs/notes/x, HEAD -> refs/odd/y, main'),
    ).toEqual([{ kind: 'branch', name: 'main' }]);
  });

  it('verträgt Unicode in Refnamen', () => {
    expect(parseRefs('tag: v1-ü, größe')).toEqual([
      { kind: 'tag', name: 'v1-ü' },
      { kind: 'branch', name: 'größe' },
    ]);
  });
});
