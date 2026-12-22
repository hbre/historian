import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ApplyActions } from '../../src/core/applyActions';
import { GitActions } from '../../src/core/gitActions';
import { ResetActions } from '../../src/core/resetActions';
import { TagActions } from '../../src/core/tagActions';
import { setLanguage } from '../../src/shared/l10n';
import type { ToHost } from '../../src/shared/protocol';
import type { Ref } from '../../src/shared/types';
import { ActionController, type ActionHost } from '../../src/vscode/actionController';
import { readConfig } from '../../src/vscode/config';
import type { LogSession } from '../../src/vscode/panelManager';
import { commit, git, makeRepos, read, runner, write, type Repos } from './actionRepo';

interface Fake {
  trusted: boolean;
  errors: string[];
  infos: string[];
  restricted: string[];
  progress: string[];
  opened: string[];
  scm: number;
  reloads: number;
  /** Button that the next message with buttons returns. */
  choice?: string;
  copied: string[];
  dialogs: { title: string; labels: string[] }[];
  /** Answers of the dialogs, in order. */
  answers: unknown[];
  settings: Record<string, string>;
  host: ActionHost;
  session: LogSession;
  controller: ActionController;
  send(message: ToHost): Promise<void>;
}

let repos: Repos;

beforeEach(() => {
  repos = makeRepos();
});

afterEach(() => {
  setLanguage('en');
  repos.cleanup();
});

/** `known`: further commits of the list besides HEAD; every commit has the badges `refs`. */
function setup(refs: Ref[] = [], known: string[] = []): Fake {
  const fake = {
    trusted: true,
    errors: [],
    infos: [],
    restricted: [],
    progress: [],
    opened: [],
    scm: 0,
    copied: [],
    dialogs: [],
    answers: [],
    settings: {},
    reloads: 0,
  } as unknown as Fake;
  fake.host = {
    isTrusted: () => fake.trusted,
    config: () => readConfig({ get: (key) => fake.settings[key] }),
    // Dialogs: `answer` gets the title and returns what the user chose, `undefined` dismisses.
    pick: async (title, choices) => {
      fake.dialogs.push({ title, labels: choices.map((c) => c.label) });
      const answer = fake.answers.shift() as string | undefined;
      return choices.find((c) => c.label === answer)?.value;
    },
    pickMany: async (title, choices) => {
      fake.dialogs.push({
        title,
        labels: choices.map((c) => (c.picked ? `[x] ${c.label}` : `[ ] ${c.label}`)),
      });
      const answer = fake.answers.shift() as string[] | 'preselected' | undefined;
      if (answer === undefined) return undefined;
      return choices
        .filter((c) => (answer === 'preselected' ? c.picked : answer.includes(c.label)))
        .map((c) => c.value);
    },
    input: async ({ title, value, validate }) => {
      fake.dialogs.push({ title, labels: value === undefined ? [] : [value] });
      const answer = fake.answers.shift() as string | undefined;
      const text = answer === '' ? value : answer;
      if (text === undefined) return undefined;
      const invalid = await validate(text);
      if (invalid !== undefined) {
        fake.errors.push(invalid);
        return undefined;
      }
      return text;
    },
    confirm: async ({ message, detail, button }) => {
      fake.dialogs.push({ title: message, labels: detail === undefined ? [] : [detail] });
      return fake.answers.shift() === button;
    },
    confirmWith: async ({ message, detail, buttons }) => {
      fake.dialogs.push({ title: message, labels: [detail ?? '', ...buttons.map((b) => b.label)] });
      const answer = fake.answers.shift() as string | undefined;
      return buttons.find((button) => button.label === answer)?.value;
    },
    copy: async (text) => fake.copied.push(text),
    withProgress: async (title, run) => {
      fake.progress.push(title);
      return run();
    },
    showError: async (message, ...buttons) => {
      fake.errors.push(message);
      return buttons.find((button) => button.label === fake.choice)?.value;
    },
    showInfo: async (message, ...buttons) => {
      fake.infos.push(message);
      return buttons.find((button) => button.label === fake.choice)?.value;
    },
    showRestricted: (message) => fake.restricted.push(message),
    openSourceControl: async () => fake.scm++,
    openFolderInNewWindow: async (path) => fake.opened.push(path),
  };
  const head = git(repos.repo, 'rev-parse', 'HEAD');
  fake.session = {
    repo: repos.repo,
    signal: new AbortController().signal,
    commit: (hash: string) =>
      hash === head || known.includes(hash) ? { index: 0, pinned: false, refs } : undefined,
    reload: async () => {
      fake.reloads++;
    },
  } as unknown as LogSession;
  fake.controller = new ActionController(
    fake.host,
    (repo) => new GitActions(repo, runner),
    (repo) => ({
      apply: new ApplyActions(repo, runner),
      reset: new ResetActions(repo, runner),
      tags: new TagActions(repo, runner),
    }),
  );
  fake.send = (message) => fake.controller.handle(message, fake.session);
  return fake;
}

const head = (): string => git(repos.repo, 'rev-parse', 'HEAD');
const current = (): string => git(repos.repo, 'rev-parse', '--abbrev-ref', 'HEAD');
const topic: Ref = { kind: 'branch', name: 'topic' };

const switchTo = (ref: Ref): ToHost => ({ type: 'refAction', action: 'switch', hash: head(), ref });

describe('ActionController', () => {
  it('switches to the branch of a badge and reloads the view', async () => {
    git(repos.repo, 'branch', 'topic');
    const fake = setup([topic]);
    await fake.send(switchTo(topic));
    expect(current()).toBe('topic');
    expect(fake.reloads).toBe(1);
    expect(fake.progress).toEqual(['Historian: Switching to topic…']);
    expect(fake.errors).toEqual([]);
  });

  it('checks out a commit detached', async () => {
    const fake = setup();
    await fake.send({ type: 'refAction', action: 'checkoutDetached', hash: head() });
    expect(current()).toBe('HEAD');
  });

  it('ignores commits and refs that the view does not show', async () => {
    git(repos.repo, 'branch', 'topic');
    const fake = setup([]);
    await fake.send(switchTo(topic));
    await fake.send({ type: 'refAction', action: 'checkoutDetached', hash: '1'.repeat(40) });
    expect(current()).toBe('main');
    expect(fake.reloads).toBe(0);
  });

  it('does nothing in Restricted Mode', async () => {
    git(repos.repo, 'branch', 'topic');
    const fake = setup([topic]);
    fake.trusted = false;
    await fake.send(switchTo(topic));
    await fake.send({ type: 'fetch' });
    expect(current()).toBe('main');
    expect(fake.restricted).toHaveLength(2);
  });

  describe('actions of iteration 4: trust and checks', () => {
    const messages = (): ToHost[] => [
      { type: 'commitAction', action: 'cherryPick', hashes: [head()] },
      { type: 'commitAction', action: 'reset', hashes: [head()] },
      { type: 'tagAction', action: 'delete', hash: head(), ref: { kind: 'tag', name: 'v1' } },
      { type: 'operationAction', action: 'abort' },
    ];

    it('does nothing in Restricted Mode, but still opens Source Control', async () => {
      const fake = setup([{ kind: 'tag', name: 'v1' }]);
      fake.trusted = false;
      for (const message of messages()) await fake.send(message);
      expect(fake.restricted).toHaveLength(4);
      expect(fake.infos).toEqual([]);
      expect(fake.progress).toEqual([]);
      await fake.send({ type: 'operationAction', action: 'openScm' });
      expect(fake.scm).toBe(1);
      expect(fake.restricted).toHaveLength(4);
    });

    it('ignores commits that the view does not show and tags that are not badges', async () => {
      const fake = setup([]);
      const other = '1'.repeat(40);
      await fake.send({ type: 'commitAction', action: 'revert', hashes: [head(), other] });
      await fake.send({ type: 'commitAction', action: 'revert', hashes: [other] });
      await fake.send(messages()[2]!);
      expect(fake.infos).toEqual([]);
      expect(fake.errors).toEqual([]);
    });
  });

  it('fetches all remotes', async () => {
    const other = `${repos.dir}/other`;
    git(repos.dir, 'clone', '-q', repos.remote, other);
    const tip = commit(other, 'new.txt', 'new\n');
    git(other, 'push', '-q');
    const fake = setup();
    await fake.send({ type: 'fetch' });
    expect(git(repos.repo, 'rev-parse', 'origin/main')).toBe(tip);
    expect(fake.reloads).toBe(1);
  });

  it('runs one action per repository at a time', async () => {
    const fake = setup();
    await Promise.all([fake.send({ type: 'fetch' }), fake.send({ type: 'fetch' })]);
    expect(fake.infos).toEqual([
      'Historian: Another Git action is still running in this repository.',
    ]);
    expect(fake.progress).toHaveLength(1);
  });

  it('offers to open the worktree that has the branch checked out', async () => {
    const tree = join(repos.dir, 'tree');
    git(repos.repo, 'worktree', 'add', '-q', '-b', 'topic', tree);
    const fake = setup([topic]);
    fake.choice = 'Open Worktree';
    await fake.send(switchTo(topic));
    expect(fake.errors[0]).toContain('checked out in the worktree');
    expect(fake.opened).toEqual([tree]);
  });

  /** `topic` changes file.txt, which has local changes on `main`. */
  function conflictingTopic(): void {
    git(repos.repo, 'switch', '-q', '-c', 'topic');
    commit(repos.repo, 'file.txt', 'two\n');
    git(repos.repo, 'switch', '-q', 'main');
    write(repos.repo, 'untracked.txt', 'mine\n');
    write(repos.repo, 'file.txt', 'local\n');
  }

  it('offers to stash if local changes are in the way, and does nothing if refused', async () => {
    conflictingTopic();
    const fake = setup([topic]);
    await fake.send(switchTo(topic));
    expect(current()).toBe('main');
    expect(fake.dialogs[0]?.labels[0]).toContain('file.txt');
    expect(read(repos.repo, 'file.txt')).toBe('local\n');
    expect(fake.errors).toEqual([]);
  });

  it('keeps the stash and says so if restoring conflicts', async () => {
    conflictingTopic();
    const fake = setup([topic]);
    fake.answers = ['Stash, Switch and Restore'];
    await fake.send(switchTo(topic));
    expect(current()).toBe('topic');
    expect(fake.errors[0]).toContain('kept in the stash');
    expect(git(repos.repo, 'stash', 'list')).toContain('historian');
  });

  it('creates a branch and switches to it, or not', async () => {
    const message: ToHost = { type: 'refAction', action: 'newBranch', hash: head() };
    const fake = setup();
    fake.answers = ['one', 'Create without switching', 'two', 'Create and switch to it'];
    await fake.send(message);
    expect(current()).toBe('main');
    await fake.send(message);
    expect(current()).toBe('two');
    expect(git(repos.repo, 'branch', '--list', 'one')).toContain('one');
  });

  it('rejects an existing branch name in the input box', async () => {
    const fake = setup();
    fake.answers = ['main'];
    await fake.send({ type: 'refAction', action: 'newBranch', hash: head() });
    expect(fake.errors[0]).toContain('already exists');
    expect(fake.reloads).toBe(0);
  });

  const worktreeAction = (): ToHost => ({ type: 'refAction', action: 'newWorktree', hash: head() });

  it('says if the local branch of a remote one is at another commit', async () => {
    git(repos.repo, 'push', '-q', 'origin', 'main:feature');
    git(repos.repo, 'switch', '-q', '-c', 'feature');
    commit(repos.repo, 'ahead.txt', 'ahead\n');
    git(repos.repo, 'switch', '-q', 'main');
    const fake = setup();
    const descriptions: (string | undefined)[] = [];
    fake.host.pick = async (_title, choices) => {
      descriptions.push(...choices.map((choice) => choice.description));
      return undefined;
    };
    await fake.send(worktreeAction());
    expect(descriptions.join()).toContain('existing local branch feature at ');
    expect(descriptions.join()).toContain('not this commit');
  });

  it('creates a worktree at the proposed path and copies it on request', async () => {
    git(repos.repo, 'branch', 'feature/x');
    const fake = setup();
    fake.answers = ['feature/x', ''];
    fake.choice = 'Copy Path';
    await fake.send(worktreeAction());
    const path = join(repos.repo, '.worktrees', 'feature-x');
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/x');
    expect(fake.dialogs[0]?.labels).toEqual(['feature/x', 'New branch…']);
    expect(fake.copied).toEqual([path]);
    expect(git(repos.repo, 'status', '--porcelain')).toBe('');
  });

  it('creates a sibling worktree with a new branch and opens it', async () => {
    const fake = setup();
    fake.settings = { worktreeLocation: 'sibling', openWorktreeAfterCreate: 'newWindow' };
    fake.answers = ['New branch…', 'topic', ''];
    await fake.send(worktreeAction());
    const path = join(repos.dir, 'repo--topic');
    expect(existsSync(path)).toBe(true);
    expect(fake.opened).toEqual([path]);
  });

  const deleteAction = (ref: Ref): ToHost => ({
    type: 'refAction',
    action: 'delete',
    hash: head(),
    ref,
  });

  it('deletes a merged branch on both sides without a further question', async () => {
    git(repos.repo, 'branch', 'topic');
    git(repos.repo, 'push', '-q', '-u', 'origin', 'topic');
    const fake = setup([topic]);
    fake.answers = ['preselected'];
    await fake.send(deleteAction(topic));
    expect(fake.dialogs).toEqual([
      { title: 'Delete branch', labels: ['[x] local topic', '[x] remote origin/topic'] },
    ]);
    expect(git(repos.repo, 'branch', '-a', '--list', '*topic')).toBe('');
  });

  it('asks before an unmerged branch is deleted and names the commits', async () => {
    conflictingTopic();
    git(repos.repo, 'restore', 'file.txt');
    const fake = setup([topic]);
    fake.answers = ['preselected'];
    await fake.send(deleteAction(topic));
    expect(fake.dialogs[1]?.labels).toEqual(['1 commit would become unreachable.']);
    expect(git(repos.repo, 'branch', '--list', 'topic')).toContain('topic');

    fake.answers = ['preselected', 'Delete Anyway'];
    await fake.send(deleteAction(topic));
    expect(git(repos.repo, 'branch', '--list', 'topic')).toBe('');
  });

  it('removes the worktree of the branch after a confirmation', async () => {
    const tree = join(repos.dir, 'tree');
    git(repos.repo, 'worktree', 'add', '-q', '-b', 'topic', tree);
    const fake = setup([topic]);
    fake.answers = ['preselected', 'Remove Worktree'];
    await fake.send(deleteAction(topic));
    expect(existsSync(tree)).toBe(false);
    expect(git(repos.repo, 'branch', '--list', 'topic')).toBe('');
  });

  it('does not remove a worktree with changes', async () => {
    const tree = join(repos.dir, 'tree');
    git(repos.repo, 'worktree', 'add', '-q', '-b', 'topic', tree);
    write(tree, 'new.txt', 'new\n');
    const fake = setup([topic]);
    fake.answers = ['preselected'];
    await fake.send(deleteAction(topic));
    expect(fake.errors[0]).toContain('has changes');
    expect(existsSync(tree)).toBe(true);
  });

  const short = (hash: string): string => hash.slice(0, 8);
  const subject = (): string => git(repos.repo, 'log', '-1', '--format=%s');
  const status = (): string => git(repos.repo, 'status', '--porcelain');
  const commitAction = (
    action: 'cherryPick' | 'revert' | 'reset' | 'newTag',
    ...hashes: string[]
  ): ToHost => ({ type: 'commitAction', action, hashes: hashes as [string] });
  const inProgress = (): boolean =>
    ['CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer'].some((name) =>
      existsSync(join(repos.repo, '.git', name)),
    );
  /** A Git call that is expected to fail (a conflicting cherry-pick). */
  const failing = (...args: string[]): void => {
    expect(() => git(repos.repo, ...args)).toThrow();
  };

  describe('cherry-pick and revert (SPEC F14 to F16)', () => {
    /** `side` with commits A (a.txt) and B (b.txt); back on `main`. */
    function side(): { a: string; b: string } {
      git(repos.repo, 'switch', '-q', '-c', 'side');
      const a = commit(repos.repo, 'a.txt', 'a\n', 'A');
      const b = commit(repos.repo, 'b.txt', 'b\n', 'B');
      git(repos.repo, 'switch', '-q', 'main');
      return { a, b };
    }

    /** `side` with S, which conflicts with M on `main` (file.txt); on `main`. */
    function conflicting(): string {
      git(repos.repo, 'switch', '-q', '-c', 'side');
      const s = commit(repos.repo, 'file.txt', 'side\n', 'S');
      git(repos.repo, 'switch', '-q', 'main');
      commit(repos.repo, 'file.txt', 'main\n', 'M');
      return s;
    }

    it('cherry-picks a commit onto the current branch', async () => {
      const { a } = side();
      const fake = setup([], [a]);
      fake.answers = ['Commit'];
      await fake.send(commitAction('cherryPick', a));
      expect(subject()).toBe('A');
      expect(fake.dialogs).toEqual([
        {
          title: `Cherry-pick ${short(a)} onto main`,
          labels: ['Commit', 'Commit and record the origin', 'Apply without committing'],
        },
      ]);
      expect(fake.infos).toEqual([`Historian: Cherry-picked ${short(a)} onto main.`]);
      expect(fake.reloads).toBe(1);
    });

    it('changes nothing if the choice is dismissed', async () => {
      const { a } = side();
      const before = head();
      const fake = setup([], [a]);
      await fake.send(commitAction('cherryPick', a));
      expect(head()).toBe(before);
      expect(fake.reloads).toBe(0);
    });

    it('applies two commits, the older first, and records the origin', async () => {
      const { a, b } = side();
      const fake = setup([], [a, b]);
      fake.answers = ['Commit and record the origin'];
      await fake.send(commitAction('cherryPick', b, a));
      expect(git(repos.repo, 'log', '-2', '--format=%s')).toBe('B\nA');
      expect(git(repos.repo, 'log', '-1', '--format=%b')).toContain(
        `cherry picked from commit ${b}`,
      );
    });

    it('says that a commit of the current branch is not applied', async () => {
      const fake = setup();
      await fake.send(commitAction('cherryPick', head()));
      expect(fake.dialogs).toEqual([]);
      expect(fake.infos).toEqual([
        'Historian: The commit is already part of main; nothing is cherry-picked.',
      ]);
    });

    it('asks before a merge commit is applied relative to its first parent', async () => {
      git(repos.repo, 'switch', '-q', '-c', 'side');
      git(repos.repo, 'switch', '-q', '-c', 'feature');
      commit(repos.repo, 'f.txt', 'f\n');
      git(repos.repo, 'switch', '-q', 'side');
      commit(repos.repo, 's.txt', 's\n');
      git(repos.repo, 'merge', '-q', '--no-ff', '-m', 'Merge', 'feature');
      const merge = head();
      git(repos.repo, 'switch', '-q', 'main');
      const before = head();
      const fake = setup([], [merge]);
      fake.answers = ['Commit'];
      await fake.send(commitAction('cherryPick', merge));
      expect(fake.dialogs[1]?.title).toBe(
        `${short(merge)} is a merge commit. Cherry-pick the changes relative to the first parent?`,
      );
      expect(head()).toBe(before);

      fake.answers = ['Commit', 'Cherry-pick'];
      await fake.send(commitAction('cherryPick', merge));
      expect(read(repos.repo, 'f.txt')).toBe('f\n');
      expect(read(repos.repo, 's.txt')).toBeUndefined();
    });

    it('asks before reverting a commit that is not part of the branch', async () => {
      // main has the same change as A, so the revert of A applies.
      const { a } = side();
      commit(repos.repo, 'a.txt', 'a\n', 'A on main');
      const fake = setup([], [a]);
      fake.answers = ['Commit'];
      await fake.send(commitAction('revert', a));
      expect(fake.dialogs[0]?.labels).toEqual(['Commit', 'Apply without committing']);
      expect(fake.dialogs[1]?.title).toBe(`${short(a)} is not part of main. Revert anyway?`);
      expect(subject()).toBe('A on main');

      fake.answers = ['Commit', 'Revert Anyway'];
      await fake.send(commitAction('revert', a));
      expect(subject()).toBe('Revert "A"');
      expect(read(repos.repo, 'a.txt')).toBeUndefined();
    });

    it('stops on conflicts and aborts after a confirmation', async () => {
      const s = conflicting();
      const before = head();
      const fake = setup([], [s]);
      fake.answers = ['Commit', 'Abort Cherry-pick'];
      fake.choice = 'Abort';
      await fake.send(commitAction('cherryPick', s));
      expect(fake.errors[0]).toContain('The cherry-pick stopped because of conflicts.');
      expect(fake.errors[0]).toContain('file.txt');
      expect(fake.dialogs[1]?.title).toBe('Abort the cherry-pick?');
      expect(fake.dialogs[1]?.labels[0]).toContain('file.txt');
      expect(inProgress()).toBe(false);
      expect(head()).toBe(before);
      expect(read(repos.repo, 'file.txt')).toBe('main\n');
      expect(fake.infos).toEqual(['Historian: The cherry-pick was aborted.']);
    });

    it('names the commits made so far and the resolved files when asking to abort', async () => {
      git(repos.repo, 'switch', '-q', '-c', 'side');
      const a = commit(repos.repo, 'a.txt', 'a\n', 'A');
      const s = commit(repos.repo, 'file.txt', 'side\n', 'S');
      git(repos.repo, 'switch', '-q', 'main');
      commit(repos.repo, 'file.txt', 'main\n', 'M');
      const before = head();
      const fake = setup([], [a, s]);
      fake.answers = ['Commit'];
      await fake.send({ type: 'commitAction', action: 'cherryPick', hashes: [s, a] });
      expect(inProgress()).toBe(true);
      // The conflict is resolved and staged: no unresolved file is left, but the work is.
      write(repos.repo, 'file.txt', 'both\n');
      git(repos.repo, 'add', 'file.txt');

      fake.answers = ['Abort Cherry-pick'];
      await fake.send({ type: 'operationAction', action: 'abort' });
      const detail = fake.dialogs.at(-1)?.labels[0] ?? '';
      expect(fake.dialogs.at(-1)?.title).toBe('Abort the cherry-pick?');
      expect(detail).toContain('1 commit that the cherry-pick has made');
      expect(detail).toContain('file.txt');
      expect(head()).toBe(before);
      expect(inProgress()).toBe(false);
    });

    it('keeps the operation if Abort is refused and continues once resolved', async () => {
      const s = conflicting();
      const fake = setup([], [s]);
      fake.answers = ['Commit'];
      await fake.send(commitAction('cherryPick', s));
      expect(inProgress()).toBe(true);

      await fake.send({ type: 'operationAction', action: 'abort' });
      expect(inProgress()).toBe(true);

      fake.errors = [];
      fake.choice = 'Continue';
      await fake.send({ type: 'operationAction', action: 'continue' });
      expect(fake.errors).toHaveLength(1);
      expect(fake.errors[0]).toContain('1 file still has unresolved conflicts.');
      expect(inProgress()).toBe(true);

      write(repos.repo, 'file.txt', 'both\n');
      git(repos.repo, 'add', 'file.txt');
      await fake.send({ type: 'operationAction', action: 'continue' });
      expect(subject()).toBe('S');
      expect(inProgress()).toBe(false);
      expect(fake.infos.at(-1)).toBe('Historian: The cherry-pick is complete.');
    });

    it('offers to skip a commit whose changes the branch has already', async () => {
      git(repos.repo, 'switch', '-q', '-c', 'side');
      const s = commit(repos.repo, 'file.txt', 'same\n', 'S');
      commit(repos.repo, 'file.txt', 'more\n', 'S2');
      git(repos.repo, 'switch', '-q', 'main');
      commit(repos.repo, 'file.txt', 'same\n', 'M');
      const s2 = git(repos.repo, 'rev-parse', 'side');
      const fake = setup([], [s, s2]);
      fake.answers = ['Commit'];
      fake.choice = 'Skip';
      await fake.send(commitAction('cherryPick', s, s2));
      expect(fake.errors[0]).toContain('would change nothing');
      expect(inProgress()).toBe(false);
      expect(subject()).toBe('S2');
      expect(fake.infos.at(-1)).toBe('Historian: Skipped the commit; the cherry-pick is complete.');
    });

    it('undoes the conflicts of an application without committing after a confirmation', async () => {
      const s = conflicting();
      const fake = setup([], [s]);
      fake.answers = ['Apply without committing', 'Undo'];
      fake.choice = 'Undo';
      await fake.send(commitAction('cherryPick', s));
      expect(fake.errors[0]).toContain('Nothing is left to continue or abort');
      expect(fake.dialogs[1]?.title).toBe('Undo the cherry-pick?');
      expect(fake.dialogs[1]?.labels[0]).toContain('file.txt');
      expect(status()).toBe('');
      expect(inProgress()).toBe(false);
      expect(read(repos.repo, 'file.txt')).toBe('main\n');
    });

    it('leaves the conflicts if Undo is not confirmed', async () => {
      const s = conflicting();
      const fake = setup([], [s]);
      fake.answers = ['Apply without committing'];
      fake.choice = 'Undo';
      await fake.send(commitAction('cherryPick', s));
      expect(status()).toContain('file.txt');
      expect(inProgress()).toBe(false);
    });

    it('applies without committing and leaves no operation', async () => {
      const { a } = side();
      const before = head();
      const fake = setup([], [a]);
      fake.answers = ['Apply without committing'];
      await fake.send(commitAction('cherryPick', a));
      expect(head()).toBe(before);
      expect(status()).toBe('A  a.txt');
      expect(inProgress()).toBe(false);
    });

    it('refuses to apply without committing over local changes and names them', async () => {
      const { a } = side();
      write(repos.repo, 'file.txt', 'local\n');
      const fake = setup([], [a]);
      fake.answers = ['Apply without committing'];
      await fake.send(commitAction('cherryPick', a));
      expect(fake.errors[0]).toContain('Commit or stash them first.\nfile.txt');
      expect(read(repos.repo, 'a.txt')).toBeUndefined();
    });

    it('refuses cherry-pick, revert and reset during an operation', async () => {
      const s = conflicting();
      failing('cherry-pick', s);
      const fake = setup([], [s]);
      await fake.send(commitAction('revert', head()));
      await fake.send(commitAction('reset', s));
      expect(fake.errors).toEqual([
        'Historian: A cherry-pick is in progress. Finish or abort it first.',
        'Historian: A cherry-pick is in progress. Finish or abort it first.',
      ]);
      expect(fake.dialogs).toEqual([]);
    });
  });

  describe('reset (SPEC F17)', () => {
    it('resets mixed by default without a question and copies the old hash', async () => {
      const first = head();
      const old = commit(repos.repo, 'two.txt', 'two\n');
      git(repos.repo, 'branch', 'keep');
      const fake = setup([], [first]);
      fake.answers = ['Mixed'];
      fake.choice = 'Copy old hash';
      await fake.send(commitAction('reset', first));
      expect(head()).toBe(first);
      expect(fake.dialogs).toEqual([
        { title: `Reset main to ${short(first)}`, labels: ['Mixed', 'Soft', 'Hard'] },
      ]);
      expect(fake.infos).toEqual([
        `Historian: Reset main (mixed) from ${short(old)} to ${short(first)}.`,
      ]);
      expect(fake.copied).toEqual([old]);
      expect(status()).toBe('?? two.txt');
    });

    it('changes nothing if the mode is not chosen', async () => {
      const first = head();
      const old = commit(repos.repo, 'two.txt', 'two\n');
      const fake = setup([], [first]);
      await fake.send(commitAction('reset', first));
      expect(head()).toBe(old);
      expect(fake.reloads).toBe(0);
    });

    it('names lost commits and files before a hard reset and does nothing if refused', async () => {
      const first = head();
      const old = commit(repos.repo, 'two.txt', 'two\n');
      write(repos.repo, 'file.txt', 'changed\n');
      const fake = setup([], [first]);
      fake.answers = ['Hard'];
      await fake.send(commitAction('reset', first));
      expect(fake.dialogs[1]).toEqual({
        title: `Reset main to ${short(first)} (hard)? This loses data.`,
        labels: [
          '1 commit will no longer be reachable from any branch or tag.\n\n' +
            '1 file will lose its contents:\nfile.txt\n\n' +
            '"Stash, then Reset" first stashes the changes to tracked files and the untracked ' +
            'files and keeps the stash.',
          'Reset',
          'Stash, then Reset',
        ],
      });
      expect(head()).toBe(old);
      expect(read(repos.repo, 'file.txt')).toBe('changed\n');

      fake.answers = ['Hard', 'Reset'];
      await fake.send(commitAction('reset', first));
      expect(head()).toBe(first);
      expect(read(repos.repo, 'file.txt')).toBe('one\n');
    });

    it('stashes first on request and names the kept stash', async () => {
      const first = head();
      commit(repos.repo, 'two.txt', 'two\n');
      git(repos.repo, 'branch', 'keep');
      write(repos.repo, 'file.txt', 'changed\n');
      const fake = setup([], [first]);
      fake.answers = ['Hard', 'Stash, then Reset'];
      await fake.send(commitAction('reset', first));
      expect(head()).toBe(first);
      expect(status()).toBe('');
      expect(git(repos.repo, 'stash', 'list').split('\n')).toHaveLength(1);
      expect(fake.infos[0]).toContain('Your changes are kept in the stash');
    });

    it('asks in German, and the answer counts although the language changes meanwhile', async () => {
      const first = head();
      commit(repos.repo, 'two.txt', 'two\n');
      write(repos.repo, 'file.txt', 'changed\n');
      const fake = setup([], [first]);
      setLanguage('de');
      fake.answers = ['Hard'];
      const { confirmWith } = fake.host;
      fake.host.confirmWith = (question) => {
        setLanguage('en');
        fake.answers = ['Stash, dann Reset'];
        return confirmWith(question);
      };
      await fake.send(commitAction('reset', first));
      expect(fake.dialogs[1]).toEqual({
        title: `Reset von main auf ${short(first)} (hard) ausführen? Dabei gehen Daten verloren.`,
        labels: [
          '1 Commit ist danach über keinen Branch und kein Tag mehr erreichbar.\n\n' +
            '1 Datei verliert ihren Inhalt:\nfile.txt\n\n' +
            '„Stash, dann Reset“ stasht zuerst die Änderungen an nachverfolgten Dateien und die ' +
            'nicht nachverfolgten Dateien und behält den Stash.',
          'Reset',
          'Stash, dann Reset',
        ],
      });
      expect(head()).toBe(first);
      expect(git(repos.repo, 'stash', 'list').split('\n')).toHaveLength(1);
      expect(fake.infos[0]).toContain('Your changes are kept in the stash');
    });

    it('says that the stash of a mixed reset takes the working tree changes too', async () => {
      const first = head();
      write(repos.repo, 'file.txt', 'staged\n');
      git(repos.repo, 'add', 'file.txt');
      write(repos.repo, 'file.txt', 'changed again\n');
      const fake = setup([], [first]);
      fake.answers = ['Mixed'];
      await fake.send(commitAction('reset', first));
      const [detail, ...buttons] = fake.dialogs[1]?.labels ?? [];
      expect(detail).toContain('1 file will lose its staged contents:\nfile.txt');
      expect(detail).toContain('the working tree then does not keep these changes');
      expect(buttons).toEqual(['Reset', 'Stash, then Reset']);
      expect(read(repos.repo, 'file.txt')).toBe('changed again\n');
    });

    it('offers no stash if only ignored files would be lost', async () => {
      const target = commit(repos.repo, 'build.txt', 'v1\n');
      git(repos.repo, 'rm', '-q', 'build.txt');
      commit(repos.repo, '.gitignore', 'build.txt\n');
      git(repos.repo, 'branch', 'keep');
      write(repos.repo, 'build.txt', 'mine\n');
      const fake = setup([], [target]);
      fake.answers = ['Hard'];
      await fake.send(commitAction('reset', target));
      expect(fake.dialogs[1]?.labels).toEqual([
        '1 file will lose its contents:\nbuild.txt',
        'Reset',
      ]);
      expect(read(repos.repo, 'build.txt')).toBe('mine\n');
    });

    it('asks again if more would be lost than was confirmed', async () => {
      const first = head();
      commit(repos.repo, 'two.txt', 'two\n');
      git(repos.repo, 'branch', 'keep');
      write(repos.repo, 'file.txt', 'changed\n');
      const fake = setup([], [first]);
      fake.answers = ['Hard'];
      const asked: string[] = [];
      fake.host.confirmWith = async ({ message, detail, buttons }) => {
        asked.push(`${message}\n${detail ?? ''}`);
        // Between the confirmation and the reset, another file changes.
        if (asked.length === 1) write(repos.repo, 'two.txt', 'changed too\n');
        return buttons.find((button) => button.label === 'Reset')?.value;
      };
      await fake.send(commitAction('reset', first));
      expect(asked).toHaveLength(2);
      expect(asked[1]).toContain('The repository has changed since the last confirmation.');
      expect(asked[1]).toContain('file.txt\ntwo.txt');
      expect(head()).toBe(first);
    });
  });

  describe('tags (SPEC F18)', () => {
    const v1: Ref = { kind: 'tag', name: 'v1' };
    const remoteTags = (remote = repos.remote): string => git(remote, 'tag', '--list');
    const tagAction = (action: 'push' | 'delete', hash = head()): ToHost => ({
      type: 'tagAction',
      action,
      hash,
      ref: v1,
    });

    it('creates a lightweight tag and pushes it on request', async () => {
      const fake = setup();
      fake.answers = ['v1', ''];
      fake.choice = 'Push to origin';
      await fake.send(commitAction('newTag', head()));
      expect(git(repos.repo, 'cat-file', '-t', 'v1')).toBe('commit');
      expect(remoteTags()).toBe('v1');
      expect(fake.infos).toEqual([
        `Historian: Created the tag v1 at ${short(head())}.`,
        'Historian: Pushed v1 to origin.',
      ]);
    });

    it('creates an annotated tag and leaves it local if the push is not chosen', async () => {
      const fake = setup();
      fake.answers = ['v2', 'Release 2'];
      await fake.send(commitAction('newTag', head()));
      expect(git(repos.repo, 'cat-file', '-t', 'v2')).toBe('tag');
      expect(remoteTags()).toBe('');
    });

    it('rejects an existing name and creates nothing if the message is dismissed', async () => {
      git(repos.repo, 'tag', 'v1');
      const fake = setup();
      fake.answers = ['v1'];
      await fake.send(commitAction('newTag', head()));
      expect(fake.errors).toEqual(['The tag "v1" exists already.']);
      fake.answers = ['v3', undefined];
      await fake.send(commitAction('newTag', head()));
      expect(git(repos.repo, 'tag', '--list', 'v3')).toBe('');
      expect(fake.reloads).toBe(0);
    });

    it('keeps the new tag if the push fails', async () => {
      const first = head();
      commit(repos.repo, 'two.txt', 'two\n');
      git(repos.remote, 'tag', 'v1', first);
      const fake = setup();
      fake.answers = ['v1', ''];
      fake.choice = 'Push to origin';
      await fake.send(commitAction('newTag', head()));
      expect(fake.errors[0]).toContain('is not overwritten');
      expect(fake.errors[0]).toContain('The tag v1 was created locally and is kept.');
      expect(git(repos.repo, 'rev-parse', 'v1')).toBe(head());
      expect(git(repos.remote, 'rev-parse', 'v1')).toBe(first);
    });

    it('pushes the tag of a badge and asks for the remote if there are several', async () => {
      const backup = join(repos.dir, 'backup.git');
      git(repos.dir, 'init', '-q', '--bare', backup);
      git(repos.repo, 'remote', 'add', 'backup', backup);
      git(repos.repo, 'tag', 'v1');
      const fake = setup([v1]);
      fake.answers = ['backup'];
      await fake.send(tagAction('push'));
      expect(fake.dialogs).toEqual([{ title: 'Push tag v1 to', labels: ['origin', 'backup'] }]);
      expect(remoteTags(backup)).toBe('v1');
      expect(remoteTags()).toBe('');
    });

    it('deletes a tag locally and on the remote after one confirmation', async () => {
      git(repos.repo, 'tag', 'v1');
      git(repos.repo, 'push', '-q', 'origin', 'v1');
      const fake = setup([v1]);
      fake.answers = [['local v1', 'v1 on origin'], 'Delete Tag'];
      await fake.send(tagAction('delete'));
      expect(fake.dialogs[0]).toEqual({
        title: 'Delete tag v1',
        labels: ['[x] local v1', '[ ] v1 on origin'],
      });
      expect(fake.dialogs[1]?.title).toBe('Delete the tag v1 locally and on origin?');
      expect(git(repos.repo, 'tag', '--list')).toBe('');
      expect(remoteTags()).toBe('');
      expect(fake.infos).toEqual(['Historian: Deleted the tag v1 locally and on origin.']);
    });

    it('names a remote it cannot ask and the commits only the tag reaches', async () => {
      git(repos.repo, 'remote', 'add', 'broken', join(repos.dir, 'missing.git'));
      const tagged = commit(repos.repo, 'two.txt', 'two\n');
      git(repos.repo, 'tag', 'v1');
      git(repos.repo, 'reset', '-q', '--hard', 'HEAD~1');
      const fake = setup([v1], [tagged]);
      fake.answers = ['preselected'];
      await fake.send(tagAction('delete', tagged));
      expect(fake.dialogs[0]).toEqual({
        title: 'Delete tag v1 (could not ask broken)',
        labels: ['[x] local v1'],
      });
      expect(fake.dialogs[1]?.title).toBe('Delete the tag v1 locally?');
      expect(fake.dialogs[1]?.labels[0]).toContain(
        '1 commit is reachable only from this tag and will no longer be reachable.',
      );
      expect(fake.dialogs[1]?.labels[0]).toContain('Not asked: broken (');
      expect(git(repos.repo, 'tag', '--list')).toBe('v1');
    });
  });
});
