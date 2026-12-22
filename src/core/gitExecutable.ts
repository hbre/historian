// Which `git` is started. On Windows, Node looks for a bare name in the working directory first,
// and that is the repository: a `git.exe` in it would run, also without trust.
import { existsSync } from 'node:fs';

const ABSOLUTE_RE = /^(?:[a-z]:[\\/]|\\\\)/i;

/** The first `git.exe` in an absolute folder of `PATH`. */
export function findOnWindows(
  path: string,
  exists: (file: string) => boolean = existsSync,
): string | undefined {
  return path
    .split(';')
    .map((folder) => folder.replaceAll('"', '').trim())
    .filter((folder) => ABSOLUTE_RE.test(folder))
    .map((folder) => `${folder.replace(/[\\/]+$/, '')}\\git.exe`)
    .find((file) => exists(file));
}

/** For `spawn`; `undefined` if Git is not installed. Other systems search `PATH` only. */
export function gitExecutable(): string | undefined {
  return process.platform === 'win32' ? findOnWindows(process.env.PATH ?? '') : 'git';
}
