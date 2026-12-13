// Typed access to the settings `historian.*` (DESIGN "Settings"). No runtime `vscode` import:
// the caller passes `vscode.workspace.getConfiguration('historian')`.

export interface HistorianConfig {
  /** Diff tool used on double-click. */
  defaultDiff: 'internal' | 'external';
  /** Tool name for `git difftool --tool=`; empty = Git configuration. */
  externalDiffTool: string;
  /** Move a new log view into its own window. */
  openInNewWindow: boolean;
  /** Number of commits per block. */
  pageSize: number;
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
  return {
    defaultDiff: configuration.get('defaultDiff') === 'external' ? 'external' : 'internal',
    externalDiffTool: typeof tool === 'string' ? tool.trim() : '',
    openInNewWindow: configuration.get('openInNewWindow') === true,
    pageSize:
      typeof pageSize === 'number' && Number.isSafeInteger(pageSize) && pageSize >= 1
        ? pageSize
        : DEFAULT_PAGE_SIZE,
  };
}
