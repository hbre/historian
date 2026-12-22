// From the arguments of the app to the log it shows: `historian [path]`.
import { invoke } from '@tauri-apps/api/core';
import { isAbsolute, relative } from 'node:path';
import { NotARepository } from '../../core/exec';
import { GitService } from '../../core/gitService';
import { describeError } from '../../core/repository';
import type { LaunchRequest } from '../../core/launchRequest';
import { t } from '../../shared/l10n';
import { gitRunner } from './gitRunner';

/** `Location` in src-tauri/src/files.rs. */
interface Location {
  dir: string;
  path: string;
  /** Where `path`, a symlink, leads. */
  linked?: string;
}

function locate(cwd: string, target: string): Promise<Location> {
  return invoke<Location>('fs_locate', { cwd, target });
}

/**
 * Repository of `target` and the path in it; the target may be deleted. A symlink counts as
 * itself, unless only its destination is in a repository (as `locateTarget` in repository.ts).
 */
export async function resolveTarget(cwd: string, target: string): Promise<LaunchRequest> {
  const { dir, path, linked } = await locate(cwd, target);
  try {
    return await requestIn(dir, path);
  } catch (error) {
    if (error instanceof NotARepository && linked !== undefined) {
      const real = await locate(dir, linked);
      return requestIn(real.dir, real.path);
    }
    throw error;
  }
}

async function requestIn(dir: string, path: string): Promise<LaunchRequest> {
  const { path: repo } = await locate(dir, await GitService.findRoot(dir, gitRunner));
  const within = relative(repo, path);
  if (within === '..' || within.startsWith('../') || isAbsolute(within)) {
    throw new Error(t('open.outsideRepository', { path, repo }));
  }
  return within === '' ? { repo } : { repo, path: within };
}

/**
 * The log to show, `undefined` if there is none yet. Without a path it is the current folder; if
 * that is in no repository (start from the desktop), `offerStart` shows the known repositories, or,
 * if there are none, the user picks a folder.
 */
export async function requestedLog(
  cwd: string,
  args: readonly string[],
  offerStart: () => Promise<boolean>,
): Promise<LaunchRequest | undefined> {
  const [target] = args;
  if (target !== undefined) {
    return resolveTarget(cwd, target);
  }
  try {
    return await resolveTarget(cwd, '.');
  } catch (error) {
    if (!(error instanceof NotARepository)) {
      throw error;
    }
  }
  if (await offerStart()) {
    return undefined;
  }
  const picked = await invoke<string | null>('pick_folder');
  if (picked === null) {
    return undefined;
  }
  try {
    return await resolveTarget(picked, '.');
  } catch (error) {
    // The caller only knows the folder the app was started in.
    throw new Error(describeError(error, picked), { cause: error });
  }
}
