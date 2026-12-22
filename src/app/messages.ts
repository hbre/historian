// Messages of the app that the VS Code extension does not have.

/** Host → diff window. */
export type ToDiff =
  { type: 'diff'; left: DiffText; right: DiffText } | { type: 'document'; document: DiffText };

export interface DiffText {
  /** Path in the repository; its extension selects the language. */
  path: string;
  /** Missing for a binary file. */
  text?: string;
}

/** Rust → host window (`HostEvent` in src-tauri/src/views.rs). */
export type HostEvent =
  | { type: 'launch'; cwd: string; args: string[] }
  | { type: 'message'; label: string; message: unknown }
  | { type: 'closed'; label: string }
  | { type: 'changeTrust'; label: string };
