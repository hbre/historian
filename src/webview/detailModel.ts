// Pure helpers of the detail area: texts of the file list and the menus. No DOM.
import { EMPTY_TREE, EMPTY_TREE_SHA256, WORKTREE } from '../core/gitArgs';
import type { FileAction } from '../shared/protocol';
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

/** An entry of the context menu of a file; `action` is a `fileAction` of the protocol. */
export interface FileMenuEntry {
  action: FileAction;
  label: string;
  disabled: boolean;
}

/**
 * The file list actions (SPEC F12) for a file of a list whose right side is `right`. "This
 * version" is the file at `right`, so the actions that need it are disabled for deleted files and
 * in the working tree list (there `right` is the working tree itself). "Open working file" and
 * "Reveal in Explorer" are offered for every file that is not known to be gone; the host checks
 * that it exists.
 */
export function fileMenuEntries(file: FileChange, right: string): FileMenuEntry[] {
  const noVersion = file.status === 'D' || right === WORKTREE;
  const noWorkingFile = right === WORKTREE && file.status === 'D';
  return [
    { action: 'log', label: 'Show log of this file', disabled: false },
    { action: 'saveAs', label: 'Save this version as…', disabled: noVersion },
    { action: 'compareWorking', label: 'Compare with working file', disabled: noVersion },
    { action: 'openWorking', label: 'Open working file', disabled: noWorkingFile },
    { action: 'reveal', label: 'Reveal in Explorer', disabled: noWorkingFile },
  ];
}

/** Menu entry of the working tree row (SPEC F11.3): the tool does not get untracked files. */
export const WORKING_TREE_DIR_DIFF =
  'Compare working tree externally (untracked files not included)';

/** The entry "Diff (external)": untracked files are not part of the external comparison. */
export function externalDiffEntry(file: FileChange): { label: string; disabled: boolean } {
  return file.untracked === true
    ? { label: 'Diff (external): not available for untracked files', disabled: true }
    : { label: 'Diff (external)', disabled: false };
}
