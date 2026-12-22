// The view "Repositories" in the activity bar: one entry per repository, a click opens its log.
import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';
import type { Runner } from '../core/exec';
import { describeError } from '../core/repository';
import { t } from '../shared/l10n';
import { listRepositories } from './repositoryList';

const VIEW_ID = 'historian.repositories';

function item(repo: string): vscode.TreeItem {
  const entry = new vscode.TreeItem(basename(repo));
  entry.description = dirname(repo);
  entry.tooltip = repo;
  entry.iconPath = new vscode.ThemeIcon('repo');
  entry.command = {
    command: 'historian.showRepositoryLog',
    title: t('open.showLog'),
    arguments: [vscode.Uri.file(repo)],
  };
  return entry;
}

export function registerRepositoryView(
  folders: () => string[],
  runner: Runner,
  showError: (message: string) => void,
): vscode.Disposable {
  const changed = new vscode.EventEmitter<void>();
  const view = vscode.window.createTreeView<string>(VIEW_ID, {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: item,
      getChildren: async (parent) => {
        if (parent !== undefined) {
          return [];
        }
        try {
          return await listRepositories(folders(), runner);
        } catch (error) {
          showError(describeError(error, ''));
          return [];
        }
      },
    },
  });
  return vscode.Disposable.from(
    view,
    changed,
    vscode.workspace.onDidChangeWorkspaceFolders(() => changed.fire()),
    // A repository may have been created (`git init`) since the view was last shown.
    view.onDidChangeVisibility((event) => event.visible && changed.fire()),
  );
}
