// Argumentlisten für alle Git-Aufrufe (Tabelle „Git-Aufrufe“ in docs/DESIGN.md).
// Jede Funktion liefert die vollständige Liste für `execFile('git', args)`, inklusive
// der globalen Präfixe vor dem Unterbefehl. Keine Shell, keine VS-Code-Abhängigkeit.

/**
 * Hash des leeren Baums (`git hash-object -t tree /dev/null`), linke Seite beim Root-Commit.
 * Gilt nur für SHA-1-Repos; für SHA-256-Repos ermittelt der GitService den Wert per
 * `git hash-object -t tree /dev/null` (siehe DESIGN „Hinweise für Welle 2“).
 */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** Pseudo-Revision für das Arbeitsverzeichnis; wird nie als Revision an Git übergeben. */
export const WORKTREE = 'WORKTREE';

/**
 * Globale Optionen vor jedem Unterbefehl:
 * - `--literal-pathspecs`: Pfade nach `--` sind wörtlich (kein Glob, keine `:(magic)`-Präfixe),
 *   `[ab].txt` trifft also nicht `a.txt`. Gilt über die Umgebung auch für Unterprozesse
 *   (`difftool` → `diff`).
 * - `core.quotepath=off`: Pfade unverändert (UTF-8).
 * - `color.ui=never`: keine Farbcodes.
 * - `core.fsmonitor=false`: kein Start eines konfigurierten fsmonitor-Hooks aus der Repo-Konfiguration.
 */
export const GLOBAL_PREFIX: readonly string[] = [
  '--literal-pathspecs',
  '-c',
  'core.quotepath=off',
  '-c',
  'color.ui=never',
  '-c',
  'core.fsmonitor=false',
];

/** Standard-Blockgröße beim Laden des Logs. */
export const DEFAULT_MAX_COUNT = 500;

/**
 * Feldtrenner im `--format`: Zeilenumbruch (`%n`); Datensätze trennt `-z` mit `\0`.
 * Keines der Felder vor dem letzten kann ein `\n` enthalten (Hashes, Zeitstempel, Ident-Felder
 * aus Kopfzeilen des Commit-Objekts, `%D`, `%s`). Andere Steuerzeichen wie `\x1f` können in
 * Autor-Namen und E-Mails vorkommen und eignen sich daher nicht als Trenner.
 */
const SEP = '%n';

/** Format des Logs: Hash, Parents, Autor, E-Mail, Autor-Datum, Refs, Subject. */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%D', '%s'].join(SEP);

/** Format der Commit-Details: passend zu `CommitDetails` in src/shared/types.ts. */
export const DETAILS_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join(
  SEP,
);

function git(...args: string[]): string[] {
  return [...GLOBAL_PREFIX, ...args];
}

/**
 * Prüft eine Revision (Hash, Ref, `<sha>^1`, `EMPTY_TREE`) gegen Option-Injection.
 * Leere Werte, ein führendes `-` und NUL-Zeichen sind verboten. `WORKTREE` ist hier
 * ebenfalls verboten, weil es keine echte Revision ist.
 */
function assertRevision(rev: string, what = 'Revision'): string {
  if (rev.length === 0) {
    throw new Error(`${what} darf nicht leer sein`);
  }
  if (rev.startsWith('-')) {
    throw new Error(`${what} darf nicht mit "-" beginnen: ${rev}`);
  }
  if (rev.includes('\0')) {
    throw new Error(`${what} enthält ein NUL-Zeichen`);
  }
  if (rev === WORKTREE) {
    throw new Error(`${what} darf nicht ${WORKTREE} sein`);
  }
  return rev;
}

/** Prüft einen Pfad (relativ zum Repo-Root). Pfade stehen immer nach `--`. */
function assertPath(path: string): string {
  if (path.length === 0) {
    throw new Error('Pfad darf nicht leer sein');
  }
  if (path.includes('\0')) {
    throw new Error('Pfad enthält ein NUL-Zeichen');
  }
  return path;
}

function assertCount(value: number, name: string, min: number): number {
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} muss eine ganze Zahl ≥ ${min} sein: ${value}`);
  }
  return value;
}

/** `--tool=<t>` als ein Argument; leerer oder fehlender Wert → Git-Konfiguration. */
function toolArgs(tool: string | undefined): string[] {
  if (tool === undefined || tool.length === 0) {
    return [];
  }
  if (tool.includes('\0')) {
    throw new Error('Diff-Tool enthält ein NUL-Zeichen');
  }
  return [`--tool=${tool}`];
}

/**
 * Linke Seite des Diffs eines einzelnen Commits.
 *
 * Entscheidung: Für Merge- und Nicht-Merge-Commits ist das Ergebnis `<sha>^1`; bei einem
 * Merge wird also wie bei `filesOfCommit` gegen den ersten Parent verglichen. `isMerge`
 * bleibt Teil der Signatur (TASKS T02) und dient der Plausibilitätsprüfung. Für Commits
 * ohne Parent (Root, auch zweiter Root eines orphan-Branches) existiert `<sha>^1` nicht;
 * deshalb gibt es den Parameter `hasParent`, der dann `EMPTY_TREE` liefert. So kann der
 * Aufrufer das Ergebnis direkt als `left` (Protokoll) bzw. für `git show`/`difftool` nutzen.
 *
 * @param sha Hash des Commits
 * @param isMerge Commit hat mindestens zwei Parents
 * @param hasParent `false` für Root-Commits (Standard `true`)
 */
export function parentOf(sha: string, isMerge: boolean, hasParent = true): string {
  assertRevision(sha, 'Hash');
  if (!hasParent) {
    if (isMerge) {
      throw new Error('Ein Merge-Commit hat immer Parents');
    }
    return EMPTY_TREE;
  }
  return `${sha}^1`;
}

/** Repo-Root: `rev-parse --show-toplevel`. */
export function revParseToplevel(): string[] {
  return git('rev-parse', '--show-toplevel');
}

export interface LogBlockOptions {
  /** `--all` statt `HEAD`. */
  allBranches: boolean;
  /** Anzahl übersprungener Commits (`--skip`), Standard 0. */
  skip?: number;
  /** Blockgröße (`--max-count`), Standard 500. */
  maxCount?: number;
  /** Nur Commits, die diesen Pfad betreffen (nach `--`). */
  path?: string;
  /** Suche in der Message (`--grep=<q>`, fester Text, Groß/Klein egal). Nicht mit `author`. */
  grep?: string;
  /** Suche nach Autor (`--author=<q>`, fester Text, Groß/Klein egal). Nicht mit `grep`. */
  author?: string;
}

/**
 * Log-Block: `log --exclude=refs/notes/* --exclude=refs/prefetch/* --all|HEAD --topo-order --parents --no-show-signature
 * --decorate=full -z --format=… --skip=<n> --max-count=<m> [--regexp-ignore-case --fixed-strings
 * --grep=<q>|--author=<q>] -- [<path>]`.
 *
 * - `--exclude=refs/notes/* --exclude=refs/prefetch/*` direkt vor `--all`: Notes-Commits und die
 *   von `git maintenance` (prefetch) angelegten Refs gehören nicht in die Historie; sonst erschienen
 *   noch nicht gefetchte Remote-Commits als Branch-Köpfe ohne Badge.
 * - `--parents`: `%P` liefert die umgeschriebenen Parents (bei Pfadfilter nur Commits, die
 *   ebenfalls in der Ausgabe stehen); ohne die Option entstünde im Datei-Log pro Commit eine
 *   neue Graph-Lane.
 * - `--no-show-signature`: `log.showSignature` aus der Konfiguration würde das Format stören.
 * - `--decorate=full` sorgt für volle Refnamen in `%D` (`refs/heads/…`, `refs/remotes/…`), damit
 *   lokale Branches mit `/` eindeutig von Remote-Branches unterscheidbar sind.
 *
 * Suche: Git verknüpft `--grep` und `--author` mit UND; deshalb ist höchstens eines von beiden
 * erlaubt (beide gesetzt → Error). Der Suchbegriff steht als `--grep=<q>` bzw. `--author=<q>` in
 * einem Argument und wird daher nie als eigene Option gelesen; `--fixed-strings` und
 * `--regexp-ignore-case` wirken auf beide.
 */
export function logBlock(options: LogBlockOptions): string[] {
  const skip = assertCount(options.skip ?? 0, 'skip', 0);
  const maxCount = assertCount(options.maxCount ?? DEFAULT_MAX_COUNT, 'maxCount', 1);
  const grep = options.grep !== undefined && options.grep.length > 0 ? options.grep : undefined;
  const author =
    options.author !== undefined && options.author.length > 0 ? options.author : undefined;
  if (grep !== undefined && author !== undefined) {
    throw new Error('Suche: nur grep oder author, nicht beides (Git verknüpft sie mit UND)');
  }
  const args = git(
    'log',
    ...(options.allBranches
      ? ['--exclude=refs/notes/*', '--exclude=refs/prefetch/*', '--all']
      : ['HEAD']),
    '--topo-order',
    '--parents',
    '--no-show-signature',
    '--decorate=full',
    '-z',
    `--format=${LOG_FORMAT}`,
    `--skip=${skip}`,
    `--max-count=${maxCount}`,
  );
  if (grep !== undefined) {
    args.push('--regexp-ignore-case', '--fixed-strings', `--grep=${grep}`);
  } else if (author !== undefined) {
    args.push('--regexp-ignore-case', '--fixed-strings', `--author=${author}`);
  }
  args.push('--');
  if (options.path !== undefined) {
    args.push(assertPath(options.path));
  }
  return args;
}

/**
 * Dateien eines Commits: `diff-tree -r -z --name-status -M --root --no-commit-id <sha>`,
 * bei einem Merge gegen den ersten Parent (`<sha>^1 <sha>`).
 */
export function filesOfCommit(sha: string, isMerge: boolean): string[] {
  assertRevision(sha, 'Hash');
  const revs = isMerge ? [parentOf(sha, true), sha] : [sha];
  return git(
    'diff-tree',
    '-r',
    '-z',
    '--name-status',
    '-M',
    '--root',
    '--no-commit-id',
    ...revs,
    '--',
  );
}

/** Dateien zwischen zwei Revisionen: `diff -z --name-status -M <a> <b>`. */
export function filesBetween(a: string, b: string): string[] {
  return git('diff', '-z', '--name-status', '-M', assertRevision(a), assertRevision(b), '--');
}

/** Dateien zwischen Revision und Arbeitsverzeichnis: `diff -z --name-status -M <sha>`. */
export function filesVsWorktree(sha: string): string[] {
  return git('diff', '-z', '--name-status', '-M', assertRevision(sha), '--');
}

/** Commit-Details: `show -s --no-show-signature -z --format=… <sha>`. */
export function commitDetails(sha: string): string[] {
  return git(
    'show',
    '-s',
    '--no-show-signature',
    '-z',
    `--format=${DETAILS_FORMAT}`,
    assertRevision(sha, 'Hash'),
    '--',
  );
}

/**
 * Dateiinhalt in einer Revision: `show <rev>:<path>`. Der Pfad ist relativ zum Repo-Root
 * (Git löst `<rev>:<path>` ohne `./` immer gegen den Root auf). Das abschließende `--`
 * erzwingt, dass `<rev>:<path>` als Objekt und nicht als Dateiname gelesen wird.
 */
export function showFile(rev: string, path: string): string[] {
  return git('show', `${assertRevision(rev)}:${assertPath(path)}`, '--');
}

/** Konfiguriertes Diff-Tool: `config --get diff.tool` (Exit-Code 1, wenn nicht gesetzt). */
export function configuredDiffTool(): string[] {
  return git('config', '--get', 'diff.tool');
}

export interface DifftoolFileOptions {
  /** Name für `--tool=<t>`; leer oder fehlend → Git-Konfiguration. */
  tool?: string;
  /** Alter Pfad bei Umbenennung/Kopie (`FileChange.oldPath`). */
  oldPath?: string;
}

/**
 * Externer Datei-Diff: `difftool --no-prompt [-M] [--tool=<t>] <a> <b> -- [<oldPath>] <path>`.
 * Ist `b` gleich `WORKTREE`, entfällt die rechte Revision (`difftool <a> -- <path>`).
 * Bei Umbenennung (`oldPath` gesetzt und verschieden von `path`) stehen `-M` und beide Pfade
 * in der Liste; nur so zeigt das Tool links den alten und rechts den neuen Inhalt.
 */
export function difftoolFile(
  a: string,
  b: string,
  path: string,
  options: DifftoolFileOptions = {},
): string[] {
  const revs = b === WORKTREE ? [assertRevision(a)] : [assertRevision(a), assertRevision(b)];
  const newPath = assertPath(path);
  const oldPath = options.oldPath === undefined ? undefined : assertPath(options.oldPath);
  const renamed = oldPath !== undefined && oldPath !== newPath;
  return git(
    'difftool',
    '--no-prompt',
    ...(renamed ? ['-M'] : []),
    ...toolArgs(options.tool),
    ...revs,
    '--',
    ...(renamed ? [oldPath, newPath] : [newPath]),
  );
}

/**
 * Externer Verzeichnis-Diff: `difftool --dir-diff --no-prompt [--tool=<t>] <a> <b>`.
 * Ist `b` gleich `WORKTREE`, entfällt die rechte Revision (Vergleich mit dem Arbeitsverzeichnis).
 */
export function difftoolDir(a: string, b: string, tool?: string): string[] {
  const revs = b === WORKTREE ? [assertRevision(a)] : [assertRevision(a), assertRevision(b)];
  return git('difftool', '--dir-diff', '--no-prompt', ...toolArgs(tool), ...revs, '--');
}
