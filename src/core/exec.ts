// Runner for Git calls (see docs/DESIGN.md, "Git calls" and directory structure).
//
// The Runner interface and the error classes are independent of Node. The implementation
// `createExecRunner` uses `node:child_process.execFile` (no shell, argument arrays) and has no
// `vscode` dependency, so it can be tested with real Git in Vitest.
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

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Output limit per Git call (DESIGN, T06). */
export const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** Default timeout per Git call. */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** The `git` executable could not be started (not installed or not on PATH). */
export class GitNotFound extends Error {
  constructor(message = 'Git executable not found. Is Git installed and on the PATH?') {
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
}

/** Executes `git` with an argument array. Resolves with stdout on exit code 0. */
export interface Runner {
  run(args: readonly string[], options?: RunOptions): Promise<Buffer>;
}

export interface ExecRunnerOptions {
  /** Path or name of the `git` executable, default `git`. */
  gitPath?: string;
  /** Additional environment variables (override the inherited ones). */
  env?: Record<string, string>;
}

const REPO_ERROR_RE = /not a git repository|must be run in a work tree/i;

/** Inherited variables that would redirect Git to another repository. */
const REPO_ENV_VARS = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']);

function abortError(): Error {
  const error = new Error('Git call aborted');
  error.name = 'AbortError';
  return error;
}

/** Creates a runner based on `execFile`. */
export function createExecRunner(options: ExecRunnerOptions = {}): Runner {
  const gitPath = options.gitPath ?? 'git';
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
        if (cwd !== undefined && !existsSync(cwd)) {
          reject(new Error(`Working directory does not exist: ${cwd}`));
          return;
        }
        const child = execFile(
          gitPath,
          [...args],
          {
            cwd,
            env: env as NodeJS.ProcessEnv,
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
              reject(new GitNotFound(`Git executable not found: ${gitPath}`));
              return;
            }
            if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
              reject(
                new GitFailed(
                  `Git output exceeds ${MAX_BUFFER_BYTES} bytes: git ${args.join(' ')}`,
                  args,
                  null,
                  errText,
                ),
              );
              return;
            }
            if (err.killed === true) {
              reject(
                new GitFailed(`Git call timed out: git ${args.join(' ')}`, args, null, errText),
              );
              return;
            }
            if (typeof err.code === 'number' && REPO_ERROR_RE.test(errText)) {
              reject(new NotARepository(errText));
              return;
            }
            const exitCode = typeof err.code === 'number' ? err.code : null;
            reject(
              new GitFailed(
                errText.length > 0 ? errText : `Git failed with exit code ${String(exitCode)}`,
                args,
                exitCode,
                errText,
              ),
            );
          },
        );
        if (runOptions.input !== undefined) {
          // A process that ends early closes the pipe; its exit code is reported above.
          child.stdin?.on('error', () => undefined);
          child.stdin?.end(runOptions.input);
        }
      });
    },
  };
}
