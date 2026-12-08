// Build script: two bundles (extension host and webview).
// Aufruf: node esbuild.mjs [--watch] [--production]
import { rmSync } from 'node:fs';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

// Number of builds currently running (both bundles share the messages).
let running = 0;

/**
 * Logs the start and end of builds. The lines "[watch] build started" and
 * "[watch] build finished" are evaluated by the problemMatcher in .vscode/tasks.json;
 * they appear once per run, even if both bundles build in parallel.
 * @type {import('esbuild').Plugin}
 */
const watchLogPlugin = {
  name: 'watch-log',
  setup(build) {
    build.onStart(() => {
      if (running++ === 0 && watch) console.log('[watch] build started');
    });
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location)
          console.error(`    ${location.file}:${location.line}:${location.column + 1}:`);
      }
      if (--running === 0 && watch) console.log('[watch] build finished');
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'silent',
  plugins: [watchLogPlugin],
};

/** @type {import('esbuild').BuildOptions[]} */
const configs = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    external: ['vscode'],
  },
  {
    ...common,
    entryPoints: ['src/webview/main.ts'],
    outfile: 'dist/webview/main.js',
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
  },
];

if (watch) {
  const contexts = await Promise.all(configs.map((config) => esbuild.context(config)));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
} else {
  // Remove old artifacts (e.g. source maps from development builds).
  rmSync('dist', { recursive: true, force: true });
  try {
    await Promise.all(configs.map((config) => esbuild.build(config)));
  } catch {
    process.exit(1);
  }
}
