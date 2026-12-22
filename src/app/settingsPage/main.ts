// The settings window. Every change counts at once; the host validates, stores and applies it.
import { Channel, invoke } from '@tauri-apps/api/core';
import { chooseLanguage, LANGUAGES, setLanguage, t } from '../../shared/l10n';
import { applyAppearance, withFallback } from '../appearance';
import type { FromSettings, ToolChoices, ToSettings } from '../messages';
import { FONT_RE, LIMITS, type Settings } from '../settings';

setLanguage(chooseLanguage('auto', document.documentElement.lang));

/** Set before the page is loaded again in another language, so that the focus stays there. */
const LANGUAGE_CHANGED = 'historian.languageChanged';
let languageChanged = sessionStorage.getItem(LANGUAGE_CHANGED) !== null;
sessionStorage.removeItem(LANGUAGE_CHANGED);

type Field = HTMLInputElement | HTMLSelectElement;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id} in the settings window.`);
  }
  return element as T;
}

const notice = byId<HTMLElement>('notice');
const toolNote = byId<HTMLElement>('toolNote');
const toolSelect = byId<HTMLSelectElement>('externalDiffTool');
const languageSelect = byId<HTMLSelectElement>('language');
languageSelect.append(...Object.entries(LANGUAGES).map(([tag, { name }]) => new Option(name, tag)));
/** The ID of each field is the key of its setting. */
const fields = [...document.querySelectorAll<Field>('input, select')];

let settings: Settings | undefined;
let choices: ToolChoices | undefined;

// Messages leave one after the other: commands can overtake each other.
let sent: Promise<unknown> = invoke('view_attach', { channel: new Channel<ToSettings>(receive) });

function send(message: FromSettings): void {
  sent = sent.catch(() => undefined).then(() => invoke('view_send', { message }));
}

function renderTools(): void {
  const selected = settings?.externalDiffTool ?? '';
  const tools = choices?.tools ?? [];
  const chosen = tools.find(({ name }) => name === selected);
  const configured =
    choices === undefined
      ? t('settings.externalDiffTool.git')
      : choices.configured === undefined
        ? t('settings.externalDiffTool.git.none')
        : t('settings.externalDiffTool.git.tool', { tool: choices.configured });
  const options = [
    new Option(configured, ''),
    ...tools.map(({ name, label }) => new Option(label, name)),
  ];
  if (selected !== '' && chosen === undefined) {
    const label =
      choices === undefined
        ? selected
        : t('settings.externalDiffTool.notFound', { tool: selected });
    options.push(new Option(label, selected));
  }
  toolSelect.replaceChildren(...options);
  toolSelect.value = selected;
  toolNote.textContent =
    choices?.tools.length === 0
      ? t('settings.externalDiffTool.noneFound')
      : chosen?.filesOnly === true
        ? t('settings.externalDiffTool.filesOnly')
        : '';
}

function render(next: Settings): void {
  settings = next;
  applyAppearance(next);
  renderTools();
  for (const field of fields) {
    // Not the text that is being typed.
    if (field !== toolSelect && (field !== document.activeElement || field.tagName === 'SELECT')) {
      field.value = String(next[field.id as keyof Settings]);
      field.setCustomValidity('');
    }
  }
}

function receive(message: ToSettings): void {
  if (message.type === 'tools') {
    choices = message;
    renderTools();
    return;
  }
  render(message.settings);
  const isNew = notice.hidden && message.notice !== undefined;
  notice.textContent = message.notice ?? '';
  notice.hidden = message.notice === undefined;
  if (languageChanged) {
    languageChanged = false;
    languageSelect.focus();
  } else if (isNew) {
    toolSelect.focus();
  }
}

function isFontList(text: string): boolean {
  // The host refuses what does not match FONT_RE.
  return (
    text.trim() === '' || (FONT_RE.test(text.trim()) && withFallback(text, 'serif') !== undefined)
  );
}

/** Why a value cannot be used, in the language of the page; the texts of WebKit follow the system. */
function problem(field: Field): string {
  if (field.type === 'text') {
    return isFontList(field.value) ? '' : t('settings.badFont');
  }
  return field instanceof HTMLInputElement && !field.validity.valid
    ? t('settings.badNumber', { min: field.min, max: field.max })
    : '';
}

for (const field of fields) {
  const limits = LIMITS[field.id as keyof typeof LIMITS] as readonly [number, number] | undefined;
  if (field instanceof HTMLInputElement && limits !== undefined) {
    [field.min, field.max] = limits.map(String) as [string, string];
  }
  // Not only on `change`: that event does not come if the window is closed while a field is edited.
  field.addEventListener('input', () => {
    field.setCustomValidity('');
    field.setCustomValidity(problem(field));
    if (field.validity.valid) {
      if (field === languageSelect) {
        sessionStorage.setItem(LANGUAGE_CHANGED, 'yes');
      }
      const value = field.type === 'number' ? Number(field.value) : field.value;
      send({ type: 'change', settings: { [field.id]: value } });
    }
  });
  field.addEventListener('change', () => field.reportValidity());
}
// Enter in a field: its value was sent already.
byId<HTMLFormElement>('settings').addEventListener('submit', (event) => event.preventDefault());

send({ type: 'ready' });
