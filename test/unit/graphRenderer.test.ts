import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLOR_COUNT, createLayout, laneCount, layoutBlock } from '../../src/core/graphLayout';
import type { GraphLine, GraphRow } from '../../src/shared/types';
import {
  DOT_RADIUS,
  HEAD_RING_RADIUS,
  LANE_WIDTH,
  colorClass,
  createGraphSvg,
  graphWidth,
  isHeadCommit,
  laneX,
  rowGeometry,
  segmentPath,
} from '../../src/webview/graphRenderer';
import { ROW_HEIGHT } from '../../src/webview/listModel';

const line = (kind: GraphLine['kind'], fromLane: number, toLane: number, color = 0): GraphLine => ({
  kind,
  fromLane,
  toLane,
  color,
});

describe('lane geometry', () => {
  it('centers the lanes in 14 px columns', () => {
    expect(LANE_WIDTH).toBe(14);
    expect([laneX(0), laneX(1), laneX(5)]).toEqual([7, 21, 77]);
    expect(graphWidth(0)).toBe(0);
    expect(graphWidth(3)).toBe(42);
  });

  it('keeps the dot and the HEAD ring inside the lane and the row', () => {
    expect(DOT_RADIUS).toBeLessThan(HEAD_RING_RADIUS);
    expect(HEAD_RING_RADIUS + 0.75).toBeLessThanOrEqual(LANE_WIDTH / 2);
    expect(HEAD_RING_RADIUS + 0.75).toBeLessThanOrEqual(ROW_HEIGHT / 2);
  });
});

describe('segmentPath', () => {
  it('draws a vertical top segment from the top edge to the middle', () => {
    expect(segmentPath(line('top', 1, 1), 24)).toBe('M21 0V12');
  });

  it('draws a vertical bottom segment from the middle to the bottom edge', () => {
    expect(segmentPath(line('bottom', 0, 0), 24)).toBe('M7 12V24');
  });

  it('curves a merge from the top edge in fromLane to the middle in toLane', () => {
    expect(segmentPath(line('top', 2, 0), 24)).toBe('M35 0C35 6 7 6 7 12');
  });

  it('curves a branch-off from the middle in fromLane to the bottom edge in toLane', () => {
    expect(segmentPath(line('bottom', 0, 1), 24)).toBe('M7 12C7 18 21 18 21 24');
  });
});

describe('rowGeometry', () => {
  it('combines the segments by color and places the dot in the commit lane', () => {
    const row: GraphRow = {
      lane: 1,
      color: 3,
      lines: [line('top', 0, 0, 2), line('top', 1, 1, 3), line('bottom', 0, 0, 2)],
    };
    expect(rowGeometry(row, 24)).toEqual({
      paths: [
        { color: 2, d: 'M7 0V12M7 12V24' },
        { color: 3, d: 'M21 0V12' },
      ],
      dot: { cx: 21, cy: 12, color: 3 },
    });
  });

  it('has no paths for a single commit without parents', () => {
    expect(rowGeometry({ lane: 0, color: 0, lines: [] }).paths).toEqual([]);
  });

  it('connects adjacent rows across a block boundary', () => {
    const commits = [
      { hash: 'm', parents: ['a', 'b', 'c'] },
      { hash: 'c', parents: ['a'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ];
    const first = layoutBlock(createLayout(), commits.slice(0, 2));
    const second = layoutBlock(first.state, commits.slice(2));
    const rows = [...first.rows, ...second.rows];
    const ends = (row: GraphRow, kind: GraphLine['kind']): string[] =>
      row.lines
        .filter((l) => l.kind === kind)
        // x at the shared edge and color
        .map((l) => `${laneX(kind === 'top' ? l.fromLane : l.toLane)}/${l.color}`)
        .sort();
    for (let i = 1; i < rows.length; i++) {
      const above = new Set(ends(rows[i - 1] as GraphRow, 'bottom'));
      expect([...above].sort()).toEqual(ends(rows[i] as GraphRow, 'top'));
    }
    expect(laneCount(rows)).toBe(3);
  });
});

describe('colors', () => {
  it('maps every color index to a class with a theme variable in styles.css', () => {
    const css = readFileSync(new URL('../../src/webview/styles.css', import.meta.url), 'utf8');
    const values = new Set<string>();
    for (let color = 0; color < COLOR_COUNT; color++) {
      const rule = new RegExp(`\\.${colorClass(color)} \\{\\s*color: var\\((--vscode-[\\w-]+)`);
      const variable = rule.exec(css)?.[1];
      expect(variable, colorClass(color)).toBeDefined();
      values.add(variable as string);
    }
    expect(values.size).toBe(10);
    expect(colorClass(COLOR_COUNT + 1)).toBe('graph-c1');
  });
});

describe('isHeadCommit', () => {
  it('is true for a detached HEAD and for the current branch only', () => {
    expect(isHeadCommit({ refs: [{ kind: 'head', name: 'HEAD' }] })).toBe(true);
    expect(isHeadCommit({ refs: [{ kind: 'branch', name: 'main', isCurrent: true }] })).toBe(true);
    expect(isHeadCommit({ refs: [{ kind: 'branch', name: 'topic' }] })).toBe(false);
    expect(isHeadCommit({ refs: [] })).toBe(false);
  });
});

interface FakeElement {
  name: string;
  attributes: Record<string, string>;
  children: FakeElement[];
}

/** Just enough of a Document for createGraphSvg. */
const fakeDocument = {
  createElementNS(_ns: string, name: string) {
    const element = {
      name,
      attributes: {} as Record<string, string>,
      children: [] as FakeElement[],
      setAttribute(key: string, value: string) {
        element.attributes[key] = value;
      },
      appendChild(child: FakeElement) {
        element.children.push(child);
      },
    };
    return element;
  },
} as unknown as Document;

describe('createGraphSvg', () => {
  const row: GraphRow = { lane: 0, color: 1, lines: [line('bottom', 0, 0, 1)] };
  const render = (isHead: boolean): FakeElement =>
    createGraphSvg(fakeDocument, row, 4, isHead) as unknown as FakeElement;

  it('has the width of all lanes and the row height', () => {
    expect(render(false).attributes).toMatchObject({ width: '56', height: String(ROW_HEIGHT) });
  });

  it('draws lines first and the dot on top', () => {
    const classes = render(false).children.map((child) => child.attributes.class);
    expect(classes).toEqual(['graph-line graph-c1', 'graph-dot graph-c1']);
  });

  it('adds a ring below the HEAD dot', () => {
    const classes = render(true).children.map((child) => child.attributes.class);
    expect(classes).toEqual(['graph-line graph-c1', 'graph-head-ring', 'graph-dot graph-c1']);
  });
});

describe('graph column', () => {
  it('has a maximum width, so that many lanes leave room for the message', () => {
    const css = readFileSync(new URL('../../src/webview/styles.css', import.meta.url), 'utf8');
    const rule = /\.cell-graph \{[^}]*\}/.exec(css)?.[0];
    // Only a width that the user has set may be larger.
    expect(rule).toContain('max-width: var(--col-graph, 40%)');
    expect(rule).toContain('overflow: hidden');
  });
});

describe('commit list columns', () => {
  const css = readFileSync(new URL('../../src/webview/styles.css', import.meta.url), 'utf8');
  const flex = (column: string): string[] => {
    const rule = new RegExp(`\\n\\.cell-${column} \\{[^}]*\\}`).exec(css)?.[0] ?? '';
    const [, grow = '', shrink = '', basis = ''] = /flex: (\S+) (\S+) ([^;]+);/.exec(rule) ?? [];
    return [grow, shrink, basis];
  };

  it('have widths that do not depend on the content, so that they align across rows', () => {
    expect(flex('message')).toEqual(['1', '1', '0']);
    expect(flex('author')[2]).toBe('var(--col-author, 12em)');
    expect(flex('date')[2]).toBe('var(--col-date, 10.5em)');
    expect(flex('hash')[2]).toBe('var(--col-hash, 7.5ch)');
    // `auto` is the width of all lanes, which commitList.ts and columnHeader.ts set.
    expect(flex('graph')[2]).toBe('var(--col-graph, auto)');
    // A minimum that depends on the content would do the same as such a width.
    expect(/\n\.cell \{[^}]*\}/.exec(css)?.[0]).toContain('min-width: 0;');
  });

  it('give way one after the other: author, date, hash, graph', () => {
    const shrink = ['author', 'date', 'hash', 'graph'].map((column) => Number(flex(column)[1]));
    for (let i = 1; i < shrink.length; i++) {
      expect((shrink[i - 1] as number) / (shrink[i] as number)).toBeGreaterThanOrEqual(1000);
    }
    for (const column of ['author', 'date', 'hash', 'graph']) {
      expect(flex(column)[0]).toBe('0');
    }
  });
});
