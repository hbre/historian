// ESLint Flat-Config mit typescript-eslint.
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Verbietet `vscode`-Importe (CLAUDE.md: core, shared und webview kennen die VS-Code-API nicht). */
const noVscodeImport = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        {
          name: 'vscode',
          message: 'src/core, src/shared und src/webview dürfen vscode nicht importieren.',
        },
      ],
    },
  ],
};

export default defineConfig(
  {
    ignores: ['dist/**', 'out/**', 'coverage/**', 'node_modules/**', '.vscode-test/**'],
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts', '*.ts', '*.mjs'],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ['src/core/**/*.ts', 'src/webview/**/*.ts', 'src/shared/**/*.ts'],
    rules: noVscodeImport,
  },
);
