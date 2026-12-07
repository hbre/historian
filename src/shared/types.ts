// Datenmodell, geteilt zwischen Extension und Webview (siehe docs/DESIGN.md).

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
  oldPath?: string; // bei R/C
  similarity?: number; // bei R/C
}

export interface GraphRow {
  lane: number; // Spalte des Commit-Punkts
  color: number; // Farbindex
  lines: GraphLine[]; // Liniensegmente in dieser Zeile
}
export interface GraphLine {
  fromLane: number;
  toLane: number;
  color: number;
  kind: 'top' | 'bottom';
}

// Felder entsprechen dem Format von `git show -s` (Tabelle „Git-Aufrufe“).
export interface CommitDetails {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorDate: number; // Unix-Sekunden
  committer: string;
  committerEmail: string;
  committerDate: number; // Unix-Sekunden
  body: string; // vollständige Message (%B)
}
