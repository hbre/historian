// Build script of the standalone app (DESIGN "Standalone app"): the pages that src-tauri embeds.
// Usage: node esbuild.app.mjs [--production]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const outdir = 'dist-app';
const shim = (name) => resolve('src/app/shims', `${name}.ts`);

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  minify: production,
  format: 'iife',
  platform: 'browser',
  target: ['safari17', 'chrome123'],
  outdir,
  loader: { '.ttf': 'file' },
  logLevel: 'warning',
};

/** The pages in all languages and the texts of Rust: file name → content (src/app/buildPages.ts). */
async function pages() {
  const { outputFiles } = await esbuild.build({
    entryPoints: ['src/app/buildPages.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const code = Buffer.from(outputFiles[0].contents).toString('base64');
  const { buildPages } = await import(`data:text/javascript;base64,${code}`);
  return buildPages({
    diff: readFileSync('src/app/diff/diff.html', 'utf8'),
    settings: readFileSync('src/app/settingsPage/settings.html', 'utf8'),
    start: readFileSync('src/app/startPage/start.html', 'utf8'),
  });
}

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir);
await Promise.all([
  esbuild.build({
    ...common,
    entryPoints: { host: 'src/app/host/main.ts' },
    alias: {
      'node:child_process': shim('unavailable'),
      'node:crypto': shim('crypto'),
      'node:fs': shim('unavailable'),
      'node:fs/promises': shim('fsPromises'),
      'node:path': shim('path'),
    },
    define: { 'process.env.DISPLAY': 'undefined' },
  }),
  esbuild.build({
    ...common,
    entryPoints: {
      bridge: 'src/app/view/bridge.ts',
      log: 'src/webview/main.ts',
      diff: 'src/app/diff/main.ts',
      settings: 'src/app/settingsPage/main.ts',
      start: 'src/app/startPage/main.ts',
      'editor.worker': 'monaco-editor/editor/editor.worker.js',
    },
  }),
  pages().then((files) => {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(`${outdir}/${name}`, content);
    }
    // The texts of Monaco; in a language that it does not have, it stays English.
    for (const language of Object.keys(JSON.parse(files['native.json']))) {
      const texts = `node_modules/monaco-editor/esm/vs/nls/lang/${language}.js`;
      const target = `${outdir}/editor.${language}.js`;
      if (existsSync(texts)) {
        cpSync(texts, target);
      } else {
        writeFileSync(target, '');
      }
    }
  }),
]);
writeFileSync(
  `${outdir}/host.html`,
  '<!DOCTYPE html>\n<html lang="en"><head><meta charset="UTF-8"><title>Historian</title></head>\n<body><script src="host.js"></script></body></html>\n',
);
cpSync('src/app/settingsPage/settings.css', `${outdir}/settings.css`);
cpSync('src/app/startPage/start.css', `${outdir}/start.css`);
cpSync('src/app/view/theme.css', `${outdir}/theme.css`);
