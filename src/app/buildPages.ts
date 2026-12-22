// Runs at build time (esbuild.app.mjs): the pages of the app and the texts of Rust in all languages.
import { en } from '../shared/l10n/en';
import { LANGUAGES, setLanguage, t, type Language, type PlainKey } from '../shared/l10n';
import { buildHtml, escapeHtml } from '../vscode/logPanel';
import { pageFile } from './pages';

function replaceOnce(text: string, from: string | RegExp, to: string): string {
  if (text.split(from).length !== 2) {
    throw new Error(`log.html: expected exactly one ${String(from)}`);
  }
  return text.replace(from, to);
}

/** The page of the log view, as the extension creates it, without the parts for VS Code. */
function logPage(): string {
  const page = buildHtml({
    cspSource: '',
    nonce: 'none',
    scriptUri: 'log.js',
    styleUri: 'log.css',
  });
  // The Content Security Policy comes from tauri.conf.json.
  const open = replaceOnce(page, /<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '');
  const themed = replaceOnce(
    open,
    '<link ',
    '<link rel="stylesheet" href="theme.css">\n<link rel="stylesheet" href="bridge.css">\n<link ',
  );
  // The buttons of the bar are not available for another reason than in VS Code.
  const reasoned = replaceOnce(
    themed,
    'class="operation-bar"',
    'class="operation-bar" data-unavailable="app"',
  );
  return replaceOnce(
    reasoned,
    '<script nonce="none" ',
    '<script src="bridge.js"></script>\n<script ',
  );
}

/** Replaces `%key%` by the text and `%language%` by the tag of the language. */
function translatePage(template: string, language: Language): string {
  return template.replace(/%([\w.]+)%/g, (_, key: string) => {
    if (key === 'language') {
      return language;
    }
    if (!Object.hasOwn(en, key)) {
      throw new Error(`Unknown text in a page: ${key}`);
    }
    return escapeHtml(t(key as PlainKey));
  });
}

/** The texts that Rust uses (src-tauri/src/texts.rs); a placeholder stays as it is. */
function nativeTexts(): Record<string, string> {
  const keys = (Object.keys(en) as PlainKey[]).filter((key) => key.startsWith('native.'));
  return Object.fromEntries(keys.map((key) => [key, t(key)]));
}

/** Content by file name. The templates are the pages with `%key%` instead of texts. */
export function buildPages(templates: {
  diff: string;
  settings: string;
  start: string;
}): Readonly<Record<string, string>> {
  const files: Record<string, string> = {};
  const native: Record<string, Record<string, string>> = {};
  for (const language of Object.keys(LANGUAGES) as Language[]) {
    setLanguage(language);
    files[pageFile('log')] = logPage();
    files[pageFile('diff')] = translatePage(templates.diff, language);
    files[pageFile('settings')] = translatePage(templates.settings, language);
    files[pageFile('start')] = translatePage(templates.start, language);
    native[language] = nativeTexts();
  }
  files['native.json'] = JSON.stringify(native);
  return files;
}
