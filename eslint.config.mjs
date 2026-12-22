// ESLint flat config with typescript-eslint.
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Forbids `vscode` imports (CLAUDE.md: core, shared and webview do not know the VS Code API). */
const noVscodeImport = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        {
          name: 'vscode',
          message: 'src/app, src/core, src/shared and src/webview must not import vscode.',
        },
      ],
    },
  ],
};

export default defineConfig(
  {
    ignores: [
      'dist/**',
      'dist-app/**',
      'src-tauri/**',
      'out/**',
      'coverage/**',
      'node_modules/**',
      '.vscode-test/**',
      '.claude/**',
    ],
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts', 'test/**/*.mjs', '*.ts', '*.mjs', 'scripts/**/*.mjs'],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ['src/app/**/*.ts', 'src/core/**/*.ts', 'src/webview/**/*.ts', 'src/shared/**/*.ts'],
    rules: noVscodeImport,
  },
);
