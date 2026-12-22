// The one diff window; the next diff replaces its content.
import type { AppearanceMessage, ToDiff } from '../messages';
import { pageFile } from '../pages';
import { loadView, openView, postToView } from './viewWindow';

export const DIFF_LABEL = 'diff';

export interface DiffContent {
  title: string;
  /** The repository the content comes from, for "Change Trust…". */
  repo?: string;
  message: Exclude<ToDiff, AppearanceMessage>;
}

export class DiffWindow {
  private lastRequest = 0;
  private queue: Promise<void> = Promise.resolve();
  private content: DiffContent | undefined;
  /** The page is loaded; before that, it gets the content with its `ready`. */
  private ready = false;

  constructor(private readonly appearance: () => AppearanceMessage) {}

  get repo(): string | undefined {
    return this.content?.repo;
  }

  /** Shows what `read` returns, unless something else was requested meanwhile. */
  async show(read: () => Promise<DiffContent>): Promise<void> {
    const request = ++this.lastRequest;
    const content = await read();
    // One after the other, so that the title and the content are from the same request.
    const shown = this.queue.then(async () => {
      if (request !== this.lastRequest) {
        return;
      }
      this.content = content;
      await openView(DIFF_LABEL, pageFile('diff'), content.title);
      if (this.ready) {
        await postToView(DIFF_LABEL, content.message);
      }
    });
    this.queue = shown.catch(() => undefined);
    return shown;
  }

  /** The page was loaded, for the first time or again. */
  async loaded(): Promise<void> {
    this.ready = true;
    await postToView(DIFF_LABEL, this.appearance());
    if (this.content !== undefined) {
      await postToView(DIFF_LABEL, this.content.message);
    }
  }

  /** For another language. The title stays that of the content. */
  async reloadPage(): Promise<void> {
    this.ready = false;
    if (this.content !== undefined) {
      await loadView(DIFF_LABEL, pageFile('diff'), this.content.title);
    }
  }

  closed(): void {
    this.ready = false;
  }
}
