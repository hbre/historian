// Messages of the app that the VS Code extension does not have.
import type { Appearance, Settings } from './settings';

/** Host → log and diff windows: at the start and after a change of the settings. */
export type AppearanceMessage = { type: 'appearance'; appearance: Appearance };

/** Host → diff window. */
export type ToDiff =
  | { type: 'diff'; left: DiffText; right: DiffText }
  | { type: 'document'; document: DiffText }
  | AppearanceMessage;

/** An external diff tool that can be chosen. */
export interface ToolChoice {
  /** For `git difftool --tool=`. */
  name: string;
  label: string;
  /** Cannot compare whole folders. */
  filesOnly?: boolean;
}

export interface ToolChoices {
  tools: ToolChoice[];
  /** The tool of the Git configuration, if there is one. */
  configured?: string;
}

/** Host → settings window. */
export type ToSettings =
  { type: 'settings'; settings: Settings; notice?: string } | ({ type: 'tools' } & ToolChoices);

/** Settings window → host. */
export type FromSettings = { type: 'ready' } | { type: 'change'; settings: Partial<Settings> };

/** The repositories of the start window. */
export interface RepositoryLists {
  favorites: string[];
  /** The last opened ones, without the favorites. */
  recent: string[];
}

/** Host → start window. */
export type ToStart = { type: 'repos' } & RepositoryLists;

/** Start window → host. */
export type FromStart =
  | { type: 'ready' }
  | { type: 'browse' }
  | { type: 'open'; repo: string }
  | { type: 'favorite'; repo: string; favorite: boolean };

export interface DiffText {
  /** Path in the repository; its extension selects the language. */
  path: string;
  /** Missing for a binary file. */
  text?: string;
}

/** One entry of a quick pick; a separator is the heading of the entries after it. */
export interface PickItem {
  label: string;
  description?: string;
  /** Checked at the start (`many`). */
  picked?: boolean;
  separator?: boolean;
}

/** What a log window asks the user. */
export interface QuickPick {
  title: string;
  placeholder: string;
  items: PickItem[];
  /** Any number of entries instead of one. */
  many?: boolean;
  /** The typed text can be chosen as well; this is the description of its entry. */
  typed?: string;
}

/** Host → log window; answered with `QuickPickAnswer`. */
export type QuickPickRequest = QuickPick & { type: 'quickPick'; id: number };

/** Log window → host. Neither `chosen` nor `typed`: cancelled. */
export interface QuickPickAnswer {
  type: 'quickPickAnswer';
  id: number;
  /** Positions in `items`. */
  chosen?: number[];
  typed?: string;
}

/** Longest text that a quick pick returns; the same limit as for `goTo` in `parseToHost`. */
export const MAX_TYPED = 256;

/** Rust → host window (`HostEvent` in src-tauri/src/views.rs). */
export type HostEvent =
  | { type: 'launch'; cwd: string; args: string[] }
  | { type: 'message'; label: string; message: unknown }
  | { type: 'closed'; label: string }
  | { type: 'settings' }
  | { type: 'changeTrust'; label: string | null };
