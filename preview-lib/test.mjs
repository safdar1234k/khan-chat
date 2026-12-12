// Opens the built package in a real browser, the way the app loads it, and checks each file kind.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
const types = { '.js': 'text/javascript', '.html': 'text/html' };
const server = createServer((req, res) => {
  const f = (req.url === '/' ? '/index.html' : req.url).split('?')[0];
  const path = f.startsWith('/fixtures/') ? '.' + f : f === '/index.html' ? 'test.html' : 'dist' + f;
  if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.slice(path.lastIndexOf('.'))] || 'application/octet-stream' });
  res.end(readFileSync(path));
}).listen(8765);
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('http://localhost:8765/');
const r = await page.evaluate(async () => {
  const get = async n => (await fetch('/fixtures/' + n)).arrayBuffer();
  const out = {};
  // load the library and the worker from blob addresses, exactly like the app does
  const lib = window.KhanPreview;
  const workerBlob = URL.createObjectURL(new Blob([await (await fetch('/pdf.worker.js')).arrayBuffer()], { type: 'text/javascript' }));
  const box = document.createElement('div'); document.body.append(box);
  out.pdf = await lib.pdf(await get('t.pdf'), workerBlob, box);
  out.pdfCanvases = box.querySelectorAll('canvas').length;
  out.pdfInk = (() => { const c = box.querySelector('canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n; })();
  out.docx = await lib.docx(await get('t.docx'));
  out.xlsx = lib.xlsx(await get('t.xlsx'));
  out.pptx = await lib.pptx(await get('t.pptx'));
  return out;
});
await browser.close(); server.close();
const fail = [];
if (r.pdf.pages !== 2 || r.pdfCanvases !== 2) fail.push('pdf pages ' + JSON.stringify(r.pdf));
if (!(r.pdfInk > 50)) fail.push('pdf page looks blank');
if (!/Hello Word/.test(r.docx) || !/<h1>/.test(r.docx)) fail.push('docx ' + r.docx);
if (r.xlsx.length !== 2 || r.xlsx[0].name !== 'Sales' || r.xlsx[0].rows[2][0] !== 'Pear, ripe' || r.xlsx[0].rows[1][1] !== '3') fail.push('xlsx ' + JSON.stringify(r.xlsx));
if (r.pptx.length !== 1 || !r.pptx[0].paragraphs.includes('Slide title') || !r.pptx[0].paragraphs.includes('First point')) fail.push('pptx ' + JSON.stringify(r.pptx));
if (errors.length) fail.push('browser errors: ' + errors.join(' | '));
console.log(JSON.stringify({ pdf: r.pdf, ink: r.pdfInk, xlsx: r.xlsx.map(s => s.name), pptx: r.pptx[0].paragraphs }, null, 1));
if (fail.length) { console.error('FAILED:\n' + fail.join('\n')); process.exit(1); }
console.log('All preview checks passed');
