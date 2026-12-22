import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Text, Translation } from '../../src/shared/l10n/catalog';
import { en } from '../../src/shared/l10n/en';
import {
  chooseLanguage,
  currentLanguage,
  dateLocale,
  LANGUAGES,
  listOf,
  parseLanguageSetting,
  setLanguage,
  t,
  type Language,
  type TextKey,
} from '../../src/shared/l10n';

const ENGLISH: Readonly<Record<string, Text>> = en;
const TAGS = Object.keys(LANGUAGES) as Language[];
const TRANSLATIONS = TAGS.filter((tag) => tag !== 'en');

afterEach(() => setLanguage('en'));

function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? ''))].sort();
}

/** The placeholders of every form; `count` is optional in a plural form ("one commit"). */
function forms(text: Text): string[][] {
  return typeof text === 'string'
    ? [placeholders(text)]
    : Object.values(text).map((form) => placeholders(form).filter((name) => name !== 'count'));
}

describe('t', () => {
  it('starts in English', () => {
    expect(currentLanguage()).toBe('en');
    expect(t('toolbar.refresh')).toBe('Refresh');
  });

  it('uses the chosen language', () => {
    setLanguage('de');
    expect(t('toolbar.refresh')).toBe('Aktualisieren');
    expect(t('open.folderMissing', { path: '/x' })).toBe('Der Ordner „/x“ existiert nicht.');
  });

  it('chooses the plural form', () => {
    const texts = () => [0, 1, 2].map((count) => t('status.commits', { count }));
    expect(texts()).toEqual(['0 commits', '1 commit', '2 commits']);
    setLanguage('de');
    expect(texts()).toEqual(['0 Commits', '1 Commit', '2 Commits']);
  });

  it('inserts values literally', () => {
    for (const path of ['{repo}', '$&', '$1', '<b>&amp;</b>', '{path}', '\\n']) {
      expect(t('open.outsideRepository', { path, repo: 'R' })).toBe(
        `"${path}" is outside the repository "R".`,
      );
    }
  });

  it('takes a missing text from English, with the English plural', () => {
    const texts = LANGUAGES.de.texts as Record<string, Text | undefined>;
    const complete = { ...texts };
    delete texts['status.commits'];
    delete texts['toolbar.refresh'];
    try {
      setLanguage('de');
      expect(t('toolbar.refresh')).toBe('Refresh');
      expect(t('status.commits', { count: 1 })).toBe('1 commit');
    } finally {
      Object.assign(texts, complete);
    }
  });

  it('checks keys and values at compile time', () => {
    const wrong = (): void => {
      // @ts-expect-error unknown key
      t('toolbar.unknown');
      // @ts-expect-error missing values
      t('open.folderMissing');
      // @ts-expect-error missing value
      t('open.outsideRepository', { path: '' });
      // @ts-expect-error misspelled placeholder
      t('open.folderMissing', { pat: '' });
      // @ts-expect-error a text without placeholders takes no values
      t('toolbar.refresh', { path: '' });
      // @ts-expect-error `count` is a number
      t('status.commits', { count: '1' });
      // @ts-expect-error unknown key in a translation
      const unknown: Translation = { 'toolbar.unknown': '' };
      // @ts-expect-error a text with plural forms needs them in every language
      const plural: Translation = { 'status.commits': '' };
      void [unknown, plural];
    };
    expect(wrong).toBeTypeOf('function');
    // A key may be built from a value.
    const field = 'author' as 'message' | 'author';
    expect(t(`toolbar.searchField.${field}`)).toBe('Author');
  });

  it('joins names to a list', () => {
    expect([[], ['a'], ['a', 'b'], ['a', 'b', 'c']].map(listOf)).toEqual([
      '',
      'a',
      'a and b',
      'a, b and c',
    ]);
    setLanguage('de');
    expect(listOf(['a', 'b', 'c'])).toBe('a, b und c');
  });
});

describe('choice of the language', () => {
  it('accepts only known values of the setting', () => {
    expect(['auto', 'en', 'de'].map(parseLanguageSetting)).toEqual(['auto', 'en', 'de']);
    for (const value of [undefined, null, 1, '', 'DE', 'xx', 'constructor', ['de']]) {
      expect(parseLanguageSetting(value)).toBe('auto');
    }
  });

  it('follows the given language with "auto"', () => {
    expect(
      ['de', 'de-AT', 'DE_ch', 'en', 'en-GB'].map((tag) => chooseLanguage('auto', tag)),
    ).toEqual(['de', 'de', 'de', 'en', 'en']);
    for (const tag of ['', 'xx', 'xx-de', 'constructor', 'den', '-de']) {
      expect(chooseLanguage('auto', tag)).toBe('en');
    }
  });

  it('prefers the chosen language', () => {
    expect(chooseLanguage('de', 'en')).toBe('de');
    expect(chooseLanguage('en', 'de')).toBe('en');
  });

  it('leaves the dates to the page unless a language is chosen', () => {
    expect(dateLocale(undefined, ['de-DE'])).toBeUndefined();
    expect(dateLocale('en', ['de-DE', 'en-GB', 'en-US'])).toBe('en-GB');
    expect(dateLocale('de', ['en-US'])).toBe('de');
    expect(dateLocale('de', [])).toBe('de');
  });
});

describe('texts of all languages', () => {
  it.each(TAGS)('%s: is a language tag in lower case that Intl knows', (tag) => {
    expect(tag).toBe(tag.toLowerCase());
    expect(Intl.PluralRules.supportedLocalesOf(tag)).toHaveLength(1);
  });

  it.each(TRANSLATIONS)('%s: has every text and no other', (tag) => {
    const texts = LANGUAGES[tag].texts;
    expect(Object.keys(ENGLISH).filter((key) => !Object.hasOwn(texts, key))).toEqual([]);
    expect(Object.keys(texts).filter((key) => !Object.hasOwn(ENGLISH, key))).toEqual([]);
  });

  it.each(TRANSLATIONS)('%s: has the placeholders of the English texts', (tag) => {
    const texts: Translation = LANGUAGES[tag].texts;
    for (const [key, english] of Object.entries(ENGLISH)) {
      const text = texts[key as TextKey];
      const expected = forms(english)[0];
      for (const names of text === undefined ? [] : forms(text)) {
        expect(names, key).toEqual(expected);
      }
      // The form for many shows the number wherever the English one does.
      if (typeof english !== 'string' && typeof text === 'object') {
        expect(placeholders(text.other), key).toEqual(placeholders(english.other));
      }
    }
  });

  it.each(TAGS)('%s: has exactly the plural forms of the language', (tag) => {
    const categories = [...new Intl.PluralRules(tag).resolvedOptions().pluralCategories].sort();
    for (const [key, text] of Object.entries<Text>(LANGUAGES[tag].texts)) {
      if (typeof text !== 'string') {
        expect(Object.keys(text).sort(), key).toEqual(categories);
      }
    }
  });

  it.each(TAGS)('%s: has no empty text, stray brace or markup', (tag) => {
    for (const [key, text] of Object.entries<Text>(LANGUAGES[tag].texts)) {
      const variants = typeof text === 'string' ? [text] : Object.values(text);
      for (const variant of variants) {
        expect(variant.trim(), key).not.toBe('');
        expect(variant.replace(/\{\w+\}/g, ''), key).not.toMatch(/[{}]/);
        expect(variant, key).not.toMatch(/&\w+;|<\/?(?:a|b|i|br|em|p|strong)\b/);
      }
    }
  });

  it('has the same placeholders in all English plural forms', () => {
    for (const [key, text] of Object.entries(ENGLISH)) {
      const [first, ...others] = forms(text);
      others.forEach((names) => expect(names, key).toEqual(first));
    }
  });
});

describe('manifest', () => {
  const read = (file: string): Record<string, unknown> =>
    JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const manifest = read('package.json');
  const nlsFile = (tag: string): string =>
    tag === 'en' ? 'package.nls.json' : `package.nls.${tag}.json`;

  /** All strings with the path of property names that leads to them. */
  function strings(value: unknown, path: string[] = []): [string[], string][] {
    if (typeof value === 'string') {
      return [[path, value]];
    }
    return typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([key, child]) => strings(child, [...path, key]))
      : [];
  }
  const all = strings(manifest);
  const used = new Set(all.flatMap(([, text]) => /^%(.+)%$/.exec(text)?.[1] ?? []));

  it('has a file for every language and no other', () => {
    const files = readdirSync('.').filter((name) => /^package\.nls\..*json$/.test(name));
    expect(files.sort()).toEqual(TAGS.map(nlsFile).sort());
  });

  it.each(TAGS)('%s: has exactly the texts of package.json', (tag) => {
    expect(existsSync(nlsFile(tag))).toBe(true);
    const texts = read(nlsFile(tag));
    expect(Object.keys(texts).sort()).toEqual([...used].sort());
    for (const [key, text] of Object.entries(texts)) {
      expect(text, key).toBeTypeOf('string');
      expect((text as string).trim(), key).not.toBe('');
    }
  });

  it.each(TRANSLATIONS)('%s: keeps the command links', (tag) => {
    const links = (texts: Record<string, unknown>) =>
      Object.entries(texts).map(([key, text]) => [key, String(text).match(/\(command:[^)]*\)/g)]);
    expect(links(read(nlsFile(tag)))).toEqual(links(read(nlsFile('en'))));
  });

  it('has no text of its own, except names', () => {
    const TEXT_FIELDS =
      /^(?:title|description|markdownDescription|deprecationMessage|errorMessage|name|label|contents|category)$/;
    const LISTS = /^(?:enumDescriptions|enumItemLabels|markdownEnumDescriptions)$/;
    const literal = all
      .filter(([path]) => path[0] === 'contributes' || path[0] === 'capabilities')
      .filter(([path]) => TEXT_FIELDS.test(path.at(-1) ?? '') || LISTS.test(path.at(-2) ?? ''))
      .map(([, text]) => text)
      .filter((text) => !/^%.+%$/.test(text));
    const names = ['Historian', ...TAGS.map((tag) => LANGUAGES[tag].name)];
    expect([...new Set(literal)].sort()).toEqual(names.sort());
    expect(manifest.description).toMatch(/^%.+%$/);
  });

  it('offers every language in the setting', () => {
    const { contributes } = manifest as {
      contributes: { configuration: { properties: Record<string, Record<string, unknown>> } };
    };
    const setting = contributes.configuration.properties['historian.language'];
    expect(setting).toMatchObject({
      default: 'auto',
      scope: 'application',
      enum: ['auto', ...TAGS],
      enumItemLabels: ['%setting.language.auto%', ...TAGS.map((tag) => LANGUAGES[tag].name)],
    });
  });
});
