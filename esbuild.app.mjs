// Build script of the standalone app (DESIGN "Standalone app"): the pages that src-tauri embeds.
// Usage: node esbuild.app.mjs [--production]
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

/** The page of the log view, as the extension creates it, without the parts for VS Code. */
async function logPage() {
  const { outputFiles } = await esbuild.build({
    entryPoints: ['src/vscode/logPanel.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const code = Buffer.from(outputFiles[0].contents).toString('base64');
  const { buildHtml } = await import(`data:text/javascript;base64,${code}`);
  const page = buildHtml({
    cspSource: '',
    nonce: 'none',
    scriptUri: 'log.js',
    styleUri: 'log.css',
  });
  const replace = (text, from, to) => {
    if (text.split(from).length !== 2) {
      throw new Error(`log.html: expected exactly one ${String(from)}`);
    }
    return text.replace(from, to);
  };
  // The Content Security Policy comes from tauri.conf.json.
  const open = replace(page, /<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '');
  const themed = replace(
    open,
    '<link ',
    '<link rel="stylesheet" href="theme.css">\n<link rel="stylesheet" href="bridge.css">\n<link ',
  );
  // The buttons of the bar are not available for another reason than in VS Code.
  const reasoned = replace(
    themed,
    'class="operation-bar"',
    'class="operation-bar" data-unavailable="in the app yet"',
  );
  return replace(reasoned, '<script nonce="none" ', '<script src="bridge.js"></script>\n<script ');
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
      'editor.worker': 'monaco-editor/editor/editor.worker.js',
    },
  }),
  logPage().then((page) => writeFileSync(`${outdir}/log.html`, page)),
]);
writeFileSync(
  `${outdir}/host.html`,
  '<!DOCTYPE html>\n<html lang="en"><head><meta charset="UTF-8"><title>Historian</title></head>\n<body><script src="host.js"></script></body></html>\n',
);
cpSync('src/app/diff/diff.html', `${outdir}/diff.html`);
for (const file of ['settings.html', 'settings.css']) {
  cpSync(`src/app/settingsPage/${file}`, `${outdir}/${file}`);
}
cpSync('src/app/view/theme.css', `${outdir}/theme.css`);
