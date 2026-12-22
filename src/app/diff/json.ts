// Colors for JSON. Monaco has them only as part of its JSON language service, which needs a worker
// of its own.
import * as monaco from 'monaco-editor/editor/editor.api.js';

monaco.languages.register({
  id: 'json',
  extensions: ['.json', '.jsonc', '.json5', '.webmanifest', '.code-workspace'],
  filenames: ['.babelrc', '.eslintrc', '.prettierrc', 'composer.lock'],
});
monaco.languages.setLanguageConfiguration('json', {
  brackets: [
    ['{', '}'],
    ['[', ']'],
  ],
});
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'type'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/[{}[\]]/, '@brackets'],
      [/\/\/.*/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
    ],
    comment: [
      [/\*\//, 'comment', '@pop'],
      [/./, 'comment'],
    ],
  },
});
