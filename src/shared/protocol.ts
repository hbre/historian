// Message protocol extension ⇄ webview (see docs/DESIGN.md).
import type { Commit, CommitDetails, FileChange, GraphRow, Ref } from './types';

/** The writing actions of a commit or ref badge (SPEC F6 to F8). */
export type RefAction = 'switch' | 'checkoutDetached' | 'newBranch' | 'newWorktree' | 'delete';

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
  | { type: 'setScope'; allBranches: boolean }
  | { type: 'search'; query: string }
  // `ref` is the badge the menu was opened on; without it the action is about the commit.
  | { type: 'refAction'; action: RefAction; hash: string; ref?: Ref }
  | { type: 'fetch' };

// Extension → Webview
export type ToWebview =
  | { type: 'init'; repoName: string; path?: string; allBranches: boolean; canWrite: boolean }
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
  | { type: 'error'; message: string };
