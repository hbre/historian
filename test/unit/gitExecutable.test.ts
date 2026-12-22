// A `git.exe` in the repository must not be started.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createExecRunner } from '../../src/core/exec';
import { findOnWindows } from '../../src/core/gitExecutable';

it('takes the first git.exe of an absolute folder in PATH', () => {
  const files = ['.\\git.exe', '\\git.exe', 'bin\\git.exe', 'D:\\Git\\cmd\\git.exe', 'E:\\git.exe'];
  const find = (path: string) => findOnWindows(path, (file) => files.includes(file));
  expect(find('.;;bin;\\;C:\\Windows;"D:\\Git\\cmd\\";E:\\')).toBe('D:\\Git\\cmd\\git.exe');
  expect(find('E:\\')).toBe('E:\\git.exe');
  expect(find('.;;bin;D:Git')).toBeUndefined();
});

it.runIf(process.platform === 'win32')('ignores a git.exe in the working directory', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'historian-git-'));
  try {
    // Node answers `--version` with "v…".
    copyFileSync(process.execPath, join(cwd, 'git.exe'));
    const output = await createExecRunner().run(['--version'], { cwd });
    expect(output.toString()).toMatch(/^git version/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
