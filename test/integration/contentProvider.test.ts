import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { CONTENT_SCHEME, contentUriParts, EMPTY_REF } from '../../src/core/contentUri';
import { git, hashes, outside, repo, testApi } from './helpers';

function uri(root: string, ref: string, path: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: CONTENT_SCHEME,
    ...contentUriParts({ repo: root, ref, path }),
  });
}

async function read(target: vscode.Uri): Promise<string> {
  return (await vscode.workspace.openTextDocument(target)).getText();
}

suite('historian-git: documents', () => {
  let head: string;

  suiteSetup(async () => {
    await testApi();
    head = hashes('-1', 'HEAD')[0] as string;
  });

  test('delivers the file at a revision, also with special characters in the name', async () => {
    const paths = ['README.md', 'file with spaces.txt', 'Grüße.txt'];
    // Windows does not allow a tab in a file name, so the fixture repo has no such file there.
    if (process.platform !== 'win32') {
      paths.push('tab\tname.txt');
    }
    for (const path of paths) {
      assert.equal(await read(uri(repo, head, path)), git(repo, 'show', `${head}:${path}`), path);
    }
    const previous = git(repo, 'show', `${head}^:README.md`);
    assert.equal(await read(uri(repo, `${head}^1`, 'README.md')), previous);
  });

  test('delivers an empty document for the missing side', async () => {
    assert.equal(await read(uri(repo, EMPTY_REF, 'feature.txt')), '');
  });

  test('does not read a repository outside of the workspace without a log view', async () => {
    await assert.rejects(read(uri(outside, head, 'README.md')), /open the log/);
  });

  test('rejects a ref that is not a hash', async () => {
    await assert.rejects(read(uri(repo, 'HEAD', 'README.md')), /invalid document address/);
  });
});
