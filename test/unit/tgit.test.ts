// Tests for bin/tgit (POSIX sh). The script runs as a child process; `open` and `xdg-open`
// are replaced by stubs that only write their argument to a log file. The real browser is
// therefore never started.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../bin/tgit', import.meta.url));

// Expected URI per DESIGN: each value encoded twice.
function expectedUri(root: string, rel: string): string {
  const enc = (value: string): string => encodeURIComponent(encodeURIComponent(value));
  return `vscode://hbre.historian/log?repo=${enc(root)}&path=${enc(rel)}`;
}

let sandbox: string;
let stubDir: string;
let logFile: string;
let repo: string;

beforeEach(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'tgit-test-')));
  stubDir = join(sandbox, 'stubs');
  mkdirSync(stubDir);
  for (const name of ['open', 'xdg-open']) {
    const stub = join(stubDir, name);
    // Writes the argument (the URI) to the log file; STUB_EXIT controls the exit code.
    writeFileSync(stub, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$STUB_LOG"\nexit "${STUB_EXIT:-0}"\n');
    chmodSync(stub, 0o755);
  }
  logFile = join(sandbox, 'opened.log');

  // Repo with spaces, umlauts and & in the path, so that the encoding of the root is checked.
  repo = join(sandbox, 'Projekt äö & co', 'repo');
  mkdirSync(join(repo, 'sub dir'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function runTgit(args: string[], cwd: string, env: Record<string, string> = {}) {
  return spawnSync('sh', [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${stubDir}${delimiter}${process.env['PATH'] ?? ''}`,
      STUB_LOG: logFile,
      ...env,
    },
  });
}

// Returns the URIs the stubs were called with (one line per call).
function openedUris(): string[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, 'utf8').trimEnd().split('\n');
}

describe('tgit log', () => {
  it('opens the URI with an empty path at the repo root', () => {
    const result = runTgit(['log'], repo);

    expect(result.status).toBe(0);
    expect(openedUris()).toEqual([expectedUri(repo, '')]);
  });

  it('encodes spaces, umlauts, &, = and + in the path twice', () => {
    const name = 'Übersicht & a=b+c%.txt';
    const result = runTgit(['log', `sub dir/${name}`], repo);

    expect(result.status).toBe(0);
    const [uri] = openedUris();
    expect(uri).toBe(expectedUri(repo, `sub dir/${name}`));
    // A space in the path becomes %2520 (encoded twice), a & becomes %2526.
    expect(uri).toContain('sub%2520dir%252F');
    expect(uri).toContain('%2526');
    expect(uri).toContain('%253Db%252Bc%2525.txt');
  });

  it('makes a path from a subfolder relative to the repo root', () => {
    const subdir = join(repo, 'sub dir');
    const result = runTgit(['log', 'file.txt'], subdir);

    expect(result.status).toBe(0);
    expect(openedUris()).toEqual([expectedUri(repo, 'sub dir/file.txt')]);
  });

  it('normalizes "." and ".." within the repo', () => {
    const subdir = join(repo, 'sub dir');

    expect(runTgit(['log', '..'], subdir).status).toBe(0);
    expect(runTgit(['log', '.'], subdir).status).toBe(0);
    expect(runTgit(['log', '../sub dir/../x.txt'], subdir).status).toBe(0);
    expect(openedUris()).toEqual([
      expectedUri(repo, ''),
      expectedUri(repo, 'sub dir'),
      expectedUri(repo, 'x.txt'),
    ]);
  });

  it('accepts an absolute path inside the repo', () => {
    const result = runTgit(['log', join(repo, 'sub dir')], repo);

    expect(result.status).toBe(0);
    expect(openedUris()).toEqual([expectedUri(repo, 'sub dir')]);
  });

  it('rejects paths outside the repo without opening anything', () => {
    const relative = runTgit(['log', '../../..'], repo);
    const absolute = runTgit(['log', sandbox], repo);

    expect(relative.status).not.toBe(0);
    expect(relative.stderr).toContain('outside the repo');
    expect(absolute.status).not.toBe(0);
    expect(absolute.stderr).toContain('not inside the repo');
    expect(openedUris()).toEqual([]);
  });

  it('reports an error with a non-zero exit code outside a repo', () => {
    const result = runTgit(['log'], sandbox);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Git repository');
    expect(openedUris()).toEqual([]);
  });

  it('rejects more than one path', () => {
    const result = runTgit(['log', 'a', 'b'], repo);

    expect(result.status).toBe(2);
    expect(openedUris()).toEqual([]);
  });

  it('rejects unknown options, accepts them after --', () => {
    expect(runTgit(['log', '--weird'], repo).status).toBe(2);
    expect(runTgit(['log', '--', '--weird'], repo).status).toBe(0);
    expect(openedUris()).toEqual([expectedUri(repo, '--weird')]);
  });

  it('returns an error with a non-zero exit code if the opener fails', () => {
    const result = runTgit(['log'], repo, { STUB_EXIT: '1' });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('could not open the URI');
  });
});

describe('tgit help and subcommands', () => {
  it('shows the help for --help with exit code 0', () => {
    const result = runTgit(['--help'], sandbox);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: tgit');
    expect(result.stdout).toContain('log [path]');
    expect(openedUris()).toEqual([]);
  });

  it('shows the help for an unknown subcommand and exits with code 2', () => {
    const result = runTgit(['status'], repo);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown command: status');
    expect(result.stderr).toContain('Usage: tgit');
    expect(openedUris()).toEqual([]);
  });

  it('shows the help without arguments and exits with code 2', () => {
    const result = runTgit([], repo);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage: tgit');
  });
});
