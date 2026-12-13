import { describe, expect, it } from 'vitest';
import {
  buildLaunchUri,
  type LaunchRequest,
  parseLaunchUri,
  PENDING_MAX_AGE_MS,
  PENDING_MAX_CLOCK_SKEW_MS,
  takePending,
  workspaceContains,
} from '../../src/core/launchRequest';

const EXT_ID = 'hbre.historian-for-git';

/** Returns the query part of a built URI (without `?`). */
function queryOf(uri: string): string {
  return uri.slice(uri.indexOf('?') + 1);
}

/**
 * Simulates `vscode.Uri.query`: VS Code decodes the query of an incoming URI completely once,
 * before the UriHandler sees it.
 */
function vscodeQueryOf(uri: string): string {
  return decodeURIComponent(queryOf(uri));
}

/** Expects an error and returns its message. */
function errorOf(result: LaunchRequest | Error): string {
  expect(result).toBeInstanceOf(Error);
  return (result as Error).message;
}

describe('parseLaunchUri', () => {
  it('reads repo and path', () => {
    expect(parseLaunchUri('repo=/home/u/repo&path=src/a.ts')).toEqual({
      repo: '/home/u/repo',
      path: 'src/a.ts',
    });
  });

  it('tolerates a leading question mark', () => {
    expect(parseLaunchUri('?repo=/r')).toEqual({ repo: '/r' });
  });

  it('omits path if it is missing', () => {
    const result = parseLaunchUri('repo=/r');
    expect(result).toEqual({ repo: '/r' });
    expect(result).not.toHaveProperty('path');
  });

  it.each(['', '.', './', 'a/..'])('normalizes path %j to undefined', (path) => {
    expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({ repo: '/r' });
  });

  it('treats a parameter without = as an empty value', () => {
    expect(parseLaunchUri('repo=/r&path')).toEqual({ repo: '/r' });
  });

  it('decodes spaces, umlauts and special characters', () => {
    const result = parseLaunchUri(
      'repo=%2FUsers%2Fj%C3%BCrgen%2Fmy%20repo&path=a%26b%3Dc%23d%25e.txt',
    );
    expect(result).toEqual({ repo: '/Users/jürgen/my repo', path: 'a&b=c#d%e.txt' });
  });

  it('accepts unencoded slashes', () => {
    expect(parseLaunchUri('repo=/a/b&path=c/d')).toEqual({ repo: '/a/b', path: 'c/d' });
  });

  it('does not read + as a space', () => {
    expect(parseLaunchUri('repo=/r&path=c++/a+b.txt')).toEqual({
      repo: '/r',
      path: 'c++/a+b.txt',
    });
    expect(parseLaunchUri('repo=/r&path=a%2Bb')).toEqual({ repo: '/r', path: 'a+b' });
  });

  it('ignores unknown parameters and empty pairs', () => {
    expect(parseLaunchUri('foo=bar&&repo=/r&&x')).toEqual({ repo: '/r' });
  });

  it('ignores the order of parameters', () => {
    expect(parseLaunchUri('path=x&repo=/r')).toEqual({ repo: '/r', path: 'x' });
  });

  describe('Windows paths', () => {
    it.each([
      'C:\\Users\\u\\repo',
      'c:/Users/u/repo',
      'D:\\',
      '\\\\server\\share\\repo',
      '//server/share',
    ])('accepts repo %j', (repo) => {
      expect(parseLaunchUri(`repo=${encodeURIComponent(repo)}`)).toEqual({ repo });
    });

    it('treats backslashes in path as separators', () => {
      expect(parseLaunchUri(`repo=C:%5Cr&path=${encodeURIComponent('src\\sub\\a.ts')}`)).toEqual({
        repo: 'C:\\r',
        path: 'src/sub/a.ts',
      });
      expect(
        parseLaunchUri(`repo=${encodeURIComponent('\\\\srv\\share')}&path=a%5C..%5Cb%5Cc`),
      ).toEqual({ repo: '\\\\srv\\share', path: 'b/c' });
    });

    it('reports a path with a leading backslash as absolute', () => {
      expect(errorOf(parseLaunchUri('repo=C:%5Cr&path=%5Cx'))).toMatch(/relative to the repo/);
    });
  });

  describe('backslash on POSIX', () => {
    it.each([
      ['a\\b.txt', 'a\\b.txt'],
      ['\\x', '\\x'],
      ['dir/a\\..\\b', 'dir/a\\..\\b'],
      ['x/../a\\b', 'a\\b'],
    ])('keeps %j as characters in the file name', (path, expected) => {
      expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({
        repo: '/r',
        path: expected,
      });
    });
  });

  describe('path normalization', () => {
    it.each([
      ['a/../b', 'b'],
      ['./a/./b/', 'a/b'],
      ['a//b', 'a/b'],
      ['a/b/../../c', 'c'],
      ['..a/b..', '..a/b..'],
    ])('normalizes %j to %j', (path, expected) => {
      expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({
        repo: '/r',
        path: expected,
      });
    });
  });

  describe('error cases', () => {
    it('reports a missing repo', () => {
      expect(errorOf(parseLaunchUri(''))).toMatch(/"repo" is missing/);
      expect(errorOf(parseLaunchUri('path=a'))).toMatch(/"repo" is missing/);
      expect(errorOf(parseLaunchUri('repo=&path=a'))).toMatch(/"repo" is missing/);
    });

    it.each(['relative/repo', 'repo', './repo', 'C:repo', 'C:', '\\\\server', '~/repo'])(
      'reports non-absolute repo %j',
      (repo) => {
        expect(errorOf(parseLaunchUri(`repo=${encodeURIComponent(repo)}`))).toMatch(
          /is not an absolute path/,
        );
      },
    );

    it('reports NUL in repo', () => {
      expect(errorOf(parseLaunchUri('repo=/a%00b'))).toMatch(/NUL/);
    });

    it('reports NUL in path', () => {
      expect(errorOf(parseLaunchUri('repo=/r&path=a%00b'))).toMatch(/NUL/);
    });

    it('reports an absolute POSIX path', () => {
      expect(errorOf(parseLaunchUri('repo=/r&path=%2Fetc%2Fpasswd'))).toMatch(
        /relative to the repo/,
      );
    });

    it.each(['/x', 'C:\\x', 'c:/x', 'C:x'])(
      'reports absolute path %j in a Windows repo',
      (path) => {
        expect(errorOf(parseLaunchUri(`repo=C:%5Cr&path=${encodeURIComponent(path)}`))).toMatch(
          /relative to the repo/,
        );
      },
    );

    it.each(['a:b.txt', 'C:x', 'c:notes.md'])(
      'accepts %j as a file name in a POSIX repo',
      (path) => {
        expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({
          repo: '/r',
          path,
        });
      },
    );

    it.each(['..', '../x', 'a/../../x', './..', 'a/b/../../..'])(
      'reports escape with %j',
      (path) => {
        expect(errorOf(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`))).toMatch(
          /leads outside the repo/,
        );
      },
    );

    it('reports escape with a backslash in a Windows repo', () => {
      expect(errorOf(parseLaunchUri(`repo=C:%5Cr&path=${encodeURIComponent('..\\x')}`))).toMatch(
        /leads outside the repo/,
      );
    });

    it('reports invalid percent encoding in a value', () => {
      expect(errorOf(parseLaunchUri('repo=/r%ZZ'))).toMatch(/invalid encoding/);
      expect(errorOf(parseLaunchUri('repo=/r&path=%E0%A4%A'))).toMatch(/invalid encoding/);
    });

    it('reports invalid percent encoding in a key', () => {
      expect(errorOf(parseLaunchUri('re%ZZpo=/r'))).toMatch(/invalid encoding/);
    });

    it('reports duplicate parameters', () => {
      expect(errorOf(parseLaunchUri('repo=/a&repo=/b'))).toMatch(/"repo" occurs more than once/);
      expect(errorOf(parseLaunchUri('repo=/a&path=x&path=y'))).toMatch(/"path" occurs/);
    });

    it('never throws, but returns the error', () => {
      expect(() => parseLaunchUri('%')).not.toThrow();
    });
  });
});

describe('buildLaunchUri', () => {
  it('encodes each value twice', () => {
    expect(buildLaunchUri(EXT_ID, { repo: '/a/b', path: 'c d.txt' })).toBe(
      'vscode://hbre.historian-for-git/log?repo=%252Fa%252Fb&path=c%2520d.txt',
    );
  });

  it('omits path if it is not set or empty', () => {
    expect(buildLaunchUri(EXT_ID, { repo: '/a' })).toBe(
      'vscode://hbre.historian-for-git/log?repo=%252Fa',
    );
    expect(buildLaunchUri(EXT_ID, { repo: '/a', path: '' })).toBe(
      'vscode://hbre.historian-for-git/log?repo=%252Fa',
    );
  });

  it('after VS Code decodes it, contains no bare & or = in values', () => {
    const uri = buildLaunchUri(EXT_ID, { repo: '/a b', path: 'x+y&z=1' });
    expect(uri).not.toContain('+');
    expect(vscodeQueryOf(uri)).toBe('repo=%2Fa%20b&path=x%2By%26z%3D1');
  });

  describe('roundtrip build → VS Code decoding → parse', () => {
    it.each<LaunchRequest>([
      { repo: '/home/u/my repo', path: 'folder with spaces/file.txt' },
      { repo: '/Users/jürgen/Books', path: 'Größe/Übung ß.md' },
      { repo: '/r', path: 'a&b=c#d+e%f?g.txt' },
      { repo: '/r', path: 'a&path=x' },
      { repo: '/r', path: '100%.txt' },
      { repo: '/r', path: '%41.txt' },
      { repo: '/r', path: '%2541 %20.txt' },
      { repo: '/r&x=y', path: '%20+%2B' },
      { repo: '/r', path: 'a\\b.txt' },
      { repo: 'C:\\Users\\Jörg\\my repo', path: 'src/a b.ts' },
      { repo: '\\\\server\\share\\repo' },
      { repo: '/r', path: '日本語/emoji 😀.txt' },
      { repo: '/r #1', path: '#+=&%.txt' },
    ])('preserves %j', (req) => {
      expect(parseLaunchUri(vscodeQueryOf(buildLaunchUri(EXT_ID, req)))).toEqual(req);
    });
  });
});

describe('workspaceContains', () => {
  it('detects the same folder', () => {
    expect(workspaceContains(['/a/repo'], '/a/repo')).toBe(true);
  });

  it('detects a workspace folder inside the repo', () => {
    expect(workspaceContains(['/a/repo/src'], '/a/repo')).toBe(true);
  });

  it('detects a repo inside the workspace folder', () => {
    expect(workspaceContains(['/a'], '/a/repo')).toBe(true);
    expect(workspaceContains(['/'], '/a/repo')).toBe(true);
  });

  it('ignores trailing separators', () => {
    expect(workspaceContains(['/a/repo/'], '/a/repo')).toBe(true);
    expect(workspaceContains(['/a/repo'], '/a/repo//')).toBe(true);
  });

  it('respects the prefix trap', () => {
    expect(workspaceContains(['/a/repo2'], '/a/repo')).toBe(false);
    expect(workspaceContains(['/a/repo'], '/a/repo2')).toBe(false);
    expect(workspaceContains(['/a/repo-old/src'], '/a/repo')).toBe(false);
  });

  it('returns false without workspace folders or for foreign folders', () => {
    expect(workspaceContains([], '/a/repo')).toBe(false);
    expect(workspaceContains(['/b', '/c/d'], '/a/repo')).toBe(false);
  });

  it('finds a matching folder among several', () => {
    expect(workspaceContains(['/b', '/a/repo/docs'], '/a/repo')).toBe(true);
  });

  it('compares POSIX paths case-sensitively', () => {
    expect(workspaceContains(['/A/Repo'], '/a/repo')).toBe(false);
  });

  describe('Windows paths', () => {
    it('compares case-insensitively and with equivalent separators', () => {
      expect(workspaceContains(['c:/users/u/repo'], 'C:\\Users\\U\\Repo')).toBe(true);
      expect(workspaceContains(['C:\\Users\\U\\Repo\\'], 'c:/users/u/repo')).toBe(true);
    });

    it('detects containment in both directions', () => {
      expect(workspaceContains(['C:\\Repo\\src'], 'c:\\repo')).toBe(true);
      expect(workspaceContains(['C:\\'], 'C:\\Repo')).toBe(true);
      expect(workspaceContains(['C:/'], 'c:\\repo')).toBe(true);
    });

    it('respects the prefix trap', () => {
      expect(workspaceContains(['C:\\repo2'], 'C:\\repo')).toBe(false);
      expect(workspaceContains(['C:\\repo'], 'D:\\repo')).toBe(false);
    });

    it('supports UNC paths', () => {
      expect(workspaceContains(['\\\\Server\\Share\\Repo'], '\\\\server/share/repo/')).toBe(true);
      expect(workspaceContains(['\\\\server\\share2'], '\\\\server\\share')).toBe(false);
    });

    it('treats //host/dir as a POSIX path (case-sensitive, \\ is not a separator)', () => {
      expect(workspaceContains(['//srv/repo'], '//srv/Repo')).toBe(false);
      expect(workspaceContains(['//srv/Repo'], '//srv/Repo/')).toBe(true);
      expect(
        parseLaunchUri(`repo=%2F%2Fsrv%2FRepo&path=${encodeURIComponent('a\\b.txt')}`),
      ).toEqual({
        repo: '//srv/Repo',
        path: 'a\\b.txt',
      });
    });
  });
});

describe('takePending', () => {
  const NOW = 1_700_000_000_000;
  const folders = ['/a/repo'];

  it('returns nothing without an entry and leaves the entry in place', () => {
    expect(takePending(undefined, NOW, folders)).toEqual({ discard: false });
    expect(takePending(null, NOW, folders)).toEqual({ discard: false });
  });

  it('returns a matching, fresh request and requires deletion', () => {
    expect(
      takePending({ repo: '/a/repo', path: 'src/x.ts', createdAt: NOW - 1000 }, NOW, folders),
    ).toEqual({ request: { repo: '/a/repo', path: 'src/x.ts' }, discard: true });
  });

  it('omits path if it is missing or empty, and normalizes it', () => {
    expect(takePending({ repo: '/a/repo', createdAt: NOW }, NOW, folders)).toEqual({
      request: { repo: '/a/repo' },
      discard: true,
    });
    expect(takePending({ repo: '/a/repo', path: '.', createdAt: NOW }, NOW, folders)).toEqual({
      request: { repo: '/a/repo' },
      discard: true,
    });
    expect(
      takePending({ repo: '/a/repo', path: 'x/../a\\b', createdAt: NOW }, NOW, folders),
    ).toEqual({ request: { repo: '/a/repo', path: 'a\\b' }, discard: true });
  });

  it('ignores additional fields', () => {
    expect(takePending({ repo: '/a/repo', createdAt: NOW, extra: 1 }, NOW, folders)).toEqual({
      request: { repo: '/a/repo' },
      discard: true,
    });
  });

  describe('expiry limits', () => {
    it('accepts requests aged exactly 60 s', () => {
      expect(PENDING_MAX_AGE_MS).toBe(60_000);
      const result = takePending(
        { repo: '/a/repo', createdAt: NOW - PENDING_MAX_AGE_MS },
        NOW,
        folders,
      );
      expect(result.request).toEqual({ repo: '/a/repo' });
    });

    it('discards requests older than 60 s', () => {
      expect(
        takePending({ repo: '/a/repo', createdAt: NOW - PENDING_MAX_AGE_MS - 1 }, NOW, folders),
      ).toEqual({ discard: true });
    });

    it('discards expired requests also for foreign repos', () => {
      expect(takePending({ repo: '/other', createdAt: NOW - 120_000 }, NOW, folders)).toEqual({
        discard: true,
      });
    });

    it('tolerates a small clock skew into the future', () => {
      const result = takePending(
        { repo: '/a/repo', createdAt: NOW + PENDING_MAX_CLOCK_SKEW_MS },
        NOW,
        folders,
      );
      expect(result.request).toEqual({ repo: '/a/repo' });
    });

    it('discards requests clearly from the future', () => {
      expect(
        takePending(
          { repo: '/a/repo', createdAt: NOW + PENDING_MAX_CLOCK_SKEW_MS + 1 },
          NOW,
          folders,
        ),
      ).toEqual({ discard: true });
    });
  });

  it('leaves valid requests for foreign repos in place', () => {
    expect(takePending({ repo: '/b/other', createdAt: NOW }, NOW, folders)).toEqual({
      discard: false,
    });
    expect(takePending({ repo: '/a/repo', createdAt: NOW }, NOW, [])).toEqual({ discard: false });
  });

  it('accepts requests when a subfolder of the repo is open', () => {
    expect(takePending({ repo: '/a/repo', createdAt: NOW }, NOW, ['/a/repo/src'])).toEqual({
      request: { repo: '/a/repo' },
      discard: true,
    });
  });

  it('leaves requests in place when only a parent folder of the repo is open', () => {
    // A window with `~` must not pick up the request meant for the new repo window.
    expect(takePending({ repo: '/home/u/repo', createdAt: NOW }, NOW, ['/home/u'])).toEqual({
      discard: false,
    });
    expect(takePending({ repo: '/a/repo', createdAt: NOW }, NOW, ['/'])).toEqual({
      discard: false,
    });
    expect(takePending({ repo: 'C:\\Repo', createdAt: NOW }, NOW, ['c:\\'])).toEqual({
      discard: false,
    });
    expect(workspaceContains(['/home/u'], '/home/u/repo')).toBe(true);
  });

  it('accepts Windows requests case-insensitively', () => {
    expect(takePending({ repo: 'C:\\Repo', createdAt: NOW }, NOW, ['c:/repo/src'])).toEqual({
      request: { repo: 'C:\\Repo' },
      discard: true,
    });
  });

  it('normalizes backslashes in path only for Windows repos', () => {
    expect(
      takePending({ repo: 'C:\\Repo', path: 'a\\..\\b', createdAt: NOW }, NOW, ['C:\\Repo']),
    ).toEqual({ request: { repo: 'C:\\Repo', path: 'b' }, discard: true });
  });

  it.each<[string, unknown]>([
    ['string', 'broken'],
    ['number', 42],
    ['array', []],
    ['empty object', {}],
    ['repo missing', { createdAt: NOW }],
    ['repo not a string', { repo: 1, createdAt: NOW }],
    ['path not a string', { repo: '/a/repo', path: 3, createdAt: NOW }],
    ['createdAt missing', { repo: '/a/repo' }],
    ['createdAt as string', { repo: '/a/repo', createdAt: String(NOW) }],
    ['createdAt NaN', { repo: '/a/repo', createdAt: Number.NaN }],
    ['createdAt infinite', { repo: '/a/repo', createdAt: Number.POSITIVE_INFINITY }],
    ['repo relative', { repo: 'a/repo', createdAt: NOW }],
    ['path escapes', { repo: '/a/repo', path: '../x', createdAt: NOW }],
    ['path absolute', { repo: '/a/repo', path: '/etc', createdAt: NOW }],
  ])('discards invalid shape (%s)', (_label, stored) => {
    expect(takePending(stored, NOW, folders)).toEqual({ discard: true });
  });
});
