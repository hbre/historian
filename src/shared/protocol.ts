// Message protocol extension ⇄ webview (see docs/DESIGN.md).
import type { Language } from './l10n';
import type {
  Commit,
  CommitDetails,
  DisplayChange,
  DisplayOptions,
  FileChange,
  GraphRow,
  LogFilter,
  Ref,
  ViewOptions,
} from './types';

/** The writing actions of a commit or ref badge (SPEC F6 to F8). */
export type RefAction = 'switch' | 'checkoutDetached' | 'newBranch' | 'newWorktree' | 'delete';

/** Actions of the commit context menu for iteration 4 (SPEC F14, F15, F17, F18.1). */
export type CommitAction = 'cherryPick' | 'revert' | 'reset' | 'newTag';

/** Actions of a tag badge (SPEC F18.2, F18.3). */
export type TagAction = 'push' | 'delete';

/** Buttons of the operation bar (SPEC F16.1). */
export type OperationAction = 'continue' | 'skip' | 'abort' | 'openScm';

/** An unfinished operation of the repository (SPEC F16); `unresolved` counts conflicted files. */
export interface OperationInfo {
  kind: 'cherry-pick' | 'revert' | 'merge' | 'rebase';
  unresolved: number;
}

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
  // Columns, relative dates and Gravatar (SPEC F19, F20); stored for all repositories. Only what
  // changed, because another window may have changed the rest. A drag sends one message, at its end.
  | { type: 'setDisplay'; change: DisplayChange }
  // "Select…" of the branch filter: the host asks with a QuickPick and answers with `filter`.
  | { type: 'pickRefs' }
  // `ref` is the badge the menu was opened on; without it the action is about the commit.
  | { type: 'refAction'; action: RefAction; hash: string; ref?: Ref }
  | { type: 'fetch' }
  // Iteration 4 (SPEC F14 to F18). `hashes` are commits of the list; `reset` and `newTag` take
  // exactly one. The host checks trust, the hashes and (for `tagAction`) that `ref` is a tag
  // badge of the commit.
  | { type: 'commitAction'; action: CommitAction; hashes: [string] | [string, string] }
  | { type: 'tagAction'; action: TagAction; hash: string; ref: Ref }
  | { type: 'operationAction'; action: OperationAction }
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
  // `dates`: the chosen language, for dates and relative times; missing with `auto` (SPEC F21.5).
  | { type: 'init'; repoName: string; path?: string; canWrite: boolean; dates?: Language }
  // The display options; after `init` and when another view of the window changed them.
  | { type: 'display'; display: DisplayOptions }
  // The filter and view options the list is loaded with; after `init` and after every change.
  // `graph`: whether the list has graph rows (SPEC F10.6).
  | { type: 'filter'; filter: LogFilter; view: ViewOptions; graph: boolean }
  // Whether the list starts with the row "Working tree changes" (SPEC F11); sent after the first
  // block of every new list, so the row never delays it.
  | { type: 'workingTree'; present: boolean }
  // Sent with every new list: what the menus of the ref badges need to know.
  // `currentBranch`: the branch HEAD points to; missing if HEAD is detached (labels of F14.1, F17.1).
  | {
      type: 'repoState';
      canWrite: boolean;
      localBranches: string[];
      remotes: string[];
      currentBranch?: string;
    }
  // The operation in progress (SPEC F16.1), sent with every new list and after every action;
  // missing if there is none.
  | { type: 'operation'; operation?: OperationInfo }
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
