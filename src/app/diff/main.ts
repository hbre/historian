// The diff window: Monaco, the editor of VS Code, read-only. It gets both texts from the host and
// has no access to Git or files.
import { Channel, invoke } from '@tauri-apps/api/core';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/basic-languages/monaco.contribution.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
// The package does not export its icon font.
import '../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css';
import './diff.css';
import './json';
import { applyAppearance, EDITOR_FALLBACK, withFallback } from '../appearance';
import type { AppearanceMessage, DiffText, ToDiff } from '../messages';
import type { Appearance } from '../settings';
import { chooseLanguage, setLanguage, t } from '../../shared/l10n';

setLanguage(chooseLanguage('auto', document.documentElement.lang));

window.MonacoEnvironment = { getWorker: () => new Worker('editor.worker.js') };

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id} in the diff window.`);
  }
  return element as T;
}

const container = byId<HTMLElement>('editor');
const note = byId<HTMLElement>('note');
const path = byId<HTMLElement>('path');
const inline = byId<HTMLButtonElement>('inline');
const previous = byId<HTMLButtonElement>('previous');
const next = byId<HTMLButtonElement>('next');

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = (): void => monaco.editor.setTheme(dark.matches ? 'vs-dark' : 'vs');
applyTheme();
dark.addEventListener('change', applyTheme);

const OPTIONS = {
  readOnly: true,
  automaticLayout: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
} satisfies monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions;

let fonts: monaco.editor.IEditorOptions = {};
/** The editor or diff editor that is shown. */
let editor: { updateOptions(options: monaco.editor.IEditorOptions): void } | undefined;
let diff: monaco.editor.IStandaloneDiffEditor | undefined;
let shown: monaco.IDisposable[] = [];

/** The scheme keeps the two sides apart; the path selects the language. */
function createModel(side: 'left' | 'right', { path, text }: DiffText): monaco.editor.ITextModel {
  const uri = monaco.Uri.from({ scheme: side, path: `/${path}` });
  return monaco.editor.createModel(text ?? '', undefined, uri);
}

function setAppearance(appearance: Appearance): void {
  applyAppearance(appearance);
  const { editorFontFamily: family, editorFontSize: fontSize } = appearance;
  fonts = {
    fontFamily: withFallback(family, EDITOR_FALLBACK) ?? EDITOR_FALLBACK,
    fontSize,
  };
  editor?.updateOptions(fonts);
}

function show(message: Exclude<ToDiff, AppearanceMessage>): void {
  for (const item of shown) {
    item.dispose();
  }
  shown = [];
  editor = undefined;
  diff = undefined;

  const texts = message.type === 'diff' ? [message.left, message.right] : [message.document];
  const binary = texts.some(({ text }) => text === undefined);
  path.textContent = texts.at(-1)?.path ?? '';
  note.hidden = !binary;
  note.textContent = binary ? t('diffWindow.binary') : '';
  container.hidden = binary;
  for (const button of [inline, previous, next]) {
    button.hidden = binary || message.type !== 'diff';
  }
  if (binary) {
    return;
  }

  if (message.type === 'document') {
    const model = createModel('right', message.document);
    const single = monaco.editor.create(container, { ...OPTIONS, ...fonts, model });
    editor = single;
    shown = [single, model];
    return;
  }
  const original = createModel('left', message.left);
  const modified = createModel('right', message.right);
  const sides = monaco.editor.createDiffEditor(container, {
    ...OPTIONS,
    ...fonts,
    originalEditable: false,
    // Changed indentation is a change; the default hides it, and there is no button for it here.
    ignoreTrimWhitespace: false,
    renderSideBySide: inline.getAttribute('aria-pressed') !== 'true',
  });
  sides.setModel({ original, modified });
  const first = sides.onDidUpdateDiff(() => {
    first.dispose();
    sides.revealFirstDiff();
  });
  sides.focus();
  editor = sides;
  diff = sides;
  shown = [sides, original, modified];
}

inline.addEventListener('click', () => {
  const pressed = inline.getAttribute('aria-pressed') !== 'true';
  inline.setAttribute('aria-pressed', String(pressed));
  diff?.updateOptions({ renderSideBySide: !pressed });
});
previous.addEventListener('click', () => diff?.goToDiff('previous'));
next.addEventListener('click', () => diff?.goToDiff('next'));
window.addEventListener('keydown', (event) => {
  if (event.key === 'F7') {
    event.preventDefault();
    diff?.goToDiff(event.shiftKey ? 'previous' : 'next');
  }
});

function receive(message: ToDiff): void {
  if (message.type === 'appearance') {
    setAppearance(message.appearance);
  } else {
    show(message);
  }
}

// The host answers with the content, also after the page was loaded again.
void invoke('view_attach', { channel: new Channel<ToDiff>(receive) }).then(() =>
  invoke('view_send', { message: { type: 'ready' } }),
);
