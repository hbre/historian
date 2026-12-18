import { describe, expect, it } from 'vitest';
import type { RefEntry } from '../../src/core/repoParsers';
import { pickRefs, refPickItems, type RefPickItem } from '../../src/vscode/refPicker';

const SHA = 'abcdef0123456789abcdef0123456789abcdef01';

function ref(kind: RefEntry['kind'], name: string, extra: Partial<RefEntry> = {}): RefEntry {
  const prefix = { local: 'refs/heads/', remote: 'refs/remotes/', tag: 'refs/tags/' }[kind];
  return { kind, name, refName: `${prefix}${name}`, sha: SHA, ...extra };
}

const REFS: RefEntry[] = [
  ref('tag', 'v1'),
  ref('local', 'topic'),
  ref('remote', 'origin/HEAD', { symref: 'refs/remotes/origin/main' }),
  ref('remote', 'origin/main'),
  ref('local', 'main'),
];

describe('refPickItems', () => {
  it('groups and sorts the refs, leaves out <remote>/HEAD and marks the selection', () => {
    const items = refPickItems(REFS, ['refs/heads/topic', 'refs/heads/gone']);
    expect(items.map((i) => (i.separator === true ? `-- ${i.label}` : i.label))).toEqual([
      '-- Local branches',
      'main',
      'topic',
      '-- Remote branches',
      'origin/main',
      '-- Tags',
      'v1',
    ]);
    expect(items.filter((i) => i.picked).map((i) => i.refName)).toEqual(['refs/heads/topic']);
    expect(items[1]).toMatchObject({ refName: 'refs/heads/main', description: 'abcdef0' });
  });

  it('leaves out empty groups', () => {
    expect(refPickItems([ref('tag', 'v1')], []).map((i) => i.label)).toEqual(['Tags', 'v1']);
  });
});

describe('pickRefs', () => {
  function host(choose: (items: RefPickItem[]) => RefPickItem[] | undefined) {
    return {
      refs: async () => REFS,
      pickMany: async (_title: string, items: RefPickItem[]) => choose(items),
    };
  }

  it('returns the chosen full names in the order of the list', async () => {
    const chosen = await pickRefs(
      host((items) => [items[6], items[1]].filter((i): i is RefPickItem => i !== undefined)),
      [],
    );
    expect(chosen).toEqual(['refs/heads/main', 'refs/tags/v1']);
  });

  it('returns undefined when cancelled or nothing was chosen', async () => {
    expect(
      await pickRefs(
        host(() => undefined),
        [],
      ),
    ).toBeUndefined();
    expect(
      await pickRefs(
        host(() => []),
        [],
      ),
    ).toBeUndefined();
  });
});
