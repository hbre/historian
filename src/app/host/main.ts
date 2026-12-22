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
import type { AppearanceMessage, DiffText, HostEvent } from '../messages';
import { launchOptions } from './diffTools';
import { DIFF_LABEL, DiffWindow } from './diffWindow';
import { gitRunner, launchGit } from './gitRunner';
import { askGoTo, askRefs } from './questions';
import { requestedLog } from './launch';
import { SettingsStore } from './settingsStore';
import { SETTINGS_LABEL, SettingsWindow } from './settingsWindow';
import { isSelection, needsTrust, RepoTrust, withoutTrust } from './trust';
import { LogWindow, postToView } from './viewWindow';

const NOT_IN_PROTOTYPE = 'This is not available in the app yet.';

function logError(error: unknown): void {
  void invoke('host_log', { message: error instanceof Error ? error.stack : String(error) });
}

/** Resolves when the user closed the message. */
async function showMessage(message: string, error: boolean): Promise<void> {
  await invoke('show_message', { message, error }).catch(logError);
}

const showError = (message: string): void => void showMessage(message, true);
const showInfo = (message: string): void => void showMessage(message, false);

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

const diffWindow = new DiffWindow(appearance);

/** The repository of a side; a file of the working tree belongs to an open log. */
function repoOf(side: DiffSide): string | undefined {
  if (side.kind === 'git') {
    return side.repo;
  }
  // With a repository inside another one, the longest path is the inner one.
  return [...windows.values()]
    .map(({ repo }) => repo)
    .filter((repo) => side.fsPath.startsWith(`${repo}/`))
    .sort((a, b) => a.length - b.length)
    .at(-1);
}

function openDocument(side: DiffSide): Promise<void> {
  return diffWindow.show(async () => {
    const document = await readSide(side);
    const title =
      side.kind === 'git' ? `${document.path} (${side.ref.slice(0, 7)})` : document.path;
    return { title, repo: repoOf(side), message: { type: 'document', document } };
  });
}

const diffs = new DiffService({
  isTrusted,
  config,
  openDiff: (left, right, title) =>
    diffWindow.show(async () => {
      const [leftText, rightText] = await Promise.all([readSide(left), readSide(right)]);
      const message = { type: 'diff', left: leftText, right: rightText } as const;
      return { title, repo: repoOf(left), message };
    }),
  openDocument,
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
  restrictedReason:
    'in a repository that you do not trust. Choose "Repository > Change Trust…" to enable this.',
  showLog: (repo, path) => showLog({ repo, path }),
  pickSaveFile: async (defaultName) =>
    (await invoke<string | null>('pick_save_file', { defaultName })) ?? undefined,
  writeFile: (path, data) => invoke('write_picked_file', { path, data: Array.from(data) }),
  // In the diff window: the default program of the system could execute the file.
  openFile: (fsPath) => openDocument({ kind: 'file', fsPath }),
  reveal: (path) => invoke('reveal_file', { path }),
});

const viewKey = (repo: string): string => `historian.view:${repo}`;
/** Columns, relative dates and Gravatar (SPEC F19.6), for all repositories. */
const DISPLAY_KEY = 'historian.display';

/** A value of `localStorage`; `undefined` if there is none or it is not JSON. */
function stored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? undefined;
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
  loadView: (repo) => stored(viewKey(repo)) as Partial<ViewOptions> | undefined,
  storeView: (repo, view) => localStorage.setItem(viewKey(repo), JSON.stringify(view)),
  loadDisplay: () => stored(DISPLAY_KEY),
  storeDisplay: (display) => localStorage.setItem(DISPLAY_KEY, JSON.stringify(display)),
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

/** Number of the last message of a log that replaces its file list. */
const selections = new WeakMap<LogSession, number>();

async function handleDetails(message: ToHost, session: LogSession): Promise<void> {
  const selection = (selections.get(session) ?? 0) + (isSelection(message) ? 1 : 0);
  selections.set(session, selection);
  if (needsTrust(message) && !isTrusted(session.repo)) {
    // After a "no" or an error, the shared code still has to tell the view that there is no result.
    await trust
      .ask(session.repo)
      .catch((error: unknown) => showError(describeError(error, session.repo)));
    if (isSelection(message) && selections.get(session) !== selection) {
      // The log stays usable during the question; something else is selected now.
      return;
    }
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

let launching = 0;

async function launch(cwd: string, args: readonly string[]): Promise<void> {
  launching++;
  try {
    const request = await requestedLog(cwd, args);
    if (request !== undefined) {
      await showLog(request);
    }
  } catch (error) {
    await showMessage(describeError(error, args[0] ?? cwd), true);
  } finally {
    launching--;
  }
  if (launching === 0 && windows.size === 0) {
    await invoke('exit_without_views');
  }
}

/** "Change Trust…" for the window in front, or for the only repository that is open. */
function changeTrust(label: string | null): void {
  const open = new Set([...windows.values()].map(({ repo }) => repo));
  const front =
    label === DIFF_LABEL ? diffWindow.repo : label === null ? undefined : windows.get(label)?.repo;
  const repo = front ?? (open.size === 1 ? [...open][0] : undefined);
  if (repo === undefined) {
    showInfo('Bring the log of the repository to the front, then choose "Change Trust…" again.');
    return;
  }
  trust.ask(repo).catch((error: unknown) => showError(describeError(error, repo)));
}

window.addEventListener('error', (event) => logError(event.error ?? event.message));
window.addEventListener('unhandledrejection', (event) => logError(event.reason));

const events = new Channel<HostEvent>((event) => {
  switch (event.type) {
    case 'launch':
      launch(event.cwd, event.args).catch(logError);
      return;
    case 'message':
      if (event.label === SETTINGS_LABEL) {
        settingsWindow.receive(event.message);
        return;
      }
      if ((event.message as { type?: unknown } | null)?.type === 'ready') {
        if (event.label === DIFF_LABEL) {
          diffWindow.loaded().catch(logError);
          return;
        }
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
      } else if (event.label === DIFF_LABEL) {
        diffWindow.closed();
      }
      windows.get(event.label)?.dispose();
      windows.delete(event.label);
      return;
    case 'changeTrust':
      changeTrust(event.label);
  }
});
settings
  .load()
  .catch(logError)
  // The first log is opened with the settings.
  .then(() => invoke('host_attach', { channel: events }))
  .catch(logError);
