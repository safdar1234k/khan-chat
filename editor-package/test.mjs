// Opens the built package in a real browser the way the app loads it (editor.js, editor.css and
// every worker from blob: addresses) and checks the editor really works, including its workers.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
const server = createServer((req, res) => {
  const f = (req.url === '/' ? '/index.html' : req.url).split('?')[0];
  const path = f === '/index.html' ? 'test.html' : 'dist' + f;
  if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.slice(path.lastIndexOf('.'))] || 'application/octet-stream' });
  res.end(readFileSync(path));
}).listen(8766);
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('http://localhost:8766/');
const r = await page.evaluate(async () => {
  const blob = async (name, type) => URL.createObjectURL(new Blob([await (await fetch('/' + name)).arrayBuffer()], { type }));
  const css = await (await fetch('/editor.css')).text();
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
  const workers = {};
  for (const [k, f] of [['editor', 'editor.worker.js'], ['json', 'json.worker.js'], ['css', 'css.worker.js'], ['html', 'html.worker.js'], ['ts', 'ts.worker.js']]) workers[k] = await blob(f, 'text/javascript');
  const script = Object.assign(document.createElement('script'), { src: await blob('editor.js', 'text/javascript') });
  await new Promise((ok, no) => { script.onload = ok; script.onerror = () => no(new Error('editor.js did not load')); document.head.append(script); });
  const out = {};
  const wait = (fn, ms = 20000) => new Promise((ok, no) => { const t0 = Date.now(); const tick = () => { const v = fn(); if (v) ok(v); else if (Date.now() - t0 > ms) no(new Error('timed out')); else setTimeout(tick, 100); }; tick(); });
  const ed = window.KhanEditor.create(document.getElementById('host'), { workers, dark: false });
  const changes = [];
  ed.on('change', (p, d) => changes.push([p, d]));
  ed.open('src/a.js', 'const x = ;\n');
  ed.open('data/b.json', '{"a": }');
  ed.open('c.py', 'print("hi")\n');
  out.langs = [ed.language('src/a.js'), ed.language('data/b.json'), ed.language('c.py')];
  out.paths = ed.paths();
  ed.activate('src/a.js');
  // the workers must start and report the syntax errors
  out.jsMarkers = (await wait(() => { const m = ed.markers().filter(x => x.path === 'src/a.js'); return m.length ? m : null; })).length;
  out.jsonMarkers = (await wait(() => { const m = ed.markers().filter(x => x.path === 'data/b.json'); return m.length ? m : null; })).length;
  // editing, dirty state and saving
  out.cleanAtStart = !ed.isDirty('src/a.js');
  ed.setText('src/a.js', 'const x = 1;\n');
  out.dirty = ed.isDirty('src/a.js');
  ed.markSaved('src/a.js');
  out.cleanAfterSave = !ed.isDirty('src/a.js');
  out.text = ed.getText('src/a.js');
  ed.rename('c.py', 'd/c2.py');
  out.renamed = ed.has('d/c2.py') && !ed.has('c.py');
  ed.replaceLines('src/a.js', 1, 1, 'const y = 2;');
  out.replaced = ed.getText('src/a.js').startsWith('const y = 2;');
  const sel = ed.selection();
  out.selection = !!sel && sel.path === 'src/a.js';
  // the diff view
  const host2 = document.createElement('div'); host2.style.cssText = 'width:800px;height:300px'; document.body.append(host2);
  const diff = ed.diff(host2, { path: 'a.js', original: 'one\ntwo\n', modified: 'one\nTWO\nthree\n' });
  out.diffText = diff.getModified();
  await wait(() => diff.changes() > 0, 10000).catch(() => {});
  out.diffChanges = diff.changes();
  diff.dispose();
  ed.setTheme({ dark: true, background: '#101a18', foreground: '#e8eeec', line: '#26403a' });
  ed.setOptions({ fontSize: 16, tabSize: 4, wordWrap: true, minimap: false });
  ed.close('data/b.json');
  out.closed = !ed.has('data/b.json');
  out.changeEvents = changes.length;
  return out;
});
await browser.close(); server.close();
const fail = [];
if (r.langs.join() !== 'javascript,json,python') fail.push('languages ' + r.langs);
if (r.paths.length !== 3) fail.push('paths ' + r.paths);
if (!(r.jsMarkers > 0)) fail.push('no JavaScript error was reported (the TypeScript worker may not have started)');
if (!(r.jsonMarkers > 0)) fail.push('no JSON error was reported (the JSON worker may not have started)');
if (!r.cleanAtStart || !r.dirty || !r.cleanAfterSave) fail.push('dirty tracking ' + JSON.stringify([r.cleanAtStart, r.dirty, r.cleanAfterSave]));
if (r.text !== 'const x = 1;\n') fail.push('text ' + JSON.stringify(r.text));
if (!r.renamed) fail.push('rename');
if (!r.replaced) fail.push('replaceLines');
if (!r.selection) fail.push('selection');
if (r.diffText !== 'one\nTWO\nthree\n') fail.push('diff text');
if (!(r.diffChanges > 0)) fail.push('diff found no changes');
if (!r.closed) fail.push('close');
if (errors.length) fail.push('browser errors: ' + errors.join(' | '));
console.log(JSON.stringify(r, null, 1));
if (fail.length) { console.error('FAILED:\n' + fail.join('\n')); process.exit(1); }
console.log('All editor package checks passed');
