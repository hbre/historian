import { describe, expect, it } from 'vitest';
import type { ToHost } from '../../src/shared/protocol';
import type { Commit } from '../../src/shared/types';

// Platzhalter-Test: prüft nur, dass Vitest läuft und die geteilten Typen importierbar sind.
describe('smoke', () => {
  it('baut einen Commit und eine Nachricht aus den geteilten Typen', () => {
    const commit: Commit = {
      hash: 'a'.repeat(40),
      parents: [],
      author: 'Ada',
      authorEmail: 'ada@example.com',
      authorDate: 0,
      subject: 'Initial',
      refs: [{ kind: 'head', name: 'HEAD', isCurrent: true }],
    };
    const message: ToHost = { type: 'selectCommits', hashes: [commit.hash] };

    expect(commit.hash).toHaveLength(40);
    expect(message.type).toBe('selectCommits');
  });
});
