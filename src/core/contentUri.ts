// URIs of file contents at a revision (DESIGN "Diffs"):
// `historian-git:/<path>?repo=<root>&ref=<rev>`. No `vscode` import: only path and query strings.
import { isAbsolute } from 'node:path';

export const CONTENT_SCHEME = 'historian-git';

/** `ref` of the side that has no content (added or deleted file, parent of the root commit). */
export const EMPTY_REF = 'empty';

const REF_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?:\^1)?$/;

export interface ContentTarget {
  repo: string;
  /** Hash, `<hash>^1` or `EMPTY_REF`. */
  ref: string;
  /** Relative to the repo root, with `/`. */
  path: string;
}

/** The decoded `path` and `query` components of the URI. */
export function contentUriParts(target: ContentTarget): { path: string; query: string } {
  return {
    path: `/${target.path}`,
    query: new URLSearchParams({ repo: target.repo, ref: target.ref }).toString(),
  };
}

/**
 * Reverse of `contentUriParts`. Such a URI can come from anywhere (links, restored editors), so
 * everything that goes to Git is checked; `undefined` if it is not acceptable.
 */
export function parseContentUri(path: string, query: string): ContentTarget | undefined {
  const params = new URLSearchParams(query);
  const repo = params.get('repo') ?? '';
  const ref = params.get('ref') ?? '';
  const file = path.replace(/^\//, '');
  if (!isAbsolute(repo) || (ref !== EMPTY_REF && !REF_RE.test(ref))) {
    return undefined;
  }
  if (file === '' || file.includes('\0') || repo.includes('\0')) {
    return undefined;
  }
  return { repo, ref, path: file };
}
