// Takes the README screenshots (images/*.webp) from the demo repository with the UI test driver.
//
// Usage: node scripts/screenshots/take.mjs <output-directory>
//
// Writes log.png, diff.png and compare.png; convert them with `cwebp -q 90`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandbox, launch, until } from '../../test/ui/driver.mjs';
import { commitOf } from '../../test/ui/helpers.mjs';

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
try {
  const log = await app.openLog();
  await app.clearNotifications();
  await app.press('Mod+B');
  const top = commitOf(repo, 'Wire up the report and reorganize the configuration');
  const older = commitOf(repo, "Merge branch 'feature/report'");

  await log.clickCommit(top);
  await until('the files', async () => (await log.texts('.file-row')).length > 0);
  await app.screenshot(join(out, 'log.png'));

  await log.click('.file-row', /README\.md/, { count: 2 });
  await until('the diff', async () => (await app.workbench.texts('.tab')).length > 1);
  await new Promise((done) => setTimeout(done, 1500));
  await app.screenshot(join(out, 'diff.png'));

  await app.workbench.click('.tab', /^Log: /);
  await log.clickCommit(top);
  await log.clickCommit(older, { modifiers: ['Mod'] });
  await log.openCommitMenu(older);
  await app.screenshot(join(out, 'compare.png'));
} finally {
  await app.stop();
  sandbox.dispose();
}
