// Hook for the integration tests (test/integration/): records the message traffic of the log
// views and lets a test send a message as the webview would. extension.ts creates it only when
// VS Code runs extension tests (`ExtensionMode.Test`). No runtime `vscode` import.
import type { UriHandler } from 'vscode';
import type { ToHost, ToWebview } from '../shared/protocol';
import type { PanelWebview } from './logPanel';

export interface PostedMessage {
  message: ToWebview;
  /** Result of `webview.postMessage`; `undefined` while it is pending. */
  delivered?: boolean;
}

export interface RecordedPanel {
  title: string;
  /** Messages that came from the real webview, in order. */
  received: ToHost[];
  /** Messages sent to the webview, in order. */
  posted: PostedMessage[];
  /** Handles a message as if the webview had sent it (there is no way to click in a webview). */
  send(message: ToHost): void;
}

/** `exports` of the extension under test. */
export interface TestApi {
  /** Every panel created so far, also closed ones. */
  panels: RecordedPanel[];
  /** The registered URI handler; tests call it without going through the operating system. */
  uriHandler: UriHandler;
  /**
   * Stands in for the "Save as" dialog, which a test cannot answer: the next dialog returns
   * `target` (once), or `undefined` (cancelled) if it is not set.
   */
  saveDialog: { target?: string; asked: string[] };
}

/** Wraps the webview of a new panel so that its traffic is added to `panels`. */
export function recordWebview(
  panels: RecordedPanel[],
  title: string,
  webview: PanelWebview,
): PanelWebview {
  const listeners = new Set<(message: unknown) => void>();
  const record: RecordedPanel = {
    title,
    received: [],
    posted: [],
    send: (message) => listeners.forEach((listener) => listener(message)),
  };
  panels.push(record);
  return {
    get html() {
      return webview.html;
    },
    set html(value) {
      webview.html = value;
    },
    get cspSource() {
      return webview.cspSource;
    },
    postMessage: (message) => {
      const entry: PostedMessage = { message: message as ToWebview };
      record.posted.push(entry);
      const sent = webview.postMessage(message);
      // A rejection stays with the caller; here it only leaves `delivered` unset.
      void sent.then(
        (delivered) => (entry.delivered = delivered),
        () => undefined,
      );
      return sent;
    },
    onDidReceiveMessage: (listener) => {
      listeners.add(listener);
      const subscription = webview.onDidReceiveMessage((message) => {
        record.received.push(message as ToHost);
        listener(message);
      });
      return {
        dispose: () => {
          listeners.delete(listener);
          return subscription.dispose();
        },
      };
    },
  };
}
