// The replacement of `node:fs/promises` in the app, with a fake of the Rust commands.
import { expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { readFile, stat } = await import('../../src/app/shims/fsPromises');

it('has the code ENOENT only for a missing entry', async () => {
  invoke.mockResolvedValueOnce(null);
  await expect(stat('/gone')).rejects.toMatchObject({ code: 'ENOENT' });
  invoke.mockRejectedValueOnce('"/loop" cannot be read: too many links');
  const error: unknown = await stat('/loop').catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ message: '"/loop" cannot be read: too many links' });
  expect(error).not.toHaveProperty('code');
});

it('decodes a file', async () => {
  invoke.mockResolvedValueOnce(new TextEncoder().encode('ä').buffer);
  expect(await readFile('/a', 'utf8')).toBe('ä');
});
