// Packages a pre-release, installs it into the current IDE and verifies the result.
// package.json is not modified, so the worktree stays clean.
import { execFileSync } from 'node:child_process';
import { cli, ide, installedVersion, pkg, root } from './vscode.mjs';

const [, major, minor, patch, suffix] = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(pkg.version);
// A pre-release of the next patch version is newer than the released one.
const base = `${major}.${minor}.${suffix ? Number(patch) : Number(patch) + 1}`;
// UTC time stamp: unique and increasing without storing a counter.
const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const version = `${base}-dev.${stamp}`;
const vsix = `${pkg.name}-${version}.vsix`;

execFileSync(
  process.execPath,
  [
    'node_modules/@vscode/vsce/vsce',
    'package',
    version,
    '--no-git-tag-version',
    '--no-update-package-json',
    '--out',
    vsix,
  ],
  { cwd: root, stdio: 'inherit' },
);

ide(`--install-extension "${vsix}" --force`, { stdio: 'inherit' });

const installed = installedVersion();
if (installed !== version) {
  console.error(`\nFAILED: expected ${version}, installed is ${installed ?? 'nothing'}.`);
  process.exit(1);
}
console.log(`\nOK: ${version} is installed (${cli}). Run "Developer: Reload Window".`);
