// The zoom in the real app. The menu items are not covered: a page cannot use the menu.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFolder, runApp } from './driver.mjs';

const { folder, repo, commit, remove } = createFolder('zoom');
const start = () => runApp({ folder, args: [repo], script: 'zoomProbe.js', trust: 'no' });

before(() => commit('one', { 'a.txt': 'one\n' }));
after(remove);

test('a window opens with the stored zoom', async () => {
  const normal = await start();
  writeFileSync(join(folder, 'zoom.json'), '200');
  const zoomed = await start();
  // An odd height is rounded down.
  assert.equal(zoomed.innerWidth, Math.floor(normal.innerWidth / 2));
  assert.equal(zoomed.innerHeight, Math.floor(normal.innerHeight / 2));
  assert.deepEqual([normal.overflow, zoomed.overflow], [false, false]);
});
