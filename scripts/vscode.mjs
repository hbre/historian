// Shared helpers for the install scripts.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const root = new URL('..', import.meta.url);

export const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

export const extensionId = `${pkg.publisher}.${pkg.name}`;

// The CLI name becomes part of a shell command, so only these are accepted.
const CLIS = ['code', 'code-insiders', 'codium', 'codium-insiders', 'kiro', 'cursor', 'windsurf'];

// Picks the CLI of the IDE whose terminal runs the script. VS Code, Kiro and VSCodium set
// similar variables, but the values contain the path or bundle id of the application.
function detectCli() {
  const { HISTORIAN_IDE, VSCODE_GIT_ASKPASS_MAIN, __CFBundleIdentifier, TERM_PROGRAM } =
    process.env;
  if (HISTORIAN_IDE) {
    // The entry of the list, not the value of the variable.
    const chosen = CLIS.find((name) => name === HISTORIAN_IDE);
    if (chosen === undefined) {
      throw new Error(`HISTORIAN_IDE must be one of ${CLIS.join(', ')}.`);
    }
    return chosen;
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
