// The settings window. It never shows content of a repository, so its messages may change settings;
// they are validated all the same (`parseSettings`).
import { t, type PlainKey } from '../../shared/l10n';
import type { ToSettings } from '../messages';
import { pageFile } from '../pages';
import type { Settings } from '../settings';
import { toolChoices } from './diffTools';
import { loadView, openView, postToView } from './viewWindow';

export const SETTINGS_LABEL = 'settings';

export interface SettingsHost {
  current(): Readonly<Settings>;
  /** Stores the valid values and applies them in all windows. */
  change(changes: unknown): void;
  onError(error: unknown): void;
}

export class SettingsWindow {
  /** Why the window was opened, if not by the user. */
  private notice: PlainKey | undefined;

  constructor(private readonly host: SettingsHost) {}

  async open(notice?: PlainKey): Promise<void> {
    this.notice = notice;
    await openView(SETTINGS_LABEL, pageFile('settings'), t('settings.title'));
    await this.show();
  }

  /** For another language; the page asks for its content again (`ready`). */
  reloadPage(): Promise<void> {
    return loadView(SETTINGS_LABEL, pageFile('settings'), t('settings.title'));
  }

  closed(): void {
    this.notice = undefined;
  }

  receive(message: unknown): void {
    const { type, settings } = (message ?? {}) as { type?: unknown; settings?: unknown };
    if (type === 'ready') {
      // Also after the page was loaded again.
      this.show().catch((error: unknown) => this.host.onError(error));
    } else if (type === 'change') {
      const before = this.host.current().externalDiffTool;
      this.host.change(settings);
      if (this.host.current().externalDiffTool !== before) {
        this.notice = undefined;
      }
      this.post().catch((error: unknown) => this.host.onError(error));
    }
  }

  private async show(): Promise<void> {
    // The settings are there at once, the tools follow.
    await this.post();
    const message: ToSettings = { type: 'tools', ...(await toolChoices()) };
    await postToView(SETTINGS_LABEL, message);
  }

  private post(): Promise<unknown> {
    const message: ToSettings = {
      type: 'settings',
      settings: { ...this.host.current() },
      notice: this.notice && t(this.notice),
    };
    return postToView(SETTINGS_LABEL, message);
  }
}
