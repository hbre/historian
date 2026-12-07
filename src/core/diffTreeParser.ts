// Parser für `--name-status -z` von `git diff-tree` und `git diff`
// (siehe src/core/gitArgs.ts: filesOfCommit, filesBetween, filesVsWorktree).
//
// Format (mit `-z` nie gequotet, Pfade byte-genau inkl. Leerzeichen, Tabs, Umlauten):
//   `<S>\0<pfad>\0`              für A, M, D, T, U
//   `<S><score>\0<alt>\0<neu>\0` für R und C (z. B. `R087`, `C100`)
//
// Entscheidungen:
// - Unbekannte Statusbuchstaben (z. B. `X` „unknown“, `B` nur mit `-B`) und unvollständige
//   Einträge führen zu einem `Error` mit deutscher Meldung. Git erzeugt sie mit unseren
//   Argumenten nicht; eine stillschweigend unvollständige Dateiliste wäre schlimmer.
// - `similarity` wird nur für R/C gesetzt (Score als Zahl, `R087` → 87); ein Score bei
//   anderen Buchstaben (nur mit `-B` möglich) wird ignoriert.
// - Leere Ausgabe (oder nur Zeilenumbrüche nach dem letzten `\0`) → `[]`.

import type { ChangeStatus, FileChange } from '../shared/types';

const STATUS_RE = /^([AMDRCTU])(\d{0,3})$/;

/**
 * Zerlegt die `--name-status -z`-Ausgabe in Dateiänderungen (Reihenfolge wie von Git).
 *
 * @throws Error bei unbekanntem Status oder fehlendem Pfad
 */
export function parseNameStatus(output: string): FileChange[] {
  const tokens = output.split('\0');
  const last = tokens[tokens.length - 1];
  if (last !== undefined && /^[\r\n]*$/.test(last)) {
    tokens.pop();
  }

  const changes: FileChange[] = [];
  let i = 0;
  const next = (what: string, status: string): string => {
    const value = tokens[i++];
    if (value === undefined || value.length === 0) {
      throw new Error(`Dateiliste: ${what} fehlt nach Status ${JSON.stringify(status)}`);
    }
    return value;
  };

  while (i < tokens.length) {
    const raw = tokens[i++] ?? '';
    const match = STATUS_RE.exec(raw);
    if (match === null) {
      throw new Error(`Dateiliste: unbekannter Status ${JSON.stringify(raw)}`);
    }
    const status = match[1] as ChangeStatus;
    const score = match[2] ?? '';
    if (status === 'R' || status === 'C') {
      const oldPath = next('alter Pfad', raw);
      const path = next('neuer Pfad', raw);
      const change: FileChange = { status, path, oldPath };
      if (score.length > 0) {
        change.similarity = Number(score);
      }
      changes.push(change);
    } else {
      changes.push({ status, path: next('Pfad', raw) });
    }
  }
  return changes;
}
