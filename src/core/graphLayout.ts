// Inkrementelle Lane-Zuweisung für den Commit-Graphen (siehe docs/DESIGN.md, „Graph-Layout“).
//
// Semantik der Ausgabe (verbindlich für den Renderer in der Webview):
//
// Jede `GraphRow` beschreibt genau eine Zeile der Commit-Liste und lässt sich isoliert zeichnen.
// Eine Zeile hat drei waagerechte Bezugslinien: Oberkante, Mitte (Höhe des Commit-Punkts) und
// Unterkante. Lane `n` liegt auf der x-Position `n` (Spaltenindex, 0 = links).
//
// - `kind: 'top'`: Segment von der Oberkante (x = `fromLane`) zur Mitte (x = `toLane`).
// - `kind: 'bottom'`: Segment von der Mitte (x = `fromLane`) zur Unterkante (x = `toLane`).
// - Eine durchlaufende Lane `i` (erwartet nicht diesen Commit) erzeugt zwei Segmente:
//   `top i→i` und `bottom i→i`.
// - Lanes, die diesen Commit erwarten, erzeugen je ein `top i→lane` (Zusammenlauf in den Punkt).
// - Zu jedem Parent gibt es ein `bottom lane→j`, wobei `j` die Lane ist, die den Parent danach
//   erwartet (erster Parent: `j = lane`). Ein Root-Commit hat kein `bottom`-Segment aus dem Punkt.
// - Ein Branch-Kopf (Commit, den keine Lane erwartet) hat kein `top`-Segment in seiner Lane.
//
// Reihenfolge in `lines`: alle `top`-Segmente nach `fromLane` aufsteigend, dann die `bottom`-
// Segmente zu den Parents in Parent-Reihenfolge, dann die durchlaufenden `bottom`-Segmente nach
// Lane aufsteigend. Doppelte Parents erzeugen kein zweites Segment.
//
// Damit passen Zeilen nahtlos aneinander: Jedes `bottom …→j` einer Zeile hat in der nächsten Zeile
// ein `top j→…`, weil Lane `j` dort noch belegt ist.
//
// Farben: Jede neue Belegung einer Lane bekommt den nächsten Farbindex (rotierend modulo
// `COLOR_COUNT`); die Lane behält ihn, solange sie dieselbe Kette von Commits verfolgt (der erste
// Parent erbt die Lane und damit die Farbe). Ein `top`-Segment hat die Farbe der Lane, aus der es
// kommt (`fromLane`, Belegung oberhalb der Zeile), ein `bottom`-Segment die Farbe der Lane, in die
// es führt (`toLane`, Belegung unterhalb der Zeile). `GraphRow.color` ist die Farbe der Commit-Lane.
//
// Lanes werden nicht kompaktiert: Frei gewordene Lanes behalten ihre Position und werden von der
// nächsten neuen Belegung (kleinster freier Index) wiederverwendet; nur freie Lanes am rechten Rand
// werden abgeschnitten. Alle Segmente sind daher senkrecht, außer Zusammenläufen (`top`) und
// Abzweigungen (`bottom`) direkt am Commit-Punkt.
//
// Parents, die nie in der Ausgabe erscheinen (z. B. durch `--max-count` oder einen Pfadfilter),
// halten ihre Lane belegt, solange der Zustand fortgeschrieben wird; die Linie läuft dann bis zum
// Ende der geladenen Liste. Das ist gewollt: Ein späterer Block kann den Parent noch liefern.

import type { Commit, GraphLine, GraphRow } from '../shared/types';

/** Anzahl der unterscheidbaren Farbindizes; der Renderer bildet `0..COLOR_COUNT-1` auf Theme-Farben ab. */
export const COLOR_COUNT = 10;

/** Minimal benötigte Commit-Felder für das Layout. */
export type LayoutCommit = Pick<Commit, 'hash' | 'parents'>;

/**
 * Unveränderlicher Layout-Zustand zwischen zwei Blöcken.
 * `lanes[i]` ist der Hash, den Lane `i` als nächsten Commit erwartet (`null` = frei),
 * `colors[i]` der Farbindex der aktuellen Belegung, `nextColor` der nächste zu vergebende Index.
 */
export interface LayoutState {
  readonly lanes: readonly (string | null)[];
  readonly colors: readonly number[];
  readonly nextColor: number;
}

/** Ergebnis von {@link layoutBlock}: fortgeschriebener Zustand und eine Zeile pro Commit. */
export interface LayoutResult {
  state: LayoutState;
  rows: GraphRow[];
}

/** Leerer Anfangszustand (keine Lane belegt). */
export function createLayout(): LayoutState {
  return { lanes: [], colors: [], nextColor: 0 };
}

/**
 * Berechnet die Zeilen für einen Block von Commits in topologischer Reihenfolge (Kinder vor
 * Parents, wie `git log --topo-order`) und setzt dabei den Zustand fort. Reine Funktion: `state`
 * wird nicht verändert; der Zustand wird einmal pro Block kopiert (Laufzeit O(n · Lanes)).
 */
export function layoutBlock(state: LayoutState, commits: readonly LayoutCommit[]): LayoutResult {
  const lanes = state.lanes.slice();
  const colors = state.colors.slice();
  let nextColor = state.nextColor;
  const rows: GraphRow[] = new Array<GraphRow>(commits.length);

  /** Belegt die erste freie Lane (oder eine neue am Ende) mit `hash` und neuer Farbe. */
  const allocate = (hash: string): number => {
    let idx = lanes.indexOf(null);
    if (idx < 0) {
      idx = lanes.length;
      lanes.push(null);
      colors.push(0);
    }
    lanes[idx] = hash;
    colors[idx] = nextColor;
    nextColor = (nextColor + 1) % COLOR_COUNT;
    return idx;
  };

  for (let r = 0; r < commits.length; r++) {
    const commit = commits[r] as LayoutCommit;
    const hash = commit.hash;
    const lines: GraphLine[] = [];

    // 1. Lane des Commits: erste Lane, die ihn erwartet.
    let lane = lanes.indexOf(hash);

    // top-Segmente aus der Belegung oberhalb der Zeile: erwartende Lanes laufen in `lane`
    // zusammen, alle anderen belegten Lanes laufen senkrecht durch.
    for (let i = 0; i < lanes.length; i++) {
      const expected = lanes[i];
      if (expected === null) continue;
      const color = colors[i] as number;
      lines.push({ fromLane: i, toLane: expected === hash ? lane : i, color, kind: 'top' });
    }

    if (lane < 0) {
      // Branch-Kopf: niemand erwartet den Commit, also neue Belegung ohne top-Segment.
      lane = allocate(hash);
    } else {
      // 2. Weitere Lanes, die denselben Commit erwartet haben, werden frei.
      for (let i = lane + 1; i < lanes.length; i++) {
        if (lanes[i] === hash) lanes[i] = null;
      }
    }
    const commitColor = colors[lane] as number;

    // 3./4. Parents: der erste übernimmt die Lane, weitere bekommen eine bestehende Lane, die den
    // Parent schon erwartet, sonst eine neue. Ohne Parents (Root) wird die Lane frei.
    const parents = commit.parents;
    let allocated: number[] | undefined;
    let targets: number[] | undefined;
    if (parents.length === 0) {
      lanes[lane] = null;
    } else {
      lanes[lane] = parents[0] as string;
      lines.push({ fromLane: lane, toLane: lane, color: commitColor, kind: 'bottom' });
      for (let k = 1; k < parents.length; k++) {
        const parent = parents[k] as string;
        let target = lanes.indexOf(parent);
        if (target < 0) {
          target = allocate(parent);
          (allocated ??= []).push(target);
        }
        if (target === lane || targets?.includes(target)) continue; // doppelter Parent
        (targets ??= []).push(target);
        lines.push({
          fromLane: lane,
          toLane: target,
          color: colors[target] as number,
          kind: 'bottom',
        });
      }
    }

    // bottom-Segmente der durchlaufenden Lanes (ohne Commit-Lane und neu abgezweigte Lanes).
    for (let i = 0; i < lanes.length; i++) {
      if (i === lane || lanes[i] === null || allocated?.includes(i)) continue;
      lines.push({ fromLane: i, toLane: i, color: colors[i] as number, kind: 'bottom' });
    }

    // Freie Lanes am rechten Rand abschneiden.
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      colors.pop();
    }

    rows[r] = { lane, color: commitColor, lines };
  }

  return { state: { lanes, colors, nextColor }, rows };
}

/**
 * Anzahl der Lanes, die die Zeilen belegen (größter Lane-Index + 1, 0 bei leerer Liste).
 * Breite des SVG = `laneCount(rows) * Spaltenbreite`.
 */
export function laneCount(rows: readonly GraphRow[]): number {
  let max = -1;
  for (const row of rows) {
    if (row.lane > max) max = row.lane;
    for (const line of row.lines) {
      if (line.fromLane > max) max = line.fromLane;
      if (line.toLane > max) max = line.toLane;
    }
  }
  return max + 1;
}
