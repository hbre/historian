// Nachrichtenprotokoll Extension ⇄ Webview (siehe docs/DESIGN.md).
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
  | { type: 'openFileAtRevision'; hash: string; path: string }
  | { type: 'copy'; text: string }
  | { type: 'refresh' }
  | { type: 'setScope'; allBranches: boolean }
  | { type: 'search'; query: string };

// Extension → Webview
export type ToWebview =
  | { type: 'init'; repoName: string; path?: string; allBranches: boolean }
  | { type: 'commits'; skip: number; commits: Commit[]; rows: GraphRow[]; hasMore: boolean }
  | { type: 'files'; left: string; right: string; details?: CommitDetails; files: FileChange[] }
  | { type: 'error'; message: string };
