// The languages of the interface and the choice between them (SPEC F21.2 to F21.5).
import type { Translation } from './catalog';
import { de } from './de';
import { en } from './en';

/**
 * All languages: the tag in lower case, the name in the language itself and the texts. A new one
 * also needs `package.nls.<tag>.json`, and its tag and name in the setting `historian.language`
 * (package.json); `test/unit/l10n.test.ts` checks that.
 */
export const LANGUAGES = {
  en: { name: 'English', texts: en },
  de: { name: 'Deutsch', texts: de },
} as const satisfies Readonly<Record<string, { name: string; texts: Translation }>>;

export type Language = keyof typeof LANGUAGES;

/** `auto`: the language of VS Code, in the app that of the system. */
export type LanguageSetting = 'auto' | Language;

export const DEFAULT_LANGUAGE: Language = 'en';

function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(LANGUAGES, value);
}

/** The setting `historian.language`; anything unknown (hand-edited settings) counts as `auto`. */
export function parseLanguageSetting(value: unknown): LanguageSetting {
  return isLanguage(value) ? value : 'auto';
}

/** Primary part of a language tag: `de` of `de-AT`. */
function primary(tag: string): string {
  return tag.toLowerCase().split(/[-_]/, 1)[0] ?? '';
}

/**
 * The language of the texts: the chosen one, else the one of `preferred` (a tag like `de-AT`),
 * else English.
 */
export function chooseLanguage(setting: LanguageSetting, preferred: string): Language {
  if (setting !== 'auto') {
    return setting;
  }
  const exact = preferred.toLowerCase();
  const tag = isLanguage(exact) ? exact : primary(preferred);
  return isLanguage(tag) ? tag : DEFAULT_LANGUAGE;
}

/**
 * Locale of dates and relative times. Without a chosen language `undefined`: that of the page, as
 * for every `Intl` call. A chosen one takes the regional form that the user prefers (`en-GB`), if
 * `preferred` has one.
 */
export function dateLocale(
  chosen: Language | undefined,
  preferred: readonly string[],
): string | undefined {
  return chosen && (preferred.find((tag) => primary(tag) === chosen) ?? chosen);
}
