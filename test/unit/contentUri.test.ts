import { describe, expect, it } from 'vitest';
import { contentUriParts, EMPTY_REF, parseContentUri } from '../../src/core/contentUri';

const SHA = 'a'.repeat(40);

describe('content URIs', () => {
  it.each([
    { repo: '/x/repo', ref: SHA, path: 'src/a.txt' },
    { repo: '/x/a & b=c?#%+ ü', ref: `${SHA}^1`, path: 'dir/x y?#%.txt' },
    { repo: '/x/repo', ref: EMPTY_REF, path: 'a' },
    { repo: '/x/repo', ref: 'b'.repeat(64), path: 'a' },
  ])('round trip %j', (target) => {
    const { path, query } = contentUriParts(target);
    expect(parseContentUri(path, query)).toEqual(target);
  });

  it.each([
    ['relative repo', { repo: 'repo', ref: SHA, path: 'a' }],
    ['ref name', { repo: '/x', ref: 'HEAD', path: 'a' }],
    ['option as ref', { repo: '/x', ref: '--output=/tmp/x', path: 'a' }],
    ['short hash', { repo: '/x', ref: 'abcd', path: 'a' }],
    ['no path', { repo: '/x', ref: SHA, path: '' }],
    ['NUL in path', { repo: '/x', ref: SHA, path: 'a\0b' }],
  ])('rejects %s', (_, target) => {
    const { path, query } = contentUriParts(target);
    expect(parseContentUri(path, query)).toBeUndefined();
  });
});
