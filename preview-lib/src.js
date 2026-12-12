// Entry of the KHAN Chat Preview package. Everything runs on the user's computer; nothing is sent anywhere.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.min.mjs';
import mammoth from 'mammoth/mammoth.browser.js';
import XLSX from 'xlsx/dist/xlsx.full.min.js';
import JSZip from 'jszip/dist/jszip.min.js';

const MAX_PAGES = 30, MAX_ROWS = 500, MAX_COLS = 50, MAX_SHEETS = 20, MAX_SLIDES = 100;

/** Draws the first pages of a PDF as pictures into `box`. workerUrl is the address of the PDF worker. */
async function pdf(buf, workerUrl, box) {
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  const shown = Math.min(doc.numPages, MAX_PAGES);
  for (let i = 1; i <= shown; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1.4 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    box.append(canvas);
  }
  await doc.destroy();
  return { pages: doc.numPages, shown };
}

const SAFE_URL = /^(https?:|mailto:|#|data:image\/)/i;
/** Turns a Word file into safe HTML (no scripts, no event handlers, no odd links). */
async function docx(buf) {
  const { value } = await mammoth.convertToHtml({ arrayBuffer: buf });
  const doc = new DOMParser().parseFromString(`<body>${value}</body>`, 'text/html');
  doc.querySelectorAll('script,iframe,object,embed,link,meta,style,form').forEach(n => n.remove());
  doc.querySelectorAll('*').forEach(n => {
    for (const a of [...n.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src') && !SAFE_URL.test(a.value.trim()))) n.removeAttribute(a.name);
    }
  });
  return doc.body.innerHTML;
}

/** Reads an Excel file into plain rows of text, one entry per sheet. */
function xlsx(buf) {
  const wb = XLSX.read(buf, { type: 'array', cellDates: true });
  return wb.SheetNames.slice(0, MAX_SHEETS).map(name => {
    const ws = wb.Sheets[name];
    const full = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    const part = { s: full.s, e: { r: Math.min(full.e.r, full.s.r + MAX_ROWS), c: Math.min(full.e.c, full.s.c + MAX_COLS - 1) } };
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', range: part, blankrows: true }).map(r => r.map(String));
    return { name, totalRows: full.e.r - full.s.r + 1, totalCols: full.e.c - full.s.c + 1, rows };
  });
}

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const toBase64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return btoa(s); };

/** Reads a PowerPoint file: the text and the pictures of each slide (a basic view, not the exact look). */
async function pptx(buf) {
  const zip = await JSZip.loadAsync(buf);
  const slides = Object.keys(zip.files).map(n => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n)).filter(Boolean)
    .map(m => ({ n: +m[1], path: m[0] })).sort((a, b) => a.n - b.n).slice(0, MAX_SLIDES);
  const out = [];
  for (const { n, path } of slides) {
    const xml = new DOMParser().parseFromString(await zip.file(path).async('string'), 'application/xml');
    const paragraphs = [...xml.getElementsByTagNameNS('*', 'p')]
      .map(p => [...p.getElementsByTagNameNS('*', 't')].map(t => t.textContent).join('')).filter(t => t.trim());
    const images = [];
    const relsFile = zip.file(`ppt/slides/_rels/slide${n}.xml.rels`);
    if (relsFile) {
      const rels = new DOMParser().parseFromString(await relsFile.async('string'), 'application/xml');
      for (const r of [...rels.getElementsByTagNameNS('*', 'Relationship')]) {
        if (images.length >= 4 || !/\/image$/.test(r.getAttribute('Type') || '')) continue;
        const target = (r.getAttribute('Target') || '').replace(/^\.\.\//, 'ppt/').replace(/^\//, '');
        const file = zip.file(target);
        const type = IMAGE_TYPES[target.split('.').pop().toLowerCase()];
        if (!file || !type) continue;
        const bytes = await file.async('uint8array');
        if (bytes.length < 3 * 1048576) images.push(`data:${type};base64,${toBase64(bytes)}`);
      }
    }
    out.push({ n, paragraphs, images });
  }
  return out;
}

window.KhanPreview = { version: '1.0.0', pdf, docx, xlsx, pptx, limits: { MAX_PAGES, MAX_ROWS, MAX_COLS } };
