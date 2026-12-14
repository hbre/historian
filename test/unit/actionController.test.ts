import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitActions } from '../../src/core/gitActions';
import type { ToHost } from '../../src/shared/protocol';
import type { Ref } from '../../src/shared/types';
import { ActionController, type ActionHost } from '../../src/vscode/actionController';
import type { LogSession } from '../../src/vscode/panelManager';
import { commit, git, makeRepos, runner, write, type Repos } from './actionRepo';

interface Fake {
  trusted: boolean;
  errors: string[];
  infos: string[];
  restricted: string[];
  progress: string[];
  opened: string[];
  reloads: number;
  /** Button that the next message with buttons returns. */
  choice?: string;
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
    reloads: 0,
  } as unknown as Fake;
  fake.host = {
    isTrusted: () => fake.trusted,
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
    expect(fake.progress).toEqual(['Historian: Switching…']);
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
    const tree = `${repos.dir}/tree`;
    git(repos.repo, 'worktree', 'add', '-q', '-b', 'topic', tree);
    const fake = setup([topic]);
    fake.choice = 'Open Worktree';
    await fake.send(switchTo(topic));
    expect(fake.errors[0]).toContain('checked out in the worktree');
    expect(fake.opened).toEqual([tree]);
  });

  it("shows Git's message when an action fails", async () => {
    git(repos.repo, 'switch', '-q', '-c', 'topic');
    commit(repos.repo, 'file.txt', 'two\n');
    git(repos.repo, 'switch', '-q', 'main');
    write(repos.repo, 'file.txt', 'local\n');
    git(repos.repo, 'config', 'core.hooksPath', '/dev/null');
    const fake = setup([topic]);
    await fake.send(switchTo(topic));
    expect(current()).toBe('main');
    expect(fake.errors[0]).toContain('file.txt');
    expect(fake.reloads).toBe(1);
  });
});
