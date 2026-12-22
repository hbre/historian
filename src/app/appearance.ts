// Applies the font settings in a page of the app (log, diff, settings).
import type { Appearance } from './settings';

/** Fonts for what the chosen ones do not have, or if they are not installed. */
const UI_FALLBACK = "system-ui, -apple-system, 'Segoe UI', Ubuntu, sans-serif";
export const EDITOR_FALLBACK = 'ui-monospace, Menlo, Monaco, Consolas, monospace';

/** The chosen fonts and the fallback; `undefined` if nothing usable was chosen. */
export function withFallback(value: string, fallback: string): string | undefined {
  const fonts = `${value}, ${fallback}`;
  // `inherit` is only refused in a list.
  return value.trim() !== '' && CSS.supports('font-family', fonts) ? fonts : undefined;
}

/** Overrides the variables of theme.css; an empty family is its default. */
export function applyAppearance(appearance: Appearance): void {
  const { style } = document.documentElement;
  const family = (variable: string, value: string, fallback: string): void => {
    const fonts = withFallback(value, fallback);
    if (fonts === undefined) {
      style.removeProperty(variable);
    } else {
      style.setProperty(variable, fonts);
    }
  };
  family('--vscode-font-family', appearance.fontFamily, UI_FALLBACK);
  family('--vscode-editor-font-family', appearance.editorFontFamily, EDITOR_FALLBACK);
  style.setProperty('--vscode-font-size', `${appearance.fontSize}px`);
}
