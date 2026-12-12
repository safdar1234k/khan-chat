import { build } from 'esbuild';
import { mkdirSync, copyFileSync, rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
await build({
  entryPoints: ['src.js'], outfile: 'dist/preview.js', bundle: true, format: 'iife', minify: true, platform: 'browser', target: 'chrome100',
  external: ['canvas', 'fs', 'path', 'http', 'https', 'url', 'zlib', 'stream', 'crypto', 'os', 'child_process', 'node:*'],
  logLevel: 'warning',
});
copyFileSync('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'dist/pdf.worker.js');
console.log('built');
