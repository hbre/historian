// Typed access to the settings `historian.*` (DESIGN "Settings"). No runtime `vscode` import:
// the caller passes `vscode.workspace.getConfiguration('historian')`.
import type { WorktreeLocation } from '../core/worktreePath';
import { parseLanguageSetting, type LanguageSetting } from '../shared/l10n';

export interface HistorianConfig {
  /** Diff tool used on double-click. */
  defaultDiff: 'internal' | 'external';
  /** Tool name for `git difftool --tool=`; empty = Git configuration. */
  externalDiffTool: string;
  /** Move a new log view into its own window. */
  openInNewWindow: boolean;
  /** Number of commits per block. */
  pageSize: number;
  /** Where a new worktree is proposed. */
  worktreeLocation: WorktreeLocation;
  /** What happens after a worktree was created. */
  openWorktreeAfterCreate: 'ask' | 'newWindow' | 'never';
  /** Language of the interface. */
  language: LanguageSetting;
}

/** The part of vscode.WorkspaceConfiguration that is used. */
export interface ConfigurationReader {
  get(key: string): unknown;
}

export const DEFAULT_PAGE_SIZE = 500;

/** Reads the settings; values of the wrong type (hand-edited settings.json) become the default. */
export function readConfig(configuration: ConfigurationReader): HistorianConfig {
  const tool = configuration.get('externalDiffTool');
  const pageSize = configuration.get('pageSize');
  const open = configuration.get('openWorktreeAfterCreate');
  return {
    defaultDiff: configuration.get('defaultDiff') === 'external' ? 'external' : 'internal',
    externalDiffTool: typeof tool === 'string' ? tool.trim() : '',
    openInNewWindow: configuration.get('openInNewWindow') === true,
    pageSize:
      typeof pageSize === 'number' && Number.isSafeInteger(pageSize) && pageSize >= 1
        ? pageSize
        : DEFAULT_PAGE_SIZE,
    worktreeLocation: configuration.get('worktreeLocation') === 'sibling' ? 'sibling' : 'inside',
    openWorktreeAfterCreate: open === 'newWindow' || open === 'never' ? open : 'ask',
    language: parseLanguageSetting(configuration.get('language')),
  };
}
