// The texts of the interface in the language of the user (DESIGN "Localization"), for the core,
// the extension host, the webview and the app. English until `setLanguage` is called.
//
// Never call `t` or `listOf` while a module loads: the language is not known yet.
import type { Text, TextKey, TextValues, Translation } from './catalog';
import { en } from './en';
import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from './languages';

export type { PlainKey, TextKey } from './catalog';
export {
  chooseLanguage,
  dateLocale,
  LANGUAGES,
  parseLanguageSetting,
  type Language,
  type LanguageSetting,
} from './languages';

let current: Language = DEFAULT_LANGUAGE;

/** One per language; creating them is slow. */
const pluralRules = new Map<Language, Intl.PluralRules>();

function pluralForm(language: Language, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(language);
  if (rules === undefined) {
    rules = new Intl.PluralRules(language);
    pluralRules.set(language, rules);
  }
  return rules.select(count);
}

/** Sets the language of all texts from now on, for this process or page. */
export function setLanguage(language: Language): void {
  current = language;
}

export function currentLanguage(): Language {
  return current;
}

/**
 * The text `key` in the current language, else in English. `values` has a value for every
 * placeholder; `count` also selects the plural form. The result is plain text: it belongs in
 * `textContent` or an attribute, and has to be escaped where HTML is written.
 */
export function t<K extends TextKey>(key: K, ...[values]: TextValues<K>): string {
  const texts: Translation = LANGUAGES[current].texts;
  const translated: Text | undefined = texts[key];
  const text: Text = translated ?? en[key];
  const given: Readonly<Record<string, string | number>> = values ?? {};
  let pattern: string;
  if (typeof text === 'string') {
    pattern = text;
  } else {
    const language = translated === undefined ? DEFAULT_LANGUAGE : current;
    pattern = text[pluralForm(language, Number(given.count))] ?? text.other;
  }
  // One pass with a function: a value may itself look like a placeholder or contain `$&`.
  return pattern.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(given, name) ? String(given[name]) : placeholder,
  );
}

/** Names as part of a sentence: "a, b and c". */
export function listOf(names: readonly string[]): string {
  // British: no comma before "and".
  const locale = current === 'en' ? 'en-GB' : current;
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}
