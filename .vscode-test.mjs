// Configuration for @vscode/test-cli (npm run test:integration).
// Integration tests are added in T12 under test/integration/ and compiled to out/.
import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  version: 'stable',
  mocha: { ui: 'tdd', timeout: 20000 },
});
