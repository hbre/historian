// The settings of the app in the host: read once at the start, stored after every change.
import { invoke } from '@tauri-apps/api/core';
import { DEFAULTS, parseSettings, type Settings } from '../settings';

export class SettingsStore {
  private values: Settings = { ...DEFAULTS };
  private stored: Promise<unknown> = Promise.resolve();

  get current(): Readonly<Settings> {
    return this.values;
  }

  async load(): Promise<void> {
    this.values = parseSettings(await invoke('settings_get'));
  }

  /** Takes the valid values of `changes`; rejects if they could not be stored. */
  update(changes: unknown): Promise<void> {
    const settings = parseSettings(changes, this.values);
    this.values = settings;
    // One after the other: commands can overtake each other.
    const stored = this.stored
      .catch(() => undefined)
      .then(() => invoke<void>('settings_set', { settings }));
    this.stored = stored;
    return stored;
  }
}
