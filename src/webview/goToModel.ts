// Pure parts of "Go to…" in the webview (SPEC F13.3): pasted hashes.

const PASTED_HASH = /^[0-9a-f]{7,64}$/i;

/**
 * The hash in pasted text, or `undefined` if the text is not a (possibly abbreviated) hash.
 * Surrounding white space is ignored; other text is not a request to navigate.
 */
export function parsePastedHash(text: string): string | undefined {
  const trimmed = text.trim();
  return PASTED_HASH.test(trimmed) ? trimmed.toLowerCase() : undefined;
}
