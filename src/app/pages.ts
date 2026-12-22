// The files of the pages in dist-app/, one per language (written by esbuild.app.mjs).
import { currentLanguage } from '../shared/l10n';

/** The file of a page in the current language: `log.html` in English, else `log.<language>.html`. */
export function pageFile(page: 'log' | 'diff' | 'settings' | 'start'): string {
  const language = currentLanguage();
  return language === 'en' ? `${page}.html` : `${page}.${language}.html`;
}
