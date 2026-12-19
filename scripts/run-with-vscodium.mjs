// Runs an npm test script with VSCodium instead of VS Code, for example
// `npm run test:ui:codium` (= `node scripts/run-with-vscodium.mjs test:ui`).
// The executable is, in this order: VSCODIUM_PATH, an installed VSCodium, or the latest release
// downloaded from GitHub into .vscode-test/vscodium/ (like @vscode/test-electron does for VS Code).
// It is passed on as VSCODE_PATH, which the integration and UI tests already read.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = process.argv[2];
if (!script) {
  console.error('usage: node scripts/run-with-vscodium.mjs <npm-script>');
  process.exit(2);
}

function installedCandidates() {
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

// Platform part of the release asset names, e.g. VSCodium-linux-x64-<version>.tar.gz.
function assetPattern() {
  const os = { win32: 'win32', darwin: 'darwin', linux: 'linux' }[process.platform];
  const arch = { x64: 'x64', arm64: 'arm64' }[process.arch];
  if (!os || !arch) {
    throw new Error(`No VSCodium release for ${process.platform} ${process.arch}.`);
  }
  const ext = process.platform === 'linux' ? '.tar.gz' : '.zip';
  return { prefix: `VSCodium-${os}-${arch}-`, ext };
}

// The file that starts the application inside the extracted release.
function isExecutableEntry(path) {
  switch (process.platform) {
    case 'win32':
      return path.endsWith('VSCodium.exe');
    case 'darwin':
      return path.endsWith('/Contents/MacOS/Electron');
    default:
      return path.endsWith('/codium') && !path.split('/').includes('bin');
  }
}

function findEntry(dir) {
  if (!existsSync(dir)) return undefined;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      const found = findEntry(path);
      if (found) return found;
    } else if (isExecutableEntry(path.replace(/\\/g, '/'))) {
      return path;
    }
  }
  return undefined;
}

async function downloadVSCodium() {
  const { prefix, ext } = assetPattern();
  const response = await fetch('https://api.github.com/repos/VSCodium/vscodium/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'historian-tests' },
  });
  if (!response.ok) {
    throw new Error(`GitHub release lookup failed: HTTP ${response.status}`);
  }
  const release = await response.json();
  const version = release.tag_name.replace(/^v/, '');
  const target = join(root, '.vscode-test', 'vscodium', version);
  const cached = findEntry(target);
  if (cached) return cached;

  const asset = release.assets.find(
    (item) =>
      item.name.startsWith(prefix) && item.name.endsWith(ext) && !item.name.includes('.sha'),
  );
  if (!asset) {
    throw new Error(`The VSCodium release ${version} has no ${prefix}*${ext} asset.`);
  }
  console.log(`Downloading VSCodium ${version} (${asset.name}) ...`);
  const archiveResponse = await fetch(asset.browser_download_url);
  if (!archiveResponse.ok) {
    throw new Error(`Download failed: HTTP ${archiveResponse.status}`);
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  const archive = join(target, asset.name);
  writeFileSync(archive, Buffer.from(await archiveResponse.arrayBuffer()));
  // bsdtar (macOS, Windows) reads zip, GNU tar and bsdtar read tar.gz.
  const extracted = spawnSync('tar', ['-xf', archive, '-C', target], { stdio: 'inherit' });
  rmSync(archive, { force: true });
  if (extracted.status !== 0) {
    throw new Error('Extracting the VSCodium archive failed.');
  }
  const entry = findEntry(target);
  if (!entry) {
    throw new Error(`No VSCodium executable found in ${target}.`);
  }
  return entry;
}

async function resolveExecutable() {
  if (process.env.VSCODIUM_PATH) return process.env.VSCODIUM_PATH;
  const installed = installedCandidates().find((path) => existsSync(path));
  if (installed) return installed;
  return downloadVSCodium();
}

const executable = await resolveExecutable();
if (!existsSync(executable)) {
  console.error(`VSCodium executable not found: ${executable}`);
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
