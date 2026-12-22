// `node:path` in the app bundles (esbuild.app.mjs): the POSIX functions of path-browserify. On
// Windows, paths have `/` too (src-tauri/src/paths.rs), but start with a drive or a share.
import posix from 'path-browserify';

type Path = Pick<
  typeof posix,
  'basename' | 'dirname' | 'isAbsolute' | 'join' | 'normalize' | 'relative' | 'resolve' | 'sep'
>;

/** `C:` or `//server/share`, in front of a POSIX path. */
const ROOT_RE = /^(?:[a-z]:(?=\/)|\/\/[^/]+\/[^/]+(?=\/|$))/i;

function split(path: string): [root: string, rest: string] {
  const root = ROOT_RE.exec(path)?.[0] ?? '';
  const rest = path.slice(root.length);
  return [root, root !== '' && rest === '' ? '/' : rest];
}

/** For Windows paths with `/`. */
export const windowsPath: Path = {
  sep: '/',
  isAbsolute: (path) => ROOT_RE.test(path),
  basename: (path, suffix) => posix.basename(split(path)[1], suffix),
  dirname(path) {
    const [root, rest] = split(path);
    return root + posix.dirname(rest);
  },
  normalize(path) {
    const [root, rest] = split(path);
    return root + posix.normalize(rest);
  },
  join(first = '', ...others) {
    const [root, rest] = split(first);
    return root + posix.join(rest, ...others);
  },
  resolve(...paths) {
    const [last = '', ...after] = paths.slice(
      paths.map((path) => ROOT_RE.test(path)).lastIndexOf(true),
    );
    if (!ROOT_RE.test(last)) {
      throw new Error('A page has no current folder.');
    }
    const [root, rest] = split(last);
    return root + posix.resolve(rest, ...after);
  },
  /** On another drive or share, `to` itself. */
  relative(from, to) {
    const [fromRoot, fromRest] = split(from);
    const [toRoot, toRest] = split(to);
    return fromRoot.toLowerCase() === toRoot.toLowerCase() ? posix.relative(fromRest, toRest) : to;
  },
};

const path: Path = navigator.userAgent.includes('Windows') ? windowsPath : posix;

export const { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } = path;
