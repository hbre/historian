// Registration and the VS Code side of the adapters; the logic is in src/vscode/ and src/core/.
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { CONTENT_SCHEME, contentUriParts } from './core/contentUri';
import { spawnDetached } from './core/externalGit';
import { GitActions } from './core/gitActions';
import { readOperationState } from './core/operationState';
import type { Runner } from './core/exec';
import { GitService } from './core/gitService';
import {
  ActionController,
  type ActionHost,
  type Button,
  type Choice,
} from './vscode/actionController';
import { readConfig } from './vscode/config';
import { DetailController } from './vscode/detailController';
import { DiffService, type DiffHost, type DiffSide } from './vscode/diffService';
import { GitContentProvider } from './vscode/gitContentProvider';
import { LaunchService } from './vscode/launchService';
import { OrphanedLogs, type LogTab, type Place } from './vscode/orphanedLogs';
import { PanelManager, panelTitle, type PanelHandle } from './vscode/panelManager';
import { goToItems, pickRefs, type GoToItem, type RefPickItem } from './vscode/refPicker';
import { chooseLanguage, setLanguage, t } from './shared/l10n';
import type { ViewOptions } from './shared/types';
import { registerRepositoryView } from './vscode/repositoryView';
import {
  newScriptedDialogs,
  recordWebview,
  scriptedHost,
  type RecordedPanel,
  type TestApi,
} from './vscode/testApi';
import { createTrustRunner, isInWorkspace, isRepoTrusted } from './vscode/trust';
import { createUriHandler } from './vscode/uriHandler';

const VIEW_TYPE = 'historian.log';
/** `workspaceState`: the open logs, for the next extension host of this window. */
const OPEN_LOGS_KEY = 'historian.openLogs';
/** `globalState`: columns, relative dates and Gravatar (SPEC F19.6), for all repositories. */
const DISPLAY_KEY = 'historian.display';

/**
 * A window that is focused by `openFolder` can get the focus before the stored request of the
 * other window has arrived in its `globalState`; therefore a second look shortly after.
 */
const PENDING_RECHECK_MS = 1_000;

/** The tabs of log views in this window. */
function logTabs(): LogTab[] {
  return vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs
      // VS Code puts a prefix before the view type.
      .filter(
        ({ input }) =>
          input instanceof vscode.TabInputWebview && input.viewType.endsWith(`-${VIEW_TYPE}`),
      )
      .map((tab) => ({
        title: tab.label,
        visible: tab.isActive,
        focused: group.isActive,
        viewColumn: group.viewColumn,
        close: () => vscode.window.tabGroups.close(tab, true),
      })),
  );
}

function createPanel(
  extensionUri: vscode.Uri,
  title: string,
  place: Place | undefined,
): PanelHandle {
  const root = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const panel = vscode.window.createWebviewPanel(
    VIEW_TYPE,
    title,
    place ?? vscode.ViewColumn.Active,
    {
      enableScripts: true,
      localResourceRoots: [root],
      // Keeps list, scroll position and search while the tab is hidden.
      retainContextWhenHidden: true,
    },
  );
  const asset = (name: string) =>
    panel.webview.asWebviewUri(vscode.Uri.joinPath(root, name)).toString();
  return {
    webview: panel.webview,
    assets: { scriptUri: asset('main.js'), styleUri: asset('main.css') },
    inPlace: place !== undefined,
    reveal: () => panel.reveal(),
    get active() {
      return panel.active;
    },
    moveToNewWindow: () => vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow'),
    onDidDispose: (listener) => panel.onDidDispose(listener),
    dispose: () => panel.dispose(),
  };
}

/** Path of a local file URI; other schemes (untitled, virtual) have no repository. */
function localPath(uri: vscode.Uri | undefined): string | undefined {
  return uri?.scheme === 'file' ? uri.fsPath : undefined;
}

function contentUri(side: DiffSide): vscode.Uri {
  return side.kind === 'file'
    ? vscode.Uri.file(side.fsPath)
    : vscode.Uri.from({ scheme: CONTENT_SCHEME, ...contentUriParts(side) });
}

/** Next to the log, which keeps the focus for the next double-click. */
const DIFF_OPTIONS: vscode.TextDocumentShowOptions = {
  viewColumn: vscode.ViewColumn.Beside,
  preview: true,
  preserveFocus: true,
};

/** Shows a message with one button that runs a command. */
async function offerCommand(
  show: (button: vscode.MessageItem) => Thenable<vscode.MessageItem | undefined>,
  title: string,
  command: string,
  ...args: unknown[]
): Promise<void> {
  if ((await show({ title })) !== undefined) {
    await vscode.commands.executeCommand(command, ...args);
  }
}

function showError(message: string): void {
  void vscode.window.showErrorMessage(`Historian: ${message}`);
}

function showRestricted(message: string): void {
  void offerCommand(
    (button) => vscode.window.showWarningMessage(`Historian: ${message}`, button),
    t('restricted.manageTrust'),
    'workbench.trust.manage',
  );
}

/** Texts in the language of the setting, or of VS Code (SPEC F21.2). */
function applyLanguage(): void {
  const { language } = readConfig(vscode.workspace.getConfiguration('historian'));
  setLanguage(chooseLanguage(language, vscode.env.language));
}

function workspaceFolders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).flatMap((f) => localPath(f.uri) ?? []);
}

/** Trust of one repository: the window is trusted and the repository lies in its workspace. */
function isTrusted(repo: string): boolean {
  return isRepoTrusted(
    { isWorkspaceTrusted: () => vscode.workspace.isTrusted, workspaceFolders },
    repo,
  );
}

function createDiffHost(): DiffHost {
  return {
    isTrusted,
    config: () => readConfig(vscode.workspace.getConfiguration('historian')),
    openDiff: (left, right, title) =>
      vscode.commands.executeCommand(
        'vscode.diff',
        contentUri(left),
        contentUri(right),
        title,
        DIFF_OPTIONS,
      ),
    openDocument: (side) =>
      vscode.commands.executeCommand('vscode.open', contentUri(side), DIFF_OPTIONS),
    launch: (args, cwd, onError) => spawnDetached(args, { cwd }, onError),
    showError,
    showRestricted,
    showMissingTool: () => {
      void offerCommand(
        (button) => vscode.window.showInformationMessage(`Historian: ${t('diff.noTool')}`, button),
        t('diff.noTool.settings'),
        'workbench.action.openSettings',
        'historian.externalDiffTool',
      );
    },
  };
}

/** Items of a QuickPick that keep the value of their choice. */
function quickPickItems<T>(choices: Choice<T>[]) {
  return choices.map(({ label, description, picked, value }) => ({
    label,
    description,
    picked,
    value,
  }));
}

/** Items of a message that keep the value of their button; VS Code returns the chosen item. */
function messageItems<T extends string>(buttons: Button<T>[]): (vscode.MessageItem & Button<T>)[] {
  return buttons.map((button) => ({ ...button, title: button.label }));
}

function createActionHost(config: ActionHost['config']): ActionHost {
  return {
    isTrusted,
    config,
    pick: async (title, choices) => {
      const items = quickPickItems(choices);
      const chosen = await vscode.window.showQuickPick(items, { title, ignoreFocusOut: true });
      return chosen?.value;
    },
    pickMany: async (title, choices) => {
      const chosen = await vscode.window.showQuickPick(quickPickItems(choices), {
        title,
        canPickMany: true,
        ignoreFocusOut: true,
      });
      return chosen?.map((item) => item.value);
    },
    input: ({ title, value, validate }) =>
      vscode.window.showInputBox({
        title,
        value,
        validateInput: validate,
        ignoreFocusOut: true,
      }),
    confirm: async ({ message, detail, button }) => {
      const item: vscode.MessageItem = { title: button };
      const options = { modal: true, detail };
      return (await vscode.window.showWarningMessage(message, options, item)) !== undefined;
    },
    confirmWith: async ({ message, detail, buttons }) => {
      const options = { modal: true, detail };
      const items = messageItems(buttons);
      return (await vscode.window.showWarningMessage(message, options, ...items))?.value;
    },
    copy: (text) => vscode.env.clipboard.writeText(text),
    withProgress: (title, run) =>
      vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, run),
    showError: async (message, ...buttons) =>
      (await vscode.window.showErrorMessage(message, ...messageItems(buttons)))?.value,
    showInfo: async (message, ...buttons) =>
      (await vscode.window.showInformationMessage(message, ...messageItems(buttons)))?.value,
    showRestricted,
    openSourceControl: () => vscode.commands.executeCommand('workbench.view.scm'),
    openFolderInNewWindow: (path) =>
      vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), {
        forceNewWindow: true,
      }),
  };
}

/** Key of the stored view options of a repository (SPEC F10, per real repository root). */
function viewKey(repo: string): string {
  return `historian.view:${repo}`;
}

/** A QuickPick with several choices and group separators (branch filter "Select…"). */
async function pickManyRefs(
  title: string,
  items: RefPickItem[],
): Promise<readonly RefPickItem[] | undefined> {
  const quickItems = items.map((item) =>
    item.separator === true
      ? { label: item.label, kind: vscode.QuickPickItemKind.Separator, item }
      : { label: item.label, description: item.description, picked: item.picked, item },
  );
  const chosen = await vscode.window.showQuickPick(quickItems, {
    title,
    canPickMany: true,
    matchOnDescription: true,
  });
  return chosen?.map((entry) => entry.item);
}

/** The QuickPick of "Go to…": refs to choose from, or any text typed as a revision. */
async function askGoTo(repo: string, runner: Runner): Promise<string | undefined> {
  const refs = await new GitActions(repo, runner).refs();
  const toQuick = (item: GoToItem) =>
    item.separator === true
      ? { label: item.label, kind: vscode.QuickPickItemKind.Separator, item }
      : {
          label: item.label,
          description: item.description,
          alwaysShow: item.alwaysShow,
          item,
        };
  const quick = vscode.window.createQuickPick<ReturnType<typeof toQuick>>();
  quick.title = t('goTo.title');
  quick.placeholder = t('goTo.placeholder');
  quick.matchOnDescription = true;
  quick.items = goToItems(refs, '').map(toQuick);
  return new Promise<string | undefined>((resolve) => {
    quick.onDidChangeValue((value) => {
      quick.items = goToItems(refs, value).map(toQuick);
    });
    quick.onDidAccept(() => {
      resolve(quick.selectedItems[0]?.item.value);
      quick.hide();
    });
    quick.onDidHide(() => {
      resolve(undefined);
      quick.dispose();
    });
    quick.show();
  });
}

/** Returns a hook for the integration tests in the test host, otherwise nothing. */
export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  applyLanguage();
  const saveDialog: TestApi['saveDialog'] = { asked: [] };
  const dialogs = newScriptedDialogs();
  const recorded: RecordedPanel[] | undefined =
    context.extensionMode === vscode.ExtensionMode.Test ? [] : undefined;
  const runner = createTrustRunner(isTrusted);
  const createService = (repo: string) => new GitService(repo, runner);
  const diffHost = createDiffHost();
  const details = new DetailController(new DiffService(diffHost), {
    isTrusted: diffHost.isTrusted,
    config: diffHost.config,
    copy: (text) => vscode.env.clipboard.writeText(text),
    showError,
    showRestricted,
    showLog: (repo, path) => panels.show({ repo, path }),
    pickSaveFile: async (defaultName) => {
      if (recorded !== undefined) {
        // Test host: no real dialog.
        saveDialog.asked.push(defaultName);
        const { target } = saveDialog;
        saveDialog.target = undefined;
        return target;
      }
      return (
        await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(join(homedir(), defaultName)),
          saveLabel: t('file.save'),
        })
      )?.fsPath;
    },
    writeFile: (fsPath, data) => vscode.workspace.fs.writeFile(vscode.Uri.file(fsPath), data),
    openFile: (fsPath) => vscode.commands.executeCommand('vscode.open', vscode.Uri.file(fsPath)),
    reveal: (fsPath) => vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(fsPath)),
  });
  // Writing actions run only for trusted repositories, so they use the unrestricted runner.
  const actionHost = createActionHost(diffHost.config);
  const actions = new ActionController(
    // The test host has nobody to answer a dialog.
    recorded === undefined ? actionHost : scriptedHost(actionHost, dialogs),
    (repo) => new GitActions(repo),
  );
  const orphaned = new OrphanedLogs({
    tabs: logTabs,
    load: () => context.workspaceState.get(OPEN_LOGS_KEY),
    store: (requests) => void context.workspaceState.update(OPEN_LOGS_KEY, requests),
    titleOf: panelTitle,
    show: (request) => panels.show(request),
  });
  const panels = new PanelManager({
    createPanel: (title) => {
      const panel = createPanel(context.extensionUri, title, orphaned.takePlace(title));
      panel.onDidDispose(() => orphaned.closed(title));
      return recorded === undefined
        ? panel
        : { ...panel, webview: recordWebview(recorded, title, panel.webview) };
    },
    onOpenChanged: (open) => orphaned.remember(open),
    createService,
    config: diffHost.config,
    isTrusted,
    canWrite: isTrusted,
    repoState: async (repo) => {
      const state = new GitActions(repo, runner);
      const [refs, remotes, currentBranch, operation] = await Promise.all([
        state.refs(),
        state.remotes(),
        state.currentBranch(),
        // The bar of F16 is informational: a failure leaves it out, not the whole state.
        readOperationState(runner, repo).catch(() => undefined),
      ]);
      return {
        localBranches: refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name),
        remotes,
        currentBranch,
        operation: operation && { kind: operation.kind, unresolved: operation.unresolved.length },
      };
    },
    loadView: (repo) => context.workspaceState.get<Partial<ViewOptions>>(viewKey(repo)),
    storeView: (repo, view) => void context.workspaceState.update(viewKey(repo), view),
    loadDisplay: () => context.globalState.get(DISPLAY_KEY),
    storeDisplay: (display) => void context.globalState.update(DISPLAY_KEY, display),
    pickRefs: (repo, selected) =>
      pickRefs(
        { refs: () => new GitActions(repo, runner).refs(), pickMany: pickManyRefs },
        selected,
      ),
    goTo: (repo) => ({
      ask: () => askGoTo(repo, runner),
      progress: async (title, run) =>
        vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title, cancellable: true },
          (_progress, token) => {
            const abort = new AbortController();
            token.onCancellationRequested(() => abort.abort());
            return run(abort.signal);
          },
        ),
      info: (message) => void vscode.window.showInformationMessage(message),
    }),
    onUnhandled: (message, session) => {
      if (
        message.type === 'fetch' ||
        message.type === 'refAction' ||
        message.type === 'commitAction' ||
        message.type === 'tagAction' ||
        message.type === 'operationAction'
      ) {
        void actions.handle(message, session);
      } else {
        void details.handle(message, session);
      }
    },
  });
  const launch = new LaunchService(
    {
      state: context.globalState,
      workspaceFolders,
      openFolderInNewWindow: (path) =>
        vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), {
          forceNewWindow: true,
        }),
      showPanel: (request) => panels.show(request),
      showError,
    },
    runner,
  );

  const uriHandler = createUriHandler(launch);
  let focused = vscode.window.state.focused;
  let recheck: ReturnType<typeof setTimeout> | undefined;

  context.subscriptions.push(
    panels,
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('historian.language')) {
        applyLanguage();
        panels.reloadPages();
      }
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => void orphaned.replaceVisible()),
    vscode.workspace.registerTextDocumentContentProvider(
      CONTENT_SCHEME,
      new GitContentProvider(
        createService,
        (repo) => panels.hasRepo(repo) || isInWorkspace(workspaceFolders(), repo),
      ),
    ),
    vscode.commands.registerCommand('historian.showLog', () =>
      launch.showLog(localPath(vscode.window.activeTextEditor?.document.uri)),
    ),
    vscode.commands.registerCommand('historian.showFileLog', (uri?: vscode.Uri) =>
      launch.showFileLog(localPath(uri ?? vscode.window.activeTextEditor?.document.uri)),
    ),
    // Bound to `Alt+Left`/`Alt+Right` while a log is active; the webview host also forwards the
    // keys to the workbench, which would navigate the editor history.
    vscode.commands.registerCommand('historian.historyBack', () => panels.navigateHistory('back')),
    vscode.commands.registerCommand('historian.historyForward', () =>
      panels.navigateHistory('forward'),
    ),
    // `source` is a repository of the view in the activity bar (URI) or of Source Control.
    vscode.commands.registerCommand(
      'historian.showRepositoryLog',
      (source?: vscode.Uri | vscode.SourceControl) => {
        const root = localPath(source instanceof vscode.Uri ? source : source?.rootUri);
        return root === undefined ? launch.showLog() : launch.showFileLog(root);
      },
    ),
    registerRepositoryView(workspaceFolders, runner, showError),
    vscode.window.registerUriHandler(uriHandler),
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

  void orphaned.replaceVisible();
  void launch.checkPending();
  return recorded && { panels: recorded, uriHandler, saveDialog, dialogs };
}

export function deactivate(): void {
  // Nothing to clean up; all resources are attached to context.subscriptions.
}
