// The message flow of iteration 4 (SPEC F14 to F18) in a real VS Code, on the fixture repo:
// `commitAction`, `tagAction`, `operationAction`, the `operation` message, the reload after an
// action and the trust gating. A test cannot answer a QuickPick or a modal warning, so the test
// host asks `TestApi.dialogs` instead, which the tests script (see `ScriptedDialogs`). The
// dialog texts and the Git calls in detail are covered by test/unit/actionController.test.ts and
// the tests of the core classes; the real mouse and menus are in docs/ACCEPTANCE.md.
//
// The fixture repo is the workspace, so every test works on a branch of its own (`it4-…`) and
// `restore` puts the fixture back.
import * as assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { OperationInfo, ToHost } from '../../src/shared/protocol';
import type { RecordedPanel, TestApi } from '../../src/vscode/testApi';
import {
  closeAllEditors,
  git,
  loadedHashes,
  outside,
  postedCommits,
  repo,
  testApi,
  waitFor,
} from './helpers';

const REMOTE = 'it4remote';
// On Windows a removed remote can stay locked for a while; then the next one gets a new name.
let remotePath = join(repo, '..', 'it4-remote.git');
let remoteCount = 0;

const rev = (name: string, cwd = repo) => git(cwd, 'rev-parse', `${name}^{commit}`).trim();
const subject = (name = 'HEAD') => git(repo, 'log', '-1', '--format=%s', name).trim();
/** The commit a tag points to, or `undefined` if there is no such tag. */
const tagTarget = (name: string) =>
  git(repo, 'tag', '--list', name).trim() === '' ? undefined : rev(name);
const status = () => git(repo, 'status', '--porcelain').trim();
const gitDir = () => git(repo, 'rev-parse', '--absolute-git-dir').trim();
/** The object a ref of the bare remote points to, or `undefined`. */
const remoteTag = (name: string) =>
  git(repo, 'ls-remote', '--tags', remotePath, `refs/tags/${name}`).split('\t')[0] || undefined;

/** Lets a wrongly started action happen: a test cannot wait for something that must not occur. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 1_000));

suite('Cherry-pick, revert, reset, tags', () => {
  let api: TestApi;
  let main: string;
  let dialogs: TestApi['dialogs'];

  suiteSetup(async () => {
    api = await testApi();
    dialogs = api.dialogs;
    main = rev('main');
    // The extension host has no global Git configuration (.vscode-test.mjs).
    git(repo, 'config', 'user.name', 'Ada Lovelace');
    git(repo, 'config', 'user.email', 'ada@example.com');
  });

  suiteTeardown(async () => {
    await closeAllEditors();
    restore();
    git(repo, 'config', '--unset', 'user.name');
    git(repo, 'config', '--unset', 'user.email');
  });

  /** Puts the fixture back: no operation, tree, branch, tags, remote and stash as before. */
  function restore(): void {
    for (const abort of ['cherry-pick', 'revert']) {
      try {
        git(repo, abort, '--abort');
      } catch {
        // None in progress.
      }
    }
    git(repo, 'reset', '-q', '--hard');
    git(repo, 'clean', '-fdq');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'reset', '-q', '--hard', main);
    const lines = (...args: string[]) =>
      git(repo, ...args)
        .split('\n')
        .filter((l) => l !== '');
    for (const branch of lines('for-each-ref', '--format=%(refname:short)', 'refs/heads/it4-*')) {
      git(repo, 'branch', '-q', '-D', branch);
    }
    for (const tag of lines('tag', '--list', 'it4-*')) {
      git(repo, 'tag', '-d', tag);
    }
    git(repo, 'stash', 'clear');
    if (lines('remote').includes(REMOTE)) {
      git(repo, 'remote', 'remove', REMOTE);
    }
    // Best effort: a leftover directory is in the temp folder and has its own name next time.
    try {
      rmSync(remotePath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Windows may still hold a file of the fixture remote; addRemote then picks another name.
    }
  }

  setup(async () => {
    await closeAllEditors();
    dialogs.answers.length = 0;
    dialogs.clicks.length = 0;
    dialogs.asked.length = 0;
    dialogs.notifications.length = 0;
    dialogs.scm = 0;
  });

  teardown(restore);

  async function open(command = 'historian.showLog', ...args: unknown[]): Promise<RecordedPanel> {
    const count = api.panels.length;
    await vscode.commands.executeCommand(command, ...args);
    const panel = api.panels[count];
    assert.ok(panel, 'no new panel');
    await loadedHashes(panel);
    return panel;
  }

  /** A branch at `at`, checked out, and a view of the repository. */
  async function onBranch(name: string, at: string): Promise<RecordedPanel> {
    git(repo, 'switch', '-q', '-c', name, at);
    return open();
  }

  function addRemote(): void {
    remotePath = join(repo, '..', 'it4-remote.git');
    if (existsSync(remotePath)) {
      remotePath = join(repo, '..', `it4-remote-${++remoteCount}.git`);
    }
    git(repo, 'clone', '-q', '--bare', repo, remotePath);
    git(repo, 'remote', 'add', REMOTE, remotePath);
  }

  /** The operations announced to the view after `from` messages, the latest last. */
  const operations = (panel: RecordedPanel, from = 0): (OperationInfo | undefined)[] =>
    panel.posted
      .slice(from)
      .flatMap(({ message }) => (message.type === 'operation' ? [message.operation] : []));

  /** Waits for an `operation` message after `from` that satisfies `expected`; returns it. */
  async function operationAfter(
    panel: RecordedPanel,
    from: number,
    expected: (operation: OperationInfo | undefined) => boolean,
    what: string,
  ): Promise<OperationInfo | undefined> {
    return waitFor(what, () => {
      const found = operations(panel, from).filter(expected);
      return found.length > 0 ? { operation: found[found.length - 1] } : undefined;
    }).then((result) => result.operation);
  }

  const errors = () => dialogs.notifications.filter((n) => n.kind === 'error');
  const infos = () => dialogs.notifications.filter((n) => n.kind === 'info');
  const shown = (panel: RecordedPanel, hash: string) =>
    postedCommits(panel).some((commit) => commit.hash === hash);

  /** The conflicting cherry-pick of "Feature: extended" onto v0.1 (it lacks `feature.txt`). */
  async function stoppedCherryPick(name: string): Promise<{ panel: RecordedPanel; head: string }> {
    const head = rev('v0.1');
    const panel = await onBranch(name, head);
    const from = panel.posted.length;
    dialogs.answers.push('Commit');
    panel.send({ type: 'commitAction', action: 'cherryPick', hashes: [rev('feature')] });
    await operationAfter(panel, from, (o) => o?.kind === 'cherry-pick', 'the operation bar');
    await waitFor('the conflict message', () => errors().at(-1)?.buttons.length);
    return { panel, head };
  }

  test('the view names the current branch and shows no operation (SPEC F14.1, F16.1)', async () => {
    const panel = await open();
    const state = await waitFor('the repository state', () =>
      panel.posted.map(({ message }) => message).find((m) => m.type === 'repoState'),
    );
    assert.equal(state.currentBranch, 'main');
    await waitFor('the operation message', () => operations(panel).length > 0);
    assert.equal(operations(panel).at(-1), undefined);
  });

  test('cherry-pick offers the three modes, records the origin and reloads (SPEC F14.1, F14.2)', async () => {
    const base = rev('v0.1');
    const panel = await onBranch('it4-pick', base);
    const picked = rev('feature~1'); // "Feature: new file", adds feature.txt
    dialogs.answers.push('Commit and record the origin');
    panel.send({ type: 'commitAction', action: 'cherryPick', hashes: [picked] });

    const head = await waitFor('the new commit', () => {
      const now = rev('HEAD');
      return now !== base && now;
    });
    assert.equal(rev('HEAD~1'), base);
    assert.equal(subject(), 'Feature: new file');
    assert.match(
      git(repo, 'log', '-1', '--format=%B').trim(),
      new RegExp(`\\(cherry picked from commit ${picked}\\)`),
    );
    // The pick said where and what, and offered the three modes.
    assert.deepEqual(
      dialogs.asked.map((d) => d.kind),
      ['pick'],
    );
    assert.match(dialogs.asked[0]?.title ?? '', /Cherry-pick .* onto it4-pick/);
    assert.deepEqual(dialogs.asked[0]?.labels, [
      'Commit',
      'Commit and record the origin',
      'Apply without committing',
    ]);
    // The view was reloaded and shows the new commit as the current branch.
    await waitFor('the new commit in the view', () => shown(panel, head));
    assert.ok(
      postedCommits(panel).some(
        (c) => c.hash === head && c.refs.some((r) => r.name === 'it4-pick' && r.isCurrent),
      ),
    );
    assert.ok(infos().some((n) => n.message.includes('Cherry-picked')));
  });

  test('a commit that is already part of the branch is not applied (SPEC F14.4)', async () => {
    const panel = await onBranch('it4-pick', main);
    panel.send({ type: 'commitAction', action: 'cherryPick', hashes: [rev('feature~1')] });
    await waitFor('the message', () => infos().length > 0);
    assert.match(infos()[0]?.message ?? '', /already part of it4-pick/);
    assert.deepEqual(dialogs.asked, []);
    assert.equal(rev('HEAD'), main);
  });

  test('a conflicting cherry-pick is resolved and continued from the log (acceptance 1, SPEC F16)', async () => {
    const { panel, head } = await stoppedCherryPick('it4-conflict');
    // The bar: a cherry-pick with one unresolved file; the message offers the buttons of F16.2.
    assert.deepEqual(operations(panel).at(-1), { kind: 'cherry-pick', unresolved: 1 });
    assert.deepEqual(errors().at(-1)?.buttons, [
      'Open Source Control',
      'Continue',
      'Skip',
      'Abort',
    ]);

    // "Continue" refuses while the file is unresolved, and the operation stays.
    const before = errors().length;
    let from = panel.posted.length;
    panel.send({ type: 'operationAction', action: 'continue' });
    await waitFor('the refusal', () => errors().length > before);
    assert.match(errors().at(-1)?.message ?? '', /feature\.txt/);
    assert.equal(rev('HEAD'), head);
    await operationAfter(panel, from, (o) => o?.unresolved === 1, 'the bar after the refusal');

    // Resolved in "Source Control" (here: written and staged), "Continue" keeps the message.
    writeFileSync(join(repo, 'feature.txt'), 'Feature\nmore\n');
    git(repo, 'add', '--', 'feature.txt');
    from = panel.posted.length;
    panel.send({ type: 'operationAction', action: 'continue' });
    await operationAfter(panel, from, (o) => o === undefined, 'the bar to go away');
    assert.equal(subject(), 'Feature: extended');
    assert.equal(rev('HEAD~1'), head);
    assert.equal(status(), '');
    assert.ok(!existsSync(join(gitDir(), 'CHERRY_PICK_HEAD')));
    assert.ok(infos().some((n) => n.message.includes('is complete')));
  });

  test('"Abort" asks first and returns to HEAD and working tree before (acceptance 1, SPEC F16.2)', async () => {
    const { panel, head } = await stoppedCherryPick('it4-abort');
    // Refused: nothing changes.
    panel.send({ type: 'operationAction', action: 'abort' });
    await waitFor('the confirmation', () => dialogs.asked.length === 2);
    assert.equal(dialogs.asked[1]?.kind, 'confirm');
    assert.match(dialogs.asked[1]?.title ?? '', /Abort the cherry-pick\?/);
    await quiet();
    assert.ok(existsSync(join(gitDir(), 'CHERRY_PICK_HEAD')), 'still in progress');

    dialogs.answers.push('Abort Cherry-pick');
    const from = panel.posted.length;
    panel.send({ type: 'operationAction', action: 'abort' });
    await operationAfter(panel, from, (o) => o === undefined, 'the bar to go away');
    assert.equal(rev('HEAD'), head);
    assert.equal(status(), '');
    assert.ok(!existsSync(join(gitDir(), 'CHERRY_PICK_HEAD')));
  });

  test('"Skip" leaves out the stopped commit (SPEC F16.2)', async () => {
    const { panel, head } = await stoppedCherryPick('it4-skip');
    const from = panel.posted.length;
    panel.send({ type: 'operationAction', action: 'skip' });
    await operationAfter(panel, from, (o) => o === undefined, 'the bar to go away');
    assert.equal(rev('HEAD'), head);
    assert.equal(status(), '');
  });

  test('an operation started outside shows in the bar; new actions are refused (SPEC F16.1, F16.4)', async () => {
    const head = rev('v0.1');
    git(repo, 'switch', '-q', '-c', 'it4-external', head);
    try {
      git(repo, 'cherry-pick', rev('feature'));
      assert.fail('the cherry-pick should have stopped');
    } catch (error) {
      assert.match(String(error), /exit|status|failed/i);
    }
    const panel = await open();
    // The bar is part of the first list.
    await waitFor('the operation message', () => operations(panel).length > 0);
    assert.deepEqual(operations(panel).at(-1), { kind: 'cherry-pick', unresolved: 1 });

    const actions: ToHost[] = [
      { type: 'commitAction', action: 'cherryPick', hashes: [rev('feature~1')] },
      { type: 'commitAction', action: 'revert', hashes: [rev('feature~1')] },
      { type: 'commitAction', action: 'reset', hashes: [main] },
    ];
    for (const [index, message] of actions.entries()) {
      panel.send(message);
      await waitFor('the refusal', () => errors().length > index);
      assert.match(errors()[index]?.message ?? '', /in progress/i);
    }
    assert.deepEqual(dialogs.asked, [], 'nothing was asked');
    assert.equal(rev('HEAD'), head);

    // Ended outside; "Refresh" updates the bar.
    git(repo, 'cherry-pick', '--abort');
    const from = panel.posted.length;
    panel.send({ type: 'refresh' });
    await operationAfter(panel, from, (o) => o === undefined, 'the bar to go away');
  });

  test('"Apply without committing" leaves no operation, also after a conflict (acceptance 3, SPEC F14.2, F16.3)', async () => {
    const base = rev('v0.1');
    const panel = await onBranch('it4-nocommit', base);
    let from = panel.posted.length;
    dialogs.answers.push('Apply without committing');
    panel.send({ type: 'commitAction', action: 'cherryPick', hashes: [rev('feature~1')] });
    await operationAfter(panel, from, () => true, 'the reload');
    assert.equal(rev('HEAD'), base);
    assert.equal(git(repo, 'diff', '--cached', '--name-only').trim(), 'feature.txt');
    assert.equal(operations(panel).at(-1), undefined);
    assert.ok(
      !existsSync(join(gitDir(), 'CHERRY_PICK_HEAD')) && !existsSync(join(gitDir(), 'sequencer')),
    );
    git(repo, 'reset', '-q', '--hard');

    // A conflict leaves nothing to continue or abort; the message offers "Undo".
    from = panel.posted.length;
    dialogs.answers.push('Apply without committing');
    dialogs.clicks.push('Undo');
    dialogs.answers.push('Undo'); // the confirmation after the click
    panel.send({ type: 'commitAction', action: 'cherryPick', hashes: [rev('feature')] });
    await waitFor('the message with "Undo"', () =>
      errors().some((n) => n.buttons.includes('Undo')),
    );
    assert.deepEqual(errors().at(-1)?.buttons, ['Open Source Control', 'Undo']);
    assert.ok(
      !existsSync(join(gitDir(), 'CHERRY_PICK_HEAD')) && !existsSync(join(gitDir(), 'sequencer')),
    );
    // "Undo" asked first, then restored the state before the action.
    await waitFor('the undo', () => infos().some((n) => n.message.includes('was undone')));
    assert.equal(dialogs.asked.at(-1)?.kind, 'confirm');
    assert.equal(status(), '');
    assert.equal(rev('HEAD'), base);
    assert.equal(operations(panel).at(-1), undefined);
  });

  test("revert commits with Git's message, and asks for a merge commit (SPEC F15.1 to F15.3)", async () => {
    const panel = await onBranch('it4-revert', main);
    dialogs.answers.push('Commit');
    panel.send({ type: 'commitAction', action: 'revert', hashes: [main] });
    const head = await waitFor('the revert', () => {
      const now = rev('HEAD');
      return now !== main && now;
    });
    assert.match(subject(), /^Revert "Umlauts/);
    assert.equal(rev('HEAD~1'), main);
    assert.deepEqual(dialogs.asked[0]?.labels, ['Commit', 'Apply without committing']);
    await waitFor('the view', () => shown(panel, head));

    // A merge commit: the confirmation names the first parent and the consequence.
    dialogs.asked.length = 0;
    dialogs.answers.push('Commit', 'Revert');
    panel.send({ type: 'commitAction', action: 'revert', hashes: [rev('v1.0')] });
    await waitFor('the second revert', () => rev('HEAD') !== head);
    assert.match(dialogs.asked[1]?.title ?? '', /merge commit/);
    assert.match(dialogs.asked[1]?.title ?? '', /first parent/);
    assert.match(dialogs.asked[1]?.detail ?? '', /Merging the same branch again/);
    assert.match(subject(), /^Revert "Merge branch/);
  });

  test('a revert of a commit that is not on the branch needs a confirmation (SPEC F15.4)', async () => {
    const panel = await onBranch('it4-revert', main);
    dialogs.answers.push('Commit'); // the confirmation is dismissed
    panel.send({ type: 'commitAction', action: 'revert', hashes: [rev('docs')] });
    await waitFor('the confirmation', () => dialogs.asked.length === 2);
    assert.match(dialogs.asked[1]?.title ?? '', /not part of it4-revert/);
    await quiet();
    assert.equal(rev('HEAD'), main);
    assert.equal(status(), '');
  });

  test('the reset pick lists Mixed first; a refused confirmation changes nothing (acceptance 2, SPEC F17)', async () => {
    const panel = await onBranch('it4-reset', main);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'it4 only here');
    const head = rev('HEAD');
    writeFileSync(join(repo, 'README.md'), 'edited\n');

    dialogs.answers.push('Hard'); // the confirmation is dismissed
    panel.send({ type: 'commitAction', action: 'reset', hashes: [main] });
    await waitFor('the confirmation', () => dialogs.asked.length === 2);
    assert.deepEqual(dialogs.asked[0]?.labels, ['Mixed', 'Soft', 'Hard']);
    assert.match(dialogs.asked[0]?.title ?? '', /Reset it4-reset to/);
    // It counts what is lost, names the file and offers the stash.
    const { title, detail, labels } = dialogs.asked[1] ?? {};
    assert.match(title ?? '', /\(hard\)/);
    assert.match(detail ?? '', /1 commit will no longer be reachable/);
    assert.match(detail ?? '', /1 file will lose its contents:\nREADME\.md/);
    assert.deepEqual(labels, ['Reset', 'Stash, then Reset']);
    await quiet();
    assert.equal(rev('HEAD'), head);
    assert.equal(git(repo, 'diff', '--name-only').trim(), 'README.md');

    // Confirmed: the reset happens, the notification names both commits and copies the old one.
    dialogs.answers.push('Hard', 'Reset');
    dialogs.clicks.push('Copy old hash');
    panel.send({ type: 'commitAction', action: 'reset', hashes: [main] });
    await waitFor('the reset', () => rev('HEAD') === main);
    assert.equal(status(), '');
    const note = await waitFor('the notification', () =>
      infos().find((n) => n.message.includes('Reset it4-reset (hard)')),
    );
    assert.ok(note.message.includes(head.slice(0, 8)) && note.message.includes(main.slice(0, 8)));
    assert.deepEqual(note.buttons, ['Copy old hash']);
    // The click starts after the view was reloaded; the clipboard follows.
    for (let tries = 0; tries < 100 && (await vscode.env.clipboard.readText()) !== head; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(await vscode.env.clipboard.readText(), head);
    await waitFor('the view', () => shown(panel, main));
  });

  test('"Stash, then Reset" keeps the changes in a stash (SPEC F17.3)', async () => {
    const panel = await onBranch('it4-stash', main);
    writeFileSync(join(repo, 'README.md'), 'edited\n');
    writeFileSync(join(repo, 'it4-untracked.txt'), 'new\n');
    dialogs.answers.push('Hard', 'Stash, then Reset');
    panel.send({ type: 'commitAction', action: 'reset', hashes: [rev('main~1')] });
    await waitFor('the reset', () => rev('HEAD') === rev('main~1'));
    assert.equal(status(), '');
    assert.equal(git(repo, 'stash', 'list').trim().split('\n').length, 1);
    assert.equal(git(repo, 'show', 'stash@{0}:README.md'), 'edited\n');
    assert.equal(git(repo, 'show', 'stash@{0}^3:it4-untracked.txt'), 'new\n');
  });

  test('"New tag here…" creates annotated and lightweight tags, never moves one (SPEC F18.1)', async () => {
    const panel = await open();
    const hash = rev('feature');
    const tagged = rev('v0.1');
    dialogs.answers.push('it4-annotated', 'Release candidate', 'it4-light', '');
    panel.send({ type: 'commitAction', action: 'newTag', hashes: [hash] });
    await waitFor('the annotated tag', () => tagTarget('it4-annotated') === hash);
    assert.equal(git(repo, 'cat-file', '-t', 'it4-annotated').trim(), 'tag');
    // The new badge reaches the view.
    await waitFor('the badge', () =>
      postedCommits(panel).some(
        (c) => c.hash === hash && c.refs.some((r) => r.name === 'it4-annotated'),
      ),
    );

    panel.send({ type: 'commitAction', action: 'newTag', hashes: [hash] });
    await waitFor('the lightweight tag', () => tagTarget('it4-light') === hash);
    assert.equal(git(repo, 'cat-file', '-t', 'it4-light').trim(), 'commit');
    // The action is over when the view shows the badge (one action per repository at a time).
    await waitFor('the second badge', () =>
      postedCommits(panel).some(
        (c) => c.hash === hash && c.refs.some((r) => r.name === 'it4-light'),
      ),
    );

    // An existing name is rejected while typing: nothing is created, nothing else is asked.
    dialogs.asked.length = 0;
    dialogs.notifications.length = 0;
    dialogs.answers.push('v0.1');
    panel.send({ type: 'commitAction', action: 'newTag', hashes: [rev('main')] });
    await waitFor('the rejection', () => errors().length > 0);
    assert.equal(dialogs.asked.length, 1);
    assert.equal(rev('v0.1'), tagged, 'the tag was not moved');
  });

  test('a new tag is pushed to the only remote from the notification (SPEC F18.2)', async () => {
    addRemote();
    const panel = await open();
    const hash = rev('feature');
    dialogs.answers.push('it4-new', '');
    dialogs.clicks.push(`Push to ${REMOTE}`);
    panel.send({ type: 'commitAction', action: 'newTag', hashes: [hash] });
    await waitFor('the push offer', () =>
      infos().some((n) => n.buttons.includes(`Push to ${REMOTE}`)),
    );
    await waitFor('the tag on the remote', () => remoteTag('it4-new') === hash || undefined);
  });

  test('"Push tag" never overwrites a tag that is at another object on the remote (acceptance 4, SPEC F18.2)', async () => {
    addRemote();
    git(repo, 'tag', 'it4-push', rev('feature'));
    git(repo, 'tag', 'it4-moved', rev('feature'));
    git(remotePath, 'tag', 'it4-moved', rev('docs'));
    const panel = await open();

    panel.send({
      type: 'tagAction',
      action: 'push',
      hash: rev('feature'),
      ref: { kind: 'tag', name: 'it4-push' },
    });
    await waitFor('the pushed tag', () => remoteTag('it4-push') === rev('feature') || undefined);
    assert.deepEqual(dialogs.asked, [], 'one remote: no question');

    const before = errors().length;
    panel.send({
      type: 'tagAction',
      action: 'push',
      hash: rev('feature'),
      ref: { kind: 'tag', name: 'it4-moved' },
    });
    await waitFor('the refusal', () => errors().length > before);
    assert.match(errors().at(-1)?.message ?? '', /it4-moved/);
    assert.equal(remoteTag('it4-moved'), rev('docs'), 'the tag on the remote is unchanged');
  });

  test('"Delete tag…" offers local and remote sides, the local one preselected (SPEC F18.3)', async () => {
    addRemote();
    const hash = rev('feature');
    git(repo, 'tag', 'it4-delete', hash);
    git(repo, 'push', '-q', REMOTE, 'refs/tags/it4-delete');
    const panel = await open();

    dialogs.answers.push(['local it4-delete', `it4-delete on ${REMOTE}`], 'Delete Tag');
    panel.send({
      type: 'tagAction',
      action: 'delete',
      hash,
      ref: { kind: 'tag', name: 'it4-delete' },
    });
    await waitFor('the deletion', () => remoteTag('it4-delete') === undefined);
    await waitFor('the local deletion', () => tagTarget('it4-delete') === undefined);
    assert.deepEqual(dialogs.asked[0]?.labels, [
      '[x] local it4-delete',
      `[ ] it4-delete on ${REMOTE}`,
    ]);
    assert.equal(dialogs.asked[1]?.kind, 'confirm');
    assert.match(dialogs.asked[1]?.title ?? '', new RegExp(`locally and on ${REMOTE}`));
    assert.equal(git(repo, 'tag', '--list', 'it4-delete').trim(), '');
    await waitFor(
      'the badge to go',
      () =>
        !postedCommits(panel)
          .reverse()
          .find((c) => c.hash === hash)
          ?.refs.some((r) => r.name === 'it4-delete'),
    );
  });

  test('a tag that moved on the remote after the dialog is neither deleted there nor locally (acceptance 4, SPEC F18.5)', async () => {
    addRemote();
    const hash = rev('feature');
    git(repo, 'tag', 'it4-race', hash);
    git(repo, 'push', '-q', REMOTE, 'refs/tags/it4-race');
    const panel = await open();

    dialogs.answers.push(['local it4-race', `it4-race on ${REMOTE}`], () => {
      // Somebody else moves the tag while the confirmation is open.
      git(remotePath, 'tag', '-f', 'it4-race', rev('docs'));
      return 'Delete Tag';
    });
    panel.send({
      type: 'tagAction',
      action: 'delete',
      hash,
      ref: { kind: 'tag', name: 'it4-race' },
    });
    await waitFor('the refusal', () => errors().length > 0);
    assert.equal(remoteTag('it4-race'), rev('docs'), 'the moved tag is still there');
    assert.equal(rev('it4-race'), hash, 'the local tag stays');
  });

  test('a remote that cannot be asked is named, the local side is still offered (SPEC F18.4)', async () => {
    addRemote();
    const hash = rev('feature');
    git(repo, 'tag', 'it4-offline', hash);
    git(repo, 'remote', 'set-url', REMOTE, join(repo, '..', 'it4-nowhere.git'));
    const panel = await open();

    dialogs.answers.push('preselected', 'Delete Tag');
    panel.send({
      type: 'tagAction',
      action: 'delete',
      hash,
      ref: { kind: 'tag', name: 'it4-offline' },
    });
    await waitFor('the deletion', () => git(repo, 'tag', '--list', 'it4-offline').trim() === '');
    assert.match(dialogs.asked[0]?.title ?? '', new RegExp(`could not ask ${REMOTE}`));
    assert.deepEqual(dialogs.asked[0]?.labels, ['[x] local it4-offline']);
    assert.match(dialogs.asked[1]?.detail ?? '', new RegExp(`Not asked: ${REMOTE}`));
  });

  test('messages with unknown commits, unknown badges or the same commit twice are ignored', async () => {
    const panel = await open();
    const unknown = 'a'.repeat(40);
    const head = rev('HEAD');
    const tagged = rev('v0.1');
    const messages: ToHost[] = [
      { type: 'commitAction', action: 'reset', hashes: [unknown] },
      { type: 'commitAction', action: 'cherryPick', hashes: [head, unknown] },
      { type: 'commitAction', action: 'revert', hashes: [tagged, tagged] },
      { type: 'tagAction', action: 'delete', hash: tagged, ref: { kind: 'tag', name: 'nope' } },
      { type: 'tagAction', action: 'delete', hash: head, ref: { kind: 'tag', name: 'v0.1' } },
    ];
    for (const message of messages) panel.send(message);
    await quiet();
    assert.deepEqual(dialogs.asked, []);
    assert.deepEqual(dialogs.notifications, []);
    assert.equal(rev('HEAD'), head);
    assert.equal(rev('v0.1'), tagged);
  });

  test('in a repository outside the workspace none of these actions can start (acceptance 5, SPEC G1)', async () => {
    const panel = await open('historian.showFileLog', vscode.Uri.file(outside));
    const init = panel.posted.map(({ message }) => message).find((m) => m.type === 'init');
    assert.equal(init?.canWrite, false);
    const snapshot = () =>
      git(outside, 'for-each-ref', '--format=%(refname) %(objectname)') + rev('HEAD', outside);
    const before = snapshot();
    const hash = rev('feature', outside);
    const tag = { kind: 'tag', name: 'v0.1' } as const;
    const tagged = rev('v0.1', outside);
    const messages: ToHost[] = [
      { type: 'commitAction', action: 'cherryPick', hashes: [hash] },
      { type: 'commitAction', action: 'revert', hashes: [hash] },
      { type: 'commitAction', action: 'reset', hashes: [hash] },
      { type: 'commitAction', action: 'newTag', hashes: [hash] },
      { type: 'tagAction', action: 'push', hash: tagged, ref: tag },
      { type: 'tagAction', action: 'delete', hash: tagged, ref: tag },
      { type: 'operationAction', action: 'continue' },
      { type: 'operationAction', action: 'skip' },
      { type: 'operationAction', action: 'abort' },
    ];
    for (const message of messages) panel.send(message);
    await waitFor('the notices', () => dialogs.notifications.length === messages.length);
    assert.ok(dialogs.notifications.every((n) => n.kind === 'restricted'));
    await quiet();
    assert.deepEqual(dialogs.asked, [], 'nothing was asked');
    assert.equal(snapshot(), before);

    // Opening Source Control changes nothing and needs no trust.
    panel.send({ type: 'operationAction', action: 'openScm' });
    await waitFor('Source Control', () => dialogs.scm === 1 || undefined);
    assert.equal(dialogs.notifications.length, messages.length);
  });

  test('the trusted view runs the same actions (counter-check of the gating)', async () => {
    const panel = await open();
    const init = panel.posted.map(({ message }) => message).find((m) => m.type === 'init');
    assert.equal(init?.canWrite, true);
    panel.send({ type: 'operationAction', action: 'openScm' });
    await waitFor('Source Control', () => dialogs.scm === 1 || undefined);
    // Without an operation the buttons only say so.
    panel.send({ type: 'operationAction', action: 'continue' });
    await waitFor('the message', () =>
      infos().some((n) => n.message.includes('No cherry-pick or revert')),
    );
  });
});
