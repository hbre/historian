import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('historian.showLog', () => {
      void vscode.window.showInformationMessage('Historian: Show Log (not implemented yet)');
    }),
    vscode.commands.registerCommand('historian.showFileLog', () => {
      void vscode.window.showInformationMessage('Historian: Show File Log (not implemented yet)');
    }),
  );
}

export function deactivate(): void {
  // Nothing to clean up; all resources are attached to context.subscriptions.
}
