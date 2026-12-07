import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('historian.showLog', () => {
      void vscode.window.showInformationMessage('Historian: Show Log (noch nicht implementiert)');
    }),
    vscode.commands.registerCommand('historian.showFileLog', () => {
      void vscode.window.showInformationMessage(
        'Historian: Show File Log (noch nicht implementiert)',
      );
    }),
  );
}

export function deactivate(): void {
  // Nichts aufzuräumen; alle Ressourcen hängen an context.subscriptions.
}
