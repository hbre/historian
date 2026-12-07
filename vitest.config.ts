import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/core/**', 'src/shared/**'],
      reporter: ['text', 'lcov'],
      // Noch kein Schwellwert: In T01 gibt es keinen Core-Code.
      // Ab Welle 1 gilt ≥ 80 % (SPEC N4), dann hier `thresholds` setzen.
    },
  },
});
