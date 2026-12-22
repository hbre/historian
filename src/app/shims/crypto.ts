// `node:crypto` in the app bundles: the two functions the shared code uses.
export function randomUUID(): string {
  return crypto.randomUUID();
}

export function randomBytes(size: number): { toString(encoding: 'hex'): string } {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return {
    toString: () => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
  };
}
