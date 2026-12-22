// The windows of the app as seen by the shared code: `PanelHandle` instead of a webview panel.
import { invoke } from '@tauri-apps/api/core';
import type { PanelHandle } from '../../vscode/panelManager';
import type { QuickPick, QuickPickRequest } from '../messages';
import { pageFile } from '../pages';
import { parseAnswer, type Picked } from './quickPickAnswer';

let changed: Promise<unknown> = Promise.resolve();

/** One after the other: a window exists only when `view_open` is done. */
function inOrder(command: string, args: Record<string, string>): Promise<void> {
  const done = changed.catch(() => undefined).then(() => invoke<void>(command, args));
  changed = done;
  return done;
}

/** Opens a window or brings an open one to the front. */
export function openView(label: string, page: string, title: string): Promise<void> {
  return inOrder('view_open', { label, page, title });
}

/** Loads the page of another language in a window, if it is open. Its `ready` follows. */
export function loadView(label: string, page: string, title: string): Promise<void> {
  return inOrder('view_load', { label, page, title });
}

/** After the windows that are being opened, so that the app does not end in between. */
export function closeView(label: string): Promise<void> {
  return inOrder('view_close', { label });
}

let posted: Promise<unknown> = Promise.resolve();

/** Sends a message to a window. One after the other: commands can overtake each other. */
export function postToView(label: string, message: unknown): Promise<unknown> {
  posted = posted.catch(() => undefined).then(() => invoke('view_post', { label, message }));
  return posted;
}

export class LogWindow implements PanelHandle {
  private readonly messageListeners = new Set<(message: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();
  /** The question that the window shows. */
  private question: { id: number; pick: QuickPick; settle(picked?: Picked): void } | undefined;
  private lastQuestion = 0;

  private opened = false;

  /** The pages are static (`pageFile`), so nothing is loaded from here. */
  readonly assets = { scriptUri: '', styleUri: '' };
  readonly active = false;
  readonly webview: PanelHandle['webview'];

  constructor(
    readonly label: string,
    private readonly title: string,
    readonly repo: string,
    private readonly onError: (error: unknown) => void,
  ) {
    const load = (): void => this.load();
    this.webview = {
      get html() {
        return '';
      },
      /** `LogPanel` sets it once at the start and again for another language. */
      set html(_html) {
        load();
      },
      cspSource: '',
      postMessage: (message) => postToView(label, message).then(() => true),
      onDidReceiveMessage: (listener) => {
        this.messageListeners.add(listener);
        return { dispose: () => this.messageListeners.delete(listener) };
      },
    };
  }

  /** The page in the current language, in a new window or in the open one. */
  private load(): void {
    const show = this.opened ? loadView : openView;
    this.opened = true;
    show(this.label, pageFile('log'), this.title).catch(this.onError);
  }

  reveal(): void {
    openView(this.label, pageFile('log'), this.title).catch(this.onError);
  }

  async moveToNewWindow(): Promise<void> {
    // Every log already has its own window.
  }

  onDidDispose(listener: () => void): void {
    this.closeListeners.add(listener);
  }

  /** Asks in this window; `undefined` if cancelled. A new question cancels the one before. */
  quickPick(pick: QuickPick): Promise<Picked | undefined> {
    this.question?.settle();
    return new Promise((resolve) => {
      const id = ++this.lastQuestion;
      const settle = (picked?: Picked): void => {
        this.question = undefined;
        resolve(picked);
      };
      this.question = { id, pick, settle };
      const request: QuickPickRequest = { type: 'quickPick', id, ...pick };
      postToView(this.label, request).catch((error: unknown) => {
        this.onError(error);
        if (this.question?.id === id) {
          settle();
        }
      });
    });
  }

  /** The window was closed. */
  dispose(): void {
    this.question?.settle();
    for (const listener of this.closeListeners) {
      listener();
    }
  }

  receive(message: unknown): void {
    const { type, id } = (message ?? {}) as { type?: unknown; id?: unknown };
    if (type === 'quickPickAnswer') {
      if (this.question?.id === id) {
        this.question?.settle(parseAnswer(message, this.question.pick));
      }
      return;
    }
    if (type === 'ready') {
      // The page was loaded again; its dialog is gone.
      this.question?.settle();
    }
    for (const listener of this.messageListeners) {
      listener(message);
    }
  }
}
