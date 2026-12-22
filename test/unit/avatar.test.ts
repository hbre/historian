import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Avatars, avatarUrl } from '../../src/webview/avatar';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const urlOf = (email: string): string =>
  `https://www.gravatar.com/avatar/${sha256(email)}?s=32&d=identicon`;

describe('avatarUrl', () => {
  it('contains the SHA-256 hash of the trimmed address in lower case', async () => {
    expect(await avatarUrl('  Ada.Lovelace@Example.COM ')).toBe(urlOf('ada.lovelace@example.com'));
    expect(await avatarUrl('test@example.com')).toContain(
      '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b',
    );
  });

  it('encodes the address as UTF-8', async () => {
    expect(await avatarUrl('jürgen@example.com')).toBe(urlOf('jürgen@example.com'));
  });
});

/** Just enough of an element for `Avatars`. */
class FakeElement {
  className = '';
  src = '';
  referrerPolicy = '';
  alt: string | undefined;
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  private readonly listeners: Record<string, () => void> = {};
  constructor(readonly name: string) {}
  appendChild(child: FakeElement): void {
    this.children.push(child);
  }
  hasChildNodes(): boolean {
    return this.children.length > 0;
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners[type] = listener;
  }
  removeAttribute(name: 'src'): void {
    this[name] = '';
  }
  emit(type: 'load' | 'error'): void {
    this.listeners[type]?.();
  }
}

/** A page whose slots are all in the document; `sources` are the images that do a request. */
function page(): { doc: Document; slots: FakeElement[]; images: FakeElement[] } {
  const slots: FakeElement[] = [];
  const images: FakeElement[] = [];
  const doc = {
    createElement(name: string) {
      const element = new FakeElement(name);
      (name === 'img' ? images : slots).push(element);
      return element;
    },
    querySelectorAll(selector: string) {
      const id = /^\.avatar\[data-avatar="(\d+)"\]$/.exec(selector)?.[1];
      return slots.filter((slot) => slot.dataset.avatar === id);
    },
  } as unknown as Document;
  return { doc, slots, images };
}

const slotOf = (avatars: Avatars, email: string): FakeElement =>
  avatars.createSlot(email) as unknown as FakeElement;

describe('Avatars', () => {
  afterEach(() => vi.restoreAllMocks());

  async function firstImage(images: FakeElement[], count = 1): Promise<FakeElement> {
    await vi.waitFor(() => expect(images.length).toBeGreaterThanOrEqual(count));
    return images[count - 1] as FakeElement;
  }

  it('hashes and requests an address once, and fills the rows that wait and later ones', async () => {
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const { doc, images } = page();
    const avatars = new Avatars(doc);
    avatars.setEnabled(true);
    const waiting = [slotOf(avatars, 'a@example.com'), slotOf(avatars, 'A@example.com ')];
    const source = await firstImage(images);
    expect(source.src).toBe(urlOf('a@example.com'));
    expect(source.referrerPolicy).toBe('no-referrer');
    expect(waiting.map((slot) => slot.children.length)).toEqual([0, 0]);

    source.emit('load');
    const later = slotOf(avatars, 'a@example.com');
    for (const slot of [...waiting, later]) {
      expect(slot.children).toHaveLength(1);
      expect(slot.children[0]).toMatchObject({
        src: urlOf('a@example.com'),
        alt: '',
        referrerPolicy: 'no-referrer',
      });
    }
    expect(digest).toHaveBeenCalledTimes(1);
  });

  it('requests a failed address again only after a refresh', async () => {
    const { doc, images } = page();
    const avatars = new Avatars(doc);
    avatars.setEnabled(true);
    slotOf(avatars, 'a@example.com');
    (await firstImage(images)).emit('error');
    const again = slotOf(avatars, 'a@example.com');
    await avatarUrl('time for the hash');
    expect(images).toHaveLength(1);
    expect(again.children).toEqual([]);

    avatars.retryFailed();
    slotOf(avatars, 'a@example.com');
    (await firstImage(images, 2)).emit('load');
    expect(slotOf(avatars, 'a@example.com').children).toHaveLength(1);
  });

  it('requests nothing once it is off, also for an address that is being hashed', async () => {
    const { doc, images } = page();
    const avatars = new Avatars(doc);
    slotOf(avatars, 'a@example.com');
    avatars.setEnabled(true);
    slotOf(avatars, 'a@example.com');
    avatars.setEnabled(false);
    slotOf(avatars, 'b@example.com');
    await avatarUrl('time for the hash');
    await new Promise((done) => setTimeout(done, 20));
    expect(images).toEqual([]);
  });

  it('cancels what is loading when it is turned off, and ignores its answer', async () => {
    const { doc, images, slots } = page();
    const avatars = new Avatars(doc);
    avatars.setEnabled(true);
    slotOf(avatars, 'a@example.com');
    const source = await firstImage(images);
    avatars.setEnabled(false);
    expect(source.src).toBe('');
    source.emit('load');
    expect(slots.flatMap((slot) => slot.children)).toEqual([]);
  });

  it('has an empty place for an author without an address', async () => {
    const { doc, images } = page();
    const avatars = new Avatars(doc);
    avatars.setEnabled(true);
    expect(slotOf(avatars, ' ')).toMatchObject({ className: 'avatar', children: [] });
    await new Promise((done) => setTimeout(done, 20));
    expect(images).toEqual([]);
  });
});
