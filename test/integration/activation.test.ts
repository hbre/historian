import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { closeAllEditors, EXTENSION_ID, logTabs, repo, testApi, waitFor } from './helpers';

suite('Activation', () => {
  test('activates on startup and registers the commands', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);
    // `onStartupFinished`, without anybody calling `activate`.
    await waitFor('the activation', () => extension.isActive);
    await testApi();
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('historian.showLog'));
    assert.ok(commands.includes('historian.showFileLog'));
    assert.ok(commands.includes('historian.showRepositoryLog'));
  });
});

suite('Activity bar and Source Control', () => {
  teardown(closeAllEditors);

  test('a repository of Source Control or of the view opens its log', async () => {
    await testApi();
    const root = vscode.Uri.file(repo);
    for (const source of [{ rootUri: root }, root]) {
      await vscode.commands.executeCommand('historian.showRepositoryLog', source);
      await waitFor('the log tab', () => logTabs().length === 1);
    }
    await vscode.commands.executeCommand('historian.repositories.focus');
  });
});
