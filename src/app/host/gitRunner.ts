// The `Runner` of the app: Git is started by src-tauri/src/git.rs. Behaves like `createExecRunner`
// and, in a repository that is not trusted, like `createTrustRunner`: Rust sets the environment.
import { invoke } from '@tauri-apps/api/core';
import {
  abortError,
  DEFAULT_TIMEOUT_MS,
  exitError,
  GitFailed,
  GitNotFound,
  type RecordStream,
  type Runner,
  type RunOptions,
} from '../../core/exec';

/** `GitError` in git.rs. */
type RustError =
  | { kind: 'notFound' | 'missingDirectory' | 'aborted' | 'timeout' | 'limit' | 'untrusted' }
  | { kind: 'failed'; code: number | null; stderr: string };

function isRustError(error: unknown): error is RustError {
  return typeof error === 'object' && error !== null && 'kind' in error;
}

function toError(error: unknown, args: readonly string[], cwd: string): Error {
  if (!isRustError(error)) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const failed = (message: string): Error => new GitFailed(message, args, null, '');
  switch (error.kind) {
    case 'notFound':
      return new GitNotFound();
    case 'missingDirectory':
      return new Error(`Working directory does not exist: ${cwd}`);
    case 'aborted':
      return abortError();
    case 'timeout':
      return failed(`Git call timed out: git ${args.join(' ')}`);
    case 'limit':
      return failed(`Git output is too large: git ${args.join(' ')}`);
    case 'untrusted':
      return new Error(`The repository is not trusted: ${cwd}`);
    case 'failed':
      return exitError(args, error.code, error.stderr);
  }
}

/** The part of Node's Buffer that the shared code uses: `toString('utf8')`. */
class Bytes extends Uint8Array<ArrayBuffer> {
  override toString(): string {
    // Like Node, keep a byte order mark.
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(this);
  }
}

function toBuffer(data: ArrayBuffer): Buffer {
  return new Bytes(data) as unknown as Buffer;
}

let lastId = 0;

function stop(id: number): void {
  void invoke('git_stop', { id });
}

function directory(options: RunOptions): string {
  if (options.cwd === undefined) {
    throw new Error('A Git call needs a working directory.');
  }
  return options.cwd;
}

async function run(args: readonly string[], options: RunOptions = {}): Promise<Buffer> {
  const { signal, input, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const cwd = directory(options);
  if (options.env !== undefined) {
    throw new Error('The app does not run Git calls with their own environment.');
  }
  if (signal?.aborted === true) {
    throw abortError();
  }
  const id = ++lastId;
  const onAbort = (): void => stop(id);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return toBuffer(await invoke<ArrayBuffer>('git_run', { id, args, cwd, input, timeoutMs }));
  } catch (error) {
    throw toError(error, args, cwd);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

function stream(args: readonly string[], options: RunOptions = {}): RecordStream {
  const { signal, input, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const cwd = directory(options);
  const id = ++lastId;
  let closed = signal?.aborted === true;
  const opened = closed
    ? Promise.resolve()
    : invoke<void>('git_open', { id, args, cwd, input }).catch((error: unknown) => {
        throw toError(error, args, cwd);
      });
  // Reported by `read`; without a read nobody is interested.
  opened.catch(() => undefined);

  const close = (): void => {
    signal?.removeEventListener('abort', close);
    if (!closed) {
      closed = true;
      stop(id);
    }
  };
  signal?.addEventListener('abort', close, { once: true });

  return {
    async read(count) {
      if (closed) {
        throw abortError();
      }
      await opened;
      try {
        const data = await invoke<ArrayBuffer>('git_read', { id, count, timeoutMs });
        if (closed) {
          throw abortError();
        }
        return toBuffer(data);
      } catch (error) {
        throw closed ? abortError() : toError(error, args, cwd);
      }
    },
    close,
  };
}

export const gitRunner: Runner = { run, stream };

/** Starts a Git command with a window of its own; resolves when it has ended. */
export async function launchGit(args: readonly string[], cwd: string): Promise<void> {
  try {
    await invoke('git_launch', { args, cwd });
  } catch (error) {
    throw toError(error, args, cwd);
  }
}
