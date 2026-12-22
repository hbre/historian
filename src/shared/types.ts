// Data model, shared between extension and webview (see docs/DESIGN.md).

export interface Commit {
  hash: string; // 40 Zeichen
  parents: string[]; // 0..n
  author: string;
  authorEmail: string;
  authorDate: number; // Unix-Sekunden
  subject: string;
  refs: Ref[];
}

export type RefKind = 'head' | 'branch' | 'remote' | 'tag' | 'stash';
export interface Ref {
  kind: RefKind;
  name: string;
  isCurrent?: boolean;
}

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';
export interface FileChange {
  status: ChangeStatus;
  path: string;
  oldPath?: string; // for R/C
  similarity?: number; // for R/C
  binary?: boolean; // Git sees no text lines (SPEC F3.6)
  untracked?: boolean; // only in the working tree list (SPEC F11.2); status is `A`
}

export interface GraphRow {
  lane: number; // Spalte des Commit-Punkts
  color: number; // Farbindex
  lines: GraphLine[]; // line segments in this row
}
export interface GraphLine {
  fromLane: number;
  toLane: number;
  color: number;
  kind: 'top' | 'bottom';
}

// Fields match the format of `git show -s` (table "Git calls").
export interface CommitDetails {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorDate: number; // Unix-Sekunden
  committer: string;
  committerEmail: string;
  committerDate: number; // Unix-Sekunden
  body: string; // full message (%B)
}

// Filter and view options of the log (iteration 3, SPEC F9 and F10, DESIGN "Filter, navigation and lookups").

/** Which commits the log starts from; `refs` are full names (`refs/heads/…`). */
export type LogScope =
  | { kind: 'all' }
  | { kind: 'current' }
  | { kind: 'refs'; refs: string[]; range?: 'both' | 'exclude' | 'symmetric' }; // range only with two refs

export type SearchField = 'message' | 'author' | 'committer';

export interface LogSearchInput {
  text: string;
  field: SearchField;
  regex: boolean;
  matchCase: boolean;
}

export interface LogFilter {
  scope: LogScope;
  since?: number; // Unix seconds, start of the first day
  until?: number; // Unix seconds, end of the last day
  search?: LogSearchInput;
}

export type LabelKind = 'branch' | 'remote' | 'tag';

export interface ViewOptions {
  firstParent: boolean;
  noMerges: boolean;
  labeledOnly: boolean;
  followRenames: boolean;
  hiddenLabels: LabelKind[];
}

// Display options of the list (iteration 5, SPEC F19 and F20, DESIGN "Columns and Gravatar").

/** The columns that can be resized and hidden; the message takes the remaining width. */
export type ColumnId = 'graph' | 'author' | 'date' | 'hash';

/** How the list looks, for all repositories; unlike `ViewOptions` it never reloads the list. */
export interface DisplayOptions {
  widths: Partial<Record<ColumnId, number>>; // CSS pixels; missing = default width
  hiddenColumns: ColumnId[];
  relativeDates: boolean;
  gravatar: boolean;
}

/** What one action of the user changes in the `DisplayOptions`; a missing field stays as it is. */
export interface DisplayChange {
  widths?: Partial<Record<ColumnId, number | null>>; // null = default width
  hidden?: Partial<Record<ColumnId, boolean>>;
  relativeDates?: boolean;
  gravatar?: boolean;
}
