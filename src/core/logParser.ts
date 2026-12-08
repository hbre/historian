// Parser für `git log -z --format=LOG_FORMAT` und `git show -s -z --format=DETAILS_FORMAT`
// (siehe src/core/gitArgs.ts und docs/DESIGN.md, Tabelle „Git-Aufrufe“).
//
// Entscheidungen:
// - Datensätze: `-z` beendet bei `--format` JEDEN Datensatz mit `\0`, auch den letzten
//   (geprüft mit Git 2.54). Der leere Rest nach dem letzten `\0` wird verworfen; ebenso ein
//   Rest, der nur aus Zeilenumbrüchen besteht (falls ein Aufrufer `\n` anhängt).
// - Felder: Trenner ist `\n` (`%n`). Felder vor dem letzten können kein `\n` enthalten
//   (Ident-Felder stammen aus Kopfzeilen, `%s` fasst die Betreffzeilen mit Leerzeichen
//   zusammen); `\x1f` dagegen kann in Autor-Namen vorkommen und wäre als Trenner unsicher.
//   Das letzte Feld (Subject bzw. Body) nimmt den Rest auf; beim Body werden alle Teile ab dem
//   letzten Feld wieder mit `\n` verbunden.
// - Fehlerhafte Datensätze (zu wenige Felder, ungültiger Hash, ungültige Zeit) führen zu
//   einem `Error` mit deutscher Meldung, statt still übersprungen zu werden: Die Ausgabe
//   stammt aus unserem eigenen Format; eine Abweichung ist ein Programmfehler oder eine
//   falsche Git-Version und darf nicht zu einer lückenhaften Historie führen.
// - Hashes: 40 (SHA-1) oder 64 (SHA-256) Hex-Zeichen, klein geschrieben.

import type { Commit, CommitDetails } from '../shared/types';
import { parseRefs } from './refParser';

const FIELD_SEP = '\n';
const RECORD_SEP = '\0';
const HASH_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LOG_FIELDS = 7;
const DETAILS_FIELDS = 9;

/** Teilt einen Datensatz in genau `count` Felder; das letzte Feld nimmt den Rest auf. */
function splitFields(record: string, count: number, what: string): string[] {
  const parts = record.split(FIELD_SEP);
  if (parts.length < count) {
    throw new Error(
      `${what}: ${count} Felder erwartet, aber ${parts.length} gefunden: ${JSON.stringify(record.slice(0, 120))}`,
    );
  }
  return [...parts.slice(0, count - 1), parts.slice(count - 1).join(FIELD_SEP)];
}

function parseHash(value: string, what: string): string {
  if (!HASH_RE.test(value)) {
    throw new Error(`${what}: ungültiger Hash ${JSON.stringify(value)}`);
  }
  return value;
}

function parseParents(value: string, what: string): string[] {
  if (value.length === 0) {
    return [];
  }
  return value.split(' ').map((p) => parseHash(p, `${what} (Parent)`));
}

function parseTime(value: string, what: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${what}: ungültiger Zeitstempel ${JSON.stringify(value)}`);
  }
  return Number(value);
}

/**
 * Zerlegt die Ausgabe von `git log -z --format=%H%n%P%n%an%n%ae%n%at%n%D%n%s`.
 *
 * @param output rohe Ausgabe; leere Ausgabe → `[]`
 * @param remotes bekannte Remote-Namen für `parseRefs` (nur bei Kurznamen relevant)
 * @throws Error bei einem fehlerhaften Datensatz
 */
export function parseLog(output: string, remotes: readonly string[] = ['origin']): Commit[] {
  const records = output.split(RECORD_SEP);
  // Rest nach dem letzten `\0` (normalerweise leer) verwerfen.
  const last = records[records.length - 1];
  if (last !== undefined && /^[\r\n]*$/.test(last)) {
    records.pop();
  }
  return records.map((record, index) => {
    const what = `Log-Datensatz ${index + 1}`;
    const [hash, parents, author, authorEmail, authorDate, decoration, subject] = splitFields(
      record,
      LOG_FIELDS,
      what,
    ) as [string, string, string, string, string, string, string];
    return {
      hash: parseHash(hash, what),
      parents: parseParents(parents, what),
      author,
      authorEmail,
      authorDate: parseTime(authorDate, what),
      subject,
      refs: parseRefs(decoration, remotes),
    };
  });
}

/**
 * Zerlegt die Ausgabe von
 * `git show -s -z --format=%H%n%P%n%an%n%ae%n%at%n%cn%n%ce%n%ct%n%B`.
 *
 * Endbehandlung: Git schreibt `%B` mit abschließendem `\n` und danach das `\0` von `-z`.
 * Das abschließende `\0` und alle Zeilenumbrüche am Ende des Bodys werden entfernt; der
 * Body enthält sonst alle Zeichen unverändert (Leerzeilen zwischen Absätzen, Unicode).
 *
 * @throws Error bei leerer Ausgabe, mehreren Datensätzen oder fehlerhaften Feldern
 */
export function parseCommitDetails(output: string): CommitDetails {
  const what = 'Commit-Details';
  let record = output;
  // Abschließendes `\0` (und evtl. danach angehängte Zeilenumbrüche) entfernen.
  record = record.replace(/\0[\r\n]*$/, '');
  if (record.trim().length === 0) {
    throw new Error(`${what}: leere Ausgabe`);
  }
  if (record.includes(RECORD_SEP)) {
    throw new Error(`${what}: genau ein Datensatz erwartet`);
  }
  const [
    hash,
    parents,
    author,
    authorEmail,
    authorDate,
    committer,
    committerEmail,
    committerDate,
    body,
  ] = splitFields(record, DETAILS_FIELDS, what) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  return {
    hash: parseHash(hash, what),
    parents: parseParents(parents, what),
    author,
    authorEmail,
    authorDate: parseTime(authorDate, what),
    committer,
    committerEmail,
    committerDate: parseTime(committerDate, what),
    body: body.replace(/[\r\n]+$/, ''),
  };
}
