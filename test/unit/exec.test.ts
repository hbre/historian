// The streaming runner with a fake child process: errors of the pipes cannot be provoked with Git.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createExecRunner, GitFailed } from '../../src/core/exec';

const fake = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: fake.spawn, execFile: vi.fn() }));

describe('Runner.stream', () => {
  it.each(['stdout', 'stderr'] as const)('fails and stops Git on an error of %s', async (pipe) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    fake.spawn.mockReturnValueOnce(child);
    const stream = createExecRunner().stream(['log']);
    const read = stream.read(1);
    child[pipe].emit('error', new Error('EIO'));
    await expect(read).rejects.toThrow(GitFailed);
    expect(child.kill).toHaveBeenCalled();
    await expect(stream.read(1)).rejects.toThrow('EIO');
  });
});
