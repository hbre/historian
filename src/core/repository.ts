/**
 * From a file system path to the repository and the path within it (SPEC F1, F5; DESIGN
 * "Start flow"), plus the user-facing wording of Git errors.
 *
 * Uses the file system and Git, but never `vscode`. Symlinks are resolved here
 * (`fs.realpathSync.native`), because `launchRequest.ts` compares paths literally.
 */
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { GitNotFound, NotARepository, type Runner } from './exec';
import { GitService } from './gitService';
import type { LaunchRequest } from './launchRequest';

/** The path does not exist (or is no folder where one is needed). */
export class PathNotFound extends Error {
  constructor(path: string) {
    super(`The folder "${path}" does not exist.`);
    this.name = 'PathNotFound';
  }
}

/** The path is not inside the work tree of its repository. */
export class OutsideRepository extends Error {
  constructor(path: string, repo: string) {
    super(`"${path}" is outside the repository "${repo}".`);
    this.name = 'OutsideRepository';
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Real path (symlinks resolved, on-disk spelling). For a path that does not exist, the nearest
 * existing ancestor is resolved and the rest is appended.
 */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/** Path of `target` relative to `root` with `/`, `undefined` for the root itself. */
function pathWithin(root: string, target: string): string | undefined {
  const rel = relative(root, target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new OutsideRepository(target, root);
  }
  return rel === '' ? undefined : rel.split(sep).join('/');
}

function request(repo: string, path: string | undefined): LaunchRequest {
  return path === undefined ? { repo } : { repo, path };
}

/** Repository of the folder `dir` and `target` (a real path) within it. */
async function locate(dir: string, target: string, runner: Runner): Promise<LaunchRequest> {
  const root = realPath(await GitService.findRoot(dir, runner));
  return request(root, pathWithin(root, target));
}

/**
 * Repository and relative path of a file or folder, e.g. from the Explorer. The target may be
 * deleted (editor tab of a removed file). A symlink counts as itself (Git tracks the link),
 * unless only its destination is in a repository.
 *
 * @throws NotARepository, OutsideRepository, GitNotFound
 */
export async function locateTarget(target: string, runner: Runner): Promise<LaunchRequest> {
  const absolute = resolve(target);
  if (isDirectory(absolute) && !isSymlink(absolute)) {
    const real = realPath(absolute);
    return locate(real, real, runner);
  }
  let parent = dirname(absolute);
  while (!isDirectory(parent) && dirname(parent) !== parent) {
    parent = dirname(parent);
  }
  const real = join(realPath(dirname(absolute)), basename(absolute));
  try {
    return await locate(realPath(parent), real, runner);
  } catch (error) {
    if (error instanceof NotARepository && isDirectory(absolute)) {
      const followed = realPath(absolute);
      return locate(followed, followed, runner);
    }
    throw error;
  }
}

/**
 * Checks a start request (URI or stored request): `repo` must exist and be in a Git work tree
 * (DESIGN "Security"). The result names the real repository root; if `repo` is a subfolder, the
 * path is rebased onto the root.
 *
 * @throws PathNotFound, NotARepository, OutsideRepository, GitNotFound
 */
export async function resolveRequest(
  launch: LaunchRequest,
  runner: Runner,
): Promise<LaunchRequest> {
  if (!isDirectory(launch.repo)) {
    throw new PathNotFound(launch.repo);
  }
  const repo = realPath(launch.repo);
  const root = realPath(await GitService.findRoot(repo, runner));
  if (launch.path === undefined) {
    return { repo: root };
  }
  return request(root, pathWithin(root, join(repo, launch.path)));
}

/**
 * Understandable wording for a failed Git call (SPEC F5).
 *
 * @param location the folder or file the call was about
 */
export function describeError(error: unknown, location: string): string {
  if (error instanceof GitNotFound) {
    return 'Git was not found. Install Git and make sure it is on the PATH.';
  }
  if (error instanceof NotARepository) {
    return `"${location}" is not inside a Git repository.`;
  }
  return error instanceof Error ? error.message : String(error);
}
