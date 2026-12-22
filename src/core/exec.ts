// Runner for Git calls (see docs/DESIGN.md, "Git calls" and directory structure).
//
// The Runner interface and the error classes are independent of Node. The implementation
// `createExecRunner` uses `node:child_process.execFile` and, for the paged log, `spawn` (no shell,
// argument arrays) and has no `vscode` dependency, so it can be tested with real Git in Vitest.
//
// Decisions:
// - Output is returned as a Buffer (binary blobs via `showFile`); the caller decodes text.
// - Environment: `LC_ALL=C` (stable English messages for error mapping), `GIT_OPTIONAL_LOCKS=0`
//   (read-only calls like `diff` do not write the index), `GIT_TERMINAL_PROMPT=0`. The variables
//   `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` are removed from the inherited environment:
//   the repository is always determined by the working directory.
// - Timeout default 60 s, output limit 64 MB (`maxBuffer`).
// - Exit code ≠ 0 → `GitFailed` (with exit code and stderr). A missing repository is reported as
//   `NotARepository`, a missing executable as `GitNotFound`.

import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { t } from '../shared/l10n';
import { gitExecutable } from './gitExecutable';

/** Output limit per Git call (DESIGN, T06). */
export const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** Default timeout per Git call. */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** The `git` executable could not be started (not installed or not on PATH). */
export class GitNotFound extends Error {
  constructor(message = t('git.noExecutable')) {
    super(message);
    this.name = 'GitNotFound';
  }
}

/** The working directory is not inside a Git work tree. */
export class NotARepository extends Error {
  constructor(message = 'Not a Git repository') {
    super(message);
    this.name = 'NotARepository';
  }
}

/** A Git call failed: non-zero exit code, timeout, or output limit exceeded. */
export class GitFailed extends Error {
  /** Arguments of the failed call (including the global prefix). */
  readonly args: readonly string[];
  /** Exit code, `null` if the process was killed (timeout, output limit). */
  readonly exitCode: number | null;
  /** Standard error as text (may be empty). */
  readonly stderr: string;

  constructor(message: string, args: readonly string[], exitCode: number | null, stderr: string) {
    super(message);
    this.name = 'GitFailed';
    this.args = args;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface RunOptions {
  /** Working directory of the call (the repository, or the start path for `findRoot`). */
  cwd?: string;
  /** Cancellation. Aborting kills the process and rejects with an `AbortError`. */
  signal?: AbortSignal;
  /** Timeout in milliseconds, default `DEFAULT_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Written to stdin (`log --stdin`). */
  input?: string;
  /** Additional environment variables for this call of `run` (e.g. `GIT_EDITOR`). */
  env?: Record<string, string>;
}

/**
 * Output of a running `git` that is consumed in NUL-terminated records, as far as the caller asks
 * for them. While nothing is read, the pipe is not drained, so Git blocks and computes no more.
 */
export interface RecordStream {
  /**
   * The next `count` records (with their NUL), fewer only when the output is complete. Rejects like
   * `Runner.run` on errors and with an `AbortError` after `close`. One call at a time.
   */
  read(count: number): Promise<Buffer>;
  /** Stops Git. Safe to call more than once. */
  close(): void;
}

/** Executes `git` with an argument array. */
export interface Runner {
  /** Resolves with stdout on exit code 0. */
  run(args: readonly string[], options?: RunOptions): Promise<Buffer>;
  /** Starts Git and hands out its output piece by piece; `timeoutMs` applies to each `read`. */
  stream(args: readonly string[], options?: RunOptions): RecordStream;
}

export interface ExecRunnerOptions {
  /** Path of the `git` executable, default `gitExecutable()`. */
  gitPath?: string;
  /** Additional environment variables (override the inherited ones). */
  env?: Record<string, string>;
}

const REPO_ERROR_RE = /not a git repository|must be run in a work tree/i;

/** Inherited variables that would redirect Git to another repository. */
const REPO_ENV_VARS = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']);

export function abortError(): Error {
  const error = new Error('Git call aborted');
  error.name = 'AbortError';
  return error;
}

/** The error of a failed call, from the exit code (`null` if killed) and stderr. */
export function exitError(
  args: readonly string[],
  exitCode: number | null,
  errText: string,
): Error {
  if (exitCode !== null && REPO_ERROR_RE.test(errText)) {
    return new NotARepository(errText);
  }
  return new GitFailed(
    errText.length > 0 ? errText : t('git.exitCode', { code: String(exitCode) }),
    args,
    exitCode,
    errText,
  );
}

/** A Git call as the user sees it in an error. */
export function commandOf(args: readonly string[]): string {
  return `git ${args.join(' ')}`;
}

function timedOut(args: readonly string[], errText: string): GitFailed {
  return new GitFailed(t('git.timeout', { command: commandOf(args) }), args, null, errText);
}

function missingDirectory(cwd: string | undefined): Error | undefined {
  return cwd !== undefined && !existsSync(cwd)
    ? new Error(t('git.noDirectory', { path: cwd }))
    : undefined;
}

/** `RecordStream` of one `spawn`ed Git. */
function streamRecords(
  gitPath: string | undefined,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  options: RunOptions,
): RecordStream {
  const records: Buffer[] = [];
  let partial: Buffer[] = [];
  let errText = '';
  /** Set once no more output will come: `null` for success. */
  let ended: Error | null | undefined;
  let waiting: { count: number; settle: () => void } | undefined;
  let child: ChildProcessByStdio<Writable, Readable, Readable> | undefined;

  const finish = (error: Error | null): void => {
    if (ended !== undefined) {
      return;
    }
    if (partial.length > 0) {
      records.push(Buffer.concat(partial));
      partial = [];
    }
    ended = error;
    waiting?.settle();
  };

  const stop = (error: Error): void => {
    records.length = 0;
    partial = [];
    finish(error);
    // After a successful end, `ended` stays; later reads must still fail.
    ended = error;
    child?.kill('SIGTERM');
    // Unread output of a paused pipe would otherwise keep it open.
    child?.stdout.destroy();
  };

  const failed = options.signal?.aborted === true ? abortError() : missingDirectory(options.cwd);
  if (failed !== undefined) {
    ended = failed;
  } else if (gitPath === undefined) {
    ended = new GitNotFound();
  } else {
    child = spawn(gitPath, [...args], {
      cwd: options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.on('data', (chunk: Buffer) => {
      let start = 0;
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
        partial.push(chunk.subarray(start, end + 1));
        records.push(Buffer.concat(partial));
        partial = [];
        start = end + 1;
      }
      if (start < chunk.length) {
        partial.push(chunk.subarray(start));
      }
      if (waiting === undefined || records.length >= waiting.count) {
        child?.stdout.pause();
        waiting?.settle();
      }
    });
    child.stdout.pause();
    child.stderr.on('data', (chunk: Buffer) => {
      errText = (errText + chunk.toString('utf8')).slice(-8192);
    });
    // A failing pipe would otherwise be an unhandled `error` event.
    const onPipeError = (error: Error): void =>
      stop(new GitFailed(t('git.readFailed', { reason: error.message }), args, null, errText));
    child.stdout.on('error', onPipeError);
    child.stderr.on('error', onPipeError);
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(
        error.code === 'ENOENT'
          ? new GitNotFound(t('git.noExecutable.path', { path: gitPath }))
          : new GitFailed(error.message, args, null, ''),
      );
    });
    // `close`: the process has ended and its output was read completely.
    child.on('close', (code) => {
      finish(code === 0 ? null : exitError(args, code, errText.trim()));
    });
    // A process that ends early closes the pipe; its exit code is reported above.
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);
  }

  const onAbort = (): void => stop(abortError());
  options.signal?.addEventListener('abort', onAbort, { once: true });

  return {
    read(count) {
      return new Promise<Buffer>((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined = undefined;
        const settle = (): void => {
          clearTimeout(timer);
          waiting = undefined;
          // An error is reported even if some records arrived before it.
          if (ended) {
            reject(ended);
          } else {
            resolve(Buffer.concat(records.splice(0, count)));
          }
        };
        if (ended !== undefined || records.length >= count) {
          settle();
          return;
        }
        waiting = { count, settle };
        timer = setTimeout(() => stop(timedOut(args, '')), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        child?.stdout.resume();
      });
    },
    close() {
      options.signal?.removeEventListener('abort', onAbort);
      stop(abortError());
    },
  };
}

/** Creates a runner based on `execFile` and, for streams, `spawn`. */
export function createExecRunner(options: ExecRunnerOptions = {}): Runner {
  const gitPath = options.gitPath ?? gitExecutable();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !REPO_ENV_VARS.has(key)) {
      env[key] = value;
    }
  }
  Object.assign(env, options.env, {
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  });

  return {
    run(args, runOptions = {}) {
      return new Promise<Buffer>((resolve, reject) => {
        if (runOptions.signal?.aborted === true) {
          reject(abortError());
          return;
        }
        const cwd = runOptions.cwd;
        const missing = missingDirectory(cwd);
        if (missing !== undefined) {
          reject(missing);
          return;
        }
        if (gitPath === undefined) {
          reject(new GitNotFound());
          return;
        }
        const child = execFile(
          gitPath,
          [...args],
          {
            cwd,
            env: (runOptions.env === undefined
              ? env
              : { ...env, ...runOptions.env }) as NodeJS.ProcessEnv,
            encoding: 'buffer',
            maxBuffer: MAX_BUFFER_BYTES,
            timeout: runOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            killSignal: 'SIGTERM',
            windowsHide: true,
            signal: runOptions.signal,
          },
          (error, stdout, stderr) => {
            if (error === null) {
              resolve(stdout);
              return;
            }
            const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
            const errText = stderr.toString('utf8').trim();
            if (err.name === 'AbortError') {
              reject(abortError());
              return;
            }
            if (err.code === 'ENOENT') {
              reject(new GitNotFound(t('git.noExecutable.path', { path: gitPath })));
              return;
            }
            if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
              reject(
                new GitFailed(
                  t('git.tooMuchOutput', { bytes: MAX_BUFFER_BYTES, command: commandOf(args) }),
                  args,
                  null,
                  errText,
                ),
              );
              return;
            }
            if (err.killed === true) {
              reject(timedOut(args, errText));
              return;
            }
            reject(exitError(args, typeof err.code === 'number' ? err.code : null, errText));
          },
        );
        if (runOptions.input !== undefined) {
          // A process that ends early closes the pipe; its exit code is reported above.
          child.stdin?.on('error', () => undefined);
          child.stdin?.end(runOptions.input);
        }
      });
    },
    stream(args, runOptions = {}) {
      return streamRecords(gitPath, args, env as NodeJS.ProcessEnv, runOptions);
    },
  };
}
