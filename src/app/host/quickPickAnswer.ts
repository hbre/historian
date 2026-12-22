// Validation of the answer of a quick pick. Like everything from a view it is not trusted.
import { MAX_TYPED, type QuickPick } from '../messages';

/** What the user chose: positions in the items, or the typed text. */
export type Picked = { chosen: number[] } | { typed: string };

/** `undefined`: cancelled, or an answer that does not fit the question. */
export function parseAnswer(raw: unknown, pick: QuickPick): Picked | undefined {
  const { chosen, typed } = raw as { chosen?: unknown; typed?: unknown };
  if (typed !== undefined) {
    return pick.typed !== undefined &&
      typeof typed === 'string' &&
      typed.trim() !== '' &&
      typed.length <= MAX_TYPED &&
      !/[\0\r\n]/.test(typed)
      ? { typed: typed.trim() }
      : undefined;
  }
  if (!Array.isArray(chosen) || (pick.many !== true && chosen.length !== 1)) {
    return undefined;
  }
  const fits = chosen.every((at: unknown) => {
    const item = Number.isSafeInteger(at) ? pick.items[at as number] : undefined;
    return item !== undefined && item.separator !== true;
  });
  return fits ? { chosen: [...new Set(chosen as number[])] } : undefined;
}
