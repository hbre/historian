// Workspace Trust per repository (DESIGN "Diffs"): VS Code knows trust per window, but a view can
// show a repository outside of every workspace folder. No runtime `vscode` import.
import { createExecRunner, type ExecRunnerOptions, type Runner } from '../core/exec';
import { workspaceContains } from '../core/launchRequest';
import { realPath } from '../core/repository';
import { t } from '../shared/l10n';

/** What Restricted Mode does not allow. */
export type Restricted = 'actions' | 'workingTree' | 'externalDiff';

/** Why it is not available; fits an untrusted workspace and a repository outside of it. */
export function restrictedMessage(what: Restricted): string {
  return `${t(`restricted.${what}`)} ${t('restricted.howTo')}`;
}

/**
 * Git must not fetch missing objects of a partial clone: the transport can run commands from the
 * repository configuration. `GIT_ALLOW_PROTOCOL` (empty: none) also overrides a
 * `protocol.<name>.allow` of that configuration.
 */
const RESTRICTED_ENV = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };

export interface TrustHost {
  /** `vscode.workspace.isTrusted`. */
  isWorkspaceTrusted(): boolean;
  /** Paths of the local workspace folders of this window. */
  workspaceFolders(): string[];
}

/**
 * Whether a workspace folder equals the repository, contains it or lies inside it (real paths). A
 * trusted subfolder counts for the whole repository, including its `.git/config` above the folder.
 */
export function isInWorkspace(folders: readonly string[], repo: string): boolean {
  return workspaceContains(folders.map(realPath), realPath(repo));
}

export function isRepoTrusted(host: TrustHost, repo: string): boolean {
  return host.isWorkspaceTrusted() && isInWorkspace(host.workspaceFolders(), repo);
}

/** A runner that restricts Git in untrusted folders. Trust is checked for every call. */
export function createTrustRunner(
  isTrusted: (cwd: string) => boolean,
  options: ExecRunnerOptions = {},
): Runner {
  const trusted = createExecRunner(options);
  const restricted = createExecRunner({ ...options, env: { ...options.env, ...RESTRICTED_ENV } });
  const pick = (cwd: string | undefined): Runner =>
    cwd !== undefined && isTrusted(cwd) ? trusted : restricted;
  return {
    run: (args, run) => pick(run?.cwd).run(args, run),
    stream: (args, run) => pick(run?.cwd).stream(args, run),
  };
}
