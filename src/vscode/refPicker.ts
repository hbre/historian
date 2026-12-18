// QuickPick for "Select…" of the branch filter (SPEC F9.1). No runtime `vscode` import: the
// QuickPick is passed in, so the items are testable with Vitest.
import type { RefEntry } from '../core/repoParsers';

/** One entry of the QuickPick; `separator` entries group the refs. */
export interface RefPickItem {
  label: string;
  /** Full ref name (`refs/heads/main`); absent for separators. */
  refName?: string;
  description?: string;
  picked?: boolean;
  separator?: boolean;
}

const GROUPS: readonly [RefEntry['kind'], string][] = [
  ['local', 'Local branches'],
  ['remote', 'Remote branches'],
  ['tag', 'Tags'],
];

/**
 * Items of the QuickPick: local branches, remote branches and tags, each group under a separator
 * and sorted by name. `refs/remotes/<remote>/HEAD` (a symbolic ref) is left out. Selected refs
 * that no longer exist are dropped.
 */
export function refPickItems(
  refs: readonly RefEntry[],
  selected: readonly string[],
): RefPickItem[] {
  const chosen = new Set(selected);
  const items: RefPickItem[] = [];
  for (const [kind, title] of GROUPS) {
    const group = refs
      .filter((ref) => ref.kind === kind && ref.symref === undefined)
      .filter((ref) => !(kind === 'remote' && ref.name.endsWith('/HEAD')))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (group.length === 0) {
      continue;
    }
    items.push({ label: title, separator: true });
    for (const ref of group) {
      items.push({
        label: ref.name,
        refName: ref.refName,
        description: ref.sha.slice(0, 7),
        picked: chosen.has(ref.refName),
      });
    }
  }
  return items;
}

/** What `pickRefs` needs from VS Code. */
export interface RefPickerHost {
  /** All refs of the repository (`for-each-ref`). */
  refs(): Promise<RefEntry[]>;
  /** A QuickPick with `canPickMany`; resolves to the chosen items, `undefined` if cancelled. */
  pickMany(title: string, items: RefPickItem[]): Promise<readonly RefPickItem[] | undefined>;
}

/**
 * Asks for the refs of the branch filter. Resolves to full ref names in the order of the list
 * (the first one is A of `A..B`), `undefined` if cancelled or nothing was chosen.
 */
export async function pickRefs(
  host: RefPickerHost,
  selected: readonly string[],
): Promise<string[] | undefined> {
  const items = refPickItems(await host.refs(), selected);
  const chosen = await host.pickMany('Show the log of these branches and tags', items);
  const refs = (chosen ?? []).flatMap((item) => (item.refName === undefined ? [] : [item.refName]));
  if (refs.length === 0) {
    return undefined;
  }
  // The order of the list, not the order of the clicks.
  const order = new Map(items.map((item, i) => [item.refName, i]));
  return refs.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}
