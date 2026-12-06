// Copies the web app into ./dist for the desktop build and lets the app talk to Tauri.
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const f of ['index.html', 'sandbox.html', 'styles.css', 'manifest.webmanifest', 'js', 'icons']) cpSync(f, `dist/${f}`, { recursive: true });
const html = readFileSync('dist/index.html', 'utf8');
const patched = html.replace('connect-src https:', 'connect-src ipc: http://ipc.localhost https:');
if (patched === html) throw new Error('CSP connect-src not found');
writeFileSync('dist/index.html', patched);
console.log('dist ready');
