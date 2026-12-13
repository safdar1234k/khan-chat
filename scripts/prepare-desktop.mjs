// Copies the web app into ./dist for the desktop build and lets the app talk to Tauri.
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
for (const f of ['index.html', 'sandbox.html', 'styles.css', 'manifest.webmanifest', 'js', 'icons']) cpSync(f, `dist/${f}`, { recursive: true });
const html = readFileSync('dist/index.html', 'utf8');
const patched = html.replace('connect-src https:', 'connect-src ipc: http://ipc.localhost https:');
if (patched === html) throw new Error('CSP connect-src not found');
// The Preview package's scripts are loaded from blob: addresses made by the app itself.
const patched2 = patched.replace("script-src 'self';", "script-src 'self' blob:;");
if (patched2 === patched) throw new Error('CSP script-src not found');
// The Editor package starts its background workers from blob: addresses and keeps its icon font inside its CSS.
const patched3 = patched2.replace("object-src 'none';", "object-src 'none'; worker-src blob:; font-src data: blob:;");
if (patched3 === patched2) throw new Error('CSP object-src not found');
writeFileSync('dist/index.html', patched3);
console.log('dist ready');
