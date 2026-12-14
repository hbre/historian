// Shared helpers for the install scripts.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const root = new URL('..', import.meta.url);

export const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

export const extensionId = `${pkg.publisher}.${pkg.name}`;

// A shell is needed because `code` is a .cmd file on Windows.
export function code(args, options = {}) {
  return execSync(`code ${args}`, { cwd: root, encoding: 'utf8', ...options });
}

export function installedVersion() {
  const prefix = `${extensionId}@`;
  const line = code('--list-extensions --show-versions')
    .split(/\r?\n/)
    .find((entry) => entry.toLowerCase().startsWith(prefix.toLowerCase()));
  return line?.slice(prefix.length);
}
