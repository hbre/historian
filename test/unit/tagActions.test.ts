// Create, push and delete tags (SPEC F18) against real Git and a bare remote.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ActionError,
  NoRemote,
  RemoteTagDiffers,
  RemoteTagMoved,
  TagExists,
} from '../../src/core/actionErrors';
import { GitFailed, type Runner } from '../../src/core/exec';
import { parseLsRemoteTag, TagActions } from '../../src/core/tagActions';
import { commit, git, makeRepos, runner, type Repos } from './actionRepo';

let repos: Repos;
let repo: string;
let tags: TagActions;

beforeEach(() => {
  repos = makeRepos();
  repo = repos.repo;
  tags = new TagActions(repo, runner);
});

afterEach(() => {
  repos.cleanup();
});

async function rejection<T extends Error>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (error) {
    return error as T;
  }
  throw new Error('The call should have failed');
}

function head(): string {
  return git(repo, 'rev-parse', 'HEAD');
}

/** Tags of the bare remote matching `pattern`, one per line. */
function remoteTags(pattern = '*'): string {
  return git(repos.remote, 'tag', '--list', pattern);
}

/** A runner that runs `after` once after the first `ls-remote` of each call has finished. */
function racingRunner(after: () => void): Runner {
  let done = false;
  return {
    run: async (args, options) => {
      const out = await runner.run(args, options);
      if (args.includes('ls-remote') && !done) {
        done = true;
        after();
      }
      return out;
    },
  } as Runner;
}

describe('parseLsRemoteTag', () => {
  it('takes the oid of exactly that ref', () => {
    const out = 'aaa\trefs/tags/v1\nbbb\trefs/tags/v1^{}\nccc\trefs/tags/x/v1\n';
    expect(parseLsRemoteTag(out, 'v1')).toBe('aaa');
    expect(parseLsRemoteTag(out, 'v2')).toBeUndefined();
    expect(parseLsRemoteTag('', 'v1')).toBeUndefined();
  });
});

describe('create', () => {
  it('creates a lightweight tag without a message', async () => {
    const created = await tags.createTag(head(), 'v1');
    expect(created).toEqual({ name: 'v1', hash: head(), oid: head(), annotated: false });
    expect(git(repo, 'cat-file', '-t', 'v1')).toBe('commit');
  });

  it('creates an annotated tag with a message and treats a blank one as none', async () => {
    const created = await tags.createTag(head(), 'v1', { message: 'Release one' });
    expect(created.annotated).toBe(true);
    expect(created.hash).toBe(head());
    expect(created.oid).toBe(git(repo, 'rev-parse', 'v1'));
    expect(created.oid).not.toBe(head());
    expect(git(repo, 'tag', '-n1', 'v1')).toContain('Release one');

    const light = await tags.createTag(head(), 'v2', { message: '  \n' });
    expect(light.annotated).toBe(false);
  });

  it('creates a lightweight tag although tag.gpgSign is set', async () => {
    git(repo, 'config', 'tag.gpgSign', 'true');
    git(repo, 'config', 'gpg.program', 'false');
    expect((await tags.createTag(head(), 'v1')).annotated).toBe(false);
  });

  it('never moves an existing tag', async () => {
    const first = head();
    await tags.createTag(first, 'v1');
    const second = commit(repo, 'two.txt', 'two\n');
    const error = await rejection<TagExists>(tags.createTag(second, 'v1'));
    expect(error).toBeInstanceOf(TagExists);
    expect(error.tag).toBe('v1');
    expect(git(repo, 'rev-parse', 'v1')).toBe(first);
  });

  it('refuses invalid names without creating anything', async () => {
    for (const name of ['', 'a b', 'a..b', '-x', 'HEAD', 'x.lock', 'a~1', 'a\nb']) {
      const error = await rejection(tags.createTag(head(), name));
      expect(error).toBeInstanceOf(ActionError);
      expect(error).not.toBeInstanceOf(TagExists);
    }
    expect(git(repo, 'tag', '--list')).toBe('');
  });

  it('accepts a name with a slash and refuses an unknown commit', async () => {
    await tags.createTag(head(), 'release/1.0');
    expect(git(repo, 'tag', '--list')).toBe('release/1.0');
    expect(await rejection(tags.createTag('f'.repeat(40), 'v9'))).toBeInstanceOf(ActionError);
    await rejection(tags.createTag('not-a-hash', 'v9'));
    expect(git(repo, 'tag', '--list')).toBe('release/1.0');
  });

  it('checkName tells invalid names and existing tags', async () => {
    await tags.checkName('v1');
    await tags.createTag(head(), 'v1');
    await rejection<TagExists>(tags.checkName('v1'));
    await rejection(tags.checkName('a b'));
  });
});

describe('plan', () => {
  it('tells whether the remote has the tag and whether it is the same object', async () => {
    const created = await tags.createTag(head(), 'v1', { message: 'one' });
    let plan = await tags.planTag('v1');
    expect(plan.local).toEqual({ oid: created.oid, commit: head(), annotated: true });
    expect(plan.remotes).toEqual([{ remote: 'origin', sameAsLocal: false }]);
    expect(plan.defaultRemote).toBe('origin');

    await tags.pushTag('v1', 'origin');
    plan = await tags.planTag('v1');
    expect(plan.remotes).toEqual([{ remote: 'origin', oid: created.oid, sameAsLocal: true }]);

    git(repos.remote, 'tag', '-f', 'v1', head());
    plan = await tags.planTag('v1');
    expect(plan.remotes[0]).toEqual({ remote: 'origin', oid: head(), sameAsLocal: false });
  });

  it('plans a tag that exists only on the remote', async () => {
    git(repos.remote, 'tag', 'only-remote', head());
    const plan = await tags.planTag('only-remote');
    expect(plan.local).toBeUndefined();
    expect(plan.remotes).toEqual([{ remote: 'origin', oid: head(), sameAsLocal: false }]);
    expect(plan.onlyReachableByTag).toBe(0);
  });

  it('keeps the local side if a remote cannot be asked and names the remote (F18.4)', async () => {
    await tags.createTag(head(), 'v1');
    git(repo, 'remote', 'add', 'gone', `${repos.dir}/does-not-exist.git`);
    const plan = await tags.planTag('v1');
    const gone = plan.remotes.find((entry) => entry.remote === 'gone');
    expect(gone?.error).toMatch(/\S/);
    expect(gone?.oid).toBeUndefined();
    expect(plan.remotes.find((entry) => entry.remote === 'origin')?.error).toBeUndefined();
    expect(plan.local?.oid).toBe(head());
    expect(plan.defaultRemote).toBe('origin');
  });

  it('limits the remotes asked and refuses an unknown one', async () => {
    git(repo, 'remote', 'add', 'gone', `${repos.dir}/does-not-exist.git`);
    const plan = await tags.planTag('v1', { remotes: ['origin'] });
    expect(plan.remotes.map((entry) => entry.remote)).toEqual(['origin']);
    await rejection<NoRemote>(tags.planTag('v1', { remotes: ['nope'] }));
  });

  it('counts the commits only the tag keeps alive', async () => {
    const base = head();
    git(repo, 'checkout', '-q', '-b', 'side');
    const side = commit(repo, 'side.txt', 'side\n');
    commit(repo, 'side2.txt', 'side\n');
    git(repo, 'tag', 'deep', 'HEAD');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'branch', '-q', '-D', 'side');
    expect((await tags.planTag('deep')).onlyReachableByTag).toBe(2);

    git(repo, 'tag', 'also', side);
    expect((await tags.planTag('deep')).onlyReachableByTag).toBe(1);
    expect((await tags.planTag('also')).onlyReachableByTag).toBe(0);
    git(repo, 'tag', 'base', base);
    expect((await tags.planTag('base')).onlyReachableByTag).toBe(0);
  });

  it('counts nothing for a tag of a tree but reports other failures of the count', async () => {
    git(repo, 'tag', 'tree', 'HEAD^{tree}');
    expect((await tags.planTag('tree')).onlyReachableByTag).toBe(0);

    await tags.createTag(head(), 'v1');
    const failing: Runner = {
      run: (args, options) =>
        args.includes('--count')
          ? Promise.reject(new GitFailed('rev-list failed', args, 128, 'fatal: bad object'))
          : runner.run(args, options),
      stream: (args, options) => runner.stream(args, options),
    };
    const error = await rejection(new TagActions(repo, failing).planTag('v1'));
    expect(error).toBeInstanceOf(GitFailed);
  });

  it('has a default remote only for origin or a single remote', async () => {
    git(repo, 'remote', 'rename', 'origin', 'one');
    expect((await tags.planTag('v1')).defaultRemote).toBe('one');
    git(repo, 'remote', 'add', 'two', repos.remote);
    expect((await tags.planTag('v1')).defaultRemote).toBeUndefined();
  });
});

describe('push', () => {
  it('pushes only that tag', async () => {
    await tags.createTag(head(), 'v1');
    await tags.createTag(head(), 'v2');
    const result = await tags.pushTag('v1', 'origin');
    expect(result).toEqual({ remote: 'origin', name: 'v1', oid: head(), upToDate: false });
    expect(remoteTags()).toBe('v1');
  });

  it('is up to date if the remote has the same object', async () => {
    await tags.createTag(head(), 'v1', { message: 'one' });
    await tags.pushTag('v1', 'origin');
    expect((await tags.pushTag('v1', 'origin')).upToDate).toBe(true);
  });

  it('does not overwrite a tag at another object on the remote', async () => {
    const first = head();
    const second = commit(repo, 'two.txt', 'two\n');
    git(repos.remote, 'tag', 'v1', first);
    await tags.createTag(second, 'v1');
    const error = await rejection<RemoteTagDiffers>(tags.pushTag('v1', 'origin'));
    expect(error).toBeInstanceOf(RemoteTagDiffers);
    expect(error.remote).toBe('origin');
    expect(git(repos.remote, 'rev-parse', 'v1')).toBe(first);
  });

  it('reports a tag that appeared on the remote after the lookup as differing', async () => {
    const first = head();
    const second = commit(repo, 'two.txt', 'two\n');
    await tags.createTag(second, 'v1');
    const racing = new TagActions(
      repo,
      racingRunner(() => git(repos.remote, 'tag', 'v1', first)),
    );
    await rejection<RemoteTagDiffers>(racing.pushTag('v1', 'origin'));
    expect(git(repos.remote, 'rev-parse', 'v1')).toBe(first);
  });

  it('refuses an unknown remote, a missing tag and a changed tag', async () => {
    await tags.createTag(head(), 'v1');
    await rejection<NoRemote>(tags.pushTag('v1', 'nope'));
    await rejection(tags.pushTag('missing', 'origin'));
    await rejection(tags.pushTag('v1', 'origin', { expectedOid: 'a'.repeat(40) }));
    expect(remoteTags()).toBe('');
    await tags.pushTag('v1', 'origin', { expectedOid: head() });
    expect(remoteTags()).toBe('v1');
  });

  it('says there is no remote if none is configured', async () => {
    git(repo, 'remote', 'remove', 'origin');
    await tags.createTag(head(), 'v1');
    const error = await rejection<NoRemote>(tags.pushTag('v1', 'origin'));
    expect(error).toBeInstanceOf(NoRemote);
    expect(error.remote).toBeUndefined();
    const plan = await tags.planTag('v1');
    expect(plan.remotes).toEqual([]);
    expect(plan.defaultRemote).toBeUndefined();
    expect(plan.local?.oid).toBe(head());
  });

  it('does not read an option-like remote as an option', async () => {
    await tags.createTag(head(), 'v1');
    await rejection(tags.pushTag('v1', '--mirror'));
    expect(remoteTags()).toBe('');
  });
});

describe('delete', () => {
  it('deletes the local tag only', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    expect(await tags.deleteTag('v1', { local: oid })).toEqual({ local: true, remotes: [] });
    expect(git(repo, 'tag', '--list')).toBe('');
    expect(remoteTags()).toBe('v1');
  });

  it('deletes the tag on the remote only', async () => {
    const { oid } = await tags.createTag(head(), 'v1', { message: 'one' });
    await tags.pushTag('v1', 'origin');
    const result = await tags.deleteTag('v1', { remotes: [{ remote: 'origin', oid }] });
    expect(result).toEqual({ local: false, remotes: ['origin'] });
    expect(remoteTags()).toBe('');
    expect(git(repo, 'tag', '--list')).toBe('v1');
  });

  it('deletes both sides', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    const result = await tags.deleteTag('v1', {
      local: oid,
      remotes: [{ remote: 'origin', oid }],
    });
    expect(result).toEqual({ local: true, remotes: ['origin'] });
    expect(git(repo, 'tag', '--list')).toBe('');
    expect(remoteTags()).toBe('');
  });

  it('does not delete a tag that moved on the remote and keeps the local tag (F18.5)', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    const seen = (await tags.planTag('v1')).remotes[0]?.oid ?? '';
    const second = commit(repo, 'two.txt', 'two\n');
    git(repo, 'push', '-q', 'origin', 'main');
    git(repos.remote, 'tag', '-f', 'v1', second);

    const error = await rejection<RemoteTagMoved>(
      tags.deleteTag('v1', { local: oid, remotes: [{ remote: 'origin', oid: seen }] }),
    );
    expect(error).toBeInstanceOf(RemoteTagMoved);
    expect(error.remote).toBe('origin');
    expect(git(repos.remote, 'rev-parse', 'v1')).toBe(second);
    expect(git(repo, 'tag', '--list')).toBe('v1');
  });

  it('does not delete a tag that moved between the lookup and the push (lease)', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    const second = commit(repo, 'two.txt', 'two\n');
    git(repo, 'push', '-q', 'origin', 'main');
    const racing = new TagActions(
      repo,
      racingRunner(() => git(repos.remote, 'tag', '-f', 'v1', second)),
    );
    const error = await rejection<RemoteTagMoved>(
      racing.deleteTag('v1', { local: oid, remotes: [{ remote: 'origin', oid }] }),
    );
    expect(error).toBeInstanceOf(RemoteTagMoved);
    expect(git(repos.remote, 'rev-parse', 'v1')).toBe(second);
    expect(git(repo, 'tag', '--list')).toBe('v1');
  });

  it('does not delete a local tag that moved while the remotes were deleted (lease)', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    const second = commit(repo, 'two.txt', 'two\n');
    let pushes = 0;
    const racing = {
      run: async (args, options) => {
        const out = await runner.run(args, options);
        if (args.includes('push') && pushes++ === 0) git(repo, 'tag', '-f', 'v1', second);
        return out;
      },
    } as Runner;
    const error = await rejection<ActionError>(
      new TagActions(repo, racing).deleteTag('v1', {
        local: oid,
        remotes: [{ remote: 'origin', oid }],
      }),
    );
    expect(error.message).toContain('It was deleted on origin.');
    expect(git(repo, 'rev-parse', 'refs/tags/v1')).toBe(second);
  });

  it('treats a tag that vanished from the remote as changed', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    git(repos.remote, 'tag', '-d', 'v1');
    await rejection<RemoteTagMoved>(
      tags.deleteTag('v1', { local: oid, remotes: [{ remote: 'origin', oid }] }),
    );
    expect(git(repo, 'tag', '--list')).toBe('v1');
  });

  it('refuses if the local tag changed since the plan, and an empty selection', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    git(repo, 'tag', '-f', '-a', '-m', 'now annotated', 'v1', head());
    await rejection(tags.deleteTag('v1', { local: oid }));
    expect(git(repo, 'tag', '--list')).toBe('v1');
    await rejection(tags.deleteTag('v1', {}));
    await rejection(tags.deleteTag('v1', { remotes: [] }));
  });

  it('deletes nothing if a remote of the selection does not exist', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await rejection<NoRemote>(
      tags.deleteTag('v1', { local: oid, remotes: [{ remote: 'nope', oid }] }),
    );
    expect(git(repo, 'tag', '--list')).toBe('v1');
  });

  it('keeps the local tag and says what is gone if a later remote fails', async () => {
    const { oid } = await tags.createTag(head(), 'v1');
    await tags.pushTag('v1', 'origin');
    const second = `${repos.dir}/second.git`;
    git(repos.dir, 'init', '-q', '--bare', second);
    git(repo, 'remote', 'add', 'second', second);
    await tags.pushTag('v1', 'second');
    const hook = join(second, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "no deletes here" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const error = await rejection<ActionError>(
      tags.deleteTag('v1', {
        local: oid,
        remotes: [
          { remote: 'origin', oid },
          { remote: 'second', oid },
        ],
      }),
    );
    expect(error.message).toContain('deleted on origin');
    expect(error.gitMessage).toMatch(/\S/);
    expect(git(repo, 'tag', '--list')).toBe('v1');
    expect(remoteTags()).toBe('');
    expect(git(second, 'tag', '--list')).toBe('v1');
  });
});
