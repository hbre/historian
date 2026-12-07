// Parser für die Ref-Dekoration `%D` aus `git log` (siehe docs/DESIGN.md, Datenmodell).
//
// Entscheidungen:
// - `HEAD -> main` (HEAD zeigt auf einen Branch) ergibt nur `{ kind: 'branch', name: 'main',
//   isCurrent: true }` und KEINEN eigenen `head`-Ref. Ein `head`-Ref (`name: 'HEAD'`,
//   `isCurrent: true`) entsteht nur bei detached HEAD (`HEAD` allein). So gilt für den
//   Renderer: Ein Ref mit `kind === 'head'` bedeutet „HEAD ist detached“, ein Branch mit
//   `isCurrent` ist der aktuelle Branch; jeder Ref entspricht genau einem Badge.
// - Lokale und Remote-Branches: Mit `--decorate=full` liefert `%D` volle Namen
//   (`refs/heads/…`, `refs/remotes/…`, `refs/tags/…`); diese werden eindeutig zugeordnet.
//   gitArgs.logBlock setzt `--decorate=full`. Nur als Rückfall für Kurznamen ist
//   `feature/x` nur über die Liste bekannter Remotes von `origin/main` zu unterscheiden
//   (`remotes`, Standard `['origin']`): Ein Name `<remote>/<rest>` gilt als Remote-Branch.
// - Unbekannte Einträge (z. B. `grafted`, `replaced`, `refs/bisect/…`, `refs/notes/…`) werden
//   übersprungen, nicht als Fehler gemeldet: Die Dekoration ist reine Zusatzinformation.
// - Namen werden immer in Kurzform zurückgegeben (`main`, `origin/main`, `v1.0`, `stash`).

import type { Ref } from '../shared/types';

const HEAD_ARROW = 'HEAD -> ';
const TAG_PREFIX = 'tag: ';
const IGNORED = new Set(['grafted', 'replaced']);

/** Ordnet einen vollen Refnamen (`refs/...`) zu; `undefined` für unbekannte Namensräume. */
function fromFullName(name: string): Ref | undefined {
  if (name.startsWith('refs/heads/')) {
    return { kind: 'branch', name: name.slice('refs/heads/'.length) };
  }
  if (name.startsWith('refs/remotes/')) {
    return { kind: 'remote', name: name.slice('refs/remotes/'.length) };
  }
  if (name.startsWith('refs/tags/')) {
    return { kind: 'tag', name: name.slice('refs/tags/'.length) };
  }
  if (name === 'refs/stash') {
    return { kind: 'stash', name: 'stash' };
  }
  return undefined;
}

/** Ordnet einen Branch-Namen (voll oder kurz) als lokalen oder Remote-Branch zu. */
function classifyBranch(name: string, remotes: readonly string[]): Ref | undefined {
  if (name.startsWith('refs/')) {
    return fromFullName(name);
  }
  if (remotes.some((remote) => name.startsWith(`${remote}/`))) {
    return { kind: 'remote', name };
  }
  return { kind: 'branch', name };
}

function parseEntry(entry: string, remotes: readonly string[]): Ref | undefined {
  if (entry === 'HEAD') {
    return { kind: 'head', name: 'HEAD', isCurrent: true };
  }
  if (entry.startsWith(HEAD_ARROW)) {
    const branch = classifyBranch(entry.slice(HEAD_ARROW.length), remotes);
    return branch === undefined ? undefined : { ...branch, isCurrent: true };
  }
  if (entry.startsWith(TAG_PREFIX)) {
    const tag = entry.slice(TAG_PREFIX.length);
    if (tag.startsWith('refs/')) {
      return fromFullName(tag);
    }
    return { kind: 'tag', name: tag };
  }
  if (IGNORED.has(entry)) {
    return undefined;
  }
  return classifyBranch(entry, remotes);
}

/**
 * Zerlegt die `%D`-Dekoration eines Commits in Refs, in der Reihenfolge von Git.
 *
 * @param decoration z. B. `HEAD -> main, tag: v1.0, origin/main, feature`; leer → `[]`
 * @param remotes bekannte Remote-Namen (nur für Kurznamen relevant), Standard `['origin']`
 */
export function parseRefs(decoration: string, remotes: readonly string[] = ['origin']): Ref[] {
  const refs: Ref[] = [];
  for (const raw of decoration.split(', ')) {
    const entry = raw.trim();
    if (entry.length === 0) {
      continue;
    }
    const ref = parseEntry(entry, remotes);
    if (ref !== undefined) {
      refs.push(ref);
    }
  }
  return refs;
}
