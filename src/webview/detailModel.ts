// Pure helpers of the detail area: texts of the file list and the menus. No DOM.
import { EMPTY_TREE, EMPTY_TREE_SHA256, WORKTREE } from '../core/gitArgs';
import type { ChangeStatus, FileChange } from '../shared/types';

/** Row height of the file list in CSS pixels. */
export const FILE_ROW_HEIGHT = 22;

const STATUS_NAMES: Record<ChangeStatus, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Unmerged',
};

export function statusName(status: ChangeStatus): string {
  return STATUS_NAMES[status];
}

/** Text of a file row; renames and copies name the old path (SPEC F3.6). */
export function fileLabel(file: FileChange): string {
  return file.oldPath === undefined ? file.path : `${file.oldPath} → ${file.path}`;
}

export function shortRevision(revision: string): string {
  if (revision === WORKTREE) {
    return 'working tree';
  }
  if (revision === EMPTY_TREE || revision === EMPTY_TREE_SHA256) {
    return 'empty tree';
  }
  return revision.slice(0, 7);
}
