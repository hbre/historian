// The settings window. Every change counts at once; the host validates, stores and applies it.
import { Channel, invoke } from '@tauri-apps/api/core';
import { applyAppearance, withFallback } from '../appearance';
import type { FromSettings, ToolChoices, ToSettings } from '../messages';
import { FONT_RE, LIMITS, type Settings } from '../settings';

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
  const options = [
    new Option(
      choices === undefined
        ? 'From the Git configuration'
        : `From the Git configuration (${choices.configured ?? 'none'})`,
      '',
    ),
    ...tools.map(({ name, label }) => new Option(label, name)),
  ];
  if (selected !== '' && chosen === undefined) {
    options.push(
      new Option(choices === undefined ? selected : `${selected} (not found)`, selected),
    );
  }
  toolSelect.replaceChildren(...options);
  toolSelect.value = selected;
  toolNote.textContent =
    choices?.tools.length === 0
      ? 'No diff tool was found on this computer.'
      : chosen?.filesOnly === true
        ? 'Compares single files, not entire commits.'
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
  if (isNew) {
    toolSelect.focus();
  }
}

function isFontList(text: string): boolean {
  // The host refuses what does not match FONT_RE.
  return (
    text.trim() === '' || (FONT_RE.test(text.trim()) && withFallback(text, 'serif') !== undefined)
  );
}

for (const field of fields) {
  const limits = LIMITS[field.id as keyof typeof LIMITS] as readonly [number, number] | undefined;
  if (field instanceof HTMLInputElement && limits !== undefined) {
    [field.min, field.max] = limits.map(String) as [string, string];
  }
  // Not only on `change`: that event does not come if the window is closed while a field is edited.
  field.addEventListener('input', () => {
    if (field.type === 'text') {
      field.setCustomValidity(isFontList(field.value) ? '' : 'Font names, separated by commas');
    }
    if (field.validity.valid) {
      const value = field.type === 'number' ? Number(field.value) : field.value;
      send({ type: 'change', settings: { [field.id]: value } });
    }
  });
  field.addEventListener('change', () => field.reportValidity());
}
// Enter in a field: its value was sent already.
byId<HTMLFormElement>('settings').addEventListener('submit', (event) => event.preventDefault());

send({ type: 'ready' });
