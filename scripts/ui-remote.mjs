// Runs the UI tests on a Linux host, on a virtual screen: no windows on this computer.
//
// Usage: node scripts/ui-remote.mjs [test ...]     e.g. columns splitter; without names all tests
//
// The hosts are in `.env` (not in Git): LX_REMOTE_PRIO, and LX_REMOTE_FALLBACK for the time the
// first one is not online or busy. A host needs SSH with a key, rsync, Node (PATH or
// ~/.local/share/node/bin), xvfb and xclip. The working tree is copied as it is.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const REMOTE = '.cache/historian-ui';
/** Held during a run: a second one would replace the files under it. */
const LOCK = '.cache/historian-ui.lock';
const SSH = [
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=5',
  '-o',
  'ServerAliveInterval=30',
  '-o',
  'ServerAliveCountMax=10',
];
/** Screenshots of failed tests (`captureFailure` in test/ui/driver.mjs), copied back. */
const SHOTS = 'out/ui';
/** Not copied, and not deleted on the host. */
const EXCLUDED = [
  '.git',
  '.env*',
  '.claude',
  '.vscode-test',
  'node_modules',
  'dist',
  'dist-app',
  'out',
  'coverage',
  'src-tauri',
  '*.vsix',
  '.lock-hash',
];

function fail(message) {
  console.error(message);
  process.exit(2);
}

const all = readdirSync(`${root}/test/ui`)
  .filter((file) => file.endsWith('.test.mjs'))
  .map((file) => file.slice(0, -'.test.mjs'.length));
const names = process.argv.slice(2);
const unknown = names.filter((name) => !all.includes(name));
if (unknown.length > 0) {
  fail(`Unknown test: ${unknown.join(', ')}. There are: ${all.join(', ')}.`);
}

const file = `${root}/.env`;
const env = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
const hosts = [
  process.env.LX_REMOTE_PRIO ?? env.LX_REMOTE_PRIO,
  process.env.LX_REMOTE_FALLBACK ?? env.LX_REMOTE_FALLBACK,
].filter(Boolean);
if (hosts.length === 0) {
  fail('Set LX_REMOTE_PRIO (and LX_REMOTE_FALLBACK) in .env.');
}
if (hosts.some((host) => !/^[\w][\w.@-]*$/.test(host))) {
  fail('LX_REMOTE_PRIO and LX_REMOTE_FALLBACK must be host names, or user@host.');
}

const PATHS = 'export PATH="$HOME/.local/share/node/bin:$PATH"';
/** Runs a POSIX shell script on the host; the login shell only starts `sh`. */
const remote = (host, script, stdio) =>
  spawnSync('ssh', [...SSH, host, 'sh -s'], { input: `${PATHS}\n${script}\n`, stdio });

const host = hosts.find((candidate) => {
  const check = remote(
    candidate,
    `for c in node rsync xvfb-run xclip flock; do command -v $c >/dev/null || echo "$c is missing"; done
mkdir -p .cache && flock -n ${LOCK} true || echo "busy with another run"`,
    ['pipe', 'pipe', 'pipe'],
  );
  const problem = check.status === 0 ? String(check.stdout).trim() : 'not online';
  if (problem !== '') console.error(`${candidate}: ${problem.replaceAll('\n', ', ')}`);
  return problem === '';
});
if (host === undefined) {
  fail('No host for the UI tests.');
}
console.log(`UI tests on ${host}`);

const made = remote(host, `mkdir -p ${REMOTE}`, ['pipe', 'inherit', 'inherit']);
const copied =
  made.status === 0 &&
  spawnSync(
    'rsync',
    [
      '-az',
      '--delete',
      ...EXCLUDED.map((path) => `--exclude=${path}`),
      '-e',
      `ssh ${SSH.join(' ')}`,
      root,
      `${host}:${REMOTE}/`,
    ],
    { stdio: 'inherit' },
  ).status === 0;
if (!copied) {
  fail(`Cannot copy to ${host}.`);
}

const files = (names.length > 0 ? names : all).map((name) => `test/ui/${name}.test.mjs`).join(' ');
const run = remote(
  host,
  `cd ${REMOTE} || exit 2
exec 9>~/${LOCK}
flock -n 9 || { echo "Another run is active on this host." >&2; exit 2; }
hash=$(sha256sum package-lock.json)
if [ "$(cat .lock-hash 2>/dev/null)" != "$hash" ]; then
  npm ci --no-audit --no-fund </dev/null || exit 2
  echo "$hash" >.lock-hash
fi
npm run build </dev/null || exit 2
rm -rf ${SHOTS}
# Once, before several tests want it at the same time.
node -e 'require("@vscode/test-electron").downloadAndUnzipVSCode("stable")' </dev/null >/dev/null || exit 2
# One VS Code needs about 4 cores and 3 GB, else tests run into their time limits.
cores=$(($(nproc) / 4))
memory=$(($(awk '/MemAvailable/ { print $2 }' /proc/meminfo) / 3000000))
jobs=$((cores < memory ? cores : memory))
jobs=$((jobs < 1 ? 1 : jobs))
echo "$jobs at a time"
logs=$(mktemp -d)
export logs
# Every file has its own screen, clipboard and D-Bus. Its output is shown when it has ended.
n=100
for file in ${files}; do
  n=$((n + 1))
  echo "$n $file"
done | xargs -P "$jobs" -L 1 sh -c '
  log=$logs/$1
  timeout 900 xvfb-run -a -n "$1" -s "-screen 0 1600x1200x24" dbus-run-session -- \\
    node --test --test-timeout=300000 "$2" >"$log" 2>&1 </dev/null
  status=$?
  flock "$logs" cat "$log"
  [ $status -eq 0 ] || { echo "$2" >>"$logs/failed"; exit 1; }
' run 9>&-
status=$?
if [ -f "$logs/failed" ]; then
  echo "Failed:"
  sort "$logs/failed"
else
  echo "All files passed."
fi
rm -r "$logs"
exit $status`,
  ['pipe', 'inherit', 'inherit'],
);
process.exitCode = run.status ?? 1;

if (remote(host, `test -d ${REMOTE}/${SHOTS}`, 'pipe').status === 0) {
  const target = `${root}out/ui-${host}`;
  mkdirSync(target, { recursive: true });
  const from = `${host}:${REMOTE}/${SHOTS}/`;
  spawnSync('rsync', ['-az', '--delete', '-e', `ssh ${SSH.join(' ')}`, from, `${target}/`]);
  console.log(`Screenshots: ${target}`);
}
