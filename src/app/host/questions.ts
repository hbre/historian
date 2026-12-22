// The questions of the log view: "Go to…" (SPEC F13.3) and "Select…" of the branch filter (SPEC
// F9.1). The entries are those of the extension (src/vscode/refPicker.ts).
import { GitActions } from '../../core/gitActions';
import type { RefEntry } from '../../core/repoParsers';
import { t } from '../../shared/l10n';
import { goToItems, pickRefs } from '../../vscode/refPicker';
import type { QuickPick } from '../messages';
import { gitRunner } from './gitRunner';
import type { Picked } from './quickPickAnswer';

/** The window that asks (`LogWindow`). */
export interface Asker {
  quickPick(pick: QuickPick): Promise<Picked | undefined>;
}

function refsOf(repo: string): Promise<RefEntry[]> {
  return new GitActions(repo, gitRunner).refs();
}

/** A ref (full name), `HEAD` or any text typed as a revision. */
export async function askGoTo(repo: string, window: Asker): Promise<string | undefined> {
  const items = goToItems(await refsOf(repo), '');
  const picked = await window.quickPick({
    title: t('goTo.title'),
    placeholder: t('goTo.placeholder'),
    items: items.map(({ label, description, separator }) => ({ label, description, separator })),
    typed: t('goTo.typed'),
  });
  if (picked === undefined) {
    return undefined;
  }
  return 'typed' in picked ? picked.typed : items[picked.chosen[0] ?? -1]?.value;
}

/** Full names of the chosen refs, `undefined` if cancelled or nothing was chosen. */
export function askRefs(
  repo: string,
  selected: readonly string[],
  window: Asker,
): Promise<string[] | undefined> {
  return pickRefs(
    {
      refs: () => refsOf(repo),
      pickMany: async (title, items) => {
        const picked = await window.quickPick({
          title,
          placeholder: t('refs.filter'),
          many: true,
          items: items.map(({ label, description, picked, separator }) => ({
            label,
            description,
            picked,
            separator,
          })),
        });
        return picked !== undefined && 'chosen' in picked
          ? picked.chosen.flatMap((at) => items[at] ?? [])
          : undefined;
      },
    },
    selected,
  );
}
