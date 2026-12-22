// Runs the tests of the standalone app (test/app) with the test build. On Linux every start has a
// display of its own, so they run at the same time; elsewhere the windows must not cover each other.
// Usage: node scripts/app-test.mjs [test file ...]
import { spawnSync } from 'node:child_process';

const files = process.argv.slice(2);
const concurrency = process.platform === 'linux' ? 4 : 1;
const { status } = spawnSync(
  process.execPath,
  [
    '--test',
    `--test-concurrency=${concurrency}`,
    ...(files.length > 0 ? files : ['test/app/*.test.mjs']),
  ],
  { stdio: 'inherit' },
);
process.exit(status ?? 1);
