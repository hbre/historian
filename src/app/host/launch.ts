// From the arguments of the app to the log it shows: `historian [path]`.
import { invoke } from '@tauri-apps/api/core';
import { isAbsolute, relative } from 'node:path';
import { NotARepository } from '../../core/exec';
import { GitService } from '../../core/gitService';
import type { LaunchRequest } from '../../core/launchRequest';
import { gitRunner } from './gitRunner';

/** `Location` in src-tauri/src/files.rs. */
interface Location {
  dir: string;
  path: string;
}

function locate(cwd: string, target: string): Promise<Location> {
  return invoke<Location>('fs_locate', { cwd, target });
}

/** Repository of `target` and the path in it; the target may be deleted. */
export async function resolveTarget(cwd: string, target: string): Promise<LaunchRequest> {
  const { dir, path } = await locate(cwd, target);
  const { path: repo } = await locate(dir, await GitService.findRoot(dir, gitRunner));
  const within = relative(repo, path);
  if (within === '..' || within.startsWith('../') || isAbsolute(within)) {
    throw new Error(`"${path}" is outside the repository "${repo}".`);
  }
  return within === '' ? { repo } : { repo, path: within };
}

/**
 * The log to show, `undefined` if the user cancelled. Without a path it is the current folder; if
 * that is in no repository (start from Finder), the user picks a folder.
 */
export async function requestedLog(
  cwd: string,
  args: readonly string[],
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
  const picked = await invoke<string | null>('pick_folder');
  return picked === null ? undefined : resolveTarget(picked, '.');
}
