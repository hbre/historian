// Types of the texts of the interface (DESIGN "Localization"). The English texts are the source:
// their keys and placeholders are checked at compile time where a text is used or translated.
import type { en } from './en';

/** One text per plural form of the language (`Intl.PluralRules`), chosen by the value `count`. */
export type PluralText = Readonly<Partial<Record<Intl.LDMLPluralRule, string>>> & {
  readonly other: string;
};

/** Plain text with placeholders `{name}`, never HTML. */
export type Text = string | PluralText;

export type TextKey = keyof typeof en;

/**
 * The texts of another language. A missing text is shown in English, so a gap is no error of the
 * compiler; `test/unit/l10n.test.ts` finds it. An unknown key is one.
 */
export type Translation = {
  readonly [K in TextKey]?: (typeof en)[K] extends string ? string : PluralText;
};

/** The names of the placeholders of a text. */
type Names<T extends string> = T extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Names<Rest>
  : never;

type Placeholders<T> = T extends string
  ? Names<T>
  : T extends PluralText
    ? 'count' | Names<Extract<T[keyof T], string>>
    : never;

/** The texts without placeholders, which need no values. */
export type PlainKey = {
  [K in TextKey]: [Placeholders<(typeof en)[K]>] extends [never] ? K : never;
}[TextKey];

/** The values after the key: none, or an object with a value for every placeholder. */
export type TextValues<K extends TextKey> = [Placeholders<(typeof en)[K]>] extends [never]
  ? []
  : [
      values: {
        readonly [N in Placeholders<(typeof en)[K]>]: N extends 'count' ? number : string | number;
      },
    ];
