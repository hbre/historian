// TagActions: create, push and delete tags (SPEC F18, DESIGN "Cherry-pick, revert, reset, tags").
// No `vscode` import.
//
// Decisions:
// - An existing tag is never moved, locally or on a remote. Pushes are never forced; a remote tag
//   at another object is `RemoteTagDiffers`.
// - Only the single tag is pushed (`refs/tags/<name>`), never `--tags` or follow-tags.
// - The plan asks every remote with `ls-remote` (network). A remote that cannot be asked is
//   reported with its `error`, the other sides stay usable (F18.4).
// - A deletion is leased on what the plan saw: the oid of the local tag and of the tag on each
//   remote. Remotes are checked again before anything is deleted, then the remotes are deleted
//   (with `--force-with-lease`), the local tag last, so that a failed push leaves the local tag.
// - Annotated tags: the oid of a tag is the tag object, not the commit it points to.

import { listOf, t } from '../shared/l10n';
import { ActionError, NoRemote, RemoteTagDiffers, RemoteTagMoved, TagExists } from './actionErrors';
import { createExecRunner, GitFailed, type Runner, type RunOptions } from './exec';
import { assertHash } from './gitActions';
import { checkTagName, remoteNames, revParseCommit, tagObject, tagOnlyCommits } from './gitArgs';
import * as writes from './gitWriteArgs';
import { defaultRemote } from '../shared/remotes';

/** The local tag, as the dialogs show it. */
export interface LocalTag {
  /** The tag object if annotated, else the commit. Pass it back as the lease. */
  oid: string;
  /** The commit the tag points to; `undefined` if it points to another kind of object. */
  commit?: string;
  annotated: boolean;
}

/** What one remote says about the tag. */
export interface RemoteTag {
  remote: string;
  /** The object the tag has on the remote; `undefined` if the remote does not have it. */
  oid?: string;
  /** The remote has the tag at the same object as the local one. */
  sameAsLocal: boolean;
  /** Why the remote could not be asked (F18.4); then `oid` is not known. */
  error?: string;
}

export interface TagPlan {
  name: string;
  /** `undefined` if there is no local tag of that name. */
  local?: LocalTag;
  /** One entry per remote asked, in the order of `git remote`. */
  remotes: RemoteTag[];
  /** The remote a push is offered to first: `origin`, else the only one. */
  defaultRemote?: string;
  /**
   * Commits that are reachable from no other tag, branch, remote-tracking branch or HEAD, so a
   * deletion of the local tag makes them unreachable (0 without local tag).
   */
  onlyReachableByTag: number;
}

export interface CreateTagOptions {
  /** A message makes the tag annotated; empty or blank means lightweight (F18.1). */
  message?: string;
}

export interface CreatedTag {
  name: string;
  /** The tagged commit. */
  hash: string;
  /** Pass to `pushTag` as `expectedOid`. */
  oid: string;
  annotated: boolean;
}

export interface PushTagOptions {
  /** The oid of the local tag the user saw (`LocalTag.oid`); `ActionError` if it differs now. */
  expectedOid?: string;
}

export interface PushTagResult {
  remote: string;
  name: string;
  oid: string;
  /** The remote had the tag at this object already; nothing was pushed. */
  upToDate: boolean;
}

/** The sides of a deletion the user selected, each with the oid the plan saw. */
export interface TagDeletion {
  /** `LocalTag.oid`: delete the local tag if it is still there. */
  local?: string;
  /** `RemoteTag.oid` per remote: delete the tag there if it is still at this object. */
  remotes?: { remote: string; oid: string }[];
}

export interface DeleteTagResult {
  local: boolean;
  /** Remotes the tag was deleted on. */
  remotes: string[];
}

/** Parses `ls-remote --tags <remote> refs/tags/<name>`: the oid of exactly that ref. */
export function parseLsRemoteTag(output: string, name: string): string | undefined {
  const ref = `refs/tags/${name}`;
  for (const line of output.split('\n')) {
    const [oid, found] = line.trimEnd().split('\t');
    if (found === ref && oid !== undefined && oid.length > 0) return oid;
  }
  return undefined;
}

export class TagActions {
  /**
   * @param root top of the work tree of the view (cwd of all calls); may be a linked worktree
   * @param runner Runner, default `createExecRunner()`
   */
  constructor(
    readonly root: string,
    private readonly runner: Runner = createExecRunner(),
  ) {}

  /**
   * Whether `name` can be used for a new tag: a valid name that no local tag has. For the input
   * box of the dialog; the message is for the user.
   *
   * @throws ActionError (invalid name), TagExists
   */
  async checkName(name: string): Promise<void> {
    await this.assertValidName(name);
    if ((await this.localTag(name)) !== undefined) throw new TagExists(name);
  }

  /**
   * Creates a tag at the commit `hash` (F18.1): annotated with a message, lightweight without.
   * Never moves an existing tag. Does not push; call `pushTag` for F18.2.
   *
   * @throws ActionError (invalid name, unknown commit), TagExists, GitFailed
   */
  async createTag(hash: string, name: string, options: CreateTagOptions = {}): Promise<CreatedTag> {
    assertHash(hash);
    await this.checkName(name);
    const commit = await this.commitOf(hash);
    if (commit === undefined) {
      throw new ActionError(t('commit.unknown', { commit: hash }));
    }
    const message = options.message?.trim() ? options.message : undefined;
    try {
      await this.write(writes.createTag(name, commit, message));
    } catch (error) {
      // Somebody else made the tag between the check and the call.
      if (error instanceof GitFailed && /already exists/i.test(error.stderr)) {
        throw new TagExists(name, error.stderr);
      }
      throw error;
    }
    const local = await this.localTag(name);
    if (local === undefined) throw new ActionError(t('tag.notCreated', { tag: name }));
    return { name, hash: commit, oid: local.oid, annotated: local.annotated };
  }

  /**
   * What the dialogs of the push (F18.2) and the deletion (F18.3) need: the local tag and what each
   * remote has. Asks the remotes (network); `remotes` limits which ones. A remote that cannot be
   * asked has an `error` (F18.4). Changes nothing.
   *
   * @throws ActionError (invalid name), NoRemote (a named remote does not exist)
   */
  async planTag(name: string, options: { remotes?: readonly string[] } = {}): Promise<TagPlan> {
    await this.assertValidName(name);
    const all = await this.remoteNames();
    const asked = options.remotes ?? all;
    for (const remote of asked) {
      if (!all.includes(remote)) throw new NoRemote(remote);
    }
    const local = await this.localTag(name);
    const remotes = await Promise.all(
      asked.map(async (remote): Promise<RemoteTag> => {
        try {
          const oid = await this.remoteOid(remote, name);
          return {
            remote,
            ...(oid === undefined ? {} : { oid }),
            sameAsLocal: oid === local?.oid && oid !== undefined,
          };
        } catch (error) {
          return { remote, sameAsLocal: false, error: reasonOf(error) };
        }
      }),
    );
    const plan: TagPlan = {
      name,
      remotes,
      onlyReachableByTag: local === undefined ? 0 : await this.onlyReachableByTag(name),
    };
    if (local !== undefined) plan.local = local;
    const proposed = defaultRemote(all);
    if (proposed !== undefined) plan.defaultRemote = proposed;
    return plan;
  }

  /**
   * Pushes the one tag `name` to `remote` (F18.2). Asks the remote first: a tag at another
   * object is `RemoteTagDiffers` and nothing is pushed; the same object is `upToDate`.
   *
   * @throws NoRemote, ActionError (no such tag, the tag changed), RemoteTagDiffers, GitFailed
   */
  async pushTag(
    name: string,
    remote: string,
    options: PushTagOptions = {},
  ): Promise<PushTagResult> {
    await this.assertValidName(name);
    await this.assertRemote(remote);
    const local = await this.localTag(name);
    if (local === undefined) throw new ActionError(t('tag.missing', { tag: name }));
    if (options.expectedOid !== undefined && options.expectedOid !== local.oid) {
      throw new ActionError(t('tag.changed', { tag: name }));
    }
    const remoteOid = await this.remoteOid(remote, name);
    if (remoteOid === local.oid) return { remote, name, oid: local.oid, upToDate: true };
    if (remoteOid !== undefined) throw new RemoteTagDiffers(remote, name);
    try {
      await this.write(writes.pushTag(remote, name));
    } catch (error) {
      // Somebody pushed another object between the lookup and the push.
      if (error instanceof GitFailed && /rejected|already exists|stale info/i.test(error.stderr)) {
        throw new RemoteTagDiffers(remote, name, error.stderr);
      }
      throw error;
    }
    return { remote, name, oid: local.oid, upToDate: false };
  }

  /**
   * Deletes the selected sides of the tag (F18.3). Everything is read again before anything is
   * deleted: a local tag or a remote tag that is not at the oid the plan saw stops the whole
   * deletion (`RemoteTagMoved` for a remote, F18.5). The remotes go first, then the local tag.
   * If a remote fails after others succeeded, the error names what is gone already.
   *
   * @throws ActionError (nothing selected, local tag changed), NoRemote, RemoteTagMoved, GitFailed
   */
  async deleteTag(name: string, selection: TagDeletion): Promise<DeleteTagResult> {
    await this.assertValidName(name);
    const remotes = selection.remotes ?? [];
    if (selection.local === undefined && remotes.length === 0) {
      throw new ActionError(t('tag.delete.nothingSelected'));
    }
    for (const { remote } of remotes) await this.assertRemote(remote);
    if (selection.local !== undefined) {
      const local = await this.localTag(name);
      if (local?.oid !== selection.local) {
        throw new ActionError(t('tag.changed', { tag: name }));
      }
    }
    for (const { remote, oid } of remotes) {
      if ((await this.remoteOid(remote, name)) !== oid) {
        throw new RemoteTagMoved(remote, name, '');
      }
    }

    const deleted: string[] = [];
    for (const { remote, oid } of remotes) {
      try {
        await this.write(writes.pushDeleteTag(remote, name, oid));
      } catch (error) {
        throw this.deleteFailure(error, remote, name, deleted);
      }
      deleted.push(remote);
    }
    if (selection.local !== undefined) {
      try {
        await this.write(writes.deleteTag(name, selection.local));
      } catch (error) {
        // Leased: the local tag changed while the remotes were deleted.
        const sentences = [t('tag.delete.localChanged', { tag: name })];
        if (deleted.length > 0) {
          sentences.push(t('tag.delete.localChanged.remotes', { remotes: listOf(deleted) }));
        }
        throw new ActionError(sentences.join(' '), error instanceof GitFailed ? error.stderr : '');
      }
    }
    return { local: selection.local !== undefined, remotes: deleted };
  }

  private deleteFailure(error: unknown, remote: string, name: string, deleted: string[]): unknown {
    if (!(error instanceof GitFailed)) return error;
    if (/stale info/i.test(error.stderr)) return new RemoteTagMoved(remote, name, error.stderr);
    const sentences = [t('tag.delete.failed', { tag: name, remote })];
    if (deleted.length > 0) {
      sentences.push(t('tag.delete.failed.remotes', { remotes: listOf(deleted) }));
    }
    return new ActionError(sentences.join(' '), error.stderr);
  }

  /** @throws ActionError (invalid name) */
  private async assertValidName(name: string): Promise<void> {
    const invalid = (): ActionError => new ActionError(t('tag.invalid', { tag: name }));
    if (name.length === 0 || name.startsWith('-') || name === 'HEAD' || name.includes('\0')) {
      throw invalid();
    }
    try {
      await this.read(checkTagName(name));
    } catch (error) {
      if (error instanceof GitFailed) throw invalid();
      throw error;
    }
  }

  private async localTag(name: string): Promise<LocalTag | undefined> {
    const oid = await this.optional(tagObject(name));
    if (oid === undefined) return undefined;
    const commit = await this.commitOf(`refs/tags/${name}`);
    return { oid, ...(commit === undefined ? {} : { commit }), annotated: oid !== commit };
  }

  private commitOf(rev: string): Promise<string | undefined> {
    return this.optional(revParseCommit(rev));
  }

  private async onlyReachableByTag(name: string): Promise<number> {
    try {
      const count = Number.parseInt((await this.read(tagOnlyCommits(name))).trim(), 10);
      return Number.isNaN(count) ? 0 : count;
    } catch (error) {
      // A tag of a tree or blob has no commits; any other failure is reported.
      if (error instanceof GitFailed && (await this.commitOf(`refs/tags/${name}`)) === undefined) {
        return 0;
      }
      throw error;
    }
  }

  /** The oid of the tag on the remote; asks the remote. */
  private async remoteOid(remote: string, name: string): Promise<string | undefined> {
    return parseLsRemoteTag(await this.write(writes.lsRemoteTag(remote, name)), name);
  }

  private async remoteNames(): Promise<string[]> {
    return (await this.read(remoteNames())).split('\n').filter((line) => line.length > 0);
  }

  private async assertRemote(remote: string): Promise<void> {
    const all = await this.remoteNames();
    if (all.length === 0) throw new NoRemote();
    if (!all.includes(remote)) throw new NoRemote(remote);
  }

  /** The trimmed output of a read call; `undefined` if it printed nothing (exit code 1). */
  private async optional(args: readonly string[]): Promise<string | undefined> {
    try {
      const out = (await this.read(args)).trim();
      return out.length > 0 ? out : undefined;
    } catch (error) {
      if (error instanceof GitFailed && error.exitCode === 1) return undefined;
      throw error;
    }
  }

  private async read(args: readonly string[]): Promise<string> {
    return (await this.runner.run(args, { cwd: this.root })).toString('utf8');
  }

  /** A writing call (or one that needs the network), with the longer timeout. */
  private async write(args: readonly string[]): Promise<string> {
    const options: RunOptions = { cwd: this.root, timeoutMs: writes.WRITE_TIMEOUT_MS };
    return (await this.runner.run(args, options)).toString('utf8');
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof GitFailed) {
    const line = error.stderr
      .split('\n')
      .map((text) => text.trim())
      .find((text) => text.length > 0);
    return line ?? error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
