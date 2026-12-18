// Message protocol extension ⇄ webview (see docs/DESIGN.md).
import type {
  Commit,
  CommitDetails,
  FileChange,
  GraphRow,
  LogFilter,
  Ref,
  ViewOptions,
} from './types';

/** The writing actions of a commit or ref badge (SPEC F6 to F8). */
export type RefAction = 'switch' | 'checkoutDetached' | 'newBranch' | 'newWorktree' | 'delete';

export type FileAction = 'log' | 'saveAs' | 'compareWorking' | 'openWorking' | 'reveal';

// Webview → Extension
export type ToHost =
  | { type: 'ready' }
  | { type: 'loadMore'; skip: number }
  | { type: 'selectCommits'; hashes: [string] | [string, string] }
  | { type: 'compareWorkingTree'; hash: string }
  | {
      type: 'openDiff';
      mode: 'internal' | 'external' | 'default';
      left: string;
      right: string;
      file: FileChange;
    }
  | { type: 'openDirDiff'; left: string; right: string }
  // Directory diff of one commit against its first parent (context menu of the commit list).
  | { type: 'compareCommit'; hash: string }
  // `hash` is the right side of the delivered file list, so it can also be `WORKTREE`.
  | { type: 'openFileAtRevision'; hash: string; path: string }
  | { type: 'copy'; text: string }
  | { type: 'refresh' }
  // Filter bar (SPEC F9); replaces the whole filter and reloads the list. Not stored.
  | { type: 'setFilter'; filter: LogFilter }
  // View menu (SPEC F10); stored per repository.
  | { type: 'setView'; view: ViewOptions }
  // "Select…" of the branch filter: the host asks with a QuickPick and answers with `filter`.
  | { type: 'pickRefs' }
  // `ref` is the badge the menu was opened on; without it the action is about the commit.
  | { type: 'refAction'; action: RefAction; hash: string; ref?: Ref }
  | { type: 'fetch' }
  // The row "Working tree changes" was selected (SPEC F11.2); answered with `files`
  // (`left` = HEAD, `right` = `WORKTREE`, no details).
  | { type: 'selectWorkingTree' }
  // File list actions (SPEC F12); `hash` and `path` are those of the file list delivered last
  // (`hash` is its right side).
  | { type: 'fileAction'; action: FileAction; hash: string; path: string }
  // "Go to…" (SPEC F13.3). `hash` is a hash, prefix, branch, tag or `HEAD` (parent links and
  // pasted hashes); without it the host asks. The host answers with `commits` blocks and `reveal`.
  | { type: 'goTo'; hash?: string }
  | { type: 'cancelGoTo' }
  // "Contained in" of a commit of the list (SPEC F13.4); answered with `containedIn`.
  | { type: 'containedIn'; hash: string }
  // "Copy message" / "Copy commit info" (SPEC F13.5); with two commits, both.
  | { type: 'copyCommitInfo'; hashes: [string] | [string, string]; what: 'message' | 'all' };

// Extension → Webview
export type ToWebview =
  | { type: 'init'; repoName: string; path?: string; canWrite: boolean }
  // The filter and view options the list is loaded with; after `init` and after every change.
  // `graph`: whether the list has graph rows (SPEC F10.6).
  | { type: 'filter'; filter: LogFilter; view: ViewOptions; graph: boolean }
  // Whether the list starts with the row "Working tree changes" (SPEC F11); sent after the first
  // block of every new list, so the row never delays it.
  | { type: 'workingTree'; present: boolean }
  // Sent with every new list: what the menus of the ref badges need to know.
  | { type: 'repoState'; canWrite: boolean; localBranches: string[]; remotes: string[] }
  // `preliminary`: date order, shown while the topological list is still computed and replaced by it.
  | {
      type: 'commits';
      skip: number;
      commits: Commit[];
      rows: GraphRow[];
      hasMore: boolean;
      preliminary?: boolean;
    }
  | { type: 'files'; left: string; right: string; details?: CommitDetails; files: FileChange[] }
  // The file list for the current selection could not be delivered.
  | { type: 'detailError'; message: string }
  // Select this commit of the list and scroll to it (answer of `goTo`).
  | { type: 'reveal'; hash: string }
  // `Alt+Left`/`Alt+Right` (commands `historian.historyBack`/`historyForward`) while this view is active.
  | { type: 'navigateHistory'; direction: 'back' | 'forward' }
  // A "Go to…" is loading the list (`active`) or has ended; the webview offers "Cancel".
  | { type: 'goToProgress'; active: boolean }
  | {
      type: 'containedIn';
      hash: string;
      branches: string[];
      remotes: string[];
      tags: string[];
      error?: string;
    }
  | { type: 'error'; message: string };
