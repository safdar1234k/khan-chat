// Builds the KHAN Editor package into ./dist: editor.js and editor.css (the editor itself, with its
// icon font inside the CSS) and one small file for each background worker the editor starts.
import { build } from 'esbuild';
import { mkdirSync, rmSync, existsSync, statSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');

const common = {
  bundle: true, format: 'iife', minify: true, platform: 'browser', target: 'chrome100',
  logLevel: 'warning', loader: { '.ttf': 'dataurl' },
};
await build({ ...common, entryPoints: { editor: 'src.js' }, outdir: 'dist' });

const vs = name => `node_modules/monaco-editor/esm/vs/${name}`;
await build({
  ...common,
  entryPoints: {
    'editor.worker': vs('editor/editor.worker.js'),
    'json.worker': vs('language/json/json.worker.js'),
    'css.worker': vs('language/css/css.worker.js'),
    'html.worker': vs('language/html/html.worker.js'),
    'ts.worker': vs('language/typescript/ts.worker.js'),
  },
  outdir: 'dist',
});

const expected = ['editor.js', 'editor.css', 'editor.worker.js', 'json.worker.js', 'css.worker.js', 'html.worker.js', 'ts.worker.js'];
const missing = expected.filter(f => !existsSync(`dist/${f}`));
if (missing.length) { console.error('Missing build files: ' + missing.join(', ')); process.exit(1); }
for (const f of expected) console.log(f.padEnd(18), (statSync(`dist/${f}`).size / 1024).toFixed(0) + ' KB');
console.log('built');
