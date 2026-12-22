// `node:fs/promises` in the app bundles, answered by src-tauri/src/files.rs.
import { invoke } from '@tauri-apps/api/core';

interface Entry {
  isFile: boolean;
  isDirectory: boolean;
}

function missing(path: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory: ${path}`), { code: 'ENOENT' });
}

/** The commands reject with a text. */
async function call<T>(command: string, path: string): Promise<T> {
  try {
    return await invoke<T>(command, { path });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

/** As in Node, only a missing entry has the code `ENOENT`. */
export async function stat(path: string) {
  const entry = await call<Entry | null>('fs_stat', path);
  if (entry === null) {
    throw missing(path);
  }
  return { isFile: () => entry.isFile, isDirectory: () => entry.isDirectory };
}

export async function access(path: string): Promise<void> {
  await stat(path);
}

export async function readFile(path: string, encoding: 'utf8'): Promise<string> {
  return new TextDecoder(encoding).decode(await call<ArrayBuffer>('fs_read', path));
}
