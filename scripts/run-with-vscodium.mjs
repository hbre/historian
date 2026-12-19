// Runs an npm test script with VSCodium instead of VS Code, for example
// `npm run test:ui:codium` (= `node scripts/run-with-vscodium.mjs test:ui`).
// The executable is taken from VSCODIUM_PATH, otherwise from the usual install locations.
// It is passed on as VSCODE_PATH, which the integration and UI tests already read.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const script = process.argv[2];
if (!script) {
  console.error('usage: node scripts/run-with-vscodium.mjs <npm-script>');
  process.exit(2);
}

function candidates() {
  switch (process.platform) {
    case 'win32': {
      const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
      return [
        join(local, 'Programs', 'VSCodium', 'VSCodium.exe'),
        'C:\\Program Files\\VSCodium\\VSCodium.exe',
      ];
    }
    case 'darwin':
      return [
        '/Applications/VSCodium.app/Contents/MacOS/Electron',
        join(homedir(), 'Applications', 'VSCodium.app', 'Contents', 'MacOS', 'Electron'),
      ];
    default:
      // The /usr/bin/codium wrapper is a shell script; the binary is the one below it.
      return ['/usr/share/codium/codium', '/opt/vscodium-bin/codium'];
  }
}

const executable = process.env.VSCODIUM_PATH || candidates().find((path) => existsSync(path));
if (!executable || !existsSync(executable)) {
  console.error(
    'VSCodium was not found. Set VSCODIUM_PATH=<executable> to the VSCodium binary, ' +
      'not to a command-line wrapper.',
  );
  process.exit(1);
}

console.log(`Running "npm run ${script}" with ${executable}`);
const result = spawnSync('npm', ['run', script], {
  stdio: 'inherit',
  // npm is npm.cmd on Windows, which needs a shell.
  shell: process.platform === 'win32',
  env: { ...process.env, VSCODE_PATH: executable },
});
if (result.error) {
  console.error(result.error.message);
}
process.exit(result.status ?? 1);
