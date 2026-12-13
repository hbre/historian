import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { EXTENSION_ID, testApi, waitFor } from './helpers';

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
  });
});
