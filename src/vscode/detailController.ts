// The messages of the detail area and the context menus (SPEC F3). No runtime `vscode` import.
//
// Security (DESIGN "Security"): nothing from the webview goes to Git as it is. Hashes must be
// commits of the delivered list; revisions and paths must be those of the file list delivered
// last, and Git gets the values stored here.
import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { emptyTreeFor, parentOf, WORKTREE } from '../core/gitArgs';
import { formatCommitInfo, formatCommitMessage, joinCommitTexts } from '../core/commitInfo';
import { describeError } from '../core/repository';
import type { FileAction, ToHost, ToWebview } from '../shared/protocol';
import type { CommitDetails, FileChange } from '../shared/types';
import { missingAsUndefined, type DiffService } from './diffService';
import type { HistorianConfig } from './config';
import type { LogSession } from './panelManager';
import { RESTRICTED_REASON } from './trust';

export interface DetailHost {
  isTrusted(repo: string): boolean;
  config(): HistorianConfig;
  copy(text: string): PromiseLike<unknown>;
  showError(message: string): void;
  showRestricted(message: string): void;
  /** Why there is no trust and how to get it, if not as in VS Code. */
  readonly restrictedReason?: string;
  /** Opens the log view of a path (SPEC F12.1). */
  showLog(repo: string, path: string): PromiseLike<unknown>;
  /** Save dialog; the chosen file (absolute), `undefined` if cancelled. */
  pickSaveFile(defaultName: string): PromiseLike<string | undefined>;
  /** Writes the file the user chose; nothing else is ever written. */
  writeFile(fsPath: string, data: Uint8Array): PromiseLike<unknown>;
  /** Opens a file of the working tree in an editor. */
  openFile(fsPath: string): PromiseLike<unknown>;
  /** Shows a file in the file manager of the system. */
  reveal(fsPath: string): PromiseLike<unknown>;
}

/** The comparison that was delivered last to a view. */
interface Delivered {
  left: string;
  right: string;
  /** By `fileKey`. */
  files: ReadonlyMap<string, FileChange>;
}

/**
 * Key of a file in a list: the working tree list can hold a tracked and an untracked entry of one
 * path (`git rm --cached f` with `f` still on disk).
 */
function fileKey(file: { path: string; untracked?: boolean }): string {
  return file.untracked === true ? `\0untracked:${file.path}` : file.path;
}

/** A file by path; the untracked entry is the one that exists in the working tree. */
function findByPath(current: Delivered | undefined, path: string): FileChange | undefined {
  return (
    current?.files.get(fileKey({ path, untracked: true })) ?? current?.files.get(fileKey({ path }))
  );
}

interface ViewState {
  current?: Delivered;
  /** The request for a file list that is in flight; a newer one aborts it. */
  pending?: AbortController;
}

interface FileList {
  left: string;
  right: string;
  details?: CommitDetails;
  files: FileChange[];
}

const UNTRACKED_EXTERNAL =
  'The external diff is not available for untracked files: Git has no committed version to compare.';

export class DetailController {
  private readonly views = new WeakMap<LogSession, ViewState>();

  constructor(
    private readonly diffs: DiffService,
    private readonly host: DetailHost,
  ) {}

  /** Handles one validated message; messages that do not fit the delivered data are dropped. */
  async handle(message: ToHost, session: LogSession): Promise<void> {
    try {
      await this.route(message, session);
    } catch (error) {
      if (!session.signal.aborted) {
        this.host.showError(describeError(error, session.repo));
      }
    }
  }

  private view(session: LogSession): ViewState {
    let view = this.views.get(session);
    if (view === undefined) {
      view = {};
      this.views.set(session, view);
    }
    return view;
  }

  private async route(message: ToHost, session: LogSession): Promise<void> {
    const current = this.view(session).current;
    const matches = (left: string, right: string): boolean =>
      current !== undefined && current.left === left && current.right === right;

    switch (message.type) {
      case 'selectCommits': {
        const [first, second] = message.hashes;
        if (!message.hashes.every((hash) => session.commit(hash) !== undefined)) {
          return;
        }
        await this.deliver(session, (signal) =>
          second === undefined || second === first
            ? this.commitFiles(session, first, signal)
            : this.rangeFiles(session, first, second, signal),
        );
        return;
      }
      case 'compareWorkingTree': {
        if (session.commit(message.hash) === undefined) {
          return;
        }
        // Reading the working tree may run filters configured in the repository.
        if (!this.host.isTrusted(session.repo)) {
          const reason = this.host.restrictedReason ?? RESTRICTED_REASON;
          const text = `The comparison with the working tree is not available ${reason}`;
          this.host.showRestricted(text);
          this.view(session).pending?.abort();
          this.post(session, { type: 'detailError', message: text });
          return;
        }
        await this.deliver(session, async (signal) => {
          const [details, files] = await Promise.all([
            session.service.commitDetails(message.hash, { signal }),
            session.service.filesVsWorktree(message.hash, { signal }),
          ]);
          return { left: message.hash, right: WORKTREE, details, files };
        });
        return;
      }
      case 'selectWorkingTree': {
        if (!session.workingTree()) {
          return;
        }
        // Reading the working tree may run filters configured in the repository.
        if (!this.host.isTrusted(session.repo)) {
          const reason = this.host.restrictedReason ?? RESTRICTED_REASON;
          const text = `The comparison with the working tree is not available ${reason}`;
          this.host.showRestricted(text);
          this.view(session).pending?.abort();
          this.post(session, { type: 'detailError', message: text });
          return;
        }
        await this.deliver(session, async (signal) => {
          const head = await session.service.headState({ signal });
          if (head.hash === undefined) {
            return { left: '', right: WORKTREE, files: [] };
          }
          const files = await session.service.workingTreeFiles(session.path, { signal });
          return { left: head.hash, right: WORKTREE, files };
        });
        return;
      }
      case 'fileAction': {
        const file = findByPath(current, message.path);
        if (current === undefined || file === undefined || current.right !== message.hash) {
          return;
        }
        await this.fileAction(session, message.action, current.right, file);
        return;
      }
      case 'openDiff': {
        const file = current?.files.get(fileKey(message.file));
        if (file === undefined || !matches(message.left, message.right)) {
          return;
        }
        const comparison = { left: message.left, right: message.right, file };
        let mode = message.mode === 'default' ? this.host.config().defaultDiff : message.mode;
        if (mode === 'external' && file.untracked === true) {
          // A double-click still shows the diff; only an explicit request for the tool is refused.
          if (message.mode !== 'default') {
            this.host.showError(UNTRACKED_EXTERNAL);
            return;
          }
          mode = 'internal';
        }
        if (mode === 'external') {
          await this.diffs.external(session.service, comparison, session.signal);
        } else {
          await this.diffs.internal(session.repo, comparison);
        }
        return;
      }
      case 'openDirDiff':
        if (matches(message.left, message.right)) {
          await this.diffs.external(
            session.service,
            { left: message.left, right: message.right },
            session.signal,
          );
        }
        return;
      case 'compareCommit': {
        if (session.commit(message.hash) === undefined) {
          return;
        }
        const details = await session.service.commitDetails(message.hash, {
          signal: session.signal,
        });
        await this.diffs.external(
          session.service,
          { left: firstParent(details), right: message.hash },
          session.signal,
        );
        return;
      }
      case 'openFileAtRevision': {
        const file = findByPath(current, message.path);
        if (file !== undefined && current?.right === message.hash) {
          await this.diffs.openFile(session.repo, current.right, file);
        }
        return;
      }
      case 'containedIn': {
        if (session.commit(message.hash) === undefined) {
          return;
        }
        const { hash } = message;
        try {
          const found = await session.service.containedIn(hash, { signal: session.signal });
          this.post(session, { type: 'containedIn', hash, ...found });
        } catch (error) {
          this.post(session, {
            type: 'containedIn',
            hash,
            branches: [],
            remotes: [],
            tags: [],
            error: describeError(error, session.repo),
          });
        }
        return;
      }
      case 'copyCommitInfo': {
        if (!message.hashes.every((hash) => session.commit(hash) !== undefined)) {
          return;
        }
        // Read-only: details and file lists of commits of the list.
        const texts = await Promise.all(
          message.hashes.map(async (hash) => {
            const details = await session.service.commitDetails(hash, { signal: session.signal });
            if (message.what === 'message') {
              return formatCommitMessage(details);
            }
            const files = await session.service.filesOfCommit(hash, details.parents.length > 1, {
              signal: session.signal,
            });
            return formatCommitInfo(details, files);
          }),
        );
        await this.host.copy(joinCommitTexts(texts, message.what));
        return;
      }
      case 'copy': {
        const known =
          session.commit(message.text) !== undefined ||
          [...(current?.files.values() ?? [])].some(
            (file) => file.path === message.text || file.oldPath === message.text,
          );
        if (known) {
          await this.host.copy(message.text);
        }
        return;
      }
    }
  }

  /**
   * The file list actions (SPEC F12) for a file of the delivered list. `right` is the revision of
   * its right side: a commit, or `WORKTREE` in the working tree list. Nothing here changes the
   * repository or the working tree; "Save this version as…" writes only the file the user chose.
   */
  private async fileAction(
    session: LogSession,
    action: FileAction,
    right: string,
    file: FileChange,
  ): Promise<void> {
    const { host } = this;
    const fsPath = join(session.repo, file.path);
    const inCommit = right !== WORKTREE && file.status !== 'D';
    switch (action) {
      case 'log':
        await host.showLog(session.repo, file.path);
        return;
      case 'saveAs': {
        if (!inCommit) {
          host.showError(`"${file.path}" does not exist in this version.`);
          return;
        }
        const target = await host.pickSaveFile(basename(file.path));
        if (target === undefined) {
          return;
        }
        const content = await session.service.showFile(right, file.path, {
          signal: session.signal,
        });
        await host.writeFile(target, content);
        return;
      }
      case 'compareWorking':
        if (!inCommit) {
          host.showError(`"${file.path}" does not exist in this version.`);
          return;
        }
        await this.diffs.internal(session.repo, {
          left: right,
          right: WORKTREE,
          file: { status: 'M', path: file.path },
        });
        return;
      case 'openWorking':
      case 'reveal':
        if ((await stat(fsPath).catch(missingAsUndefined))?.isFile() !== true) {
          host.showError(`"${file.path}" does not exist in the working tree.`);
          return;
        }
        await (action === 'openWorking' ? host.openFile(fsPath) : host.reveal(fsPath));
        return;
    }
  }

  /** Loads a file list and sends it, unless a newer request or closing the panel superseded it. */
  private async deliver(
    session: LogSession,
    load: (signal: AbortSignal) => Promise<FileList>,
  ): Promise<void> {
    const view = this.view(session);
    view.pending?.abort();
    const pending = new AbortController();
    view.pending = pending;
    const signal = AbortSignal.any([pending.signal, session.signal]);
    try {
      const list = await load(signal);
      if (signal.aborted) {
        return;
      }
      view.current = {
        left: list.left,
        right: list.right,
        files: new Map(list.files.map((file) => [fileKey(file), file])),
      };
      this.post(session, { type: 'files', ...list });
    } catch (error) {
      if (!signal.aborted) {
        this.post(session, { type: 'detailError', message: describeError(error, session.repo) });
      }
    }
  }

  /** One commit against its first parent. The real parents, not the ones of a file log. */
  private async commitFiles(
    session: LogSession,
    hash: string,
    signal: AbortSignal,
  ): Promise<FileList> {
    const details = await session.service.commitDetails(hash, { signal });
    const files = await session.service.filesOfCommit(hash, details.parents.length > 1, {
      signal,
    });
    return { left: firstParent(details), right: hash, details, files };
  }

  /** Two commits, older → newer. */
  private async rangeFiles(
    session: LogSession,
    a: string,
    b: string,
    signal: AbortSignal,
  ): Promise<FileList> {
    const [left, right] = await this.olderFirst(session, a, b, signal);
    const files = await session.service.filesBetween(left, right, { signal });
    return { left, right, files };
  }

  /**
   * The list is in topological order, so the lower row is the older commit. A search hit that
   * was put first is out of order; then the commit dates decide.
   */
  private async olderFirst(
    session: LogSession,
    a: string,
    b: string,
    signal: AbortSignal,
  ): Promise<[string, string]> {
    const first = session.commit(a);
    const second = session.commit(b);
    const byPosition: [string, string] =
      (first?.index ?? 0) > (second?.index ?? 0) ? [a, b] : [b, a];
    if (first?.pinned !== true && second?.pinned !== true) {
      return byPosition;
    }
    const [dateA, dateB] = await Promise.all(
      [a, b].map(
        async (hash) => (await session.service.commitDetails(hash, { signal })).committerDate,
      ),
    );
    if (dateA === dateB) {
      return byPosition;
    }
    return (dateA ?? 0) < (dateB ?? 0) ? [a, b] : [b, a];
  }

  private post(session: LogSession, message: ToWebview): void {
    if (!session.signal.aborted) {
      void session.webview.postMessage(message);
    }
  }
}

/** Left side of a single commit: the first parent, or the empty tree for a root commit. */
function firstParent(details: CommitDetails): string {
  const { hash, parents } = details;
  return parents.length === 0 ? emptyTreeFor(hash) : parentOf(hash, parents.length > 1);
}
