import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/core/**', 'src/shared/**'],
      reporter: ['text', 'lcov'],
      // No threshold yet: in T01 there is no core code.
      // From wave 1 on, ≥ 80 % applies (SPEC N4); then set `thresholds` here.
    },
  },
});
