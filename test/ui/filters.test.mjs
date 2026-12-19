// The filters of the toolbar with the real controls (ACCEPTANCE iteration 3, section 1; SPEC F9):
// the branch filter and its ranges, "Show log of <ref>", the date range, the search and how they
// combine. Every list is compared with what the `git log` of the item prints.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  chooseOption,
  clearDay,
  commitDated,
  filterBarState,
  gitHashes,
  listIs,
  openRefPicker,
  readList,
  setToggle,
  showRow,
  typeDay,
  typeSearch,
} from './controls.mjs';
import { createSandbox, git, launch, until, withScreenshot } from './driver.mjs';
import { commitOf, openBadgeMenu } from './helpers.mjs';

const sandbox = createSandbox();
let app;
let log;
let repo;
let everything;
const ui = (body) => withScreenshot(() => app, body);

/** The commits of the preparation on distinct local days, near midnight and at noon. */
const SUBJECTS = {
  late13: 'alpha 13th late',
  early14: 'alpha 14th early',
  noon15: 'beta 15th noon',
  late16: 'alpha 16th late',
  early17: 'alpha 17th early',
};

before(async () => {
  repo = sandbox.repo();
  // Commits on five days (local time, so that the test does not depend on the time zone). Two of
  // them lie one minute from midnight: the first and the last day of a range must include them.
  commitDated(repo, SUBJECTS.late13, '2025-01-13T23:59:30');
  commitDated(repo, SUBJECTS.early14, '2025-01-14T00:00:30');
  commitDated(repo, SUBJECTS.noon15, '2025-01-15T12:00:00');
  commitDated(repo, SUBJECTS.late16, '2025-01-16T23:59:30');
  commitDated(repo, SUBJECTS.early17, '2025-01-17T00:00:30');
  git(repo, 'switch', '-q', 'feature');
  commitDated(repo, 'alpha feature 15th', '2025-01-15T12:00:00');
  commitDated(repo, 'beta feature 15th', '2025-01-15T12:30:00');
  commitDated(repo, 'alpha feature 20th', '2025-01-20T12:00:00');
  git(repo, 'switch', '-q', 'main');
  app = await launch(sandbox, repo);
  log = await app.openLog();
  everything = (await readList(log)).hashes;
});

beforeEach(async () => {
  await app.dismiss(log);
  const state = await filterBarState(log);
  if (!state.clearDisabled) await log.click('#clear-filters');
  await until('the filter bar to be reset', async () => {
    const reset = await filterBarState(log);
    return (
      reset.scope === 'all' &&
      reset.clearDisabled &&
      reset.since === '' &&
      reset.until === '' &&
      reset.search === '' &&
      reset.searchField === 'message' &&
      !reset.regex &&
      !reset.matchCase
    );
  });
  await listIs(log, everything, 'all branches');
});

after(async () => {
  await app?.stop();
  sandbox.dispose();
});

/** The titles of the groups and the labels of the rows of the open ref picker. */
function pickerContent() {
  return app.workbench.run((doc) => {
    const groups = [];
    const labels = [];
    for (const row of doc.querySelectorAll('.quick-input-list .monaco-list-row')) {
      if (row.getBoundingClientRect().height === 0) continue;
      const title = row.querySelector('.quick-input-list-separator')?.textContent.trim();
      if (title) groups.push(title);
      labels.push(row.querySelector('.label-name')?.textContent.trim());
    }
    return { groups, labels };
  });
}

/** Picks the two refs in "Select…" and waits for the mode list. */
async function selectTwo(first, second) {
  await openRefPicker(log);
  await app.toggleRow(first);
  await app.toggleRow(second);
  await app.acceptPick();
  await until('the mode list', async () => !(await filterBarState(log)).rangeHidden);
}

describe('the branch filter', () => {
  test(
    '"Select…" lists local branches, remote branches and tags; two refs give the modes and the swap button',
    ui(async () => {
      await openRefPicker(log);
      const { groups, labels } = await pickerContent();
      const names = (...patterns) =>
        git(repo, 'for-each-ref', '--format=%(refname:short)', ...patterns)
          .split('\n')
          .filter((name) => name !== '' && !name.endsWith('/HEAD'));
      assert.deepEqual(groups, ['Local branches', 'Remote branches', 'Tags']);
      assert.deepEqual(labels, [
        ...names('refs/heads').sort(),
        ...names('refs/remotes').sort(),
        ...names('refs/tags').sort(),
      ]);
      assert.deepEqual(labels.slice(0, 5), ['docs', 'feature', 'main', 'octo-a', 'octo-b']);
      assert.ok(labels.includes('origin/main') && labels.includes('v1.0'));

      await app.toggleRow('feature');
      await app.toggleRow('main');
      await app.acceptPick();
      const shown = await until('the mode list', async () => {
        const state = await filterBarState(log);
        return !state.rangeHidden && state;
      });
      assert.equal(shown.scope, 'refs');
      assert.equal(shown.scopeText, 'feature, main');
      assert.deepEqual(shown.rangeOptions, ['feature and main', 'feature..main', 'feature...main']);
      assert.equal(shown.range, 'both');
      assert.equal(shown.swapHidden, false);
      await listIs(log, gitHashes(repo, '--topo-order', 'feature', 'main'), 'feature and main');

      await log.click('#swap');
      await until('the swapped modes', async () =>
        (await filterBarState(log)).rangeOptions.includes('main..feature'),
      );
      assert.deepEqual((await filterBarState(log)).rangeOptions, [
        'main and feature',
        'main..feature',
        'main...feature',
      ]);
      await listIs(log, gitHashes(repo, '--topo-order', 'main', 'feature'), 'main and feature');
    }),
  );

  test(
    'feature..main and main...feature show the commits of git log, and no graph',
    ui(async () => {
      await selectTwo('feature', 'main');
      assert.equal((await readList(log)).graph, true, 'the graph of "feature and main"');

      await chooseOption(log, 'range', 'feature..', 'exclude');
      const exclude = await listIs(
        log,
        gitHashes(repo, '--topo-order', 'feature..main'),
        'feature..main',
      );
      assert.equal(exclude.graph, false, 'no graph for feature..main');
      assert.ok(exclude.hashes.length > 0 && exclude.hashes.length < everything.length);

      // Swapped, A is main: the mode list then names main...feature.
      await log.click('#swap');
      await until('the swapped modes', async () =>
        (await filterBarState(log)).rangeOptions.includes('main...feature'),
      );
      await chooseOption(log, 'range', 'main...', 'symmetric');
      const symmetric = await listIs(
        log,
        gitHashes(repo, '--topo-order', 'main...feature'),
        'main...feature',
      );
      assert.equal(symmetric.graph, false, 'no graph for main...feature');
      // Neither a commit that both have nor one of the others.
      assert.ok(!symmetric.hashes.includes(git(repo, 'rev-parse', 'v0.1')));

      await chooseOption(log, 'range', 'main and', 'both');
      const both = await listIs(log, gitHashes(repo, '--topo-order', 'main', 'feature'), 'both');
      assert.equal(both.graph, true, 'the graph is back with "both"');
    }),
  );

  test(
    '"Show log of <ref>" on a branch, a tag and a remote badge limits the list to that ref',
    ui(async () => {
      for (const [name, full] of [
        ['feature', 'refs/heads/feature'],
        ['v0.1', 'refs/tags/v0.1'],
        ['origin/main', 'refs/remotes/origin/main'],
      ]) {
        const hash = git(repo, 'rev-parse', `${full}^{commit}`);
        await showRow(log, hash);
        const entries = await openBadgeMenu(log, hash, name);
        assert.equal(entries[0].label, `Show log of ${name}`, JSON.stringify(entries));
        await log.chooseMenu(`Show log of ${name}`);
        const state = await until('the scope to name the ref', async () => {
          const shown = await filterBarState(log);
          return shown.scope === 'refs' && shown;
        });
        assert.equal(state.scopeText, name);
        const limited = await listIs(log, gitHashes(repo, '--topo-order', full), `log of ${name}`);
        assert.ok(limited.hashes.length < everything.length, name);
        await log.click('#clear-filters');
        await listIs(log, everything, 'all branches');
      }
    }),
  );
});

describe('the date range', () => {
  /** `git log` of the list "All branches" between two local times; either may be left out. */
  const between = (since, until) =>
    gitHashes(
      repo,
      '--all',
      '--topo-order',
      ...(since === undefined ? [] : [`--since-as-filter=${since}`]),
      ...(until === undefined ? [] : [`--until=${until}`]),
    );
  const sorted = (subjects) => [...subjects].sort();

  test(
    '"From" and "To": the first and the last day are included, and one of them alone works',
    ui(async () => {
      await typeDay(log, 'since', '2025-01-14');
      await typeDay(log, 'until', '2025-01-16');
      // 00:00:30 of the first day and 23:59:30 of the last day are inside, the commits one minute
      // before and after are not.
      const inside = await listIs(
        log,
        between('2025-01-14 00:00:00', '2025-01-16 23:59:59'),
        '14 to 16 January',
      );
      assert.deepEqual(
        sorted(inside.subjects),
        sorted([
          SUBJECTS.early14,
          SUBJECTS.noon15,
          SUBJECTS.late16,
          'alpha feature 15th',
          'beta feature 15th',
        ]),
      );
      assert.equal(inside.graph, false, 'no graph with a date range');

      await clearDay(log, 'until');
      await typeDay(log, 'since', '2025-01-16');
      const fromOnly = await listIs(log, between('2025-01-16 00:00:00'), 'from 16 January');
      assert.deepEqual(
        sorted(fromOnly.subjects),
        sorted([SUBJECTS.late16, SUBJECTS.early17, 'alpha feature 20th']),
      );

      await clearDay(log, 'since');
      await typeDay(log, 'until', '2025-01-13');
      const toOnly = await listIs(log, between(undefined, '2025-01-13 23:59:59'), 'to 13 January');
      assert.equal(toOnly.hashes.length, everything.length - 7);
      assert.ok(toOnly.subjects.includes(SUBJECTS.late13));
      assert.ok(!toOnly.subjects.includes(SUBJECTS.early14));
    }),
  );

  test(
    'a "To" before "From" is marked and not applied; a range without commits says that filters are active',
    ui(async () => {
      // "From" first, so that the list is the one of a valid range when "To" is typed.
      await typeDay(log, 'since', '2025-01-17');
      const fromOnly = await listIs(log, between('2025-01-17 00:00:00'), 'from 17 January');
      await typeDay(log, 'until', '2025-01-13');
      const marked = await log.run((doc) =>
        [...doc.querySelectorAll('input.invalid')].map((input) => [input.id, input.title]),
      );
      assert.deepEqual(marked, [
        ['since', '"To" is before "From"'],
        ['until', '"To" is before "From"'],
      ]);
      // Nothing was sent: the list is still the one of "From" alone.
      assert.deepEqual((await readList(log)).hashes, fromOnly.hashes);

      await clearDay(log, 'until');
      await clearDay(log, 'since');
      await typeDay(log, 'since', '2030-01-01');
      const message = await until('the message of the empty list', () =>
        log.run((doc) => {
          const empty = doc.getElementById('empty');
          return !empty.hidden && empty.textContent;
        }),
      );
      assert.equal(
        message,
        'No commits match the active filters: date range. "Clear" removes the filters.',
      );
      assert.equal(await log.run((doc) => doc.getElementById('status').textContent), 'No commits');
    }),
  );
});

describe('the search', () => {
  /** Commits whose message matches, from `git log` with the same flags, newest first. */
  const grep = (...flags) => gitHashes(repo, '--all', '--topo-order', ...flags);

  test(
    'several words must all occur; "quoted words" are one term',
    ui(async () => {
      await typeSearch(log, 'extended feature');
      const words = await listIs(
        log,
        grep('-i', '--all-match', '--grep=extended', '--grep=feature'),
        '"extended feature"',
      );
      assert.deepEqual(words.subjects, ['Feature: extended']);
      assert.equal(words.graph, false, 'no graph while searching');

      await typeSearch(log, '"Feature: new" file');
      const quoted = await listIs(
        log,
        grep('-i', '--all-match', '--grep=Feature: new', '--grep=file'),
        '"Feature: new" file',
      );
      assert.deepEqual(quoted.subjects, ['Feature: new file']);

      // The quotes make a difference: as one term the words are in this order, or not at all.
      await typeSearch(log, '"app.txt Rename"');
      await listIs(log, [], 'the quoted words in the wrong order');
      await typeSearch(log, 'app.txt Rename');
      const loose = await listIs(
        log,
        grep('-i', '--all-match', '--grep=app.txt', '--grep=Rename'),
        'app.txt Rename',
      );
      assert.deepEqual(loose.subjects, ['Rename app.txt to main.txt']);
    }),
  );

  test(
    '"Author" and "Committer" search those fields',
    ui(async () => {
      await chooseOption(log, 'search-field', 'Au', 'author');
      await typeSearch(log, 'Grace');
      const byGrace = await listIs(log, grep('-i', '--author=Grace'), 'author Grace');
      assert.deepEqual(byGrace.subjects, ['Feature: extended', 'Feature: new file']);

      // Grace wrote these commits, Ada committed them.
      await chooseOption(log, 'search-field', 'Co', 'committer');
      await listIs(log, grep('-i', '--committer=Grace'), 'committer Grace');
      assert.deepEqual((await readList(log)).hashes, []);
      await typeSearch(log, 'Ada');
      const byAda = await listIs(log, grep('-i', '--committer=Ada'), 'committer Ada');
      assert.ok(byAda.hashes.includes(commitOf(repo, 'Feature: extended')));
      assert.ok(!byAda.hashes.includes(commitOf(repo, SUBJECTS.late13)));

      await chooseOption(log, 'search-field', 'Au', 'author');
      await listIs(log, grep('-i', '--author=Ada'), 'author Ada');
      await typeSearch(log, 'Test');
      const dated = await listIs(log, grep('-i', '--author=Test'), 'author Test');
      assert.ok(dated.subjects.includes(SUBJECTS.late13));
    }),
  );

  test(
    '"Regex" and "Match case" change the result',
    ui(async () => {
      // Without "Regex" the text is literal: parentheses and "|" mean themselves.
      await typeSearch(log, '^(Feature|Docs):');
      await listIs(log, [], 'the literal pattern');
      await setToggle(log, 'regex', true);
      const regex = await listIs(
        log,
        grep('-i', '-E', '--grep=^(Feature|Docs):'),
        'the regular expression',
      );
      assert.deepEqual(regex.subjects.sort(), [
        'Docs: extended',
        'Docs: own root',
        'Feature: extended',
        'Feature: new file',
      ]);
      // "Match case": the pattern in lower case no longer matches.
      await typeSearch(log, '^(feature|docs):');
      await listIs(log, grep('-i', '-E', '--grep=^(feature|docs):'), 'the pattern, any case');
      await setToggle(log, 'match-case', true);
      await listIs(log, [], 'the pattern, matching case');

      await setToggle(log, 'regex', false);
      await typeSearch(log, 'feature');
      const exact = await listIs(log, grep('--grep=feature'), '"feature", matching case');
      assert.ok(exact.subjects.includes("Merge branch 'feature'"));
      assert.ok(!exact.subjects.includes('Feature: new file'));
      await setToggle(log, 'match-case', false);
      const loose = await listIs(log, grep('-i', '--grep=feature'), '"feature", any case');
      assert.ok(loose.hashes.length > exact.hashes.length);
      assert.ok(loose.subjects.includes('Feature: new file'));
    }),
  );

  test(
    '"author:Grace" and a hash prefix still work',
    ui(async () => {
      await typeSearch(log, 'author:Grace');
      const author = await listIs(log, grep('-i', '--author=Grace'), 'author:Grace');
      assert.deepEqual(author.subjects, ['Feature: extended', 'Feature: new file']);

      const hash = commitOf(repo, 'Extend app.txt');
      await typeSearch(log, hash.slice(0, 8));
      const found = await listIs(log, [hash], `the prefix ${hash.slice(0, 8)}`);
      assert.deepEqual(found.subjects, ['Extend app.txt']);
    }),
  );
});

describe('combining and clearing', () => {
  test(
    'a branch, a date range and a search together show the intersection',
    ui(async () => {
      await openRefPicker(log);
      await app.toggleRow('feature');
      await app.acceptPick();
      const onFeature = await listIs(log, gitHashes(repo, '--topo-order', 'feature'), 'feature');
      assert.equal((await filterBarState(log)).rangeHidden, true, 'one ref has no modes');

      await typeDay(log, 'since', '2025-01-14');
      await typeDay(log, 'until', '2025-01-16');
      const dateFilter = ['--since-as-filter=2025-01-14 00:00:00', '--until=2025-01-16 23:59:59'];
      const inRange = await listIs(
        log,
        gitHashes(repo, '--topo-order', 'feature', ...dateFilter),
        'feature in the range',
      );
      assert.deepEqual(inRange.subjects.sort(), ['alpha feature 15th', 'beta feature 15th']);

      await typeSearch(log, 'alpha');
      const all = await listIs(
        log,
        gitHashes(repo, '--topo-order', 'feature', ...dateFilter, '-i', '--grep=alpha'),
        'feature, the range and "alpha"',
      );
      assert.deepEqual(all.subjects, ['alpha feature 15th']);
      // Each filter alone shows more: this is an intersection, not the last filter.
      assert.ok(onFeature.hashes.length > inRange.hashes.length);
      assert.ok(inRange.hashes.length > all.hashes.length);
    }),
  );

  test(
    '"Clear" resets all filters, and a new view starts without them',
    ui(async () => {
      await chooseOption(log, 'scope', 'Cur', 'current');
      await typeDay(log, 'since', '2025-01-14');
      await typeDay(log, 'until', '2025-01-16');
      await chooseOption(log, 'search-field', 'Au', 'author');
      await setToggle(log, 'regex', true);
      await setToggle(log, 'match-case', true);
      await typeSearch(log, 'Test');
      const filtered = await filterBarState(log);
      assert.equal(filtered.clearDisabled, false);
      assert.equal(filtered.scope, 'current');
      await listIs(
        log,
        gitHashes(
          repo,
          '--topo-order',
          '--since-as-filter=2025-01-14 00:00:00',
          '--until=2025-01-16 23:59:59',
          '-E',
          '--author=Test',
        ),
        'all filters together',
      );

      await log.click('#clear-filters');
      await until('every control to be reset', async () => {
        const state = await filterBarState(log);
        return (
          state.scope === 'all' &&
          state.since === '' &&
          state.until === '' &&
          state.search === '' &&
          state.searchField === 'message' &&
          !state.regex &&
          !state.matchCase &&
          state.clearDisabled
        );
      });
      await listIs(log, everything, 'all branches after "Clear"');

      // Filters are not saved when the view closes.
      await chooseOption(log, 'scope', 'Cur', 'current');
      await typeSearch(log, 'alpha');
      await typeDay(log, 'since', '2025-01-14');
      assert.equal((await filterBarState(log)).clearDisabled, false);
      await app.press('Mod+W');
      await until('the log to close', async () => (await app.findLog()) === undefined);
      log = await app.openLog();
      const reopened = await filterBarState(log);
      assert.equal(reopened.scope, 'all');
      assert.equal(reopened.search, '');
      assert.equal(reopened.since, '');
      assert.equal(reopened.clearDisabled, true);
      await listIs(log, everything, 'all branches in the new view');
    }),
  );
});
