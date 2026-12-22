// The windows of the app as seen by the shared code: `PanelHandle` instead of a webview panel.
import { invoke } from '@tauri-apps/api/core';
import type { PanelHandle } from '../../vscode/panelManager';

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

  /** The window was closed. */
  dispose(): void {
    for (const listener of this.closeListeners) {
      listener();
    }
  }

  receive(message: unknown): void {
    for (const listener of this.messageListeners) {
      listener(message);
    }
  }
}
