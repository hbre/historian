// Loaded before the webview bundle in log.html: provides the part of the VS Code webview runtime
// that src/webview/main.ts uses.
import { Channel, invoke } from '@tauri-apps/api/core';
import { chooseLanguage, setLanguage } from '../../shared/l10n';
import type { ToWebview } from '../../shared/protocol';
import { applyAppearance } from '../appearance';
import type { AppearanceMessage, QuickPickRequest } from '../messages';
import { showQuickPick } from './quickPick';

// The webview bundle has texts and a language of its own.
setLanguage(chooseLanguage('auto', document.documentElement.lang));

const STATE_KEY = 'historian.webviewState';

function deliver(data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin: window.origin }));
}

/** The messages of the app are handled here; the webview bundle does not know them. */
function receive(message: { type: string } | QuickPickRequest | AppearanceMessage): void {
  if (message.type === 'quickPick') {
    showQuickPick(message as QuickPickRequest, send);
  } else if (message.type === 'appearance') {
    applyAppearance((message as AppearanceMessage).appearance);
  } else {
    deliver(message);
  }
}

// Messages leave one after the other: commands can overtake each other.
let sent: Promise<unknown> = invoke('view_attach', { channel: new Channel(receive) });

function send(message: unknown): void {
  sent = sent.catch(() => undefined).then(() => invoke('view_send', { message }));
}

Object.assign(window, {
  acquireVsCodeApi: () => ({
    postMessage: send,
    getState: (): unknown => JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null') ?? undefined,
    setState: (state: unknown): void => localStorage.setItem(STATE_KEY, JSON.stringify(state)),
  }),
});

// Keybindings of the extension (package.json).
window.addEventListener('keydown', (event) => {
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  const direction = { ArrowLeft: 'back', ArrowRight: 'forward' }[event.key];
  if (direction !== undefined) {
    deliver({ type: 'navigateHistory', direction } as ToWebview);
  }
});
