// Start flows with a fake editor and real Git in a temporary directory.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExecRunner } from '../../src/core/exec';
import { PENDING_STATE_KEY, type LaunchRequest } from '../../src/core/launchRequest';
import { LaunchService, type LaunchHost } from '../../src/vscode/launchService';

const runner = createExecRunner({
  env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});
const NOW = 1_800_000_000_000;

let tmp: string;
let repo: string;
let link: string;
let plain: string;

beforeAll(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'historian-launch-')));
  repo = join(tmp, 'repo');
  link = join(tmp, 'link');
  plain = join(tmp, 'plain');
  mkdirSync(repo);
  mkdirSync(plain);
  writeFileSync(join(repo, 'a.txt'), 'a');
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
  symlinkSync(repo, link, 'junction');
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function setup(folders: string[], stored?: unknown) {
  const shown: LaunchRequest[] = [];
  const opened: string[] = [];
  const errors: string[] = [];
  const state = new Map<string, unknown>();
  if (stored !== undefined) {
    state.set(PENDING_STATE_KEY, stored);
  }
  const host: LaunchHost = {
    state: {
      get: (key) => state.get(key),
      update: async (key, value) => {
        if (value === undefined) {
          state.delete(key);
        } else {
          state.set(key, value);
        }
      },
    },
    workspaceFolders: () => folders,
    openFolderInNewWindow: async (path) => {
      opened.push(path);
    },
    showPanel: async (request) => {
      shown.push(request);
    },
    showError: (message) => errors.push(message),
  };
  const service = new LaunchService(host, runner, () => NOW);
  return { service, shown, opened, errors, state };
}

const query = (path: string, file?: string) =>
  `repo=${encodeURIComponent(path)}` +
  (file === undefined ? '' : `&path=${encodeURIComponent(file)}`);

describe('showLog / showFileLog', () => {
  it('prefers the repository of the active file', async () => {
    const { service, shown } = setup([plain]);
    await service.showLog(join(repo, 'a.txt'));
    expect(shown).toEqual([{ repo }]);
  });

  it('takes the first workspace folder that is in a repository', async () => {
    const { service, shown, errors } = setup([plain, link]);
    await service.showLog();
    expect(shown).toEqual([{ repo }]);
    expect(errors).toEqual([]);
  });

  it('explains a missing repository or folder', async () => {
    const noFolder = setup([]);
    await noFolder.service.showLog();
    expect(noFolder.errors).toEqual([expect.stringContaining('Open a folder')]);

    const noRepo = setup([plain]);
    await noRepo.service.showLog();
    expect(noRepo.errors).toEqual([`"${plain}" is not inside a Git repository.`]);
    expect(noRepo.shown).toEqual([]);
  });

  it('shows the log of a file', async () => {
    const { service, shown, errors } = setup([repo]);
    await service.showFileLog(join(repo, 'a.txt'));
    await service.showFileLog(undefined);
    expect(shown).toEqual([{ repo, path: 'a.txt' }]);
    expect(errors).toHaveLength(1);
  });
});

describe('handleUri', () => {
  it('shows the panel if the repository is open here, also through a symlink', async () => {
    const { service, shown, opened } = setup([link]);
    await service.handleUri('/log', query(repo, 'a.txt'));
    expect(shown).toEqual([{ repo, path: 'a.txt' }]);
    expect(opened).toEqual([]);
  });

  it('stores the request and opens a new window otherwise', async () => {
    const { service, shown, opened, state } = setup([plain]);
    await service.handleUri('/log', query(link));
    expect(shown).toEqual([]);
    expect(state.get(PENDING_STATE_KEY)).toEqual({ repo, createdAt: NOW });
    expect(opened).toEqual([repo]);
  });

  it('rejects unknown links, invalid queries and folders that are no repository', async () => {
    const { service, opened, errors, state } = setup([]);
    await service.handleUri('/other', query(repo));
    await service.handleUri('/log', 'repo=relative');
    await service.handleUri('/log', query(plain));
    await service.handleUri('/log', query(join(tmp, 'nope')));
    expect(errors).toHaveLength(4);
    expect(opened).toEqual([]);
    expect(state.size).toBe(0);
  });
});

describe('checkPending', () => {
  it('executes a matching request once', async () => {
    const { service, shown, state } = setup([link], { repo, createdAt: NOW - 1000 });
    await Promise.all([service.checkPending(), service.checkPending()]);
    expect(shown).toEqual([{ repo }]);
    expect(state.size).toBe(0);
  });

  it('leaves a request for another window', async () => {
    const { service, shown, state } = setup([plain], { repo, createdAt: NOW });
    await service.checkPending();
    expect(shown).toEqual([]);
    expect(state.size).toBe(1);
  });

  it('discards an expired request', async () => {
    const { service, shown, state } = setup([repo], { repo, createdAt: NOW - 61_000 });
    await service.checkPending();
    expect(shown).toEqual([]);
    expect(state.size).toBe(0);
  });
});
