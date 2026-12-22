// The pages of the app and the texts of Rust, in all languages, as esbuild.app.mjs writes them.
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { buildPages } from '../../src/app/buildPages';
import { en } from '../../src/shared/l10n/en';
import { LANGUAGES, setLanguage, t, type Language } from '../../src/shared/l10n';

const TAGS = Object.keys(LANGUAGES) as Language[];
const template = (file: string): string => readFileSync(`src/app/${file}`, 'utf8');
const files = buildPages({
  diff: template('diff/diff.html'),
  settings: template('settingsPage/settings.html'),
  start: template('startPage/start.html'),
});
const native = JSON.parse(files['native.json'] ?? '') as Record<string, Record<string, string>>;
const page = (name: string, tag: Language): string =>
  files[tag === 'en' ? `${name}.html` : `${name}.${tag}.html`] ?? '';

afterAll(() => setLanguage('en'));

describe('pages of the app', () => {
  it('has one of each per language', () => {
    expect(Object.keys(files)).toHaveLength(4 * TAGS.length + 1);
  });

  it.each(TAGS)('%s: names the language and has no placeholder left', (tag) => {
    for (const name of ['log', 'diff', 'settings', 'start']) {
      expect(page(name, tag)).toContain(`<html lang="${tag}">`);
      expect(page(name, tag)).not.toMatch(/%[\w.]+%/);
    }
    expect(page('diff', tag)).toContain(`<script src="editor.${tag}.js">`);
  });

  it('has the texts of its language', () => {
    expect(page('log', 'de')).toContain('>Aktualisieren</button>');
    expect(page('settings', 'de')).toContain('<label for="language">Sprache</label>');
    expect(page('diff', 'de')).toContain('title="Eine Spalte statt zwei"');
    expect(page('settings', 'en')).toContain('<label for="language">Language</label>');
  });

  it('has no text of its own in the templates', () => {
    for (const file of ['diff/diff.html', 'settingsPage/settings.html', 'startPage/start.html']) {
      const html = template(file).replace(/<title>(?:Diff|Historian)<\/title>/, '');
      const texts = [
        ...html.matchAll(/>([^<]+)</g),
        ...html.matchAll(/ (?:title|placeholder|aria-label)="([^"]*)"/g),
      ].map((match) => match[1]?.trim() ?? '');
      expect(texts.filter((text) => !/^(?:%[\w.]+%|[↑↓]|)$/.test(text))).toEqual([]);
    }
  });

  it('refuses an unknown text', () => {
    expect(() => buildPages({ diff: '%diffWindow.gone%', settings: '', start: '' })).toThrow(
      'diffWindow.gone',
    );
  });
});

describe('texts of Rust', () => {
  const sources = readdirSync('src-tauri/src')
    .filter((file) => file.endsWith('.rs'))
    .map((file) => readFileSync(`src-tauri/src/${file}`, 'utf8'));
  const used = new Set(sources.join().match(/(?<=")native\.[\w.]+(?=")/g));

  it.each(TAGS)('%s: has exactly the texts that Rust uses', (tag) => {
    expect(Object.keys(native[tag] ?? {}).sort()).toEqual([...used].sort());
  });

  it('leaves the placeholders to Rust', () => {
    expect(native.de?.['native.file.unreadable']).toBe(
      '„{path}“ kann nicht gelesen werden: {reason}',
    );
  });

  it.each(TAGS)('%s: asks about trust with the path alone in the first line', (tag) => {
    const paragraphs = native[tag]?.['native.trust.message']?.split('\n\n') ?? [];
    // Then what Git can do, when to trust and for how long, and what is missing without it.
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[0]).toBe('{path}');
    expect(paragraphs.slice(1).join()).not.toMatch(/[{}\n]/);
  });

  it('passes a value for every placeholder', () => {
    for (const source of sources) {
      for (const [, key = '', values = ''] of source.matchAll(
        /fill\(\s*"(native\.[\w.]+)",\s*&\[([\s\S]*?)\],?\s*\)/g,
      )) {
        const text = String(en[key as keyof typeof en]);
        const names = [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
        for (const name of names) {
          // `path` alone is a variable with the pair.
          expect(values, key).toMatch(new RegExp(`\\("${name}",|^${name}\\b`));
        }
      }
    }
  });

  it.each(TAGS)('%s: names the menu entry as it is called', (tag) => {
    setLanguage(tag);
    const entry = t('native.menu.changeTrust');
    expect(t('app.changeTrust.noWindow')).toContain(entry);
    expect(t('restricted.workingTree.app')).toContain(`${t('native.menu.repository')} > ${entry}`);
  });
});
