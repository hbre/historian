// Incremental lane assignment for the commit graph (see docs/DESIGN.md, "Graph layout").
//
// Output semantics (binding for the renderer in the webview):
//
// Each `GraphRow` describes exactly one row of the commit list and can be drawn in isolation.
// A row has three horizontal reference lines: top edge, middle (height of the commit dot) and
// bottom edge. Lane `n` lies at x position `n` (column index, 0 = left).
//
// - `kind: 'top'`: segment from the top edge (x = `fromLane`) to the middle (x = `toLane`).
// - `kind: 'bottom'`: segment from the middle (x = `fromLane`) to the bottom edge (x = `toLane`).
// - A passing lane `i` (not expecting this commit) produces two segments:
//   `top i→i` and `bottom i→i`.
// - Lanes that expect this commit each produce a `top i→lane` (merging into the dot).
// - Each parent gets a `bottom lane→j`, where `j` is the lane that expects the parent afterwards
//   (first parent: `j = lane`). A root commit has no `bottom` segment from the dot.
// - A branch head (commit that no lane expects) has no `top` segment in its lane.
//
// Order in `lines`: all `top` segments by ascending `fromLane`, then the `bottom` segments to the
// parents in parent order, then the passing `bottom` segments by ascending lane. Duplicate parents
// do not produce a second segment.
//
// This way rows join seamlessly: each `bottom …→j` of a row has a `top j→…` in the next row,
// because lane `j` is still occupied there.
//
// Colors: each new occupancy of a lane gets the next color index (rotating modulo
// `COLOR_COUNT`); the lane keeps it as long as it follows the same chain of commits (the first
// parent inherits the lane and thus the color). A `top` segment has the color of the lane it comes
// from (`fromLane`, occupancy above the row), a `bottom` segment the color of the lane it leads
// into (`toLane`, occupancy below the row). `GraphRow.color` is the color of the commit lane.
//
// Lanes are not compacted: freed lanes keep their position and are reused by the next new
// occupancy (smallest free index); only free lanes at the right edge are cut off. Therefore all
// segments are vertical, except merges (`top`) and branch-offs (`bottom`) directly at the commit dot.
//
// Parents that never appear in the output (e.g. because of `--max-count` or a path filter)
// keep their lane occupied as long as the state is continued; the line then runs until the end
// of the loaded list. This is intended: a later block may still deliver the parent.

import type { Commit, GraphLine, GraphRow } from '../shared/types';

/** Number of distinguishable color indices; the renderer maps `0..COLOR_COUNT-1` to theme colors. */
export const COLOR_COUNT = 10;

/** Minimal commit fields required for the layout. */
export type LayoutCommit = Pick<Commit, 'hash' | 'parents'>;

/**
 * Immutable layout state between two blocks.
 * `lanes[i]` is the hash that lane `i` expects as its next commit (`null` = free),
 * `colors[i]` the color index of the current occupancy, `nextColor` the next index to assign.
 */
export interface LayoutState {
  readonly lanes: readonly (string | null)[];
  readonly colors: readonly number[];
  readonly nextColor: number;
}

/** Result of {@link layoutBlock}: continued state and one row per commit. */
export interface LayoutResult {
  state: LayoutState;
  rows: GraphRow[];
}

/** Empty initial state (no lane occupied). */
export function createLayout(): LayoutState {
  return { lanes: [], colors: [], nextColor: 0 };
}

/**
 * Computes the rows for a block of commits in topological order (children before
 * parents, as `git log --topo-order`; with `firstParent` only the first parent counts) and continues the state in the process. Pure function:
 * `state` is not modified; the state is copied once per block (runtime O(n · lanes)).
 */
export function layoutBlock(
  state: LayoutState,
  commits: readonly LayoutCommit[],
  options: { firstParent?: boolean } = {},
): LayoutResult {
  const lanes = state.lanes.slice();
  const colors = state.colors.slice();
  let nextColor = state.nextColor;
  const rows: GraphRow[] = new Array<GraphRow>(commits.length);

  /** Occupies the first free lane (or a new one at the end) with `hash` and a new color. */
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

    // 1. Lane of the commit: first lane that expects it.
    let lane = lanes.indexOf(hash);

    // top segments from the occupancy above the row: expecting lanes merge into `lane`,
    // all other occupied lanes pass vertically through.
    for (let i = 0; i < lanes.length; i++) {
      const expected = lanes[i];
      if (expected === null) continue;
      const color = colors[i] as number;
      lines.push({ fromLane: i, toLane: expected === hash ? lane : i, color, kind: 'top' });
    }

    if (lane < 0) {
      // Branch head: nobody expects the commit, so a new occupancy without a top segment.
      lane = allocate(hash);
    } else {
      // 2. Further lanes that expected the same commit become free.
      for (let i = lane + 1; i < lanes.length; i++) {
        if (lanes[i] === hash) lanes[i] = null;
      }
    }
    const commitColor = colors[lane] as number;

    // 3./4. Parents: the first takes over the lane, further ones get an existing lane that already
    // expects the parent, otherwise a new one. Without parents (root) the lane becomes free.
    // "First parent": `%P` still lists all parents, the lanes follow only the first one.
    const parents = options.firstParent === true ? commit.parents.slice(0, 1) : commit.parents;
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
        if (target === lane || targets?.includes(target)) continue; // duplicate parent
        (targets ??= []).push(target);
        lines.push({
          fromLane: lane,
          toLane: target,
          color: colors[target] as number,
          kind: 'bottom',
        });
      }
    }

    // bottom segments of the passing lanes (without the commit lane and newly branched lanes).
    for (let i = 0; i < lanes.length; i++) {
      if (i === lane || lanes[i] === null || allocated?.includes(i)) continue;
      lines.push({ fromLane: i, toLane: i, color: colors[i] as number, kind: 'bottom' });
    }

    // Cut off free lanes at the right edge.
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      colors.pop();
    }

    rows[r] = { lane, color: commitColor, lines };
  }

  return { state: { lanes, colors, nextColor }, rows };
}

/**
 * Number of lanes the rows occupy (largest lane index + 1, 0 for an empty list).
 * Width of the SVG = `laneCount(rows) * column width`.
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
