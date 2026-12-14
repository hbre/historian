// Shared helpers for the install scripts.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const root = new URL('..', import.meta.url);

export const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

export const extensionId = `${pkg.publisher}.${pkg.name}`;

// Picks the CLI of the IDE whose terminal runs the script. VS Code, Kiro and VSCodium set
// similar variables, but the values contain the path or bundle id of the application.
function detectCli() {
  const { HISTORIAN_IDE, VSCODE_GIT_ASKPASS_MAIN, __CFBundleIdentifier, TERM_PROGRAM } =
    process.env;
  if (HISTORIAN_IDE) {
    return HISTORIAN_IDE;
  }
  const hint = VSCODE_GIT_ASKPASS_MAIN || __CFBundleIdentifier || TERM_PROGRAM || '';
  if (/kiro/i.test(hint)) {
    return 'kiro';
  }
  return /codium/i.test(hint) ? 'codium' : 'code';
}

export const cli = detectCli();

// A shell is needed because the CLI is a .cmd file on Windows.
export function ide(args, options = {}) {
  return execSync(`${cli} ${args}`, { cwd: root, encoding: 'utf8', ...options });
}

export function installedVersion() {
  const prefix = `${extensionId}@`;
  const line = ide('--list-extensions --show-versions')
    .split(/\r?\n/)
    .find((entry) => entry.toLowerCase().startsWith(prefix.toLowerCase()));
  return line?.slice(prefix.length);
}
