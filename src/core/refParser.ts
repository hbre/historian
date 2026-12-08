// Parser for the ref decoration `%D` from `git log` (see docs/DESIGN.md, data model).
//
// Decisions:
// - `HEAD -> main` (HEAD points to a branch) yields only `{ kind: 'branch', name: 'main',
//   isCurrent: true }` and NO separate `head` ref. A `head` ref (`name: 'HEAD'`,
//   `isCurrent: true`) only arises with a detached HEAD (`HEAD` alone). So for the
//   renderer: a ref with `kind === 'head'` means "HEAD is detached", a branch with
//   `isCurrent` is the current branch; every ref corresponds to exactly one badge.
// - Local and remote branches: with `--decorate=full`, `%D` yields full names
//   (`refs/heads/…`, `refs/remotes/…`, `refs/tags/…`); these are assigned unambiguously.
//   gitArgs.logBlock sets `--decorate=full`. Only as a fallback for short names is
//   `feature/x` distinguishable from `origin/main` via the list of known remotes
//   (`remotes`, default `['origin']`): a name `<remote>/<rest>` counts as a remote branch.
// - Unknown entries (e.g. `grafted`, `replaced`, `refs/bisect/…`, `refs/notes/…`) are skipped,
//   not reported as errors: the decoration is pure additional information.
// - Names are always returned in short form (`main`, `origin/main`, `v1.0`, `stash`).

import type { Ref } from '../shared/types';

const HEAD_ARROW = 'HEAD -> ';
const TAG_PREFIX = 'tag: ';
const IGNORED = new Set(['grafted', 'replaced']);

/** Assigns a full ref name (`refs/...`); `undefined` for unknown namespaces. */
function fromFullName(name: string): Ref | undefined {
  if (name.startsWith('refs/heads/')) {
    return { kind: 'branch', name: name.slice('refs/heads/'.length) };
  }
  if (name.startsWith('refs/remotes/')) {
    return { kind: 'remote', name: name.slice('refs/remotes/'.length) };
  }
  if (name.startsWith('refs/tags/')) {
    return { kind: 'tag', name: name.slice('refs/tags/'.length) };
  }
  if (name === 'refs/stash') {
    return { kind: 'stash', name: 'stash' };
  }
  return undefined;
}

/** Assigns a branch name (full or short) as a local or remote branch. */
function classifyBranch(name: string, remotes: readonly string[]): Ref | undefined {
  if (name.startsWith('refs/')) {
    return fromFullName(name);
  }
  if (remotes.some((remote) => name.startsWith(`${remote}/`))) {
    return { kind: 'remote', name };
  }
  return { kind: 'branch', name };
}

function parseEntry(entry: string, remotes: readonly string[]): Ref | undefined {
  if (entry === 'HEAD') {
    return { kind: 'head', name: 'HEAD', isCurrent: true };
  }
  if (entry.startsWith(HEAD_ARROW)) {
    const branch = classifyBranch(entry.slice(HEAD_ARROW.length), remotes);
    return branch === undefined ? undefined : { ...branch, isCurrent: true };
  }
  if (entry.startsWith(TAG_PREFIX)) {
    const tag = entry.slice(TAG_PREFIX.length);
    if (tag.startsWith('refs/')) {
      return fromFullName(tag);
    }
    return { kind: 'tag', name: tag };
  }
  if (IGNORED.has(entry)) {
    return undefined;
  }
  return classifyBranch(entry, remotes);
}

/**
 * Splits the `%D` decoration of a commit into refs, in Git's order.
 *
 * @param decoration e.g. `HEAD -> main, tag: v1.0, origin/main, feature`; empty → `[]`
 * @param remotes known remote names (only relevant for short names), default `['origin']`
 */
export function parseRefs(decoration: string, remotes: readonly string[] = ['origin']): Ref[] {
  const refs: Ref[] = [];
  for (const raw of decoration.split(', ')) {
    const entry = raw.trim();
    if (entry.length === 0) {
      continue;
    }
    const ref = parseEntry(entry, remotes);
    if (ref !== undefined) {
      refs.push(ref);
    }
  }
  return refs;
}
