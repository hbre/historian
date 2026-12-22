// Gravatar images of the authors (SPEC F20). Nothing is requested while they are off. Rows are
// created again on every render, so what is known about an address is kept here: it is hashed and
// requested once, and a row gets its image at once when the address was loaded before.

/** Size that is requested: twice the 16 CSS pixels of the image, for sharp images on any screen. */
const REQUEST_SIZE = 32;

/** URL of the image of an email address: only its SHA-256 hash leaves the page (SPEC F20.2). */
export async function avatarUrl(email: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeEmail(email));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `https://www.gravatar.com/avatar/${hash}?s=${REQUEST_SIZE}&d=identicon`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

interface Avatar {
  /** Marks the slots that wait for this image. */
  readonly id: string;
  state: 'loading' | 'loaded' | 'failed';
  /**
   * The image that did the request. It is not in the page, but keeps the picture in memory, so
   * that further images with this URL show it at once and without a request.
   */
  source?: HTMLImageElement;
}

export class Avatars {
  private on = false;
  private readonly known = new Map<string, Avatar>();
  private created = 0;

  constructor(private readonly doc: Document) {}

  get enabled(): boolean {
    return this.on;
  }

  /** Turning them off forgets everything and cancels what is still loading. */
  setEnabled(on: boolean): void {
    this.on = on;
    if (!on) {
      for (const { source } of this.known.values()) {
        source?.removeAttribute('src');
      }
      this.known.clear();
    }
  }

  /** Addresses whose image failed are requested again when they are shown next. */
  retryFailed(): void {
    for (const [email, avatar] of this.known) {
      if (avatar.state === 'failed') {
        this.known.delete(email);
      }
    }
  }

  /**
   * The place of the image, for a row or the detail area; only while the images are on. It has its
   * size from the start, and the image is added when it has arrived.
   */
  createSlot(email: string): HTMLElement {
    const slot = this.doc.createElement('span');
    slot.className = 'avatar';
    const key = normalizeEmail(email);
    if (!this.on || key === '') {
      return slot;
    }
    let avatar = this.known.get(key);
    if (avatar === undefined) {
      avatar = { id: String(++this.created), state: 'loading' };
      this.known.set(key, avatar);
      void this.load(key, avatar);
    }
    slot.dataset.avatar = avatar.id;
    if (avatar.state === 'loaded' && avatar.source !== undefined) {
      slot.appendChild(this.createImage(avatar.source.src));
    }
    return slot;
  }

  private async load(key: string, avatar: Avatar): Promise<void> {
    // Turned off (and perhaps on again) in the meantime: this answer is not wanted any more.
    const outdated = (): boolean => this.known.get(key) !== avatar;
    let url: string;
    try {
      url = await avatarUrl(key);
    } catch {
      avatar.state = 'failed';
      return;
    }
    if (outdated()) {
      return;
    }
    const source = this.createImage();
    avatar.source = source;
    source.addEventListener('load', () => {
      if (!outdated()) {
        avatar.state = 'loaded';
        this.fillSlots(avatar.id, url);
      }
    });
    source.addEventListener('error', () => {
      avatar.state = 'failed';
      avatar.source = undefined;
    });
    source.src = url;
  }

  /** Adds the image to the rows that are there now; later rows get it when they are created. */
  private fillSlots(id: string, url: string): void {
    for (const slot of this.doc.querySelectorAll(`.avatar[data-avatar="${id}"]`)) {
      if (!slot.hasChildNodes()) {
        slot.appendChild(this.createImage(url));
      }
    }
  }

  private createImage(url?: string): HTMLImageElement {
    const image = this.doc.createElement('img');
    // The name is next to it.
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    // A picture that is in memory shows in the same frame as its row.
    image.decoding = 'sync';
    if (url !== undefined) {
      image.src = url;
    }
    return image;
  }
}
