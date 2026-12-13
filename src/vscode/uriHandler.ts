// `vscode://<publisher>.historian-for-git/log?repo=…&path=…` (SPEC F1.3). Parsing and validation happen in
// LaunchService; the query is passed on as VS Code decoded it (contract of `parseLaunchUri`).
import type * as vscode from 'vscode';
import type { LaunchService } from './launchService';

export function createUriHandler(launch: LaunchService): vscode.UriHandler {
  return {
    handleUri: (uri) => launch.handleUri(uri.path, uri.query),
  };
}
