// Hook for the integration tests (test/integration/): records the message traffic of the log
// views and lets a test send a message as the webview would. extension.ts creates it only when
// VS Code runs extension tests (`ExtensionMode.Test`). No runtime `vscode` import.
import type { UriHandler } from 'vscode';
import type { ToHost, ToWebview } from '../shared/protocol';
import type { ActionHost, Button } from './actionController';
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
  /** Stands in for the dialogs and notifications of the writing actions (see `ScriptedDialogs`). */
  dialogs: ScriptedDialogs;
}

/** An answer of a scripted dialog; a function is called with the dialog when it is asked. */
export type Answer = unknown | ((asked: AskedDialog) => unknown);

export interface AskedDialog {
  kind: 'pick' | 'pickMany' | 'input' | 'confirm' | 'confirmWith';
  /** Title of a pick or input, message of a confirmation. */
  title: string;
  /** Detail of a confirmation, default value of an input. */
  detail?: string;
  /** Labels of the choices, or the buttons of a confirmation. */
  labels: string[];
}

export interface Notification {
  kind: 'error' | 'info' | 'restricted';
  message: string;
  buttons: string[];
}

/**
 * A test cannot answer a QuickPick, an input box or a modal warning. In the test host the
 * writing actions ask this object instead: `answers` are consumed in order, one per dialog; a
 * dialog without an answer is dismissed. By dialog:
 * - pick: the label of the choice; pickMany: the labels, or `'preselected'`;
 * - input: the text, `''` for the proposed value;
 * - confirm / confirmWith: the label of the confirming button; anything else cancels.
 * Notifications are recorded in `notifications`; `clicks` are the buttons "pressed" on the next
 * notifications that offer buttons (one entry each, ignored if the notification lacks it).
 */
export interface ScriptedDialogs {
  answers: Answer[];
  clicks: string[];
  asked: AskedDialog[];
  notifications: Notification[];
  /** How often "Open Source Control" was asked for. */
  scm: number;
}

export function newScriptedDialogs(): ScriptedDialogs {
  return { answers: [], clicks: [], asked: [], notifications: [], scm: 0 };
}

/** The action host of the test host: scripted dialogs, everything else as in `real`. */
export function scriptedHost(real: ActionHost, dialogs: ScriptedDialogs): ActionHost {
  const ask = (dialog: AskedDialog): unknown => {
    dialogs.asked.push(dialog);
    const answer = dialogs.answers.shift();
    return typeof answer === 'function'
      ? (answer as (asked: AskedDialog) => unknown)(dialog)
      : answer;
  };
  const notify = <T extends string>(
    kind: Notification['kind'],
    message: string,
    buttons: Button<T>[],
  ): T | undefined => {
    dialogs.notifications.push({ kind, message, buttons: buttons.map(({ label }) => label) });
    if (buttons.length === 0) return undefined;
    const click = dialogs.clicks.shift();
    return buttons.find(({ label }) => label === click)?.value;
  };
  return {
    ...real,
    pick: async (title, choices) => {
      const answer = ask({ kind: 'pick', title, labels: choices.map((c) => c.label) });
      return choices.find((c) => c.label === answer)?.value;
    },
    pickMany: async (title, choices) => {
      const answer = ask({
        kind: 'pickMany',
        title,
        labels: choices.map((c) => (c.picked === true ? `[x] ${c.label}` : `[ ] ${c.label}`)),
      }) as string[] | 'preselected' | undefined;
      if (answer === undefined) return undefined;
      return choices
        .filter((c) => (answer === 'preselected' ? c.picked === true : answer.includes(c.label)))
        .map((c) => c.value);
    },
    input: async ({ title, value, validate }) => {
      const answer = ask({ kind: 'input', title, detail: value, labels: [] }) as string | undefined;
      const text = answer === '' ? value : answer;
      if (text === undefined) return undefined;
      const invalid = await validate(text);
      if (invalid !== undefined) {
        notify('error', invalid, []);
        return undefined;
      }
      return text;
    },
    confirm: async ({ message, detail, button }) =>
      ask({ kind: 'confirm', title: message, detail, labels: [button] }) === button,
    confirmWith: async ({ message, detail, buttons }) => {
      const labels = buttons.map(({ label }) => label);
      const answer = ask({ kind: 'confirmWith', title: message, detail, labels });
      return buttons.find(({ label }) => label === answer)?.value;
    },
    showError: async (message, ...buttons) => notify('error', message, buttons),
    showInfo: async (message, ...buttons) => notify('info', message, buttons),
    showRestricted: (message) => void notify('restricted', message, []),
    openSourceControl: async () => void dialogs.scm++,
  };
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
