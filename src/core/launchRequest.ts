/**
 * Start-Aufträge für die Log-Ansicht (SPEC F1.3, DESIGN „Start-Ablauf (URI und tgit)“).
 *
 * Reine Logik ohne `vscode` und ohne Dateisystem: Parsen und Bauen der URI
 * `vscode://<extId>/log?repo=<abs>&path=<rel>`, Abgleich mit den Workspace-Ordnern
 * und Auswertung eines zwischengespeicherten Auftrags aus `globalState`.
 * Ob das Repo existiert und ein Git-Repo ist, prüft erst der VS-Code-Layer.
 */

/** Ein Auftrag, die Log-Ansicht für ein Repo (und optional einen Pfad darin) zu öffnen. */
export interface LaunchRequest {
  /** Absoluter Pfad zum Repo (POSIX `/…`, Windows `C:\…`/`C:/…` oder UNC `\\server\share…`). */
  repo: string;
  /**
   * Pfad relativ zum Repo mit `/` als Trenner, normalisiert (ohne `.`/`..`-Segmente).
   * `undefined` bzw. weggelassen bedeutet: ganzes Repo.
   */
  path?: string;
}

/** Ein in `globalState` abgelegter Auftrag; `createdAt` in Millisekunden seit Epoche. */
export type PendingLaunch = LaunchRequest & { createdAt: number };

/**
 * Maximales Alter eines Auftrags in Millisekunden. Ein Auftrag mit einem Alter von genau
 * 60 000 ms ist noch gültig, ab 60 001 ms gilt er als abgelaufen.
 */
export const PENDING_MAX_AGE_MS = 60_000;

/**
 * Toleranz für Uhrversatz in Millisekunden: Ein Auftrag, dessen `createdAt` mehr als
 * 5 000 ms in der Zukunft liegt, gilt als ungültig und wird verworfen.
 */
export const PENDING_MAX_CLOCK_SKEW_MS = 5_000;

/** Schlüssel in `globalState`, unter dem der Aufrufer den Auftrag ablegt. */
export const PENDING_STATE_KEY = 'historian.pending';

/** Ergebnis von {@link takePending}. */
export interface TakePendingResult {
  /** Der auszuführende Auftrag, falls einer vorliegt und zu diesem Fenster passt. */
  request?: LaunchRequest;
  /**
   * `true`: Der Aufrufer soll den Eintrag aus `globalState` löschen (er wurde zurückgegeben
   * oder ist abgelaufen bzw. ungültig). `false`: Eintrag stehen lassen (es gibt keinen oder
   * er gehört zu einem anderen Fenster, das ihn noch abholen soll).
   */
  discard: boolean;
}

const NUL = '\u0000';

/** Windows-Laufwerkspfad mit Trenner nach dem Doppelpunkt, z. B. `C:\` oder `c:/`. */
const WINDOWS_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;
/** Beginnt mit einem Laufwerksbuchstaben (auch laufwerksrelativ wie `C:foo`). */
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/;
/**
 * UNC-Pfad `\\server\share…` (danach auch mit `/`). Er muss mit zwei Backslashes beginnen:
 * `//host/dir` ist ein gültiger POSIX-Pfad und wird deshalb wie jeder POSIX-Pfad behandelt
 * (Groß-/Kleinschreibung zählt, `\` ist kein Trenner).
 */
const UNC_PATH = /^\\{2}[^\\/]+[\\/]+[^\\/]+/;

/** Prüft, ob `p` ein absoluter Pfad ist (POSIX, Windows-Laufwerk oder UNC). */
function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || WINDOWS_DRIVE_ABSOLUTE.test(p) || UNC_PATH.test(p);
}

/** `true` für Windows-Pfade (Laufwerk oder UNC); dort sind `\` und `/` gleichwertige Trenner. */
function isWindowsPath(p: string): boolean {
  return WINDOWS_DRIVE_PREFIX.test(p) || UNC_PATH.test(p);
}

/** Validiert den Repo-Pfad; liefert ihn unverändert oder einen Fehler. */
function validateRepo(repo: string | undefined): string | Error {
  if (repo === undefined || repo === '') {
    return new Error('Der Parameter „repo“ fehlt in der Start-URI.');
  }
  if (repo.includes(NUL)) {
    return new Error('Der Repo-Pfad enthält ein unzulässiges NUL-Zeichen.');
  }
  if (!isAbsolutePath(repo)) {
    return new Error(`Der Repo-Pfad „${repo}“ ist kein absoluter Pfad.`);
  }
  return repo;
}

/**
 * Validiert und normalisiert den relativen Pfad. Leere und `.`-Segmente entfallen, `..` wird
 * aufgelöst. Ergibt sich kein Segment, ist das Ergebnis `undefined` (ganzes Repo).
 *
 * Backslashes gelten nur bei einem Windows-Repo (`windows = true`) als Trenner; auf POSIX ist
 * `\` ein legales Zeichen im Dateinamen (`a\b.txt` bleibt erhalten).
 */
function normalizeRelativePath(
  path: string | undefined,
  windows: boolean,
): string | undefined | Error {
  if (path === undefined) {
    return undefined;
  }
  if (path.includes(NUL)) {
    return new Error('Der Pfad enthält ein unzulässiges NUL-Zeichen.');
  }
  // Laufwerksbuchstaben nur bei Windows-Repos: Auf POSIX ist `a:b.txt` ein legaler Dateiname.
  if (
    path.startsWith('/') ||
    (windows && (path.startsWith('\\') || WINDOWS_DRIVE_PREFIX.test(path)))
  ) {
    return new Error(`Der Pfad „${path}“ muss relativ zum Repo sein.`);
  }
  const segments: string[] = [];
  for (const segment of path.split(windows ? /[\\/]/ : '/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return new Error(`Der Pfad „${path}“ führt aus dem Repo heraus.`);
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? undefined : segments.join('/');
}

/** Validiert Repo und Pfad gemeinsam und baut daraus einen {@link LaunchRequest}. */
function makeRequest(repo: string | undefined, path: string | undefined): LaunchRequest | Error {
  const validRepo = validateRepo(repo);
  if (validRepo instanceof Error) {
    return validRepo;
  }
  const normalizedPath = normalizeRelativePath(path, isWindowsPath(validRepo));
  if (normalizedPath instanceof Error) {
    return normalizedPath;
  }
  return normalizedPath === undefined
    ? { repo: validRepo }
    : { repo: validRepo, path: normalizedPath };
}

/** Dekodiert eine Komponente per Percent-Decoding; `+` bleibt ein Plus. */
function decodeComponent(raw: string): string | Error {
  try {
    return decodeURIComponent(raw);
  } catch {
    return new Error(`Die Start-URI enthält eine ungültige Kodierung: „${raw}“.`);
  }
}

/**
 * Parst den Query-String einer Start-URI (`repo=…&path=…`, ein führendes `?` wird toleriert)
 * und validiert ihn.
 *
 * Vertrag: Der Aufrufer übergibt `vscode.Uri.query`, also die von VS Code **einmal
 * dekodierte** Query (VS Code dekodiert die Query einer eingehenden URI vollständig;
 * `uri.toString()` kodiert anders neu und ist daher ungeeignet). Damit ein `&` oder `=` im
 * Pfad danach noch eindeutig ist, kodieren {@link buildLaunchUri} und `tgit` jeden Wert
 * **zweifach** (`encodeURIComponent(encodeURIComponent(v))`).
 *
 * Dekodierung hier: Aufteilen an `&` und am ersten `=`, danach pro Schlüssel und Wert einmal
 * reines Percent-Decoding nach RFC 3986 (`decodeURIComponent`). Ein `+` wird **nicht** als
 * Leerzeichen gedeutet (anders als bei `URLSearchParams`/Formular-Kodierung), weil die URI
 * kein Formular ist und `+` in Dateinamen legal vorkommt. Unbekannte Parameter werden
 * ignoriert, doppelte `repo`/`path` sind ein Fehler.
 *
 * Fehler werden als `Error` mit deutscher Meldung zurückgegeben, nicht geworfen.
 * Die Existenz des Repos wird hier nicht geprüft.
 */
export function parseLaunchUri(query: string): LaunchRequest | Error {
  const text = query.startsWith('?') ? query.slice(1) : query;
  const values = new Map<string, string>();
  for (const pair of text.split('&')) {
    if (pair === '') {
      continue;
    }
    const eq = pair.indexOf('=');
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    const rawValue = eq < 0 ? '' : pair.slice(eq + 1);
    const key = decodeComponent(rawKey);
    if (key instanceof Error) {
      return key;
    }
    if (key !== 'repo' && key !== 'path') {
      continue;
    }
    if (values.has(key)) {
      return new Error(`Der Parameter „${key}“ kommt in der Start-URI mehrfach vor.`);
    }
    const value = decodeComponent(rawValue);
    if (value instanceof Error) {
      return value;
    }
    values.set(key, value);
  }
  return makeRequest(values.get('repo'), values.get('path'));
}

/** Zweifache Kodierung eines Query-Werts (siehe {@link parseLaunchUri}). */
function encodeTwice(value: string): string {
  return encodeURIComponent(encodeURIComponent(value));
}

/**
 * Baut die Start-URI `vscode://<extId>/log?repo=<enc>&path=<enc>` (Gegenstück zu
 * {@link parseLaunchUri}). Jeder Wert wird **zweifach** mit `encodeURIComponent` kodiert
 * (Leerzeichen → `%2520`, `&` → `%2526`), weil VS Code die Query beim Empfang einmal
 * dekodiert und `parseLaunchUri` danach selbst noch einmal dekodiert. `path` entfällt, wenn
 * er nicht gesetzt oder leer ist.
 */
export function buildLaunchUri(extId: string, req: LaunchRequest): string {
  let uri = `vscode://${extId}/log?repo=${encodeTwice(req.repo)}`;
  if (req.path !== undefined && req.path !== '') {
    uri += `&path=${encodeTwice(req.path)}`;
  }
  return uri;
}

/**
 * Bringt einen absoluten Pfad in eine vergleichbare Form: Windows-Pfade (Laufwerk oder UNC)
 * mit `/` als Trenner und in Kleinbuchstaben, POSIX-Pfade unverändert (Groß-/Kleinschreibung
 * zählt). Abschließende Trenner entfallen, außer beim Wurzelverzeichnis.
 */
function comparableKey(p: string): string {
  let key = isWindowsPath(p) ? p.replace(/\\/g, '/').toLowerCase() : p;
  while (key.length > 1 && key.endsWith('/') && !/^[a-z]:\/$/.test(key)) {
    key = key.slice(0, -1);
  }
  return key;
}

/** `true`, wenn `inner` gleich `outer` ist oder darin liegt (ohne Präfix-Falle). */
function isSameOrInside(inner: string, outer: string): boolean {
  if (inner === outer) {
    return true;
  }
  const prefix = outer.endsWith('/') ? outer : `${outer}/`;
  return inner.startsWith(prefix);
}

/**
 * Prüft, ob das Repo im aktuellen Fenster „offen“ ist (SPEC F1.3); für den direkten Weg im
 * UriHandler (Auftrag sofort im aktuellen Fenster ausführen).
 *
 * Gewählte Semantik: `true`, wenn mindestens ein Workspace-Ordner
 * - gleich dem Repo ist,
 * - innerhalb des Repos liegt (ein Unterordner des Repos ist geöffnet) oder
 * - das Repo enthält (ein Elternordner mit mehreren Repos ist geöffnet).
 *
 * Vergleich: abschließende Trenner werden ignoriert; Windows-Pfade (Laufwerk oder UNC)
 * werden ohne Beachtung der Groß-/Kleinschreibung und mit `\` und `/` als gleichwertigen
 * Trennern verglichen. POSIX-Pfade werden exakt verglichen (auch auf macOS, dessen
 * Dateisystem meist case-insensitiv ist). Es wird nur ganzsegmentig verglichen:
 * `/a/repo` enthält nicht `/a/repo2`. Symlinks werden nicht aufgelöst.
 *
 * Pflicht des Aufrufers: Repo und Workspace-Ordner als reale Pfade übergeben
 * (`fs.realpathSync.native`), wie bei {@link takePending}. `tgit` liefert über
 * `git rev-parse --show-toplevel` immer den aufgelösten Pfad; ist das Repo im Fenster über
 * einen Symlink geöffnet (z. B. `/tmp` → `/private/tmp` auf macOS), fände der Vergleich es
 * sonst nicht, und es öffnete sich ein zweites Fenster für dasselbe Repo.
 */
export function workspaceContains(folders: readonly string[], repo: string): boolean {
  const repoKey = comparableKey(repo);
  return folders.some((folder) => {
    const folderKey = comparableKey(folder);
    return isSameOrInside(folderKey, repoKey) || isSameOrInside(repoKey, folderKey);
  });
}

/**
 * Strengere Variante von {@link workspaceContains} für {@link takePending}: `true` nur, wenn
 * ein Workspace-Ordner gleich dem Repo ist oder im Repo liegt. Ein Elternordner (z. B. `~`)
 * zählt nicht, sonst würde ein älteres Fenster den Auftrag abholen, der für das neu geöffnete
 * Repo-Fenster bestimmt ist.
 */
function workspaceIsRepo(folders: readonly string[], repo: string): boolean {
  const repoKey = comparableKey(repo);
  return folders.some((folder) => isSameOrInside(comparableKey(folder), repoKey));
}

/**
 * Wertet einen zwischengespeicherten Auftrag aus `globalState` aus (rein funktional).
 *
 * `stored` ist untypisiert und wird vollständig validiert (Form, `repo`/`path` wie in
 * {@link parseLaunchUri}, `createdAt` als endliche Zahl).
 *
 * Der Aufrufer übergibt für das Repo (beim Ablegen des Auftrags) und die Workspace-Ordner
 * reale Pfade (`fs.realpathSync.native`), weil `tgit` den echten Pfad liefert und hier
 * keine Symlinks aufgelöst werden.
 *
 * Rückgabe und Pflicht des Aufrufers:
 * - Kein Eintrag (`undefined`/`null`) → `{ discard: false }`.
 * - Ungültige Form, abgelaufen (Alter > {@link PENDING_MAX_AGE_MS}) oder mehr als
 *   {@link PENDING_MAX_CLOCK_SKEW_MS} in der Zukunft → `{ discard: true }` ohne Auftrag.
 * - Gültig, aber kein Workspace-Ordner ist gleich dem Repo oder liegt darin (ein Ordner, der
 *   das Repo nur enthält, zählt hier nicht, anders als bei {@link workspaceContains})
 *   → `{ discard: false }`: Der Auftrag gehört vermutlich zu einem anderen Fenster und
 *   bleibt bis zu seinem Ablauf stehen.
 * - Gültig und passend → `{ request, discard: true }`.
 *
 * Der Aufrufer löscht den Eintrag immer, wenn `discard` `true` ist, und zwar bevor er den
 * Auftrag ausführt, damit er nicht doppelt ausgeführt wird.
 */
export function takePending(
  stored: unknown,
  now: number,
  folders: readonly string[],
): TakePendingResult {
  if (stored === undefined || stored === null) {
    return { discard: false };
  }
  if (typeof stored !== 'object') {
    return { discard: true };
  }
  const record = stored as Record<string, unknown>;
  const { repo, path, createdAt } = record;
  if (
    typeof repo !== 'string' ||
    (path !== undefined && typeof path !== 'string') ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt)
  ) {
    return { discard: true };
  }
  const age = now - createdAt;
  if (age > PENDING_MAX_AGE_MS || age < -PENDING_MAX_CLOCK_SKEW_MS) {
    return { discard: true };
  }
  const request = makeRequest(repo, path);
  if (request instanceof Error) {
    return { discard: true };
  }
  if (!workspaceIsRepo(folders, request.repo)) {
    return { discard: false };
  }
  return { request, discard: true };
}
