// Konfiguration für @vscode/test-cli (npm run test:integration).
// Integrationstests entstehen in T12 unter test/integration/ und werden nach out/ kompiliert.
import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  version: 'stable',
  mocha: { ui: 'tdd', timeout: 20000 },
});
