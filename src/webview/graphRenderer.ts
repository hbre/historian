// Graph column of the commit list: one inline SVG per visible row (DESIGN "Graph layout").
// Everything except createGraphSvg is pure and testable with Vitest. Colors are CSS classes
// (styles.css) that map the color index to theme variables, so a theme change needs no re-render.
import { COLOR_COUNT } from '../core/graphLayout';
import type { Commit, GraphLine, GraphRow } from '../shared/types';
import { ROW_HEIGHT } from './listModel';

/** Width of one lane in CSS pixels. */
export const LANE_WIDTH = 14;

/** Radius of the commit dot. */
export const DOT_RADIUS = 3.5;

/** Radius of the additional ring around the HEAD dot; with its stroke it stays inside the lane. */
export const HEAD_RING_RADIUS = 5.75;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** x coordinate of the center of a lane. */
export function laneX(lane: number): number {
  return lane * LANE_WIDTH + LANE_WIDTH / 2;
}

/** Width of the graph column for this number of lanes. */
export function graphWidth(lanes: number): number {
  return lanes * LANE_WIDTH;
}

/**
 * Path data of one line segment. `top` runs from the top edge (`fromLane`) to the middle
 * (`toLane`), `bottom` from the middle (`fromLane`) to the bottom edge (`toLane`). A lane change
 * is an S curve with vertical tangents at both ends, so it joins the neighbouring rows smoothly.
 */
export function segmentPath(line: GraphLine, height: number = ROW_HEIGHT): string {
  const x1 = laneX(line.fromLane);
  const x2 = laneX(line.toLane);
  const y1 = line.kind === 'top' ? 0 : height / 2;
  const y2 = line.kind === 'top' ? height / 2 : height;
  if (x1 === x2) {
    return `M${x1} ${y1}V${y2}`;
  }
  const bend = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${bend} ${x2} ${bend} ${x2} ${y2}`;
}

/** All segments of one color, combined into one path. */
export interface GraphPath {
  color: number;
  d: string;
}

export interface RowGeometry {
  /** At most one path per color, which keeps the DOM small for rows with many lanes. */
  paths: GraphPath[];
  dot: { cx: number; cy: number; color: number };
}

/** Geometry of one row. */
export function rowGeometry(row: GraphRow, height: number = ROW_HEIGHT): RowGeometry {
  const byColor = new Map<number, string>();
  for (const line of row.lines) {
    byColor.set(line.color, (byColor.get(line.color) ?? '') + segmentPath(line, height));
  }
  return {
    paths: Array.from(byColor, ([color, d]) => ({ color, d })),
    dot: { cx: laneX(row.lane), cy: height / 2, color: row.color },
  };
}

/** CSS class of a color index. */
export function colorClass(color: number): string {
  return `graph-c${color % COLOR_COUNT}`;
}

/** `true` for the checked-out commit: detached HEAD or the current branch. */
export function isHeadCommit(commit: Pick<Commit, 'refs'>): boolean {
  return commit.refs.some((ref) => ref.kind === 'head' || ref.isCurrent === true);
}

function svgElement(
  doc: Document,
  name: string,
  attributes: Record<string, string | number>,
): SVGElement {
  const element = doc.createElementNS(SVG_NS, name) as SVGElement;
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

/**
 * SVG of one row. `lanes` is the lane count of the whole loaded list (not of this row), so that
 * the columns of all rows line up.
 */
export function createGraphSvg(
  doc: Document,
  row: GraphRow,
  lanes: number,
  isHead: boolean,
): SVGElement {
  const width = graphWidth(lanes);
  const svg = svgElement(doc, 'svg', {
    class: 'graph',
    width,
    height: ROW_HEIGHT,
    viewBox: `0 0 ${width} ${ROW_HEIGHT}`,
    'aria-hidden': 'true',
  });
  const { paths, dot } = rowGeometry(row);
  for (const path of paths) {
    svg.appendChild(
      svgElement(doc, 'path', { class: `graph-line ${colorClass(path.color)}`, d: path.d }),
    );
  }
  const center = { cx: dot.cx, cy: dot.cy };
  if (isHead) {
    svg.appendChild(
      svgElement(doc, 'circle', { class: 'graph-head-ring', ...center, r: HEAD_RING_RADIUS }),
    );
  }
  svg.appendChild(
    svgElement(doc, 'circle', {
      class: `graph-dot ${colorClass(dot.color)}`,
      ...center,
      r: DOT_RADIUS,
    }),
  );
  return svg;
}
