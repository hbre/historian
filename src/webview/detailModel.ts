// Pure helpers of the detail area: texts of the file list and the menus. No DOM.
import { EMPTY_TREE, EMPTY_TREE_SHA256, WORKTREE } from '../core/gitArgs';
import { t } from '../shared/l10n';
import type { FileAction } from '../shared/protocol';
import type { ChangeStatus, FileChange } from '../shared/types';

/** Row height of the file list in CSS pixels. */
export const FILE_ROW_HEIGHT = 22;

export function statusName(status: ChangeStatus): string {
  return t(`detail.status.${status}`);
}

/** Text of a file row; renames and copies name the old path (SPEC F3.6). */
export function fileLabel(file: FileChange): string {
  return file.oldPath === undefined ? file.path : `${file.oldPath} → ${file.path}`;
}

export function shortRevision(revision: string): string {
  if (revision === WORKTREE) {
    return t('detail.workingTree');
  }
  if (revision === EMPTY_TREE || revision === EMPTY_TREE_SHA256) {
    return t('detail.emptyTree');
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
    { action: 'log', label: t('fileMenu.log'), disabled: false },
    { action: 'saveAs', label: t('fileMenu.saveAs'), disabled: noVersion },
    { action: 'compareWorking', label: t('fileMenu.compareWorking'), disabled: noVersion },
    { action: 'openWorking', label: t('fileMenu.openWorking'), disabled: noWorkingFile },
    { action: 'reveal', label: t('fileMenu.reveal'), disabled: noWorkingFile },
  ];
}

/** The entry "Diff (external)": untracked files are not part of the external comparison. */
export function externalDiffEntry(file: FileChange): { label: string; disabled: boolean } {
  return file.untracked === true
    ? { label: t('fileMenu.diffExternal.untracked'), disabled: true }
    : { label: t('fileMenu.diffExternal'), disabled: false };
}
