// The windows of the app as seen by the shared code: `PanelHandle` instead of a webview panel.
import { invoke } from '@tauri-apps/api/core';
import type { PanelHandle } from '../../vscode/panelManager';
import type { QuickPick, QuickPickRequest } from '../messages';
import { parseAnswer, type Picked } from './quickPickAnswer';

/** Opens a window or brings an open one to the front. */
export async function openView(label: string, page: string, title: string): Promise<void> {
  await invoke('view_open', { label, page, title });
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

  /** The page is static (log.html), so nothing is loaded from here. */
  readonly assets = { scriptUri: '', styleUri: '' };
  readonly active = false;
  readonly webview: PanelHandle['webview'] = {
    html: '',
    cspSource: '',
    postMessage: (message) => postToView(this.label, message).then(() => true),
    onDidReceiveMessage: (listener) => {
      this.messageListeners.add(listener);
      return { dispose: () => this.messageListeners.delete(listener) };
    },
  };

  constructor(
    readonly label: string,
    private readonly title: string,
    readonly repo: string,
    private readonly onError: (error: unknown) => void,
  ) {
    this.reveal();
  }

  reveal(): void {
    openView(this.label, 'log.html', this.title).catch(this.onError);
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
