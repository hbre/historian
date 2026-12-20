// OrphanedLogs with fake tabs: log tabs that a restarted extension host finds without a host.
import { describe, expect, it } from 'vitest';
import type { LaunchRequest } from '../../src/core/launchRequest';
import { OrphanedLogs, type LogTab, type Place } from '../../src/vscode/orphanedLogs';
import { panelTitle } from '../../src/vscode/panelManager';

function tab(title: string, more: Partial<LogTab> = {}): LogTab {
  return {
    title,
    visible: true,
    focused: true,
    viewColumn: 1,
    close: () => Promise.resolve(),
    ...more,
  };
}

function setup(stored: unknown, tabs: LogTab[]) {
  const open = tabs.map((entry) => {
    const own: LogTab = {
      ...entry,
      close: async () => {
        closed.push(entry.title);
        open.splice(open.indexOf(own), 1);
      },
    };
    return own;
  });
  const closed: string[] = [];
  const shown: LaunchRequest[] = [];
  const places: (Place | undefined)[] = [];
  const saved: LaunchRequest[][] = [];
  const logs = new OrphanedLogs({
    tabs: () => [...open],
    load: () => stored,
    store: (requests) => saved.push(requests),
    titleOf: panelTitle,
    show: async (request) => {
      shown.push(request);
      const title = panelTitle(request);
      places.push(logs.takePlace(title));
      open.push(tab(title));
    },
  });
  return { logs, open, closed, shown, places, saved };
}

describe('OrphanedLogs', () => {
  it('replaces a visible tab in its column, once', async () => {
    const { logs, open, closed, shown, places } = setup(
      [{ repo: '/a/one' }],
      [tab('Log: one', { viewColumn: 2, focused: false })],
    );
    await logs.replaceVisible();
    await logs.replaceVisible();
    expect(shown).toEqual([{ repo: '/a/one' }]);
    expect(places).toEqual([{ viewColumn: 2, preserveFocus: true }]);
    expect(closed).toEqual(['Log: one']);
    expect(open.map((entry) => entry.title)).toEqual(['Log: one']);
  });

  it('leaves a hidden tab until it is selected, and remembers it meanwhile', async () => {
    const hidden = { repo: '/a/two', path: 'src/x.txt' };
    const { logs, open, shown, saved } = setup(
      [{ repo: '/a/one' }, hidden, { repo: '/a/closed-long-ago' }],
      [tab('Log: one'), tab('Log: x.txt', { visible: false })],
    );
    await logs.replaceVisible();
    expect(shown).toEqual([{ repo: '/a/one' }]);
    logs.remember([{ repo: '/a/one' }]);
    expect(saved).toEqual([[{ repo: '/a/one' }, hidden]]);

    const waiting = open.find((entry) => entry.title === 'Log: x.txt');
    waiting!.visible = true;
    await logs.replaceVisible();
    expect(shown).toEqual([{ repo: '/a/one' }, hidden]);
  });

  it('a log that is opened otherwise takes the place of its hidden tab', () => {
    const { logs, closed } = setup(
      [{ repo: '/a/one' }],
      [tab('Log: one', { visible: false, viewColumn: 3 })],
    );
    expect(logs.takePlace('Log: one')).toEqual({ viewColumn: 3, preserveFocus: false });
    expect(closed).toEqual(['Log: one']);
    expect(logs.takePlace('Log: other')).toBeUndefined();
  });

  it('closes a tab whose log is not known for sure', async () => {
    const same = [{ repo: '/a/app' }, { repo: '/b/app' }];
    const { logs, closed, shown } = setup(same, [
      tab('Log: app'),
      tab('Log: app', { viewColumn: 2 }),
      tab('Log: unknown', { viewColumn: 3 }),
    ]);
    await logs.replaceVisible();
    expect(shown).toEqual([]);
    expect(closed).toEqual(['Log: app', 'Log: app', 'Log: unknown']);
  });

  it('does not touch the panels of this host, also two of the same title', async () => {
    const { logs, open, closed } = setup(undefined, []);
    logs.takePlace('Log: app');
    open.push(tab('Log: app'));
    logs.takePlace('Log: app');
    logs.closed('Log: app');
    await logs.replaceVisible();
    expect(closed).toEqual([]);
  });

  it.each([undefined, 'x', { repo: '/a' }, [null, 1, { repo: 1 }, { repo: '/a/one', path: 2 }]])(
    'ignores a malformed store: %j',
    async (stored) => {
      const { logs, shown, closed } = setup(stored, [tab('Log: one')]);
      await logs.replaceVisible();
      expect(shown).toEqual([]);
      expect(closed).toEqual(['Log: one']);
    },
  );

  it('survives a tab that is gone already', async () => {
    const gone = tab('Log: one', { close: () => Promise.reject(new Error('Invalid tab')) });
    const logs = new OrphanedLogs({
      tabs: () => [gone],
      load: () => [],
      store: () => undefined,
      titleOf: panelTitle,
      show: async () => undefined,
    });
    await expect(logs.replaceVisible()).resolves.toBeUndefined();
  });
});
