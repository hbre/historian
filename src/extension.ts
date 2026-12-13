// Registration and the VS Code side of the adapters; the logic is in src/vscode/ and src/core/.
import * as vscode from 'vscode';
import { createExecRunner } from './core/exec';
import { GitService } from './core/gitService';
import { readConfig } from './vscode/config';
import { LaunchService } from './vscode/launchService';
import { PanelManager, type PanelHandle } from './vscode/panelManager';
import { createUriHandler } from './vscode/uriHandler';

const VIEW_TYPE = 'historian.log';

/**
 * A window that is focused by `openFolder` can get the focus before the stored request of the
 * other window has arrived in its `globalState`; therefore a second look shortly after.
 */
const PENDING_RECHECK_MS = 1_000;

function createPanel(extensionUri: vscode.Uri, title: string): PanelHandle {
  const root = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const panel = vscode.window.createWebviewPanel(VIEW_TYPE, title, vscode.ViewColumn.Active, {
    enableScripts: true,
    localResourceRoots: [root],
    // Keeps list, scroll position and search while the tab is hidden.
    retainContextWhenHidden: true,
  });
  const asset = (name: string) =>
    panel.webview.asWebviewUri(vscode.Uri.joinPath(root, name)).toString();
  return {
    webview: panel.webview,
    assets: { scriptUri: asset('main.js'), styleUri: asset('main.css') },
    reveal: () => panel.reveal(),
    moveToNewWindow: () => vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow'),
    onDidDispose: (listener) => panel.onDidDispose(listener),
    dispose: () => panel.dispose(),
  };
}

/** Path of a local file URI; other schemes (untitled, virtual) have no repository. */
function localPath(uri: vscode.Uri | undefined): string | undefined {
  return uri?.scheme === 'file' ? uri.fsPath : undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  const runner = createExecRunner();
  const panels = new PanelManager({
    createPanel: (title) => createPanel(context.extensionUri, title),
    createService: (repo) => new GitService(repo, runner),
    config: () => readConfig(vscode.workspace.getConfiguration('historian')),
  });
  const launch = new LaunchService(
    {
      state: context.globalState,
      workspaceFolders: () =>
        (vscode.workspace.workspaceFolders ?? []).flatMap((f) => localPath(f.uri) ?? []),
      openFolderInNewWindow: (path) =>
        vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), {
          forceNewWindow: true,
        }),
      showPanel: (request) => panels.show(request),
      showError: (message) => void vscode.window.showErrorMessage(`Historian: ${message}`),
    },
    runner,
  );

  let focused = vscode.window.state.focused;
  let recheck: ReturnType<typeof setTimeout> | undefined;

  context.subscriptions.push(
    panels,
    vscode.commands.registerCommand('historian.showLog', () =>
      launch.showLog(localPath(vscode.window.activeTextEditor?.document.uri)),
    ),
    vscode.commands.registerCommand('historian.showFileLog', (uri?: vscode.Uri) =>
      launch.showFileLog(localPath(uri ?? vscode.window.activeTextEditor?.document.uri)),
    ),
    vscode.window.registerUriHandler(createUriHandler(launch)),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && !focused) {
        void launch.checkPending();
        clearTimeout(recheck);
        recheck = setTimeout(() => void launch.checkPending(), PENDING_RECHECK_MS);
      }
      focused = state.focused;
    }),
    { dispose: () => clearTimeout(recheck) },
  );

  void launch.checkPending();
}

export function deactivate(): void {
  // Nothing to clean up; all resources are attached to context.subscriptions.
}
