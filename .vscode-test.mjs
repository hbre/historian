// Configuration for @vscode/test-cli (npm run test:integration).
// The tests in test/integration/ are compiled to out/ and run in a real VS Code with a fresh
// profile, on a fixture repo in a temporary directory. VSCODE_PATH = executable of an installed
// VS Code; without it the current stable version is downloaded to .vscode-test/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@vscode/test-cli';

// /tmp, not $TMPDIR: VS Code puts a socket into the user data dir, and macOS limits its path.
const root = realpathSync(
  mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'hist-')),
);
process.on('exit', () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

const makeRepo = fileURLToPath(new URL('test/fixtures/make-repo.sh', import.meta.url));
/** Opened as the workspace. */
const repo = join(root, 'repo');
/** A repo outside of the workspace. */
const outside = join(root, 'outside');
for (const target of [repo, outside]) {
  execFileSync('sh', [makeRepo, target]);
}
const home = join(root, 'home');
mkdirSync(home);

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  ...(process.env.VSCODE_PATH
    ? { useInstallation: { fromPath: process.env.VSCODE_PATH } }
    : { version: 'stable' }),
  workspaceFolder: repo,
  // Nothing of the user's profile: own data directories and HOME, no installed extensions.
  launchArgs: [
    `--user-data-dir=${join(root, 'u')}`,
    `--extensions-dir=${join(root, 'x')}`,
    `--shared-data-dir=${join(root, 's')}`,
    '--disable-extensions',
    '--disable-workspace-trust',
    '--disable-telemetry',
    '--disable-crash-reporter',
    '--use-inmemory-secretstorage',
  ],
  env: {
    HOME: home,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    HISTORIAN_TEST_REPO: repo,
    HISTORIAN_TEST_OUTSIDE: outside,
  },
  mocha: { ui: 'tdd', timeout: 30000 },
});
