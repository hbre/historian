import { describe, expect, it } from 'vitest';
import type { ToHost } from '../../src/shared/protocol';
import type { Commit } from '../../src/shared/types';

// Placeholder test: only checks that Vitest runs and the shared types can be imported.
describe('smoke', () => {
  it('builds a commit and a message from the shared types', () => {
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
