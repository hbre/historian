// Lookups of SPEC F13: "Contained in" (F13.4) and "Go to…" (F13.3).
//
// Decisions:
// - `parseContainedIn` takes the full ref names; `refs/remotes/<remote>/HEAD` is skipped (symbolic
//   alias of a branch). Names are returned short, sorted.
// - `loadUntil` reads the stream of the current (filtered) list block by block until the target
//   hash appears. The caller owns the stream: `loadUntil` closes it only on cancel
//   (`signal`) and on a read error, so after `found`/`notInList` it can be read on (and must be
//   closed by the caller). Blocks already delivered stay valid.
//   The end of the stream without the hash means "not part of the filtered list".

import type { Commit } from '../shared/types';
import type { LogStream } from './gitService';

export interface ContainedIn {
  branches: string[];
  remotes: string[];
  tags: string[];
}

export function parseContainedIn(output: string): ContainedIn {
  const result: ContainedIn = { branches: [], remotes: [], tags: [] };
  for (const ref of output.split('\n')) {
    if (ref.startsWith('refs/heads/')) {
      result.branches.push(ref.slice('refs/heads/'.length));
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice('refs/remotes/'.length);
      if (!name.endsWith('/HEAD')) {
        result.remotes.push(name);
      }
    } else if (ref.startsWith('refs/tags/')) {
      result.tags.push(ref.slice('refs/tags/'.length));
    }
  }
  for (const list of Object.values(result)) {
    list.sort();
  }
  return result;
}

export type LoadUntilResult =
  | { status: 'found'; commits: Commit[] }
  | { status: 'notInList'; commits: Commit[] }
  | { status: 'cancelled'; commits: Commit[] };

/**
 * Reads `stream` until `hash` is among the commits.
 *
 * @param onBlock called with each block as it arrives (so the view can show it at once)
 * @param signal cancels; the stream is closed (also on a read error; otherwise the caller closes it)
 * @returns all commits read; for `found` the last one of them is in the block that holds the hash
 */
export async function loadUntil(
  stream: LogStream,
  hash: string,
  options: { blockSize: number; signal?: AbortSignal; onBlock?: (block: Commit[]) => void },
): Promise<LoadUntilResult> {
  const { blockSize, signal, onBlock } = options;
  const commits: Commit[] = [];
  const stop = (): void => stream.close();
  const aborted = (): boolean => signal?.aborted === true;
  signal?.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      if (aborted()) {
        return { status: 'cancelled', commits };
      }
      let block: Commit[];
      try {
        block = await stream.read(blockSize);
      } catch (error) {
        if (aborted()) {
          return { status: 'cancelled', commits };
        }
        stream.close();
        throw error;
      }
      if (aborted()) {
        return { status: 'cancelled', commits };
      }
      if (block.length > 0) {
        commits.push(...block);
        onBlock?.(block);
      }
      if (block.some((commit) => commit.hash === hash)) {
        return { status: 'found', commits };
      }
      if (block.length < blockSize) {
        return { status: 'notInList', commits };
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
