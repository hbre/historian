// Parsers for `for-each-ref`, `remote`, `worktree list` and the other listings of the writing
// actions (formats: see the functions in gitArgs.ts).

/** One line of `branchRefs`. */
export interface RefEntry {
  kind: 'local' | 'remote' | 'tag';
  /** Full name, `refs/…`. */
  refName: string;
  /** Short name: `main`, `origin/main`, `v1.0`. */
  name: string;
  sha: string;
  /** Full name of the upstream of a local branch. */
  upstream?: string;
  /** Remote of the upstream; `.` for a local branch as upstream. */
  upstreamRemote?: string;
  /** Full name of the upstream branch on that remote. */
  upstreamBranch?: string;
  /** Target of a symbolic ref such as `refs/remotes/origin/HEAD`. */
  symref?: string;
}

const PREFIXES = [
  ['refs/heads/', 'local'],
  ['refs/remotes/', 'remote'],
  ['refs/tags/', 'tag'],
] as const;

export function parseBranchRefs(output: string): RefEntry[] {
  const entries: RefEntry[] = [];
  for (const line of output.split('\n')) {
    const [refName = '', sha = '', upstream, upstreamRemote, upstreamBranch, symref] =
      line.split('\0');
    const match = PREFIXES.find(([prefix]) => refName.startsWith(prefix));
    if (match === undefined) {
      continue;
    }
    const [prefix, kind] = match;
    const entry: RefEntry = { kind, refName, name: refName.slice(prefix.length), sha };
    if (upstream) entry.upstream = upstream;
    if (upstreamRemote) entry.upstreamRemote = upstreamRemote;
    if (upstreamBranch) entry.upstreamBranch = upstreamBranch;
    if (symref) entry.symref = symref;
    entries.push(entry);
  }
  return entries;
}

export function parseRemoteNames(output: string): string[] {
  return output.split('\n').filter((line) => line !== '');
}

/**
 * The branches on a remote that a fetch writes to `trackingRef`, according to all its fetch
 * refspecs (full ref names, without duplicates).
 */
export function sourcesOfTrackingRef(trackingRef: string, refspecs: readonly string[]): string[] {
  const sources = new Set<string>();
  for (const refspec of refspecs) {
    if (refspec.startsWith('^')) {
      continue;
    }
    const [source = '', target = ''] = refspec.replace(/^\+/, '').split(':');
    const star = target.indexOf('*');
    if (star < 0) {
      if (target === trackingRef && source !== '') sources.add(source);
      continue;
    }
    const head = target.slice(0, star);
    const tail = target.slice(star + 1);
    if (
      trackingRef.length > head.length + tail.length &&
      trackingRef.startsWith(head) &&
      trackingRef.endsWith(tail)
    ) {
      const part = trackingRef.slice(head.length, trackingRef.length - tail.length);
      // A refspec has at most one `*` per side.
      const at = source.indexOf('*');
      sources.add(at < 0 ? source : source.slice(0, at) + part + source.slice(at + 1));
    }
  }
  return [...sources];
}

/** One record of `worktree list --porcelain`. */
export interface Worktree {
  path: string;
  head?: string;
  /** Short name of the checked-out branch; missing if detached or bare. */
  branch?: string;
  bare: boolean;
  detached: boolean;
  /** Reason, possibly empty, if the worktree is locked. */
  locked?: string;
  /** Reason if Git considers the worktree prunable (e.g. its directory is gone). */
  prunable?: string;
}

/** @param separator `\0` for `-z`, else `\n`. Records end with an empty field. */
export function parseWorktrees(output: string, separator: '\0' | '\n'): Worktree[] {
  const worktrees: Worktree[] = [];
  let current: Worktree | undefined;
  for (const field of output.split(separator)) {
    const space = field.indexOf(' ');
    const key = space < 0 ? field : field.slice(0, space);
    const value = space < 0 ? '' : field.slice(space + 1);
    if (key === 'worktree') {
      current = { path: value, bare: false, detached: false };
      worktrees.push(current);
    } else if (current === undefined) {
      continue;
    } else if (key === 'HEAD') {
      current.head = value;
    } else if (key === 'branch') {
      current.branch = value.replace(/^refs\/heads\//, '');
    } else if (key === 'bare') {
      current.bare = true;
    } else if (key === 'detached') {
      current.detached = true;
    } else if (key === 'locked') {
      current.locked = value;
    } else if (key === 'prunable') {
      current.prunable = value;
    }
  }
  return worktrees;
}

export interface StatusLists {
  /** Modified, staged or untracked entries. */
  changed: string[];
  /** Ignored files and directories. */
  ignored: string[];
}

/** `status --porcelain -z --no-renames`: `XY <path>` per entry. */
export function parseStatusEntries(output: string): StatusLists {
  const lists: StatusLists = { changed: [], ignored: [] };
  for (const entry of output.split('\0')) {
    if (entry.length < 4) continue;
    (entry.startsWith('!! ') ? lists.ignored : lists.changed).push(entry.slice(3));
  }
  return lists;
}

export interface StashEntry {
  sha: string;
  /** `stash@{n}`. */
  entry: string;
  subject: string;
}

export function parseStashList(output: string): StashEntry[] {
  return output
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [sha = '', entry = '', subject = ''] = line.split('\0');
      return { sha, entry, subject };
    });
}
