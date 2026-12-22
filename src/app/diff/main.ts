// The diff window: Monaco, the editor of VS Code, read-only. It gets both texts from the host and
// has no access to Git or files.
import { Channel, invoke } from '@tauri-apps/api/core';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/basic-languages/monaco.contribution.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
// The package does not export its icon font.
import '../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css';
import './diff.css';
import type { DiffText, ToDiff } from '../messages';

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

let diff: monaco.editor.IStandaloneDiffEditor | undefined;
let shown: monaco.IDisposable[] = [];

/** The scheme keeps the two sides apart; the path selects the language. */
function createModel(side: 'left' | 'right', { path, text }: DiffText): monaco.editor.ITextModel {
  const uri = monaco.Uri.from({ scheme: side, path: `/${path}` });
  return monaco.editor.createModel(text ?? '', undefined, uri);
}

function show(message: ToDiff): void {
  for (const item of shown) {
    item.dispose();
  }
  shown = [];
  diff = undefined;

  const texts = message.type === 'diff' ? [message.left, message.right] : [message.document];
  const binary = texts.some(({ text }) => text === undefined);
  path.textContent = texts.at(-1)?.path ?? '';
  note.hidden = !binary;
  note.textContent = binary ? 'This is a binary file; it cannot be shown as text.' : '';
  container.hidden = binary;
  for (const button of [inline, previous, next]) {
    button.hidden = binary || message.type !== 'diff';
  }
  if (binary) {
    return;
  }

  if (message.type === 'document') {
    const model = createModel('right', message.document);
    shown = [monaco.editor.create(container, { ...OPTIONS, model }), model];
    return;
  }
  const original = createModel('left', message.left);
  const modified = createModel('right', message.right);
  const editor = monaco.editor.createDiffEditor(container, {
    ...OPTIONS,
    originalEditable: false,
    renderSideBySide: inline.getAttribute('aria-pressed') !== 'true',
  });
  editor.setModel({ original, modified });
  const first = editor.onDidUpdateDiff(() => {
    first.dispose();
    editor.revealFirstDiff();
  });
  editor.focus();
  diff = editor;
  shown = [editor, original, modified];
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

void invoke('view_attach', { channel: new Channel<ToDiff>(show) });
