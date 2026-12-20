// Takes the README screenshots (images/*.webp) from the demo repository with the UI test driver.
//
// Usage: node scripts/screenshots/take.mjs <output-directory>
//
// Writes log.webp, diff.webp and compare.webp (needs `magick` and `cwebp`); copy them to images/.
//
// Sizes of the README screenshots in pixels, as the window is laid out and as the file is
// written: log 900 wide, diff 1065 wide, compare 1065 wide. Change them in SIZES below.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandbox, launch, until } from '../../test/ui/driver.mjs';
import { commitOf } from '../../test/ui/helpers.mjs';

const SIZES = { log: [900, 650], diff: [1065, 700], compare: [1065, 700] };

const out = process.argv[2];
if (!out) {
  console.error('usage: node scripts/screenshots/take.mjs <output-directory>');
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const sandbox = createSandbox();
const repo = join(sandbox.root, 'demo');
execFileSync('sh', [fileURLToPath(new URL('./create-demo-repo.sh', import.meta.url)), repo]);
// A change in the working tree, for the row "Working tree changes".
writeFileSync(join(repo, 'README.md'), '# Weather Station\n\nReads temperature and humidity.\n');
writeFileSync(join(repo, 'src', 'notes.ts'), 'export const notes = [];\n');

const app = await launch(sandbox, repo, {
  settings: {
    'workbench.colorTheme': 'Default Dark Modern',
    'chat.disableAIFeatures': true,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
  },
  args: ['--locale=en', '--lang=en-US'],
});
/** Lays the window out at the size of the shot, takes it at twice the density, writes the WebP. */
async function shoot(name) {
  const [width] = SIZES[name];
  const png = join(out, `${name}.png`);
  await app.screenshot(png);
  execFileSync('magick', [png, '-resize', `${width}x`, png]);
  execFileSync('cwebp', ['-quiet', '-q', '88', png, '-o', join(out, `${name}.webp`)]);
}

/** Sets the size of the page that the next shot is laid out for. */
const layout = (name) =>
  app.session.send('Emulation.setDeviceMetricsOverride', {
    width: SIZES[name][0],
    height: SIZES[name][1],
    deviceScaleFactor: 2,
    mobile: false,
  });

try {
  await layout('log');
  const log = await app.openLog();
  await app.clearNotifications();
  await app.press('Mod+B');
  const top = commitOf(repo, 'Wire up the report and reorganize the configuration');
  const older = commitOf(repo, "Merge branch 'feature/report'");

  await log.clickCommit(top);
  await until('the files', async () => (await log.texts('.file-row')).length > 0);
  await shoot('log');

  await layout('diff');
  await log.click('.file-row', /README\.md/, { count: 2 });
  await until('the diff', async () => (await app.workbench.texts('.tab')).length > 1);
  await new Promise((done) => setTimeout(done, 1500));
  await shoot('diff');

  await layout('compare');
  // The comparison is shot without the diff: close its tab, then show the log again.
  await app.workbench.click('.tab', /^README\.md/);
  await app.press('Mod+W');
  await until('the diff to close', async () => (await app.workbench.texts('.tab')).length === 1);
  await app.workbench.click('.tab', /^Log: /);
  await log.clickCommit(top);
  await log.clickCommit(older, { modifiers: ['Mod'] });
  await log.openCommitMenu(older);
  await shoot('compare');
} finally {
  await app.stop();
  sandbox.dispose();
}
