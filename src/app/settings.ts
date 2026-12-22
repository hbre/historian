// The settings of the app: stored by src-tauri/src/settings.rs, changed in the settings window.
// The keys that the extension has too keep their names (src/vscode/config.ts).
import { LANGUAGES, type Language, type LanguageSetting } from '../shared/l10n';
import { DEFAULT_PAGE_SIZE } from '../vscode/config';
import { TOOL_NAME_RE } from '../vscode/toolName';

/** What the pages apply themselves; the color theme comes from the window. */
export interface Appearance {
  /** CSS font families; empty = default. */
  fontFamily: string;
  fontSize: number;
  /** Hashes and diffs. */
  editorFontFamily: string;
  /** Diffs. */
  editorFontSize: number;
}

export interface Settings extends Appearance {
  /** Of the texts; `auto`: that of the system. */
  language: LanguageSetting;
  theme: 'system' | 'light' | 'dark';
  /** Diff tool used on double-click. */
  defaultDiff: 'internal' | 'external';
  /** Tool name for `git difftool --tool=`; empty = Git configuration. */
  externalDiffTool: string;
  /** Number of commits per block. */
  pageSize: number;
}

export const DEFAULTS: Readonly<Settings> = {
  language: 'auto',
  theme: 'system',
  fontFamily: '',
  fontSize: 13,
  editorFontFamily: '',
  editorFontSize: 12,
  defaultDiff: 'internal',
  externalDiffTool: '',
  pageSize: DEFAULT_PAGE_SIZE,
};

/** The rows of the lists have a fixed height, which limits `fontSize`. */
export const LIMITS = {
  fontSize: [10, 16],
  editorFontSize: [8, 32],
  pageSize: [50, 10_000],
} as const;

const LANGUAGE_SETTINGS: readonly LanguageSetting[] = [
  'auto',
  ...(Object.keys(LANGUAGES) as Language[]),
];

/** One font: in complete quotes, or a plain name. */
const FONT = String.raw`(?: *"[^"\\\p{Cc}]*" *| *'[^'\\\p{Cc}]*' *|[\p{L}\p{N} ._-]+)`;
/** Fonts separated by commas, or nothing. An open quote would swallow the fonts added later. */
export const FONT_RE = new RegExp(`^(?=.{0,200}$)(?:${FONT}(?:,${FONT})*)?$`, 'u');

/** The settings in `raw`; what is missing or not valid is taken from `fallback`. */
export function parseSettings(raw: unknown, fallback: Readonly<Settings> = DEFAULTS): Settings {
  const values = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const oneOf = <T extends string>(key: keyof Settings, allowed: readonly T[], other: T): T =>
    allowed.find((value) => value === values[key]) ?? other;
  const text = (key: keyof Settings, pattern: RegExp, other: string): string => {
    const value = values[key];
    return typeof value === 'string' && pattern.test(value.trim()) ? value.trim() : other;
  };
  const number = (key: keyof typeof LIMITS): number => {
    const value = values[key];
    const [min, max] = LIMITS[key];
    return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max
      ? (value as number)
      : fallback[key];
  };
  return {
    language: oneOf('language', LANGUAGE_SETTINGS, fallback.language),
    theme: oneOf('theme', ['system', 'light', 'dark'], fallback.theme),
    fontFamily: text('fontFamily', FONT_RE, fallback.fontFamily),
    fontSize: number('fontSize'),
    editorFontFamily: text('editorFontFamily', FONT_RE, fallback.editorFontFamily),
    editorFontSize: number('editorFontSize'),
    defaultDiff: oneOf('defaultDiff', ['internal', 'external'], fallback.defaultDiff),
    externalDiffTool:
      values.externalDiffTool === ''
        ? ''
        : text('externalDiffTool', TOOL_NAME_RE, fallback.externalDiffTool),
    pageSize: number('pageSize'),
  };
}
