/**
 * Start requests for the log view (SPEC F1.3, DESIGN "Start flow (URI and tgit)").
 *
 * Pure logic without `vscode` and without the file system: parsing and building the URI
 * `vscode://<extId>/log?repo=<abs>&path=<rel>`, matching against the workspace folders,
 * and evaluating a cached request from `globalState`.
 * Whether the repo exists and is a Git repo is checked only by the VS Code layer.
 */

/** A request to open the log view for a repo (and optionally a path within it). */
export interface LaunchRequest {
  /** Absolute path to the repo (POSIX `/…`, Windows `C:\…`/`C:/…` or UNC `\\server\share…`). */
  repo: string;
  /**
   * Path relative to the repo with `/` as separator, normalized (without `.`/`..` segments).
   * `undefined` or omitted means: whole repo.
   */
  path?: string;
}

/** A request stored in `globalState`; `createdAt` in milliseconds since epoch. */
export type PendingLaunch = LaunchRequest & { createdAt: number };

/**
 * Maximum age of a request in milliseconds. A request aged exactly
 * 60,000 ms is still valid; from 60,001 ms on it counts as expired.
 */
export const PENDING_MAX_AGE_MS = 60_000;

/**
 * Tolerance for clock skew in milliseconds: a request whose `createdAt` lies more than
 * 5,000 ms in the future counts as invalid and is discarded.
 */
export const PENDING_MAX_CLOCK_SKEW_MS = 5_000;

/** Key in `globalState` under which the caller stores the request. */
export const PENDING_STATE_KEY = 'historian.pending';

/** Result of {@link takePending}. */
export interface TakePendingResult {
  /** The request to execute, if there is one and it matches this window. */
  request?: LaunchRequest;
  /**
   * `true`: the caller should delete the entry from `globalState` (it was returned or is
   * expired or invalid). `false`: leave the entry (there is none, or it belongs to another
   * window that should still pick it up).
   */
  discard: boolean;
}

const NUL = '\u0000';

/** Windows drive path with a separator after the colon, e.g. `C:\` or `c:/`. */
const WINDOWS_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;
/** Starts with a drive letter (also drive-relative such as `C:foo`). */
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/;
/**
 * UNC path `\\server\share…` (followed by `/` as well). It must start with two backslashes:
 * `//host/dir` is a valid POSIX path and is therefore treated like any POSIX path
 * (case-sensitive, `\` is not a separator).
 */
const UNC_PATH = /^\\{2}[^\\/]+[\\/]+[^\\/]+/;

/** Checks whether `p` is an absolute path (POSIX, Windows drive or UNC). */
function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || WINDOWS_DRIVE_ABSOLUTE.test(p) || UNC_PATH.test(p);
}

/** `true` for Windows paths (drive or UNC); there `\` and `/` are equivalent separators. */
function isWindowsPath(p: string): boolean {
  return WINDOWS_DRIVE_PREFIX.test(p) || UNC_PATH.test(p);
}

/** Validates the repo path; returns it unchanged or an error. */
function validateRepo(repo: string | undefined): string | Error {
  if (repo === undefined || repo === '') {
    return new Error('The parameter "repo" is missing in the start URI.');
  }
  if (repo.includes(NUL)) {
    return new Error('The repo path contains an invalid NUL character.');
  }
  if (!isAbsolutePath(repo)) {
    return new Error(`The repo path "${repo}" is not an absolute path.`);
  }
  return repo;
}

/**
 * Validates and normalizes the relative path. Empty and `.` segments are dropped, `..` is
 * resolved. If no segment remains, the result is `undefined` (whole repo).
 *
 * Backslashes count as separators only for a Windows repo (`windows = true`); on POSIX `\`
 * is a legal character in a file name (`a\b.txt` is kept).
 */
function normalizeRelativePath(
  path: string | undefined,
  windows: boolean,
): string | undefined | Error {
  if (path === undefined) {
    return undefined;
  }
  if (path.includes(NUL)) {
    return new Error('The path contains an invalid NUL character.');
  }
  // Drive letters only for Windows repos: on POSIX `a:b.txt` is a legal file name.
  if (
    path.startsWith('/') ||
    (windows && (path.startsWith('\\') || WINDOWS_DRIVE_PREFIX.test(path)))
  ) {
    return new Error(`The path "${path}" must be relative to the repo.`);
  }
  const segments: string[] = [];
  for (const segment of path.split(windows ? /[\\/]/ : '/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return new Error(`The path "${path}" leads outside the repo.`);
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? undefined : segments.join('/');
}

/** Validates repo and path together and builds a {@link LaunchRequest} from them. */
function makeRequest(repo: string | undefined, path: string | undefined): LaunchRequest | Error {
  const validRepo = validateRepo(repo);
  if (validRepo instanceof Error) {
    return validRepo;
  }
  const normalizedPath = normalizeRelativePath(path, isWindowsPath(validRepo));
  if (normalizedPath instanceof Error) {
    return normalizedPath;
  }
  return normalizedPath === undefined
    ? { repo: validRepo }
    : { repo: validRepo, path: normalizedPath };
}

/** Decodes a component via percent-decoding; `+` stays a plus. */
function decodeComponent(raw: string): string | Error {
  try {
    return decodeURIComponent(raw);
  } catch {
    return new Error(`The start URI contains an invalid encoding: "${raw}".`);
  }
}

/**
 * Parses the query string of a start URI (`repo=…&path=…`, a leading `?` is tolerated)
 * and validates it.
 *
 * Contract: the caller passes `vscode.Uri.query`, i.e. the query **decoded once** by VS Code
 * (VS Code decodes the query of an incoming URI completely; `uri.toString()` re-encodes
 * differently and is therefore unsuitable). So that an `&` or `=` in the path remains
 * unambiguous, {@link buildLaunchUri} and `tgit` encode each value **twice**
 * (`encodeURIComponent(encodeURIComponent(v))`).
 *
 * Decoding here: split at `&` and at the first `=`, then per key and value one pass of plain
 * percent-decoding per RFC 3986 (`decodeURIComponent`). A `+` is **not** read as a space
 * (unlike `URLSearchParams`/form encoding), because the URI is not a form and `+` is a legal
 * character in file names. Unknown parameters are ignored; duplicate `repo`/`path` is an error.
 *
 * Errors are returned as an `Error` with an English message, not thrown.
 * The existence of the repo is not checked here.
 */
export function parseLaunchUri(query: string): LaunchRequest | Error {
  const text = query.startsWith('?') ? query.slice(1) : query;
  const values = new Map<string, string>();
  for (const pair of text.split('&')) {
    if (pair === '') {
      continue;
    }
    const eq = pair.indexOf('=');
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    const rawValue = eq < 0 ? '' : pair.slice(eq + 1);
    const key = decodeComponent(rawKey);
    if (key instanceof Error) {
      return key;
    }
    if (key !== 'repo' && key !== 'path') {
      continue;
    }
    if (values.has(key)) {
      return new Error(`The parameter "${key}" occurs more than once in the start URI.`);
    }
    const value = decodeComponent(rawValue);
    if (value instanceof Error) {
      return value;
    }
    values.set(key, value);
  }
  return makeRequest(values.get('repo'), values.get('path'));
}

/** Double encoding of a query value (see {@link parseLaunchUri}). */
function encodeTwice(value: string): string {
  return encodeURIComponent(encodeURIComponent(value));
}

/**
 * Builds the start URI `vscode://<extId>/log?repo=<enc>&path=<enc>` (counterpart to
 * {@link parseLaunchUri}). Each value is encoded **twice** with `encodeURIComponent`
 * (space → `%2520`, `&` → `%2526`), because VS Code decodes the query once on receipt and
 * `parseLaunchUri` then decodes once more itself. `path` is omitted if it is not set or empty.
 */
export function buildLaunchUri(extId: string, req: LaunchRequest): string {
  let uri = `vscode://${extId}/log?repo=${encodeTwice(req.repo)}`;
  if (req.path !== undefined && req.path !== '') {
    uri += `&path=${encodeTwice(req.path)}`;
  }
  return uri;
}

/**
 * Brings an absolute path into a comparable form: Windows paths (drive or UNC) with `/` as
 * separator and in lowercase, POSIX paths unchanged (case-sensitive). Trailing separators are
 * removed, except for the root directory.
 */
function comparableKey(p: string): string {
  let key = isWindowsPath(p) ? p.replace(/\\/g, '/').toLowerCase() : p;
  while (key.length > 1 && key.endsWith('/') && !/^[a-z]:\/$/.test(key)) {
    key = key.slice(0, -1);
  }
  return key;
}

/** `true` if `inner` equals `outer` or lies inside it (without the prefix trap). */
function isSameOrInside(inner: string, outer: string): boolean {
  if (inner === outer) {
    return true;
  }
  const prefix = outer.endsWith('/') ? outer : `${outer}/`;
  return inner.startsWith(prefix);
}

/**
 * Checks whether the repo is "open" in the current window (SPEC F1.3); for the direct path
 * in the UriHandler (execute the request immediately in the current window).
 *
 * Chosen semantics: `true` if at least one workspace folder
 * - equals the repo,
 * - lies inside the repo (a subfolder of the repo is open), or
 * - contains the repo (a parent folder with several repos is open).
 *
 * Comparison: trailing separators are ignored; Windows paths (drive or UNC) are compared
 * without regard to case and with `\` and `/` as equivalent separators. POSIX paths are
 * compared exactly (also on macOS, whose file system is usually case-insensitive). The
 * comparison is by whole path segments only: `/a/repo` does not contain `/a/repo2`.
 * Symlinks are not resolved.
 *
 * Caller obligation: pass the repo and workspace folders as real paths
 * (`fs.realpathSync.native`), as with {@link takePending}. `tgit` always supplies the resolved
 * path via `git rev-parse --show-toplevel`; if the repo is open in the window via a symlink
 * (e.g. `/tmp` → `/private/tmp` on macOS), the comparison would otherwise not find it, and a
 * second window would open for the same repo.
 */
export function workspaceContains(folders: readonly string[], repo: string): boolean {
  const repoKey = comparableKey(repo);
  return folders.some((folder) => {
    const folderKey = comparableKey(folder);
    return isSameOrInside(folderKey, repoKey) || isSameOrInside(repoKey, folderKey);
  });
}

/**
 * Stricter variant of {@link workspaceContains} for {@link takePending}: `true` only if a
 * workspace folder equals the repo or lies inside it. A parent folder (e.g. `~`) does not
 * count; otherwise an older window would pick up the request meant for the newly opened
 * repo window.
 */
function workspaceIsRepo(folders: readonly string[], repo: string): boolean {
  const repoKey = comparableKey(repo);
  return folders.some((folder) => isSameOrInside(comparableKey(folder), repoKey));
}

/**
 * `true` if a workspace folder equals the repo or contains it, so that trusting the workspace
 * covers the repository (and its configuration). A folder inside the repo does not. Real paths,
 * as for {@link workspaceContains}.
 */
export function folderContainsRepo(folders: readonly string[], repo: string): boolean {
  const repoKey = comparableKey(repo);
  return folders.some((folder) => isSameOrInside(repoKey, comparableKey(folder)));
}

/**
 * Evaluates a cached request from `globalState` (purely functional).
 *
 * `stored` is untyped and is fully validated (shape, `repo`/`path` as in
 * {@link parseLaunchUri}, `createdAt` as a finite number).
 *
 * For the repo (when the request was stored) and the workspace folders, the caller passes
 * real paths (`fs.realpathSync.native`), because `tgit` supplies the real path and no
 * symlinks are resolved here.
 *
 * Return value and caller obligation:
 * - No entry (`undefined`/`null`) → `{ discard: false }`.
 * - Invalid shape, expired (age > {@link PENDING_MAX_AGE_MS}) or more than
 *   {@link PENDING_MAX_CLOCK_SKEW_MS} in the future → `{ discard: true }` without a request.
 * - Valid, but no workspace folder equals the repo or lies inside it (a folder that merely
 *   contains the repo does not count here, unlike {@link workspaceContains})
 *   → `{ discard: false }`: the request presumably belongs to another window and stays
 *   until it expires.
 * - Valid and matching → `{ request, discard: true }`.
 *
 * The caller always deletes the entry when `discard` is `true`, and does so before executing
 * the request, so that it is not executed twice.
 */
export function takePending(
  stored: unknown,
  now: number,
  folders: readonly string[],
): TakePendingResult {
  if (stored === undefined || stored === null) {
    return { discard: false };
  }
  if (typeof stored !== 'object') {
    return { discard: true };
  }
  const record = stored as Record<string, unknown>;
  const { repo, path, createdAt } = record;
  if (
    typeof repo !== 'string' ||
    (path !== undefined && typeof path !== 'string') ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt)
  ) {
    return { discard: true };
  }
  const age = now - createdAt;
  if (age > PENDING_MAX_AGE_MS || age < -PENDING_MAX_CLOCK_SKEW_MS) {
    return { discard: true };
  }
  const request = makeRequest(repo, path);
  if (request instanceof Error) {
    return { discard: true };
  }
  if (!workspaceIsRepo(folders, request.repo)) {
    return { discard: false };
  }
  return { request, discard: true };
}
