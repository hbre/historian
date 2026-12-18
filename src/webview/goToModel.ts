// Pure parts of "Go to…" in the webview (SPEC F13.3): pasted hashes and the keys for history.

const PASTED_HASH = /^[0-9a-f]{7,64}$/i;

/**
 * The hash in pasted text, or `undefined` if the text is not a (possibly abbreviated) hash.
 * Surrounding white space is ignored; other text is not a request to navigate.
 */
export function parsePastedHash(text: string): string | undefined {
  const trimmed = text.trim();
  return PASTED_HASH.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

/** `Alt+Left` is Back, `Alt+Right` is Forward (no other modifier). */
export function historyKey(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): 'back' | 'forward' | undefined {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return undefined;
  }
  return event.key === 'ArrowLeft' ? 'back' : event.key === 'ArrowRight' ? 'forward' : undefined;
}
