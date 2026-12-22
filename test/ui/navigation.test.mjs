// Navigation and commit information with the real log view (ACCEPTANCE iteration 3, section 5, and
// the key part of section 6; SPEC F13): parent links, the back and forward buttons, Alt+Left and
// Alt+Right (which must not also move the editor's own navigation), "Go to…", pasting a hash,
// "Contained in" and the two copy commands. The item of the large repository ("Go to…" of a commit
// near the end) belongs to the performance tests and is not part of this file.
//
// The fixture repository gets a few more commits, so that the list scrolls: a file of 200 lines
// for the editor with a navigation history, a commit with a long message, 30 small commits, and
// a merge whose second parent is an old commit (the link has to scroll a long way).
//
// Limit: pasting is tested with a real `paste` event on the focused list, not with the key. A key
// press sent through DevTools does not become a paste event outside a text field (Chromium does
// that for a real key press), so the path from Ctrl+V to the event is not covered.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import {
  filterBarState,
  gitHashes,
  gitRaw,
  hasClipboardTool,
  listIs,
  readClipboard,
  readList,
  showRow,
  writeClipboard,
} from './controls.mjs';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import {
  commitOf,
  openBadgeMenu,
  reloadLog,
  restoreRepo,
  showLogTab,
  snapshotRefs,
} from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
let repo;
let state;
const ui = (body) => withScreenshot(() => app, body);
const needsClipboard = { skip: !hasClipboardTool() && 'no tool to read the system clipboard' };

const MESSAGE =
  'Multi-line subject\n\nSecond paragraph, line one\nline two\n\n    indented line\n\n\n';

before(async () => {
  repo = sandbox.repo();
  const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}\n`).join('');
  writeFileSync(join(repo, 'long.txt'), lines);
  git(repo, 'add', '--', 'long.txt');
  git(repo, 'commit', '-q', '-m', 'Add long.txt');
  writeFileSync(join(repo, 'multi.txt'), 'multi\n');
  writeFileSync(join(sandbox.root, 'message.txt'), MESSAGE);
  git(repo, 'add', '--', 'multi.txt');
  git(repo, 'commit', '-q', '--cleanup=verbatim', '-F', join(sandbox.root, 'message.txt'));
  for (let i = 1; i <= 30; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `Filler ${i}`);
  // A merge of the tip and a commit far down in its own history: the second link goes far.
  const far = commitOf(repo, 'Extend app.txt');
  const merge = git(
    repo,
    'commit-tree',
    'HEAD^{tree}',
    '-p',
    'HEAD',
    '-p',
    far,
    '-m',
    'Merge far parent',
  );
  git(repo, 'reset', '-q', '--hard', merge);

  app = await launch(sandbox, repo);
  log = await app.openLog();
  await app.clearNotifications();
  state = { snapshot: snapshotRefs(repo) };
});

beforeEach(async () => {
  await app.dismiss(log);
  if (!(await filterBarState(log)).clearDisabled) await log.click('#clear-filters');
  restoreRepo(repo, state.snapshot);
  await app.clearNotifications();
  await log.click('#refresh');
  await log.loaded();
  await listIs(log, gitHashes(repo, '--all', '--topo-order'), 'all branches');
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** The log view with a history of its own: the old one is closed and the log opened again. */
async function freshLog() {
  await showLogTab(app);
  await app.press('Mod+W');
  await until('the log to close', async () => (await app.findLog()) === undefined);
  log = await app.openLog();
  await listIs(log, gitHashes(repo, '--all', '--topo-order'), 'all branches in the new view');
}

/** Whether the row of the commit is entirely inside the visible part of the list. */
const inView = (hash) =>
  log.run((doc, wanted) => {
    const list = doc.getElementById('list').getBoundingClientRect();
    const row = doc.querySelector(`.commit-row[data-hash="${wanted}"]`)?.getBoundingClientRect();
    return row !== undefined && row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
  }, hash);

/** Waits until exactly this commit is selected and its row can be seen. */
async function selectedIs(hash, what) {
  await until(what, async () => {
    const selected = await log.selected();
    return selected.length === 1 && selected[0] === hash && (await inView(hash));
  });
}

/** Scrolls to the commit and clicks it. */
async function pick(hash, options) {
  await showRow(log, hash);
  await log.clickCommit(hash, options);
}

/** The parent links of the detail area: `{ text, title }` in the order shown. */
const parentLinks = () =>
  log.run((doc) =>
    [...doc.querySelectorAll('#commit-info a.detail-link[title^="Go to "]')].map((link) => ({
      text: link.textContent,
      title: link.title,
    })),
  );

/** The full hashes of the parents, from Git. */
const parentsOf = (hash) => git(repo, 'rev-list', '--parents', '-n', '1', hash).split(' ').slice(1);

describe('parent links', () => {
  test(
    'a parent in the detail area is a link, and a merge has one for each of its parents',
    ui(async () => {
      for (const subject of ['Octopus merge of octo-a and octo-b', "Merge branch 'feature'"]) {
        const merge = commitOf(repo, subject);
        const parents = parentsOf(merge);
        assert.ok(parents.length >= 2, subject);
        for (const [i, parent] of parents.entries()) {
          await pick(merge);
          await until(`the ${parents.length} links of "${subject}"`, async () => {
            const links = await parentLinks();
            return JSON.stringify(links.map((link) => link.title)) ===
              JSON.stringify(parents.map((hash) => `Go to ${hash}`))
              ? links
              : false;
          });
          assert.deepEqual(
            (await parentLinks()).map((link) => link.text),
            parents.map((hash) => hash.slice(0, 7)),
          );
          await log.click(`a.detail-link[title="Go to ${parent}"]`);
          await selectedIs(parent, `parent ${i + 1} of "${subject}" to be selected`);
        }
      }
      // A commit with one parent has one link, the first commit has none.
      await pick(commitOf(repo, 'Extend app.txt'));
      await until('the link of the second commit', async () => (await parentLinks()).length === 1);
      await pick(commitOf(repo, 'Initial commit'));
      await until('the first commit to show its details', async () =>
        (await log.texts('#commit-info .detail-field')).some((text) => text.startsWith('Commit')),
      );
      assert.deepEqual(await parentLinks(), []);
    }),
  );

  test(
    'a link scrolls to a parent that is far from the merge',
    ui(async () => {
      const merge = git(repo, 'rev-parse', 'HEAD');
      const [, far] = parentsOf(merge);
      assert.equal(far, commitOf(repo, 'Extend app.txt'));
      await log.run((doc) => {
        doc.getElementById('list').scrollTop = 0;
      });
      await log.clickCommit(merge);
      await until('the links of the merge', async () => (await parentLinks()).length === 2);
      assert.equal(await inView(far), false, 'the parent is out of view before the click');
      assert.equal(
        await log.run((doc) => doc.getElementById('list').scrollTop),
        0,
        'the list is at the top before the click',
      );
      await log.click(`a.detail-link[title="Go to ${far}"]`);
      await selectedIs(far, 'the far parent to be selected and in view');
      assert.ok(
        (await log.run((doc) => doc.getElementById('list').scrollTop)) > 0,
        'the list scrolled to the parent',
      );
    }),
  );
});

describe('back and forward', () => {
  const buttons = () =>
    log.run((doc) => ({
      back: !doc.getElementById('nav-back').disabled,
      forward: !doc.getElementById('nav-forward').disabled,
    }));

  /** Waits for the state of the buttons and the selected commit. */
  async function shows(selected, back, forward, what) {
    await until(what, async () => {
      const [shown] = await log.selected();
      const now = await buttons();
      return shown === selected && now.back === back && now.forward === forward;
    });
  }

  test(
    'the buttons walk through the selected commits, and a new selection ends the way forward',
    ui(async () => {
      await freshLog();
      const [a, b, c, d] = ['Filler 30', 'Filler 29', 'Filler 28', 'Filler 27'].map((subject) =>
        commitOf(repo, subject),
      );
      assert.deepEqual(await buttons(), { back: false, forward: false }, 'nothing visited yet');
      await log.clickCommit(a);
      await shows(a, false, false, 'the first commit with nowhere to go');
      await log.clickCommit(b);
      await shows(b, true, false, 'the second commit');
      await log.clickCommit(c);
      await shows(c, true, false, 'the third commit');

      await log.click('#nav-back');
      await shows(b, true, true, 'back to the second commit');
      await log.click('#nav-back');
      await shows(a, false, true, 'back to the first commit');
      await log.click('#nav-forward');
      await shows(b, true, true, 'forward to the second commit');
      await log.click('#nav-forward');
      await shows(c, true, false, 'forward to the third commit');

      await log.click('#nav-back');
      await shows(b, true, true, 'back once more');
      await log.clickCommit(d);
      await shows(d, true, false, 'a new commit ends the way forward');
      await log.click('#nav-back');
      await shows(b, true, true, 'back from the new commit goes to the second one');
      await log.click('#nav-forward');
      await shows(d, true, false, 'forward leads to the new commit, not to the third');
    }),
  );
});

describe('Alt+Left and Alt+Right', () => {
  const activeTab = async () => (await app.workbench.texts('.tab.active'))[0];

  /** The cursor of the editor in front, `Ln 150, Col 1`; the status bar shows it only then. */
  const cursor = () =>
    app.workbench.run((doc) =>
      [...doc.querySelectorAll('.statusbar-item')]
        .map((item) => item.textContent.trim())
        .find((text) => /^Ln \d+, Col \d+/.test(text)),
    );

  /** Opens `long.txt` with a jump of the cursor, so that the editor has a navigation history. */
  async function editorWithHistory() {
    await quickOpen('long.txt', async () => /long\.txt/.test((await activeTab()) ?? ''));
    // The keys go to the editor only when its text has the focus.
    const line = await until('a line of the file', () =>
      app.workbench.run((doc) => {
        const { x, y, width, height } = [...doc.querySelectorAll('.editor-instance .view-line')]
          .map((element) => element.getBoundingClientRect())
          .find((box) => box.height > 0 && box.top > 150);
        return { x: x + 20, y: y + height / 2, width };
      }),
    );
    await app.mouse(line);
    for (const line of ['40', '150']) {
      await quickOpen(`:${line}`, async () => (await cursor())?.startsWith(`Ln ${line},`));
    }
    return cursor();
  }

  /**
   * Types `text` into the quick open (a file name, or `:40` for a line) until `done`. The key that
   * opens it and the text typed into it are repeated when they are lost, as the box takes a moment.
   * It ends when the box is closed: the next call would take it for its own, and type into the
   * editor that gets the focus meanwhile.
   */
  async function quickOpen(text, done) {
    const input = '.quick-input-widget .quick-input-box input';
    let sent = 0;
    await until(`the quick open of ${text}`, async () => {
      const shown = await app.workbench.run((doc, query) => {
        const box = doc.querySelector(query);
        return box !== null && box.getBoundingClientRect().height > 0 ? box.value : null;
      }, input);
      if (shown === null) {
        if (await done()) return true;
        if (Date.now() - sent > 3_000) {
          sent = Date.now();
          await app.press('Mod+P');
        }
      } else if (shown !== text) {
        await app.selectAll();
        await app.type(text);
      } else if (Date.now() - sent > 2_000) {
        sent = Date.now();
        await app.press('Enter');
      }
      return false;
    });
  }

  /** Brings the log to the front again and reads the cursor of the editor that is behind it. */
  async function cursorOfEditor() {
    await app.workbench.click('.tab', /long\.txt/);
    const shown = await until('the editor to show its cursor', cursor);
    await showLogTab(app);
    await until('the log to be in front', async () => /^Log: /.test((await activeTab()) ?? ''));
    return shown;
  }

  // Each test opens the file anew, with the cursor at the top and a history of its own.
  afterEach(async () => {
    await app.workbench.click('.tab', /long\.txt/);
    await app.press('Mod+W');
    await until('the file to close', async () =>
      (await app.workbench.texts('.tab')).every((tab) => !/long\.txt/.test(tab)),
    );
  });

  test(
    'with the log focused the keys go back and forward in the log and the editor does not navigate',
    ui(async () => {
      await freshLog();
      const before = await editorWithHistory();
      assert.equal(before.split(',')[0], 'Ln 150');
      await showLogTab(app);
      await until('the log to be in front', async () => /^Log: /.test((await activeTab()) ?? ''));
      const [a, b, c] = ['Filler 30', 'Filler 29', 'Filler 28'].map((subject) =>
        commitOf(repo, subject),
      );
      for (const hash of [a, b, c]) await log.clickCommit(hash);
      await until('the third commit', async () => (await log.selected())[0] === c);

      // Whichever happens first is read: the log moved, or the editor came to the front.
      const outcome = async (wanted, what) =>
        until(what, async () => {
          if (!/^Log: /.test((await activeTab()) ?? '')) return 'the editor came to the front';
          return (await log.selected())[0] === wanted && 'the log moved';
        });

      await app.press('Alt+ArrowLeft');
      assert.equal(await outcome(b, 'Alt+Left'), 'the log moved');
      await app.press('Alt+ArrowLeft');
      assert.equal(await outcome(a, 'Alt+Left again'), 'the log moved');
      await app.press('Alt+ArrowRight');
      assert.equal(await outcome(b, 'Alt+Right'), 'the log moved');
      await app.press('Alt+ArrowRight');
      assert.equal(await outcome(c, 'Alt+Right again'), 'the log moved');

      assert.match(await activeTab(), /^Log: /, 'the log is still the active editor');
      assert.equal(await cursorOfEditor(), before, 'the cursor of the other editor did not move');
    }),
  );

  test(
    'in a text field of the toolbar the keys do not navigate',
    ui(async () => {
      await freshLog();
      const before = await editorWithHistory();
      await showLogTab(app);
      await until('the log to be in front', async () => /^Log: /.test((await activeTab()) ?? ''));
      const [a, b, c] = ['Filler 30', 'Filler 29', 'Filler 28'].map((subject) =>
        commitOf(repo, subject),
      );
      for (const hash of [a, b, c]) await log.clickCommit(hash);
      await until('the third commit', async () => (await log.selected())[0] === c);
      await log.click('#search');
      assert.equal(await log.run((doc) => doc.activeElement?.id), 'search');

      // The keys reach the view as messages of the extension, a moment after the key press. They are
      // counted, so that the checks below start only after the view has seen (and ignored) them.
      await log.run((doc) => {
        const win = doc.defaultView;
        win.__navigateMessages = 0;
        win.addEventListener('message', (event) => {
          if (event.data?.type === 'navigateHistory') win.__navigateMessages++;
        });
      });
      await app.press('Alt+ArrowLeft');
      await app.press('Alt+ArrowRight');
      await app.press('Alt+ArrowLeft');
      await until(
        'the view to have received the three keys',
        async () => (await log.run((doc) => doc.defaultView.__navigateMessages)) === 3,
      );
      assert.deepEqual(await log.selected(), [c], 'the selection did not move in the text field');

      // From the list the same key goes one step back: from the third commit to the second one.
      await log.run((doc) => doc.getElementById('list').focus());
      await app.press('Alt+ArrowLeft');
      await until('one step back in the list', async () => (await log.selected())[0] === b);
      assert.match((await activeTab()) ?? '', /^Log: /, 'the log is still the active editor');
      assert.equal(await cursorOfEditor(), before, 'the cursor of the other editor did not move');
    }),
  );
});

describe('"Go to…"', () => {
  /** Asks "Go to…" for a text, as typed into the quick pick. */
  async function goTo(text) {
    await log.click('#go-to');
    await app.quickInput(/^Go to a commit$/);
    await app.typeInput(text);
    await until('the typed text to be the first choice', async () => {
      const [first] = await app.pickRows();
      return first.label === text && first.description === 'Go to this commit';
    });
    await app.press('Enter');
    await until(
      'the quick pick to close',
      async () =>
        (await app.workbench.texts('.quick-input-widget .quick-input-box input')).length === 0,
    );
  }

  /** Selects another commit first, so that going to the wanted one is a change. */
  async function startAway(wanted) {
    const other = commitOf(
      repo,
      wanted === commitOf(repo, 'Filler 29') ? 'Filler 28' : 'Filler 29',
    );
    await pick(other);
    await selectedIs(other, 'the starting commit');
  }

  test(
    'a full hash, a prefix, a tag, a branch and HEAD select the commit',
    ui(async () => {
      const cases = [
        ['a full hash', commitOf(repo, 'Initial commit'), (hash) => hash],
        ['a prefix', commitOf(repo, 'Add binary file'), (hash) => hash.slice(0, 9)],
        ['the tag v1.0', git(repo, 'rev-parse', 'v1.0^{commit}'), () => 'v1.0'],
        ['the tag v0.1', git(repo, 'rev-parse', 'v0.1'), () => 'v0.1'],
        ['the branch main', git(repo, 'rev-parse', 'main'), () => 'main'],
        ['the branch feature', git(repo, 'rev-parse', 'feature'), () => 'feature'],
      ];
      for (const [what, hash, text] of cases) {
        await startAway(hash);
        await goTo(text(hash));
        await selectedIs(hash, `${what} to be selected`);
      }

      // HEAD and main are different here.
      git(repo, 'checkout', '-q', 'feature');
      await reloadLog(log);
      const head = git(repo, 'rev-parse', 'HEAD');
      assert.notEqual(head, git(repo, 'rev-parse', 'main'));
      await startAway(head);
      await goTo('HEAD');
      await selectedIs(head, 'HEAD to be selected');
      await startAway(git(repo, 'rev-parse', 'main'));
      await goTo('main');
      await selectedIs(git(repo, 'rev-parse', 'main'), 'main to be selected while feature is HEAD');
    }),
  );

  test(
    'an unknown name says so and keeps the list and the selection',
    ui(async () => {
      const kept = commitOf(repo, 'Filler 25');
      await pick(kept);
      await selectedIs(kept, 'the commit before');
      const list = (await readList(log)).hashes;
      await app.clearNotifications();
      await goTo('no-such-branch');
      await app.notification(/^"no-such-branch" is not a commit of this repository\.$/);
      assert.deepEqual((await readList(log)).hashes, list, 'the list');
      assert.deepEqual(await log.selected(), [kept], 'the selection');
    }),
  );

  test(
    'with a filter that leaves the commit out, "Go to…" says that it is not part of the list',
    ui(async () => {
      // Only the commits that lead to `feature`: the second root is not among them.
      const feature = git(repo, 'rev-parse', 'feature');
      await pick(feature);
      await openBadgeMenu(log, feature, 'feature');
      await log.chooseMenu('Show log of feature');
      await listIs(
        log,
        gitHashes(repo, '--topo-order', 'refs/heads/feature'),
        'the log of feature',
      );
      const list = (await readList(log)).hashes;
      const out = commitOf(repo, 'Docs: own root');
      assert.ok(!list.includes(out));
      await app.clearNotifications();
      await goTo(out);
      await app.notification(
        new RegExp(
          `^Commit ${out.slice(0, 7)} is not part of the list with the current filter and view options\\.$`,
        ),
      );
      assert.deepEqual((await readList(log)).hashes, list, 'the list');
    }),
  );
});

describe('pasting a hash', () => {
  test(
    'with the list focused it selects that commit',
    ui(async () => {
      const wanted = commitOf(repo, 'Initial commit');
      const other = commitOf(repo, 'Filler 29');
      if (hasClipboardTool()) writeClipboard('not a hash');
      await pick(wanted);
      await log.openCommitMenu(wanted);
      await log.chooseMenu('Copy hash');
      await until('the hash on the clipboard', async () =>
        hasClipboardTool() ? readClipboard() === wanted : (await app.clipboardText()) === wanted,
      );
      await pick(other);
      await selectedIs(other, 'the other commit');
      const pasted = hasClipboardTool() ? readClipboard() : await app.clipboardText();
      assert.equal(pasted, wanted);
      // A key press that is sent through DevTools does not become a paste event in a page whose
      // focus is not in a text field (the browser does that for a real key press), so the event
      // is made here: a real "paste" event on the focused list, with the text of the clipboard.
      const paste = (text) =>
        log.run((doc, content) => {
          const win = doc.defaultView;
          const list = doc.getElementById('list');
          list.focus();
          const data = new win.DataTransfer();
          data.setData('text/plain', content);
          list.dispatchEvent(
            new win.ClipboardEvent('paste', {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            }),
          );
          return doc.activeElement?.id;
        }, text);
      assert.equal(await paste(pasted), 'list');
      await selectedIs(wanted, 'the pasted commit to be selected');

      // An abbreviated hash with a line break after it does the same.
      const second = commitOf(repo, 'Add binary file');
      await pick(other);
      await selectedIs(other, 'the other commit again');
      await paste(`${second.slice(0, 10)}\n`);
      await selectedIs(second, 'the commit of the pasted prefix to be selected');
    }),
  );
});

describe('"Contained in"', () => {
  /** Shows the branches, remote branches and tags of the commit and returns them by group. */
  async function containedIn(hash) {
    await pick(hash);
    await log.click('#commit-info a.detail-link', 'Show');
    const groups = await until('the groups of "Contained in"', () =>
      log.run((doc) => {
        const row = [...doc.querySelectorAll('#commit-info .detail-field')].find(
          (field) => field.querySelector('.detail-label')?.textContent === 'Contained in',
        );
        const value = row?.lastElementChild;
        if (value === undefined || value.querySelector('a') !== null) return false;
        if (/Loading/.test(value.textContent)) return false;
        const found = [...value.querySelectorAll('div')].map((div) => div.textContent);
        return found.length > 0 ? found : [value.textContent];
      }),
    );
    const result = {};
    for (const line of groups) {
      const [title, names] = line.split(': ');
      result[title] = names === undefined ? [] : names.split(', ').sort();
    }
    return result;
  }

  const lines = (...args) =>
    gitRaw(repo, ...args)
      .split('\n')
      .filter(Boolean)
      .sort();

  test(
    'lists branches, remote branches and tags; for v0.1 it names main',
    ui(async () => {
      for (const [what, hash] of [
        ['the commit of v0.1', git(repo, 'rev-parse', 'v0.1')],
        ['a commit only in docs', commitOf(repo, 'Docs: extended')],
        ['a commit after v1.0', commitOf(repo, 'Rename app.txt to main.txt')],
        ['a commit on no tag or remote', git(repo, 'rev-parse', 'HEAD')],
      ]) {
        const expected = {};
        const branches = lines('branch', '--contains', hash, '--format=%(refname:short)');
        const remotes = lines('branch', '-r', '--contains', hash, '--format=%(refname:short)');
        const tags = lines('tag', '--contains', hash);
        if (branches.length > 0) expected.Branches = branches;
        if (remotes.length > 0) expected['Remote branches'] = remotes;
        if (tags.length > 0) expected.Tags = tags;
        if (Object.keys(expected).length === 0) expected['No branch or tag'] = [];
        assert.deepEqual(await containedIn(hash), expected, what);
      }
      const v01 = await (async () => containedIn(git(repo, 'rev-parse', 'v0.1')))();
      assert.ok(v01.Branches.includes('main'), JSON.stringify(v01));
      assert.ok(v01.Tags.includes('v0.1') && v01['Remote branches'].includes('origin/main'));
    }),
  );
});

describe('"Copy message" and "Copy commit info"', () => {
  /** The text of "Copy commit info" for one commit, built from the output of Git. */
  function info(hash) {
    const [name, email, time] = gitRaw(repo, 'show', '-s', '--format=%an%n%ae%n%at', hash)
      .trim()
      .split('\n');
    const parents = parentsOf(hash);
    const range =
      parents.length > 1 ? [parents[0], hash] : parents.length === 1 ? [hash] : ['--root', hash];
    const tokens = gitRaw(
      repo,
      'diff-tree',
      '-r',
      '-M',
      '--name-status',
      '-z',
      '--no-commit-id',
      ...range,
    )
      .split('\0')
      .filter(Boolean);
    const files = [];
    for (let i = 0; i < tokens.length;) {
      const status = tokens[i];
      if (/^[RC]/.test(status)) {
        files.push(`${status}\t${tokens[i + 1]} -> ${tokens[i + 2]}`);
        i += 3;
      } else {
        files.push(`${status}\t${tokens[i + 1]}`);
        i += 2;
      }
    }
    const date = new Date(Number(time) * 1000).toISOString().slice(0, 19).replace('T', ' ');
    return [
      `commit ${hash}`,
      `Author: ${name} <${email}>`,
      `Date:   ${date} +0000`,
      '',
      ...message(hash)
        .split('\n')
        .map((line) => (line === '' ? '' : `    ${line}`)),
      '',
      `${files.length} changed ${files.length === 1 ? 'file' : 'files'}:`,
      ...files,
    ].join('\n');
  }

  /** The message of a commit without trailing blank lines. */
  const message = (hash) => gitRaw(repo, 'show', '-s', '--format=%B', hash).replace(/\s+$/, '');

  async function clipboardBecomes(expected, what) {
    let last;
    try {
      await until(what, () => (last = readClipboard()) === expected);
    } catch {
      assert.equal(last, expected, what);
      throw new Error(`${what} did not settle`);
    }
  }

  /** Copies with an entry of the menu of a commit and waits until the clipboard has the text. */
  async function copy(entry, hash, expected, what) {
    writeClipboard(`sentinel for ${what}`);
    await log.openCommitMenu(hash);
    await log.chooseMenu(entry);
    await clipboardBecomes(expected, what);
  }

  test(
    'one commit: the full message without trailing blank lines, and the commit info',
    needsClipboard,
    ui(async () => {
      const long = git(repo, 'log', '--all', '--format=%H', '--grep=^Multi-line subject');
      const rename = commitOf(repo, 'Rename app.txt to main.txt');
      for (const hash of [long, rename]) {
        await pick(hash);
        await copy('Copy message', hash, message(hash), `the message of ${hash.slice(0, 7)}`);
        await copy('Copy commit info', hash, info(hash), `the info of ${hash.slice(0, 7)}`);
      }
      assert.match(info(rename), /\nR100\tsrc\/app\.txt -> src\/main\.txt$/);
      assert.match(info(long), /\n {8}indented line\n\n1 changed file:\nA\tmulti\.txt$/);
    }),
  );

  test(
    'two selected commits: both are copied, with a blank line or a line of dashes between them',
    needsClipboard,
    ui(async () => {
      const first = commitOf(repo, 'Rename app.txt to main.txt');
      const second = commitOf(repo, 'Octopus merge of octo-a and octo-b');
      await pick(first);
      await pick(second, { modifiers: ['Mod'] });
      await until('both commits to be selected', async () => (await log.selected()).length === 2);
      // The copy follows the order of the selection.
      const order = [first, second];
      await copy(
        'Copy message',
        second,
        order.map(message).join('\n\n'),
        'the messages of two commits',
      );
      await copy(
        'Copy commit info',
        second,
        order.map(info).join(`\n\n${'-'.repeat(40)}\n\n`),
        'the info of two commits',
      );
    }),
  );
});
