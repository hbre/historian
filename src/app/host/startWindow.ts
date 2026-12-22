// The window of a start without a repository: favorites, the last repositories and "Open Folder…".
import { invoke } from '@tauri-apps/api/core';
import type { RepositoryLists, ToStart } from '../messages';
import { pageFile } from '../pages';
import { closeView, loadView, openView, postToView } from './viewWindow';

export const START_LABEL = 'start';

export interface StartHost {
  open(repo: string): void;
  onError(error: unknown): void;
}

const lists = (): Promise<RepositoryLists> => invoke<RepositoryLists>('recent_list');

export class StartWindow {
  private isOpen = false;

  constructor(private readonly host: StartHost) {}

  /** Opens the window if there is a repository to choose; `false` if there is none. */
  async offer(): Promise<boolean> {
    const { favorites, recent } = await lists();
    if (favorites.length === 0 && recent.length === 0) {
      return false;
    }
    await openView(START_LABEL, pageFile('start'), 'Historian');
    this.isOpen = true;
    await this.post();
    return true;
  }

  /** After a log was opened. */
  async close(): Promise<void> {
    if (this.isOpen) {
      await closeView(START_LABEL);
    }
  }

  closed(): void {
    this.isOpen = false;
  }

  async reloadPage(): Promise<void> {
    if (this.isOpen) {
      await loadView(START_LABEL, pageFile('start'), 'Historian');
    }
  }

  receive(message: unknown): void {
    this.handle(message).catch((error: unknown) => this.host.onError(error));
  }

  private async handle(message: unknown): Promise<void> {
    const { type, repo, favorite } = (message ?? {}) as Record<string, unknown>;
    if (type === 'ready') {
      // Also after the page was loaded again.
      await this.post();
      return;
    }
    if (type === 'browse') {
      const picked = await invoke<string | null>('pick_folder');
      if (picked !== null) {
        this.host.open(picked);
      }
      return;
    }
    // Only a repository that the window shows.
    const { favorites, recent } = await lists();
    if (typeof repo !== 'string' || ![...favorites, ...recent].includes(repo)) {
      await this.post();
    } else if (type === 'open') {
      this.host.open(repo);
    } else if (type === 'favorite') {
      await invoke('recent_favorite', { repo, favorite: favorite === true });
      await this.post();
    }
  }

  private async post(): Promise<void> {
    const message: ToStart = { type: 'repos', ...(await lists()) };
    await postToView(START_LABEL, message);
  }
}
