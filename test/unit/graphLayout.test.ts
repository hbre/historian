import { describe, expect, it } from 'vitest';
import {
  COLOR_COUNT,
  createLayout,
  laneCount,
  layoutBlock,
  type LayoutCommit,
  type LayoutState,
} from '../../src/core/graphLayout';
import type { GraphLine, GraphRow } from '../../src/shared/types';

// Kurzschreibweisen für Commits und Liniensegmente.
const c = (hash: string, ...parents: string[]): LayoutCommit => ({ hash, parents });
const T = (fromLane: number, toLane: number, color: number): GraphLine => ({
  fromLane,
  toLane,
  color,
  kind: 'top',
});
const B = (fromLane: number, toLane: number, color: number): GraphLine => ({
  fromLane,
  toLane,
  color,
  kind: 'bottom',
});
const row = (lane: number, color: number, lines: GraphLine[]): GraphRow => ({
  lane,
  color,
  lines,
});

function layout(commits: LayoutCommit[]): { state: LayoutState; rows: GraphRow[] } {
  return layoutBlock(createLayout(), commits);
}

/**
 * Deterministischer synthetischer Graph mit Branches, Merges, Octopus-Merges und weiteren Roots.
 * Wird chronologisch (Parents zuerst) erzeugt und umgedreht, damit Kinder vor Parents stehen.
 */
function syntheticGraph(count: number): LayoutCommit[] {
  let seed = 12345;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const chronological: LayoutCommit[] = [];
  let main: string | null = null;
  const branches: string[] = [];
  for (let i = 0; i < count; i++) {
    const hash = `c${i}`;
    const roll = rand();
    if (main === null || roll < 0.002) {
      // Neuer Root (z. B. orphan branch); alter main läuft als Branch weiter.
      if (main !== null) branches.push(main);
      chronological.push(c(hash));
      main = hash;
    } else if (roll < 0.15 && branches.length < 12) {
      // Neuer Branch vom aktuellen main.
      chronological.push(c(hash, main));
      branches.push(hash);
    } else if (roll < 0.45 && branches.length > 0) {
      // Commit auf einem Branch.
      const idx = Math.floor(rand() * branches.length);
      chronological.push(c(hash, branches[idx] as string));
      branches[idx] = hash;
    } else if (roll < 0.55 && branches.length > 0) {
      // Merge eines Branches in main.
      const idx = Math.floor(rand() * branches.length);
      chronological.push(c(hash, main, branches[idx] as string));
      branches.splice(idx, 1);
      main = hash;
    } else if (roll < 0.57 && branches.length > 1) {
      // Octopus-Merge zweier Branches.
      const b1 = branches.pop() as string;
      const b2 = branches.pop() as string;
      chronological.push(c(hash, main, b1, b2));
      main = hash;
    } else {
      chronological.push(c(hash, main));
      main = hash;
    }
  }
  return chronological.reverse();
}

describe('graphLayout', () => {
  it('linear: eine Lane, Root beendet sie', () => {
    const { state, rows } = layout([c('a', 'b'), c('b', 'c'), c('c')]);
    expect(rows).toEqual([
      row(0, 0, [B(0, 0, 0)]),
      row(0, 0, [T(0, 0, 0), B(0, 0, 0)]),
      row(0, 0, [T(0, 0, 0)]),
    ]);
    expect(state).toEqual({ lanes: [], colors: [], nextColor: 1 });
  });

  it('Branch + Merge: Abzweigung nach unten, Zusammenlauf nach oben', () => {
    const { state, rows } = layout([c('m', 'a', 'f'), c('f', 'a'), c('a')]);
    expect(rows).toEqual([
      row(0, 0, [B(0, 0, 0), B(0, 1, 1)]),
      row(1, 1, [T(0, 0, 0), T(1, 1, 1), B(1, 1, 1), B(0, 0, 0)]),
      row(0, 0, [T(0, 0, 0), T(1, 0, 1)]),
    ]);
    expect(state.lanes).toEqual([]);
    expect(state.nextColor).toBe(2);
  });

  it('zwei parallele Branches mit gemeinsamer Basis', () => {
    const { rows } = layout([
      c('x1', 'x2'),
      c('y1', 'y2'),
      c('x2', 'base'),
      c('y2', 'base'),
      c('base'),
    ]);
    expect(rows).toEqual([
      row(0, 0, [B(0, 0, 0)]),
      row(1, 1, [T(0, 0, 0), B(1, 1, 1), B(0, 0, 0)]),
      row(0, 0, [T(0, 0, 0), T(1, 1, 1), B(0, 0, 0), B(1, 1, 1)]),
      row(1, 1, [T(0, 0, 0), T(1, 1, 1), B(1, 1, 1), B(0, 0, 0)]),
      row(0, 0, [T(0, 0, 0), T(1, 0, 1)]),
    ]);
  });

  it('Octopus-Merge mit drei Parents', () => {
    const { state, rows } = layout([c('o', 'a', 'b', 'c'), c('a'), c('b'), c('c')]);
    expect(rows).toEqual([
      row(0, 0, [B(0, 0, 0), B(0, 1, 1), B(0, 2, 2)]),
      row(0, 0, [T(0, 0, 0), T(1, 1, 1), T(2, 2, 2), B(1, 1, 1), B(2, 2, 2)]),
      row(1, 1, [T(1, 1, 1), T(2, 2, 2), B(2, 2, 2)]),
      row(2, 2, [T(2, 2, 2)]),
    ]);
    expect(state).toEqual({ lanes: [], colors: [], nextColor: 3 });
  });

  it('mehrere Roots: jede Kette bekommt eine neue Farbe, Lane 0 wird wiederverwendet', () => {
    const { rows } = layout([c('r1'), c('a', 'r2'), c('r2')]);
    expect(rows).toEqual([row(0, 0, []), row(0, 1, [B(0, 0, 1)]), row(0, 1, [T(0, 0, 1)])]);
  });

  it('Branch-Kopf ohne Kinder in der Mitte', () => {
    const { rows } = layout([c('a', 'b'), c('h', 'b'), c('b')]);
    expect(rows).toEqual([
      row(0, 0, [B(0, 0, 0)]),
      row(1, 1, [T(0, 0, 0), B(1, 1, 1), B(0, 0, 0)]),
      row(0, 0, [T(0, 0, 0), T(1, 0, 1)]),
    ]);
  });

  it('frei gewordene Lane in der Mitte wird von einem neuen Kopf wiederverwendet', () => {
    const { state, rows } = layout([c('o', 'a', 'b', 'x'), c('a'), c('h', 'x')]);
    expect(rows[2]).toEqual(
      row(0, 3, [T(1, 1, 1), T(2, 2, 2), B(0, 0, 3), B(1, 1, 1), B(2, 2, 2)]),
    );
    expect(state).toEqual({ lanes: ['x', 'b', 'x'], colors: [3, 1, 2], nextColor: 4 });
  });

  it('doppelte Parents erzeugen keine doppelten Segmente', () => {
    const { rows } = layout([c('p', 'a', 'a'), c('q', 'a', 'b', 'b')]);
    expect(rows).toEqual([
      row(0, 0, [B(0, 0, 0)]),
      row(1, 1, [T(0, 0, 0), B(1, 1, 1), B(1, 2, 2), B(0, 0, 0)]),
    ]);
  });

  it('nie erscheinender Parent hält die Lane belegt', () => {
    const { state, rows } = layout([c('a', 'missing'), c('h', 'b'), c('b')]);
    expect(rows[2]).toEqual(row(1, 1, [T(0, 0, 0), T(1, 1, 1), B(0, 0, 0)]));
    expect(state).toEqual({ lanes: ['missing'], colors: [0], nextColor: 2 });
  });

  it('Farbindizes rotieren modulo COLOR_COUNT', () => {
    const roots = Array.from({ length: COLOR_COUNT + 2 }, (_, i) => c(`r${i}`));
    const { state, rows } = layout(roots);
    expect(rows.map((r) => r.color)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1]);
    expect(state.nextColor).toBe(2);
  });

  it('Fortsetzung über Blockgrenzen: 2 × 250 entspricht 1 × 500', () => {
    const commits = syntheticGraph(500);
    const whole = layoutBlock(createLayout(), commits);
    const first = layoutBlock(createLayout(), commits.slice(0, 250));
    const second = layoutBlock(first.state, commits.slice(250));
    expect([...first.rows, ...second.rows]).toEqual(whole.rows);
    expect(second.state).toEqual(whole.state);
    // Der Testgraph ist tatsächlich verzweigt.
    expect(laneCount(whole.rows)).toBeGreaterThan(3);
    expect(whole.rows.some((r) => r.lines.some((l) => l.fromLane !== l.toLane))).toBe(true);
  });

  it('Fortsetzung mit vielen kleinen Blöcken', () => {
    const commits = syntheticGraph(500);
    const whole = layoutBlock(createLayout(), commits);
    let state = createLayout();
    const rows: GraphRow[] = [];
    for (let i = 0; i < commits.length; i += 7) {
      const res = layoutBlock(state, commits.slice(i, i + 7));
      state = res.state;
      rows.push(...res.rows);
    }
    expect(rows).toEqual(whole.rows);
  });

  it('Zeilen passen nahtlos aneinander (bottom einer Zeile = top der nächsten)', () => {
    const { rows } = layout(syntheticGraph(2000));
    for (let i = 0; i + 1 < rows.length; i++) {
      const below = new Set(
        (rows[i] as GraphRow).lines.filter((l) => l.kind === 'bottom').map((l) => l.toLane),
      );
      const above = new Set(
        (rows[i + 1] as GraphRow).lines.filter((l) => l.kind === 'top').map((l) => l.fromLane),
      );
      expect(above).toEqual(below);
    }
  });

  it('Eingangs-State wird nicht mutiert', () => {
    const first = layoutBlock(createLayout(), [c('o', 'a', 'b'), c('x', 'y')]);
    const snapshot = structuredClone(first.state);
    const frozen: LayoutState = Object.freeze({
      lanes: Object.freeze(first.state.lanes.slice()),
      colors: Object.freeze(first.state.colors.slice()),
      nextColor: first.state.nextColor,
    });
    const a = layoutBlock(frozen, [c('a'), c('b'), c('y')]);
    const b = layoutBlock(first.state, [c('a'), c('b'), c('y')]);
    expect(first.state).toEqual(snapshot);
    expect(a).toEqual(b);
    expect(a.state).toEqual({ lanes: [], colors: [], nextColor: 3 });
  });

  it('laneCount liefert die Anzahl belegter Spalten', () => {
    expect(laneCount([])).toBe(0);
    expect(laneCount(layout([c('a')]).rows)).toBe(1);
    expect(laneCount(layout([c('o', 'a', 'b', 'c'), c('a'), c('b'), c('c')]).rows)).toBe(3);
    expect(laneCount([row(0, 0, [T(4, 0, 0)])])).toBe(5);
  });

  it('Benchmark: 100.000 Commits in unter 500 ms', () => {
    const commits = syntheticGraph(100_000);
    // Aufwärmen, damit JIT-Kompilierung nicht mitgemessen wird.
    layoutBlock(createLayout(), commits.slice(0, 2000));
    const start = performance.now();
    let state = createLayout();
    let rowCount = 0;
    for (let i = 0; i < commits.length; i += 500) {
      const res = layoutBlock(state, commits.slice(i, i + 500));
      state = res.state;
      rowCount += res.rows.length;
    }
    const elapsed = performance.now() - start;
    console.log(`graphLayout: 100.000 Commits in ${elapsed.toFixed(1)} ms`);
    expect(rowCount).toBe(100_000);
    // Die Zeitgrenze gilt nur lokal: Auf geteilten CI-Runnern (zusätzlich mit
    // Coverage-Instrumentierung) schwankt die Laufzeit zu stark für eine harte Grenze.
    // Dort wird die Zeit nur ausgegeben.
    if (process.env['CI'] === undefined) {
      expect(elapsed).toBeLessThan(500);
    }
  });
});
