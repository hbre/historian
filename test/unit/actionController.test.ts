import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { GitActions } from '../../src/core/gitActions';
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
  repos.cleanup();
});

function setup(refs: Ref[] = []): Fake {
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
    copy: async (text) => fake.copied.push(text),
    withProgress: async (title, run) => {
      fake.progress.push(title);
      return run();
    },
    showError: async (message) => {
      fake.errors.push(message);
      return fake.choice;
    },
    showInfo: async (message) => {
      fake.infos.push(message);
      return fake.choice;
    },
    showRestricted: (message) => fake.restricted.push(message),
    openSourceControl: async () => fake.scm++,
    openFolderInNewWindow: async (path) => fake.opened.push(path),
  };
  const head = git(repos.repo, 'rev-parse', 'HEAD');
  fake.session = {
    repo: repos.repo,
    signal: new AbortController().signal,
    commit: (hash: string) => (hash === head ? { index: 0, pinned: false, refs } : undefined),
    reload: async () => {
      fake.reloads++;
    },
  } as unknown as LogSession;
  fake.controller = new ActionController(fake.host, (repo) => new GitActions(repo, runner));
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

  describe('actions of iteration 4 (menus and protocol; the flows are T34)', () => {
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

    it('routes valid messages of the delivered commit', async () => {
      const fake = setup([{ kind: 'tag', name: 'v1' }]);
      for (const message of messages()) await fake.send(message);
      expect(fake.infos).toHaveLength(4);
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
});
