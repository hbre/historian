// The replacement of `node:path` in the app for Windows, compared with that of Node.
import { win32 } from 'node:path';
import { expect, it } from 'vitest';
import { windowsPath as path } from '../../src/app/shims/path';

const slashes = (text: string): string => text.replaceAll('\\', '/');
const PATHS = ['C:/', 'C:/repo', 'C:/repo/a b/ä.txt', '//server/share/repo', 'src/a.txt', 'a'];

it.each(PATHS)('takes %s apart like Node', (text) => {
  expect(path.basename(text)).toBe(win32.basename(text));
  expect(path.dirname(text)).toBe(slashes(win32.dirname(text)));
  expect(path.isAbsolute(text)).toBe(win32.isAbsolute(text));
  expect(path.normalize(`${text}/../x`)).toBe(slashes(win32.normalize(`${text}/../x`)));
});

it.each(['C:/', 'C:/repo', '//server/share', '//server/share/repo'])('joins to %s', (root) => {
  for (const other of ['src/a.txt', '../..', '.git/MERGE_HEAD']) {
    expect(path.join(root, other)).toBe(slashes(win32.join(root, other)));
    expect(path.resolve(root, other)).toBe(slashes(win32.resolve(root, other)));
  }
  expect(path.resolve(root, 'D:/b', 'c')).toBe('D:/b/c');
});

it('finds the way from the repository to a path', () => {
  expect(path.relative('C:/repo', 'C:/repo')).toBe('');
  expect(path.relative('C:/repo', 'c:/repo/src/a.txt')).toBe('src/a.txt');
  expect(path.relative('C:/', 'C:/src')).toBe('src');
  expect(path.relative('C:/repo', 'C:/repo2')).toBe('../repo2');
  expect(path.relative('C:/repo', 'D:/repo')).toBe('D:/repo');
  expect(path.relative('//server/share', '//server/share/a')).toBe('a');
});

it('has no current folder', () => {
  expect(() => path.resolve('a')).toThrow();
});
