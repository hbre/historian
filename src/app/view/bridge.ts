// Loaded before the webview bundle in log.html: provides the part of the VS Code webview runtime
// that src/webview/main.ts uses.
import { Channel, invoke } from '@tauri-apps/api/core';
import type { ToWebview } from '../../shared/protocol';

const STATE_KEY = 'historian.webviewState';

function deliver(data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin: window.origin }));
}

// Messages leave one after the other: commands can overtake each other.
let sent: Promise<unknown> = invoke('view_attach', { channel: new Channel(deliver) });

Object.assign(window, {
  acquireVsCodeApi: () => ({
    postMessage(message: unknown): void {
      sent = sent.catch(() => undefined).then(() => invoke('view_send', { message }));
    },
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
