// Host page of the app (DESIGN "Standalone app"): the counterpart of src/extension.ts. It runs in
// an invisible window and wires the shared modules to the commands of src-tauri. Only this page
// may start Git; the log and diff windows can only exchange messages with it.
import { Channel, invoke } from '@tauri-apps/api/core';
import { basename } from 'node:path';
import { EMPTY_REF } from '../../core/contentUri';
import { GitActions } from '../../core/gitActions';
import { GitService } from '../../core/gitService';
import { readOperationState } from '../../core/operationState';
import { describeError } from '../../core/repository';
import type { LaunchRequest } from '../../core/launchRequest';
import type { ToHost } from '../../shared/protocol';
import type { ViewOptions } from '../../shared/types';
import { readConfig } from '../../vscode/config';
import { DetailController } from '../../vscode/detailController';
import { DiffService, type DiffSide } from '../../vscode/diffService';
import { PanelManager, type LogSession, type PanelHandle } from '../../vscode/panelManager';
import type { AppearanceMessage, DiffText, HostEvent, ToDiff } from '../messages';
import { launchOptions } from './diffTools';
import { gitRunner, launchGit } from './gitRunner';
import { askGoTo, askRefs } from './questions';
import { requestedLog } from './launch';
import { SettingsStore } from './settingsStore';
import { SETTINGS_LABEL, SettingsWindow } from './settingsWindow';
import { needsTrust, RepoTrust, withoutTrust } from './trust';
import { LogWindow, openView, postToView } from './viewWindow';

const NOT_IN_PROTOTYPE = 'This is not available in the app yet.';
/** The one diff window; the next diff replaces its content. */
const DIFF_LABEL = 'diff';

function logError(error: unknown): void {
  void invoke('host_log', { message: error instanceof Error ? error.stack : String(error) });
}

function showMessage(message: string, error: boolean): void {
  invoke('show_message', { message, error }).catch(logError);
}

const showError = (message: string): void => showMessage(message, true);
const showInfo = (message: string): void => showMessage(message, false);

const trust = new RepoTrust((repo) => {
  for (const window of windows.values()) {
    if (window.repo === repo) {
      window.receive({ type: 'refresh' });
    }
  }
});
const isTrusted = (repo: string): boolean => trust.isTrusted(repo);
/** Nothing to add: the user was asked just before (`needsTrust`) and said no. */
const showRestricted = (): void => undefined;

const settings = new SettingsStore();
const config = () =>
  readConfig({ get: (key) => (settings.current as unknown as Record<string, unknown>)[key] });

function appearance(): AppearanceMessage {
  const { fontFamily, fontSize, editorFontFamily, editorFontSize } = settings.current;
  return {
    type: 'appearance',
    appearance: { fontFamily, fontSize, editorFontFamily, editorFontSize },
  };
}

const settingsWindow = new SettingsWindow({
  current: () => settings.current,
  change: (changes) => {
    settings.update(changes).catch((error: unknown) => showError(String(error)));
    for (const label of [...windows.keys(), DIFF_LABEL]) {
      postToView(label, appearance()).catch(logError);
    }
  },
  onError: logError,
});

function openSettings(notice?: string): void {
  settingsWindow.open(notice).catch(logError);
}

const createService = (repo: string): GitService => new GitService(repo, gitRunner);

async function readSide(side: DiffSide): Promise<DiffText> {
  let data: Uint8Array;
  let path: string;
  if (side.kind === 'file') {
    path = basename(side.fsPath);
    data = new Uint8Array(await invoke<ArrayBuffer>('fs_read', { path: side.fsPath }));
  } else {
    path = side.path;
    data =
      side.ref === EMPTY_REF
        ? new Uint8Array()
        : await createService(side.repo).showFile(side.ref, side.path);
  }
  // The same rule as Git: a NUL byte near the start.
  return data.subarray(0, 8000).includes(0)
    ? { path }
    : { path, text: new TextDecoder().decode(data) };
}

async function showInDiffWindow(title: string, message: ToDiff): Promise<void> {
  await openView(DIFF_LABEL, 'diff.html', title);
  await postToView(DIFF_LABEL, appearance());
  await postToView(DIFF_LABEL, message);
}

const diffs = new DiffService({
  isTrusted,
  config,
  openDiff: async (left, right, title) => {
    const [leftText, rightText] = await Promise.all([readSide(left), readSide(right)]);
    await showInDiffWindow(title, { type: 'diff', left: leftText, right: rightText });
  },
  openDocument: async (side) => {
    const document = await readSide(side);
    const title =
      side.kind === 'git' ? `${document.path} (${side.ref.slice(0, 7)})` : document.path;
    await showInDiffWindow(title, { type: 'document', document });
  },
  launch: (args, cwd, onError) => {
    launchOptions(config().externalDiffTool, cwd)
      .then((options) => launchGit([...options, ...args], cwd))
      .catch((error: unknown) => onError(error instanceof Error ? error.message : String(error)));
  },
  showError,
  showMissingTool: () =>
    openSettings(
      'No external diff tool is configured. Choose one below, then open the diff again.',
    ),
  showRestricted,
});

const details = new DetailController(diffs, {
  isTrusted,
  config,
  copy: (text) => invoke('copy_text', { text }),
  showError,
  showRestricted,
  showLog: (repo, path) => showLog({ repo, path }),
  pickSaveFile: async (defaultName) =>
    (await invoke<string | null>('pick_save_file', { defaultName })) ?? undefined,
  writeFile: (path, data) => invoke('write_picked_file', { path, data: Array.from(data) }),
  // In the diff window: the default program of the system could execute the file.
  openFile: async (fsPath) =>
    showInDiffWindow(basename(fsPath), {
      type: 'document',
      document: await readSide({ kind: 'file', fsPath }),
    }),
  reveal: (path) => invoke('reveal_file', { path }),
});

const viewKey = (repo: string): string => `historian.view:${repo}`;

function loadView(repo: string): Partial<ViewOptions> | undefined {
  try {
    return JSON.parse(localStorage.getItem(viewKey(repo)) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

const windows = new Map<string, LogWindow>();
let lastWindow = 0;
/** The repository of the panel that `panels.show` creates. */
let opening = '';

/** `createPanel` makes only these. */
function windowOf(panel: PanelHandle): LogWindow {
  if (!(panel instanceof LogWindow)) {
    throw new Error('Not a log window.');
  }
  return panel;
}

const panels = new PanelManager({
  createPanel: (title) => {
    const window = new LogWindow(`log-${++lastWindow}`, title, opening, logError);
    windows.set(window.label, window);
    return window;
  },
  createService,
  config,
  isTrusted,
  canWrite: () => false,
  repoState: async (repo) => {
    const state = new GitActions(repo, gitRunner);
    const [refs, remotes, currentBranch, operation] = await Promise.all([
      state.refs(),
      state.remotes(),
      state.currentBranch(),
      readOperationState(gitRunner, repo).catch(() => undefined),
    ]);
    return {
      localBranches: refs.filter((ref) => ref.kind === 'local').map((ref) => ref.name),
      remotes,
      currentBranch,
      operation: operation && { kind: operation.kind, unresolved: operation.unresolved.length },
    };
  },
  loadView,
  storeView: (repo, view) => localStorage.setItem(viewKey(repo), JSON.stringify(view)),
  pickRefs: (repo, selected, panel) => askRefs(repo, selected, windowOf(panel)),
  goTo: (repo, panel) => ({
    ask: () => askGoTo(repo, windowOf(panel)),
    progress: (_title, run) => run(new AbortController().signal),
    info: showInfo,
  }),
  onUnhandled: (message, session) => {
    switch (message.type) {
      case 'fetch':
      case 'refAction':
      case 'commitAction':
      case 'tagAction':
      case 'operationAction':
        showInfo(NOT_IN_PROTOTYPE);
        return;
      default:
        void handleDetails(message, session).catch(logError);
    }
  },
});

async function handleDetails(message: ToHost, session: LogSession): Promise<void> {
  if (needsTrust(message) && !isTrusted(session.repo)) {
    // After a "no", the shared code still has to tell the view that there is no result.
    await trust.ask(session.repo);
  }
  await details.handle(isTrusted(session.repo) ? message : withoutTrust(message), session);
}

async function showLog(request: LaunchRequest): Promise<void> {
  await trust.load(request.repo);
  opening = request.repo;
  await panels.show(request);
  // The log is there meanwhile, restricted.
  trust.askOnce(request.repo).catch((error: unknown) => showError(describeError(error, '')));
}

async function launch(cwd: string, args: readonly string[]): Promise<void> {
  try {
    const request = await requestedLog(cwd, args);
    if (request !== undefined) {
      await showLog(request);
    }
  } catch (error) {
    showError(describeError(error, args[0] ?? cwd));
  }
}

window.addEventListener('error', (event) => logError(event.error ?? event.message));
window.addEventListener('unhandledrejection', (event) => logError(event.reason));

const events = new Channel<HostEvent>((event) => {
  switch (event.type) {
    case 'launch':
      void launch(event.cwd, event.args);
      return;
    case 'message':
      if (event.label === SETTINGS_LABEL) {
        settingsWindow.receive(event.message);
        return;
      }
      if ((event.message as { type?: unknown } | null)?.type === 'ready') {
        postToView(event.label, appearance()).catch(logError);
      }
      windows.get(event.label)?.receive(event.message);
      return;
    case 'settings':
      openSettings();
      return;
    case 'closed':
      if (event.label === SETTINGS_LABEL) {
        settingsWindow.closed();
      }
      windows.get(event.label)?.dispose();
      windows.delete(event.label);
      return;
    case 'changeTrust': {
      const repo = windows.get(event.label)?.repo;
      if (repo !== undefined) {
        trust.ask(repo).catch((error: unknown) => showError(describeError(error, repo)));
      }
    }
  }
});
settings
  .load()
  .catch(logError)
  // The first log is opened with the settings.
  .then(() => invoke('host_attach', { channel: events }))
  .catch(logError);
