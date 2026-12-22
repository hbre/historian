// Long-running Git processes that open a window of their own (`git difftool`, DESIGN "Diffs").
// Unlike the runner in exec.ts they are detached and have no timeout. No shell, no `vscode`.
import { spawn } from 'node:child_process';
import { t } from '../shared/l10n';
import { gitExecutable } from './gitExecutable';

/** Only the end of stderr is kept for the error message. */
const STDERR_LIMIT = 4096;

export interface DetachedOptions {
  cwd: string;
  /** Path of the `git` executable, default `gitExecutable()`. */
  gitPath?: string;
  /** Additional environment variables. */
  env?: Record<string, string>;
}

/** Inherited environment without the variables that would redirect Git to another repository. */
function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return { ...env, ...extra, GIT_TERMINAL_PROMPT: '0' };
}

/**
 * Starts `git <args>` detached from the extension host. `onError` is called if Git cannot be
 * started or ends with an exit code other than 0 (unknown tool, tool not found).
 */
export function spawnDetached(
  args: readonly string[],
  options: DetachedOptions,
  onError: (message: string) => void,
): void {
  const gitPath = options.gitPath ?? gitExecutable();
  if (gitPath === undefined) {
    onError(t('git.notFound.difftool'));
    return;
  }
  const child = spawn(gitPath, [...args], {
    cwd: options.cwd,
    env: environment(options.env),
    detached: true,
    // stderr is piped for the error message.
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  let failed = false;
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_LIMIT);
  });
  child.on('error', (error) => {
    failed = true;
    onError(error.message);
  });
  child.on('close', (code) => {
    if (!failed && code !== null && code !== 0) {
      onError(stderr.trim() || t('git.exitCode.difftool', { code }));
    }
  });
  child.unref();
}
