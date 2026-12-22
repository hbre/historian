// The start window. It only names what the user chose; the host checks it.
import { Channel, invoke } from '@tauri-apps/api/core';
import { chooseLanguage, setLanguage, t } from '../../shared/l10n';
import type { FromStart, ToStart } from '../messages';

setLanguage(chooseLanguage('auto', document.documentElement.lang));

// Messages leave one after the other: commands can overtake each other.
let sent: Promise<unknown> = invoke('view_attach', { channel: new Channel<ToStart>(render) });

function send(message: FromStart): void {
  sent = sent.catch(() => undefined).then(() => invoke('view_send', { message }));
}

function button(className: string, onClick: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.addEventListener('click', onClick);
  return element;
}

/** Folder names are text from outside: only `textContent`. */
function entry(repo: string, favorite: boolean): HTMLLIElement {
  const open = button('open', () => send({ type: 'open', repo }));
  const path = document.createElement('span');
  path.className = 'path';
  path.textContent = repo;
  open.title = repo;
  open.append(repo.split(/[\\/]/).filter(Boolean).at(-1) ?? repo, path);
  const star = button('star', () => send({ type: 'favorite', repo, favorite: !favorite }));
  star.textContent = favorite ? '★' : '☆';
  star.title = t(favorite ? 'start.favorite.remove' : 'start.favorite.add');
  star.setAttribute('aria-label', star.title);
  star.setAttribute('aria-pressed', String(favorite));
  const item = document.createElement('li');
  item.append(open, star);
  return item;
}

function render(message: ToStart): void {
  for (const id of ['favorites', 'recent'] as const) {
    const section = document.getElementById(id);
    section
      ?.querySelector('ul')
      ?.replaceChildren(...message[id].map((repo) => entry(repo, id === 'favorites')));
    section?.toggleAttribute('hidden', message[id].length === 0);
  }
}

document.getElementById('browse')?.addEventListener('click', () => send({ type: 'browse' }));
send({ type: 'ready' });
