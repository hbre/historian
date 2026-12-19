// DetailController, DiffService, GitContentProvider and the external diff against the fixture repo
// (real Git, no VS Code). The diff tool is a script configured in the repository, which records
// what it is given.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SH } from './sh';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contentUriParts, EMPTY_REF } from '../../src/core/contentUri';
import { createExecRunner } from '../../src/core/exec';
import { spawnDetached } from '../../src/core/externalGit';
import {
  difftoolDir,
  difftoolFile,
  EMPTY_TREE,
  EMPTY_TREE_SHA256,
  emptyTreeFor,
  WORKTREE,
} from '../../src/core/gitArgs';
import { GitService } from '../../src/core/gitService';
import type { ToHost, ToWebview } from '../../src/shared/protocol';
import type { Commit } from '../../src/shared/types';
import { readConfig, type HistorianConfig } from '../../src/vscode/config';
import { DetailController } from '../../src/vscode/detailController';
import { DiffService, type DiffSide } from '../../src/vscode/diffService';
import { GitContentProvider } from '../../src/vscode/gitContentProvider';
import type { DeliveredCommit } from '../../src/vscode/logPanel';
import type { LogSession } from '../../src/vscode/panelManager';

const MAKE_REPO = fileURLToPath(new URL('../fixtures/make-repo.sh', import.meta.url));
const ISOLATED = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const runner = createExecRunner({ env: ISOLATED });

let tmp: string;
let repo: string;
let service: GitService;
let commits: Commit[];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'historian-t11-'));
  repo = join(tmp, 'fixture');
  execFileSync(SH, [MAKE_REPO, repo], { stdio: 'ignore' });
  service = new GitService(repo, runner);
  commits = await service.loadCommits(0, true);
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function find(subject: string): Commit {
  const found = commits.find((c) => c.subject.startsWith(subject));
  if (found === undefined) {
    throw new Error(`Commit not found: ${subject}`);
  }
  return found;
}

interface Setup {
  trusted: boolean;
  config: HistorianConfig;
  posted: ToWebview[];
  diffs: { left: DiffSide; right: DiffSide; title: string }[];
  opened: DiffSide[];
  launched: string[][];
  copied: string[];
  errors: string[];
  restricted: string[];
  missingTool: number;
  logs: string[];
  saveTo: string | undefined;
  written: { path: string; data: string }[];
  openedFiles: string[];
  revealed: string[];
  hasWorkingTree: boolean;
  session: LogSession;
  pinned: Set<string>;
  send(message: ToHost): Promise<void>;
  /** The last delivered file list. */
  files(): Extract<ToWebview, { type: 'files' }>;
}

function setup(): Setup {
  const s = {
    trusted: true,
    config: readConfig({ get: () => undefined }),
    posted: [],
    diffs: [],
    opened: [],
    launched: [],
    copied: [],
    errors: [],
    restricted: [],
    missingTool: 0,
    logs: [],
    saveTo: undefined,
    written: [],
    openedFiles: [],
    revealed: [],
    hasWorkingTree: true,
    pinned: new Set<string>(),
  } as unknown as Setup;
  const diffService = new DiffService({
    isTrusted: () => s.trusted,
    config: () => s.config,
    openDiff: async (left, right, title) => s.diffs.push({ left, right, title }),
    openDocument: async (side) => s.opened.push(side),
    launch: (args) => s.launched.push(args),
    showError: (message) => s.errors.push(message),
    showMissingTool: () => s.missingTool++,
    showRestricted: (message) => s.restricted.push(message),
  });
  const controller = new DetailController(diffService, {
    isTrusted: () => s.trusted,
    config: () => s.config,
    copy: async (text) => s.copied.push(text),
    showError: (message) => s.errors.push(message),
    showRestricted: (message) => s.restricted.push(message),
    showLog: async (_repo, path) => s.logs.push(path),
    pickSaveFile: async () => s.saveTo,
    writeFile: async (path, data) => s.written.push({ path, data: Buffer.from(data).toString() }),
    openFile: async (path) => s.openedFiles.push(path),
    reveal: async (path) => s.revealed.push(path),
  });
  s.session = {
    repo,
    service,
    signal: new AbortController().signal,
    webview: {
      html: '',
      cspSource: '',
      postMessage: async (message) => Boolean(s.posted.push(message as ToWebview)),
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
    },
    commit: (hash): DeliveredCommit | undefined => {
      const index = commits.findIndex((c) => c.hash === hash);
      return index < 0 ? undefined : { index, pinned: s.pinned.has(hash), refs: [] };
    },
    reload: async () => undefined,
    workingTree: () => s.hasWorkingTree,
  };
  s.send = (message) => controller.handle(message, s.session);
  s.files = () => {
    const last = s.posted.at(-1);
    if (last?.type !== 'files') {
      throw new Error(`No file list: ${JSON.stringify(last)}`);
    }
    return last;
  };
  return s;
}

const select = (...hashes: string[]): ToHost => ({
  type: 'selectCommits',
  hashes: hashes as [string],
});

describe('detail area against the fixture repo', () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });

  describe('file lists', () => {
    it('compares one commit with its first parent', async () => {
      const merge = find("Merge branch 'feature'");
      await s.send(select(merge.hash));
      expect(s.files()).toMatchObject({
        left: `${merge.hash}^1`,
        right: merge.hash,
        details: { hash: merge.hash, parents: merge.parents },
        files: [{ status: 'A', path: 'feature.txt' }],
      });
    });

    it('compares a root commit with the empty tree', async () => {
      const root = find('Initial commit');
      await s.send(select(root.hash));
      expect(s.files().left).toBe(EMPTY_TREE);
      expect(s.files().files).toHaveLength(3);
    });

    it('marks binary files', async () => {
      await s.send(select(find('Add binary file').hash));
      expect(s.files().files).toEqual([{ status: 'A', path: 'logo.bin', binary: true }]);
    });

    it('orders two commits older → newer, whatever the click order', async () => {
      const older = find('Files with spaces').hash;
      const newer = find('Add binary file').hash;
      for (const pair of [
        [older, newer],
        [newer, older],
      ]) {
        await s.send(select(...pair));
        expect(s.files()).toMatchObject({ left: older, right: newer });
        expect(s.files().details).toBeUndefined();
      }
      // A search hit is out of list order; then the commit dates decide.
      s.pinned.add(older);
      await s.send(select(newer, older));
      expect(s.files()).toMatchObject({ left: older, right: newer });
    });

    it('compares with the working tree, unless the folder is not trusted', async () => {
      const head = find('Umlauts').hash;
      writeFileSync(join(repo, 'README.md'), 'changed\n');
      await s.send({ type: 'compareWorkingTree', hash: head });
      expect(s.files()).toMatchObject({
        left: head,
        right: WORKTREE,
        files: [{ status: 'M', path: 'README.md' }],
      });
      s.trusted = false;
      await s.send({ type: 'compareWorkingTree', hash: head });
      expect(s.posted.at(-1)).toMatchObject({ type: 'detailError' });
      expect(s.restricted).toHaveLength(1);
      execFileSync('git', ['-C', repo, 'checkout', '-q', 'README.md']);
    });

    it('sends only the list of the newest request', async () => {
      const first = s.send(select(find('Initial commit').hash));
      const second = s.send(select(find('Add binary file').hash));
      await Promise.all([first, second]);
      expect(s.posted).toHaveLength(1);
      expect(s.files().right).toBe(find('Add binary file').hash);
    });
  });

  describe('working tree row and file actions (SPEC F11, F12)', () => {
    const cleanUp = (): void => {
      execFileSync('git', ['-C', repo, 'checkout', '-q', 'README.md']);
      rmSync(join(repo, 'new.txt'), { force: true });
    };
    afterEach(cleanUp);

    it('lists changes against HEAD with untracked files marked', async () => {
      writeFileSync(join(repo, 'README.md'), 'changed\n');
      writeFileSync(join(repo, 'new.txt'), 'new\n');
      await s.send({ type: 'selectWorkingTree' });
      const head = (await service.headState()).hash;
      expect(s.files()).toMatchObject({
        left: head,
        right: WORKTREE,
        files: [
          { status: 'M', path: 'README.md' },
          { status: 'A', path: 'new.txt', untracked: true },
        ],
      });
      expect(s.files().details).toBeUndefined();
    });

    it('only works while the row is shown, and not in Restricted Mode', async () => {
      s.hasWorkingTree = false;
      await s.send({ type: 'selectWorkingTree' });
      expect(s.posted).toEqual([]);
      s.hasWorkingTree = true;
      s.trusted = false;
      await s.send({ type: 'selectWorkingTree' });
      expect(s.posted.at(-1)).toMatchObject({ type: 'detailError' });
      expect(s.restricted).toHaveLength(1);
    });

    it('diffs HEAD against the working file; the external tool is refused for untracked files', async () => {
      writeFileSync(join(repo, 'new.txt'), 'new\n');
      await s.send({ type: 'selectWorkingTree' });
      const { left, right, files } = s.files();
      const file = files.find((f) => f.untracked)!;
      s.config = { ...s.config, defaultDiff: 'external' };
      await s.send({ type: 'openDiff', mode: 'default', left, right, file });
      expect(s.diffs).toHaveLength(1);
      expect(s.diffs[0]).toMatchObject({
        left: { kind: 'git', ref: EMPTY_REF },
        right: { kind: 'file', fsPath: join(repo, 'new.txt') },
      });
      await s.send({ type: 'openDiff', mode: 'external', left, right, file });
      expect(s.launched).toEqual([]);
      expect(s.errors.at(-1)).toMatch(/untracked/);
    });

    it('compares HEAD with the working tree externally (SPEC F11.3)', async () => {
      writeFileSync(join(repo, 'README.md'), 'changed\n');
      s.config = { ...s.config, externalDiffTool: 'bc' };
      await s.send({ type: 'selectWorkingTree' });
      const { left, right } = s.files();
      await s.send({ type: 'openDirDiff', left, right });
      expect(s.launched[0]?.slice(-5)).toEqual([
        '--dir-diff',
        '--no-prompt',
        '--tool=bc',
        left,
        '--',
      ]);
    });

    it('shows the log of a file, opens and reveals the working file', async () => {
      await s.send(select(find('Rename').hash));
      const { right } = s.files();
      await s.send({ type: 'fileAction', action: 'log', hash: right, path: 'src/main.txt' });
      expect(s.logs).toEqual(['src/main.txt']);
      mkdirSync(join(repo, 'src'), { recursive: true });
      await s.send({
        type: 'fileAction',
        action: 'openWorking',
        hash: right,
        path: 'src/main.txt',
      });
      await s.send({ type: 'fileAction', action: 'reveal', hash: right, path: 'src/main.txt' });
      const fsPath = join(repo, 'src/main.txt');
      expect(existsSync(fsPath)).toBe(true);
      expect([s.openedFiles, s.revealed]).toEqual([[fsPath], [fsPath]]);
    });

    it('does not open or reveal a file that is gone', async () => {
      await s.send(select(find('Delete').hash));
      const { right, files } = s.files();
      const gone = files.find((f) => f.status === 'D')!;
      await s.send({ type: 'fileAction', action: 'openWorking', hash: right, path: gone.path });
      await s.send({ type: 'fileAction', action: 'reveal', hash: right, path: gone.path });
      expect([s.openedFiles, s.revealed]).toEqual([[], []]);
      expect(s.errors).toHaveLength(2);
    });

    it('saves the version of the commit to the chosen file only', async () => {
      const commit = find('Rename');
      await s.send(select(commit.hash));
      const { right, files } = s.files();
      const file = files.find((f) => f.status !== 'D')!;
      const before = execFileSync('git', ['-C', repo, 'status', '--porcelain'], {
        encoding: 'utf8',
      });
      await s.send({ type: 'fileAction', action: 'saveAs', hash: right, path: file.path });
      expect(s.written).toEqual([]);
      s.saveTo = join(tmp, 'saved.txt');
      await s.send({ type: 'fileAction', action: 'saveAs', hash: right, path: file.path });
      const expected = execFileSync('git', ['-C', repo, 'show', `${commit.hash}:${file.path}`], {
        encoding: 'utf8',
      });
      expect(s.written).toEqual([{ path: join(tmp, 'saved.txt'), data: expected }]);
      expect(execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' })).toBe(
        before,
      );
    });

    it('refuses to save or compare a deleted file and compares the others', async () => {
      await s.send(select(find('Delete').hash));
      const { right, files } = s.files();
      const deleted = files.find((f) => f.status === 'D')!;
      s.saveTo = join(tmp, 'never.txt');
      await s.send({ type: 'fileAction', action: 'saveAs', hash: right, path: deleted.path });
      await s.send({
        type: 'fileAction',
        action: 'compareWorking',
        hash: right,
        path: deleted.path,
      });
      expect([s.written, s.diffs]).toEqual([[], []]);
      expect(s.errors).toHaveLength(2);

      await s.send(select(find('Rename').hash));
      const renamed = s.files();
      const file = renamed.files.find((f) => f.status !== 'D')!;
      await s.send({
        type: 'fileAction',
        action: 'compareWorking',
        hash: renamed.right,
        path: file.path,
      });
      expect(s.diffs).toHaveLength(1);
      expect(s.diffs[0]).toMatchObject({
        left: { kind: 'git', ref: renamed.right, path: file.path },
        right: { kind: 'file', fsPath: join(repo, file.path) },
      });
    });

    it('ignores file actions that do not match the delivered list', async () => {
      await s.send(select(find('Rename').hash));
      const { right, files } = s.files();
      s.saveTo = join(tmp, 'never.txt');
      await s.send({
        type: 'fileAction',
        action: 'saveAs',
        hash: find('Initial').hash,
        path: files[0]!.path,
      });
      await s.send({ type: 'fileAction', action: 'saveAs', hash: right, path: '../outside' });
      await s.send({ type: 'fileAction', action: 'log', hash: WORKTREE, path: files[0]!.path });
      expect([s.written, s.logs, s.errors]).toEqual([[], [], []]);
    });
  });

  describe('validation of webview messages', () => {
    it('ignores unknown commits', async () => {
      const unknown = 'f'.repeat(40);
      await s.send(select(unknown));
      await s.send(select(find('Initial commit').hash, unknown));
      await s.send({ type: 'compareWorkingTree', hash: unknown });
      await s.send({ type: 'compareCommit', hash: unknown });
      await s.send({ type: 'copy', text: unknown });
      expect([s.posted, s.launched, s.copied, s.errors]).toEqual([[], [], [], []]);
    });

    it('ignores revisions and paths that are not in the delivered list', async () => {
      const commit = find('Add binary file');
      await s.send(select(commit.hash));
      const { left, right, files } = s.files();
      const file = files[0]!;
      const bad = { status: 'M', path: '../../etc/passwd' } as const;
      await s.send({ type: 'openDiff', mode: 'internal', left, right, file: bad });
      await s.send({ type: 'openDiff', mode: 'internal', left: 'HEAD', right, file });
      await s.send({ type: 'openDirDiff', left, right: WORKTREE });
      await s.send({ type: 'openFileAtRevision', hash: find('Initial').hash, path: file.path });
      await s.send({ type: 'openFileAtRevision', hash: right, path: 'README.md' });
      await s.send({ type: 'copy', text: 'rm -rf /' });
      expect([s.diffs, s.opened, s.launched, s.copied]).toEqual([[], [], [], []]);
    });

    it('copies known hashes and listed paths', async () => {
      const commit = find('Rename');
      await s.send(select(commit.hash));
      await s.send({ type: 'copy', text: commit.hash });
      await s.send({ type: 'copy', text: 'src/main.txt' });
      await s.send({ type: 'copy', text: 'src/app.txt' });
      expect(s.copied).toEqual([commit.hash, 'src/main.txt', 'src/app.txt']);
    });
  });

  describe('internal diff', () => {
    const open = async (subject: string, path: string, mode: 'internal' | 'default') => {
      await s.send(select(find(subject).hash));
      const { left, right, files } = s.files();
      const file = files.find((f) => f.path === path)!;
      // Only the path of the message counts; the rest comes from the delivered list.
      await s.send({ type: 'openDiff', mode, left, right, file: { status: 'D', path } });
      return { left, right, file };
    };

    it('shows the old path of a rename on the left', async () => {
      const { left, right } = await open('Rename', 'src/main.txt', 'default');
      expect(s.diffs[0]).toMatchObject({
        left: { kind: 'git', ref: left, path: 'src/app.txt' },
        right: { kind: 'git', ref: right, path: 'src/main.txt' },
      });
      expect(s.diffs[0]?.title).toMatch(/^main\.txt \([0-9a-f]{7}\^1 ↔ [0-9a-f]{7}\)$/);
    });

    it('uses empty content for added and deleted files', async () => {
      await open('Add binary', 'logo.bin', 'internal');
      await open('Delete', 'obsolete.txt', 'internal');
      expect(s.diffs[0]?.left).toMatchObject({ ref: EMPTY_REF });
      expect(s.diffs[1]?.right).toMatchObject({ ref: EMPTY_REF });
      const { right, file } = await open('Delete', 'obsolete.txt', 'internal');
      await s.send({ type: 'openFileAtRevision', hash: right, path: file.path });
      expect(s.opened).toEqual([]);
      expect(s.errors).toHaveLength(1);
    });

    it('opens the working tree file itself', async () => {
      writeFileSync(join(repo, 'README.md'), 'changed\n');
      await s.send({ type: 'compareWorkingTree', hash: find('Umlauts').hash });
      const { left, right, files } = s.files();
      await s.send({ type: 'openDiff', mode: 'internal', left, right, file: files[0]! });
      await s.send({ type: 'openFileAtRevision', hash: WORKTREE, path: 'README.md' });
      const worktreeFile = { kind: 'file', fsPath: join(repo, 'README.md') };
      expect(s.diffs[0]?.right).toEqual(worktreeFile);
      expect(s.opened).toEqual([worktreeFile]);
      execFileSync('git', ['-C', repo, 'checkout', '-q', 'README.md']);
    });
  });

  describe('external diff', () => {
    const request = async (mode: 'external' | 'default' = 'external') => {
      await s.send(select(find('Rename').hash));
      const { left, right, files } = s.files();
      await s.send({ type: 'openDiff', mode, left, right, file: files[0]! });
    };

    it('hints at the setting if no tool is configured', async () => {
      await request();
      expect(s.missingTool).toBe(1);
      expect(s.launched).toEqual([]);
    });

    it('starts difftool with the configured tool', async () => {
      s.config = { ...s.config, externalDiffTool: 'bc', defaultDiff: 'external' };
      await request('default');
      await s.send({ type: 'compareCommit', hash: find('Initial').hash });
      expect(s.launched[0]?.slice(-7)).toEqual([
        '-M',
        '--tool=bc',
        `${find('Rename').hash}^1`,
        find('Rename').hash,
        '--',
        'src/app.txt',
        'src/main.txt',
      ]);
      expect(s.launched[1]?.slice(-6)).toEqual([
        '--dir-diff',
        '--no-prompt',
        '--tool=bc',
        EMPTY_TREE,
        find('Initial').hash,
        '--',
      ]);
    });

    it('refuses a tool name that is a path', async () => {
      s.config = { ...s.config, externalDiffTool: '../../x' };
      await request();
      expect(s.launched).toEqual([]);
      expect(s.errors).toHaveLength(1);
    });

    it('is blocked in Restricted Mode', async () => {
      s.config = { ...s.config, externalDiffTool: 'bc' };
      s.trusted = false;
      await request();
      expect(s.launched).toEqual([]);
      expect(s.restricted).toHaveLength(1);
    });
  });
});

describe('spawnDetached with git difftool', () => {
  const launch = (args: string[]) =>
    new Promise<string>((resolve) => {
      const log = args.at(-1) === '--' ? 'dir.log' : 'file.log';
      spawnDetached(args, { cwd: repo, env: ISOLATED }, resolve);
      const poll = setInterval(() => {
        if (existsSync(join(tmp, log))) {
          clearInterval(poll);
          resolve('');
        }
      }, 20);
    });

  beforeAll(() => {
    execFileSync('git', [
      '-C',
      repo,
      'config',
      'difftool.fake.cmd',
      `if [ -d "$LOCAL" ]; then ls -R "$REMOTE" > '${tmp}/dir.log'; else cat "$LOCAL" "$REMOTE" > '${tmp}/file.log'; fi`,
    ]);
  });

  it('runs the tool for one file and for a directory', async () => {
    const commit = find('Extend app.txt');
    const revs = [`${commit.hash}^1`, commit.hash] as const;
    expect(await launch(difftoolFile(...revs, 'src/app.txt', { tool: 'fake' }))).toBe('');
    await expect
      .poll(() => readFileSync(join(tmp, 'file.log'), 'utf8'))
      .toBe('one\ntwo\nthree\none\ntwo\nthree\nfour\n');
    expect(await launch(difftoolDir(...revs, 'fake'))).toBe('');
    await expect.poll(() => readFileSync(join(tmp, 'dir.log'), 'utf8')).toContain('app.txt');
  });

  it('reports a failing start', async () => {
    const commit = find('Extend app.txt');
    const message = await new Promise<string>((resolve) =>
      spawnDetached(
        ['difftool', '--no-prompt', '--tool=nosuchtool', `${commit.hash}^1`, commit.hash],
        { cwd: repo, env: ISOLATED },
        resolve,
      ),
    );
    expect(message).toContain('nosuchtool');
  });

  it('reports a missing executable', async () => {
    const message = await new Promise<string>((resolve) =>
      spawnDetached(['version'], { cwd: repo, gitPath: join(tmp, 'no-git') }, resolve),
    );
    expect(message).toContain('ENOENT');
  });
});

describe('GitContentProvider', () => {
  const provider = new GitContentProvider(
    (root) => new GitService(root, runner),
    (root) => root === repo,
  );
  const content = (ref: string, path: string) =>
    provider.provideTextDocumentContent(contentUriParts({ repo, ref, path }));

  it('delivers the file at a revision, and nothing for the empty side', async () => {
    const hash = find('Delete').hash;
    expect(await content(`${hash}^1`, 'obsolete.txt')).toBe('to be deleted\n');
    await expect(content(hash, 'obsolete.txt')).rejects.toThrow();
    expect(await content(EMPTY_REF, 'obsolete.txt')).toBe('');
  });

  it('rejects invalid addresses and unknown revisions', async () => {
    await expect(content('HEAD', 'README.md')).rejects.toThrow('invalid document address');
    await expect(content('f'.repeat(40), 'README.md')).rejects.toThrow();
  });
});

describe('emptyTreeFor', () => {
  it('matches the object format of the repository', () => {
    expect(emptyTreeFor('a'.repeat(40))).toBe(EMPTY_TREE);
    expect(emptyTreeFor('a'.repeat(64))).toBe(EMPTY_TREE_SHA256);
  });

  it('knows the SHA-256 empty tree', () => {
    const sha256 = join(tmpdir(), `historian-sha256-${process.pid}`);
    execFileSync('git', ['init', '-q', '--object-format=sha256', sha256]);
    try {
      const hash = execFileSync('git', ['-C', sha256, 'hash-object', '-t', 'tree', '--stdin'], {
        input: '',
      });
      expect(hash.toString().trim()).toBe(EMPTY_TREE_SHA256);
    } finally {
      rmSync(sha256, { recursive: true, force: true });
    }
  });
});

describe('GitContentProvider and other repositories', () => {
  it('does not read a repository that is neither open nor in the workspace', async () => {
    let created = 0;
    const provider = new GitContentProvider(
      (root) => {
        created++;
        return new GitService(root, runner);
      },
      () => false,
    );
    const parts = contentUriParts({ repo: '/elsewhere', ref: 'a'.repeat(40), path: 'a' });
    await expect(provider.provideTextDocumentContent(parts)).rejects.toThrow('open the log of');
    expect(created).toBe(0);
  });
});

describe('commit information (SPEC F13.4, F13.5)', () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });

  const containedAnswer = (): Extract<ToWebview, { type: 'containedIn' }> => {
    const last = s.posted.at(-1);
    if (last?.type !== 'containedIn') {
      throw new Error(`No containedIn: ${JSON.stringify(last)}`);
    }
    return last;
  };

  it('lists the branches and tags that contain a commit', async () => {
    const initial = find('Initial commit');
    await s.send({ type: 'containedIn', hash: initial.hash });
    const answer = containedAnswer();
    expect(answer.hash).toBe(initial.hash);
    expect(answer.branches).toContain('feature');
    expect(answer.tags).toContain('v0.1');
    expect(answer.error).toBeUndefined();
  });

  it('is narrower for a commit that only one branch has', async () => {
    const feature = find('Octopus branch A');
    await s.send({ type: 'containedIn', hash: feature.hash });
    const answer = containedAnswer();
    expect(answer.branches).toContain('octo-a');
    expect(answer.branches).not.toContain('feature');
  });

  it('drops a commit that is not in the delivered list', async () => {
    await s.send({ type: 'containedIn', hash: 'f'.repeat(40) });
    expect(s.posted).toEqual([]);
  });

  it('copies the message', async () => {
    const commit = find('Add binary file');
    await s.send({ type: 'copyCommitInfo', hashes: [commit.hash], what: 'message' });
    expect(s.copied).toEqual([commit.subject]);
  });

  it('copies hash, author, date, message and changed files', async () => {
    const commit = find('Add binary file');
    await s.send({ type: 'copyCommitInfo', hashes: [commit.hash], what: 'all' });
    const [text] = s.copied;
    expect(text).toContain(`commit ${commit.hash}`);
    expect(text).toContain(`Author: ${commit.author} <${commit.authorEmail}>`);
    expect(text).toMatch(/Date: {3}\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \+0000/);
    expect(text).toContain(`    ${commit.subject}`);
    expect(text).toContain('1 changed file:\nA\tlogo.bin');
  });

  it('copies both selected commits in the order given', async () => {
    const first = find('Add binary file');
    const second = find('Files with spaces');
    await s.send({ type: 'copyCommitInfo', hashes: [first.hash, second.hash], what: 'message' });
    expect(s.copied).toEqual([`${first.subject}\n\n${second.subject}`]);
  });

  it('copies nothing for a commit that is not in the delivered list', async () => {
    const commit = find('Add binary file');
    await s.send({ type: 'copyCommitInfo', hashes: [commit.hash, 'f'.repeat(40)], what: 'all' });
    expect(s.copied).toEqual([]);
  });
});
