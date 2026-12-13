// Message protocol extension ⇄ webview (see docs/DESIGN.md).
import type { Commit, CommitDetails, FileChange, GraphRow } from './types';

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
  | { type: 'search'; query: string };

// Extension → Webview
export type ToWebview =
  | { type: 'init'; repoName: string; path?: string; allBranches: boolean }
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
