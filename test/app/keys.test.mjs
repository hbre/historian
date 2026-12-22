// The menu and its keys in the real app, with a German keyboard. Only on Linux: there the test has
// a display of its own, and `xdotool` can press keys without disturbing anybody.
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { APP, createFolder, inDisplay } from './driver.mjs';

const { folder, repo, commit, remove } = createFolder('keys');

before(() => commit('one', { 'a.txt': 'one\n' }));
after(remove);

test(
  'the keys of the menu work',
  { skip: process.platform === 'linux' ? false : 'needs a virtual display' },
  () =>
    inDisplay({
      folder,
      file: resolve('test/app/keys.sh'),
      args: [APP, repo, join(folder, 'zoom.json')],
      env: { HISTORIAN_PROBE_TRUST: 'no' },
    }),
);
