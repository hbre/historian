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

const EXT_ID = 'hbre.historian';

/** Liefert den Query-Teil einer gebauten URI (ohne `?`). */
function queryOf(uri: string): string {
  return uri.slice(uri.indexOf('?') + 1);
}

/**
 * Simuliert `vscode.Uri.query`: VS Code dekodiert die Query einer eingehenden URI einmal
 * vollständig, bevor der UriHandler sie sieht.
 */
function vscodeQueryOf(uri: string): string {
  return decodeURIComponent(queryOf(uri));
}

/** Erwartet einen Fehler und liefert dessen Meldung. */
function errorOf(result: LaunchRequest | Error): string {
  expect(result).toBeInstanceOf(Error);
  return (result as Error).message;
}

describe('parseLaunchUri', () => {
  it('liest repo und path', () => {
    expect(parseLaunchUri('repo=/home/u/repo&path=src/a.ts')).toEqual({
      repo: '/home/u/repo',
      path: 'src/a.ts',
    });
  });

  it('toleriert ein führendes Fragezeichen', () => {
    expect(parseLaunchUri('?repo=/r')).toEqual({ repo: '/r' });
  });

  it('lässt path weg, wenn er fehlt', () => {
    const result = parseLaunchUri('repo=/r');
    expect(result).toEqual({ repo: '/r' });
    expect(result).not.toHaveProperty('path');
  });

  it.each(['', '.', './', 'a/..'])('normalisiert path %j zu undefined', (path) => {
    expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({ repo: '/r' });
  });

  it('behandelt einen Parameter ohne = als leeren Wert', () => {
    expect(parseLaunchUri('repo=/r&path')).toEqual({ repo: '/r' });
  });

  it('dekodiert Leerzeichen, Umlaute und Sonderzeichen', () => {
    const result = parseLaunchUri(
      'repo=%2FUsers%2Fj%C3%BCrgen%2Fmein%20Repo&path=a%26b%3Dc%23d%25e.txt',
    );
    expect(result).toEqual({ repo: '/Users/jürgen/mein Repo', path: 'a&b=c#d%e.txt' });
  });

  it('akzeptiert unkodierte Schrägstriche', () => {
    expect(parseLaunchUri('repo=/a/b&path=c/d')).toEqual({ repo: '/a/b', path: 'c/d' });
  });

  it('deutet + nicht als Leerzeichen', () => {
    expect(parseLaunchUri('repo=/r&path=c++/a+b.txt')).toEqual({
      repo: '/r',
      path: 'c++/a+b.txt',
    });
    expect(parseLaunchUri('repo=/r&path=a%2Bb')).toEqual({ repo: '/r', path: 'a+b' });
  });

  it('ignoriert unbekannte Parameter und leere Paare', () => {
    expect(parseLaunchUri('foo=bar&&repo=/r&&x')).toEqual({ repo: '/r' });
  });

  it('ignoriert die Reihenfolge der Parameter', () => {
    expect(parseLaunchUri('path=x&repo=/r')).toEqual({ repo: '/r', path: 'x' });
  });

  describe('Windows-Pfade', () => {
    it.each([
      'C:\\Users\\u\\repo',
      'c:/Users/u/repo',
      'D:\\',
      '\\\\server\\share\\repo',
      '//server/share',
    ])('akzeptiert repo %j', (repo) => {
      expect(parseLaunchUri(`repo=${encodeURIComponent(repo)}`)).toEqual({ repo });
    });

    it('behandelt Backslashes in path als Trenner', () => {
      expect(parseLaunchUri(`repo=C:%5Cr&path=${encodeURIComponent('src\\sub\\a.ts')}`)).toEqual({
        repo: 'C:\\r',
        path: 'src/sub/a.ts',
      });
      expect(
        parseLaunchUri(`repo=${encodeURIComponent('\\\\srv\\share')}&path=a%5C..%5Cb%5Cc`),
      ).toEqual({ repo: '\\\\srv\\share', path: 'b/c' });
    });

    it('meldet path mit führendem Backslash als absolut', () => {
      expect(errorOf(parseLaunchUri('repo=C:%5Cr&path=%5Cx'))).toMatch(/relativ zum Repo/);
    });
  });

  describe('Backslash auf POSIX', () => {
    it.each([
      ['a\\b.txt', 'a\\b.txt'],
      ['\\x', '\\x'],
      ['dir/a\\..\\b', 'dir/a\\..\\b'],
      ['x/../a\\b', 'a\\b'],
    ])('behält %j als Zeichen im Dateinamen', (path, expected) => {
      expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({
        repo: '/r',
        path: expected,
      });
    });
  });

  describe('path-Normalisierung', () => {
    it.each([
      ['a/../b', 'b'],
      ['./a/./b/', 'a/b'],
      ['a//b', 'a/b'],
      ['a/b/../../c', 'c'],
      ['..a/b..', '..a/b..'],
    ])('normalisiert %j zu %j', (path, expected) => {
      expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({
        repo: '/r',
        path: expected,
      });
    });
  });

  describe('Fehlerfälle', () => {
    it('meldet fehlendes repo', () => {
      expect(errorOf(parseLaunchUri(''))).toMatch(/„repo“ fehlt/);
      expect(errorOf(parseLaunchUri('path=a'))).toMatch(/„repo“ fehlt/);
      expect(errorOf(parseLaunchUri('repo=&path=a'))).toMatch(/„repo“ fehlt/);
    });

    it.each(['relative/repo', 'repo', './repo', 'C:repo', 'C:', '\\\\server', '~/repo'])(
      'meldet nicht absolutes repo %j',
      (repo) => {
        expect(errorOf(parseLaunchUri(`repo=${encodeURIComponent(repo)}`))).toMatch(
          /kein absoluter Pfad/,
        );
      },
    );

    it('meldet NUL im repo', () => {
      expect(errorOf(parseLaunchUri('repo=/a%00b'))).toMatch(/NUL/);
    });

    it('meldet NUL im path', () => {
      expect(errorOf(parseLaunchUri('repo=/r&path=a%00b'))).toMatch(/NUL/);
    });

    it('meldet absoluten POSIX-path', () => {
      expect(errorOf(parseLaunchUri('repo=/r&path=%2Fetc%2Fpasswd'))).toMatch(/relativ zum Repo/);
    });

    it.each(['/x', 'C:\\x', 'c:/x', 'C:x'])('meldet absoluten path %j bei Windows-Repo', (path) => {
      expect(errorOf(parseLaunchUri(`repo=C:%5Cr&path=${encodeURIComponent(path)}`))).toMatch(
        /relativ zum Repo/,
      );
    });

    it.each(['a:b.txt', 'C:x', 'c:notes.md'])(
      'akzeptiert %j bei POSIX-Repo als Dateinamen',
      (path) => {
        expect(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`)).toEqual({
          repo: '/r',
          path,
        });
      },
    );

    it.each(['..', '../x', 'a/../../x', './..', 'a/b/../../..'])(
      'meldet Ausbruch mit %j',
      (path) => {
        expect(errorOf(parseLaunchUri(`repo=/r&path=${encodeURIComponent(path)}`))).toMatch(
          /aus dem Repo heraus/,
        );
      },
    );

    it('meldet Ausbruch mit Backslash bei Windows-Repo', () => {
      expect(errorOf(parseLaunchUri(`repo=C:%5Cr&path=${encodeURIComponent('..\\x')}`))).toMatch(
        /aus dem Repo heraus/,
      );
    });

    it('meldet ungültige Percent-Kodierung im Wert', () => {
      expect(errorOf(parseLaunchUri('repo=/r%ZZ'))).toMatch(/ungültige Kodierung/);
      expect(errorOf(parseLaunchUri('repo=/r&path=%E0%A4%A'))).toMatch(/ungültige Kodierung/);
    });

    it('meldet ungültige Percent-Kodierung im Schlüssel', () => {
      expect(errorOf(parseLaunchUri('re%ZZpo=/r'))).toMatch(/ungültige Kodierung/);
    });

    it('meldet doppelte Parameter', () => {
      expect(errorOf(parseLaunchUri('repo=/a&repo=/b'))).toMatch(/„repo“ kommt .* mehrfach/);
      expect(errorOf(parseLaunchUri('repo=/a&path=x&path=y'))).toMatch(/„path“ kommt/);
    });

    it('wirft nie, sondern gibt den Fehler zurück', () => {
      expect(() => parseLaunchUri('%')).not.toThrow();
    });
  });
});

describe('buildLaunchUri', () => {
  it('kodiert jeden Wert zweifach', () => {
    expect(buildLaunchUri(EXT_ID, { repo: '/a/b', path: 'c d.txt' })).toBe(
      'vscode://hbre.historian/log?repo=%252Fa%252Fb&path=c%2520d.txt',
    );
  });

  it('lässt path weg, wenn er nicht gesetzt oder leer ist', () => {
    expect(buildLaunchUri(EXT_ID, { repo: '/a' })).toBe('vscode://hbre.historian/log?repo=%252Fa');
    expect(buildLaunchUri(EXT_ID, { repo: '/a', path: '' })).toBe(
      'vscode://hbre.historian/log?repo=%252Fa',
    );
  });

  it('enthält nach dem Dekodieren durch VS Code kein freies & oder = in Werten', () => {
    const uri = buildLaunchUri(EXT_ID, { repo: '/a b', path: 'x+y&z=1' });
    expect(uri).not.toContain('+');
    expect(vscodeQueryOf(uri)).toBe('repo=%2Fa%20b&path=x%2By%26z%3D1');
  });

  describe('Roundtrip build → VS-Code-Dekodierung → parse', () => {
    it.each<LaunchRequest>([
      { repo: '/home/u/mein Repo', path: 'Ordner mit Leerzeichen/datei.txt' },
      { repo: '/Users/jürgen/Bücher', path: 'Größe/Übung ß.md' },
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
    ])('erhält %j', (req) => {
      expect(parseLaunchUri(vscodeQueryOf(buildLaunchUri(EXT_ID, req)))).toEqual(req);
    });
  });
});

describe('workspaceContains', () => {
  it('erkennt gleichen Ordner', () => {
    expect(workspaceContains(['/a/repo'], '/a/repo')).toBe(true);
  });

  it('erkennt Workspace-Ordner innerhalb des Repos', () => {
    expect(workspaceContains(['/a/repo/src'], '/a/repo')).toBe(true);
  });

  it('erkennt Repo innerhalb des Workspace-Ordners', () => {
    expect(workspaceContains(['/a'], '/a/repo')).toBe(true);
    expect(workspaceContains(['/'], '/a/repo')).toBe(true);
  });

  it('ignoriert abschließende Trenner', () => {
    expect(workspaceContains(['/a/repo/'], '/a/repo')).toBe(true);
    expect(workspaceContains(['/a/repo'], '/a/repo//')).toBe(true);
  });

  it('beachtet die Präfix-Falle', () => {
    expect(workspaceContains(['/a/repo2'], '/a/repo')).toBe(false);
    expect(workspaceContains(['/a/repo'], '/a/repo2')).toBe(false);
    expect(workspaceContains(['/a/repo-old/src'], '/a/repo')).toBe(false);
  });

  it('liefert false ohne Workspace-Ordner oder für fremde Ordner', () => {
    expect(workspaceContains([], '/a/repo')).toBe(false);
    expect(workspaceContains(['/b', '/c/d'], '/a/repo')).toBe(false);
  });

  it('findet einen passenden Ordner unter mehreren', () => {
    expect(workspaceContains(['/b', '/a/repo/docs'], '/a/repo')).toBe(true);
  });

  it('vergleicht POSIX-Pfade mit Groß-/Kleinschreibung', () => {
    expect(workspaceContains(['/A/Repo'], '/a/repo')).toBe(false);
  });

  describe('Windows-Pfade', () => {
    it('vergleicht ohne Groß-/Kleinschreibung und mit gleichwertigen Trennern', () => {
      expect(workspaceContains(['c:/users/u/repo'], 'C:\\Users\\U\\Repo')).toBe(true);
      expect(workspaceContains(['C:\\Users\\U\\Repo\\'], 'c:/users/u/repo')).toBe(true);
    });

    it('erkennt Enthaltensein in beide Richtungen', () => {
      expect(workspaceContains(['C:\\Repo\\src'], 'c:\\repo')).toBe(true);
      expect(workspaceContains(['C:\\'], 'C:\\Repo')).toBe(true);
      expect(workspaceContains(['C:/'], 'c:\\repo')).toBe(true);
    });

    it('beachtet die Präfix-Falle', () => {
      expect(workspaceContains(['C:\\repo2'], 'C:\\repo')).toBe(false);
      expect(workspaceContains(['C:\\repo'], 'D:\\repo')).toBe(false);
    });

    it('unterstützt UNC-Pfade', () => {
      expect(workspaceContains(['\\\\Server\\Share\\Repo'], '\\\\server/share/repo/')).toBe(true);
      expect(workspaceContains(['\\\\server\\share2'], '\\\\server\\share')).toBe(false);
    });

    it('behandelt //host/dir als POSIX-Pfad (Groß-/Kleinschreibung zählt, \\ ist kein Trenner)', () => {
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

  it('liefert nichts ohne Eintrag und lässt den Eintrag stehen', () => {
    expect(takePending(undefined, NOW, folders)).toEqual({ discard: false });
    expect(takePending(null, NOW, folders)).toEqual({ discard: false });
  });

  it('liefert einen passenden, frischen Auftrag und verlangt das Löschen', () => {
    expect(
      takePending({ repo: '/a/repo', path: 'src/x.ts', createdAt: NOW - 1000 }, NOW, folders),
    ).toEqual({ request: { repo: '/a/repo', path: 'src/x.ts' }, discard: true });
  });

  it('lässt path weg, wenn er fehlt oder leer ist, und normalisiert ihn', () => {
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

  it('ignoriert zusätzliche Felder', () => {
    expect(takePending({ repo: '/a/repo', createdAt: NOW, extra: 1 }, NOW, folders)).toEqual({
      request: { repo: '/a/repo' },
      discard: true,
    });
  });

  describe('Ablaufgrenze', () => {
    it('akzeptiert genau 60 s alte Aufträge', () => {
      expect(PENDING_MAX_AGE_MS).toBe(60_000);
      const result = takePending(
        { repo: '/a/repo', createdAt: NOW - PENDING_MAX_AGE_MS },
        NOW,
        folders,
      );
      expect(result.request).toEqual({ repo: '/a/repo' });
    });

    it('verwirft Aufträge älter als 60 s', () => {
      expect(
        takePending({ repo: '/a/repo', createdAt: NOW - PENDING_MAX_AGE_MS - 1 }, NOW, folders),
      ).toEqual({ discard: true });
    });

    it('verwirft abgelaufene Aufträge auch für fremde Repos', () => {
      expect(takePending({ repo: '/other', createdAt: NOW - 120_000 }, NOW, folders)).toEqual({
        discard: true,
      });
    });

    it('toleriert geringen Uhrversatz in die Zukunft', () => {
      const result = takePending(
        { repo: '/a/repo', createdAt: NOW + PENDING_MAX_CLOCK_SKEW_MS },
        NOW,
        folders,
      );
      expect(result.request).toEqual({ repo: '/a/repo' });
    });

    it('verwirft Aufträge deutlich aus der Zukunft', () => {
      expect(
        takePending(
          { repo: '/a/repo', createdAt: NOW + PENDING_MAX_CLOCK_SKEW_MS + 1 },
          NOW,
          folders,
        ),
      ).toEqual({ discard: true });
    });
  });

  it('lässt gültige Aufträge für fremde Repos stehen', () => {
    expect(takePending({ repo: '/b/other', createdAt: NOW }, NOW, folders)).toEqual({
      discard: false,
    });
    expect(takePending({ repo: '/a/repo', createdAt: NOW }, NOW, [])).toEqual({ discard: false });
  });

  it('akzeptiert Aufträge, wenn ein Unterordner des Repos geöffnet ist', () => {
    expect(takePending({ repo: '/a/repo', createdAt: NOW }, NOW, ['/a/repo/src'])).toEqual({
      request: { repo: '/a/repo' },
      discard: true,
    });
  });

  it('lässt Aufträge stehen, wenn nur ein Elternordner des Repos geöffnet ist', () => {
    // Fenster mit `~` darf den Auftrag für das neue Repo-Fenster nicht abholen.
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

  it('akzeptiert Windows-Aufträge ohne Groß-/Kleinschreibung', () => {
    expect(takePending({ repo: 'C:\\Repo', createdAt: NOW }, NOW, ['c:/repo/src'])).toEqual({
      request: { repo: 'C:\\Repo' },
      discard: true,
    });
  });

  it('normalisiert Backslashes in path nur bei Windows-Repos', () => {
    expect(
      takePending({ repo: 'C:\\Repo', path: 'a\\..\\b', createdAt: NOW }, NOW, ['C:\\Repo']),
    ).toEqual({ request: { repo: 'C:\\Repo', path: 'b' }, discard: true });
  });

  it.each<[string, unknown]>([
    ['String', 'kaputt'],
    ['Zahl', 42],
    ['Array', []],
    ['leeres Objekt', {}],
    ['repo fehlt', { createdAt: NOW }],
    ['repo keine Zeichenkette', { repo: 1, createdAt: NOW }],
    ['path keine Zeichenkette', { repo: '/a/repo', path: 3, createdAt: NOW }],
    ['createdAt fehlt', { repo: '/a/repo' }],
    ['createdAt als String', { repo: '/a/repo', createdAt: String(NOW) }],
    ['createdAt NaN', { repo: '/a/repo', createdAt: Number.NaN }],
    ['createdAt unendlich', { repo: '/a/repo', createdAt: Number.POSITIVE_INFINITY }],
    ['repo relativ', { repo: 'a/repo', createdAt: NOW }],
    ['path bricht aus', { repo: '/a/repo', path: '../x', createdAt: NOW }],
    ['path absolut', { repo: '/a/repo', path: '/etc', createdAt: NOW }],
  ])('verwirft ungültige Form (%s)', (_label, stored) => {
    expect(takePending(stored, NOW, folders)).toEqual({ discard: true });
  });
});
