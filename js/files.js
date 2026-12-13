// File cards and file previews: whenever the assistant makes or changes a file in the workspace,
// the reply shows a card for it. The card opens a preview and has a Save button.
import { render } from './markdown.js';

const invoke = (...a) => window.__TAURI__.core.invoke(...a);
const h = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

const CODE = 'js mjs cjs ts tsx jsx py java c h cpp hpp cs go rs rb php sh bat ps1 sql css xml yml yaml toml ini cfg lua kt swift r'.split(' ');
const IMAGES = 'png jpg jpeg gif webp bmp ico avif'.split(' ');
const MIME = {
  txt: 'text/plain', md: 'text/markdown', html: 'text/html', htm: 'text/html', svg: 'image/svg+xml', csv: 'text/csv',
  tsv: 'text/tab-separated-values', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const TEXT_KINDS = ['text', 'code', 'markdown', 'html', 'svg', 'csv', 'json'];
/** Kinds that have both a Preview and a Code view. */
export const TWO_VIEW_KINDS = ['markdown', 'html', 'svg', 'csv', 'json'];
const SHOWN_CHARS = 300000;

export function fileKind(path) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(path));
  const ext = m ? m[1].toLowerCase() : '';
  let kind = 'other', label = 'File';
  if (ext === 'md' || ext === 'markdown') [kind, label] = ['markdown', 'Markdown'];
  else if (ext === 'html' || ext === 'htm') [kind, label] = ['html', 'Web page'];
  else if (ext === 'svg') [kind, label] = ['svg', 'SVG image'];
  else if (ext === 'csv' || ext === 'tsv') [kind, label] = ['csv', 'Table'];
  else if (ext === 'json') [kind, label] = ['json', 'JSON'];
  else if (ext === 'txt' || ext === 'log') [kind, label] = ['text', 'Text'];
  else if (CODE.includes(ext)) [kind, label] = ['code', 'Code'];
  else if (IMAGES.includes(ext)) [kind, label] = ['image', 'Image'];
  else if (ext === 'pdf') [kind, label] = ['pdf', 'PDF'];
  else if (ext === 'docx' || ext === 'doc') [kind, label] = ['office', 'Word document'];
  else if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsm') [kind, label] = ['office', 'Excel spreadsheet'];
  else if (ext === 'pptx' || ext === 'ppt') [kind, label] = ['office', 'PowerPoint'];
  return { ext, kind, label, mime: MIME[ext] || 'application/octet-stream' };
}

export const fileName = path => String(path).split('/').pop();
export function fmtSize(bytes) {
  if (!(bytes >= 0)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

const ICON_FILE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>';

/** The card shown in a reply for one file. open(file) shows the preview, save(file) saves a copy. */
export function fileCard(file, { open, save, edit }) {
  const { ext, label, kind } = fileKind(file.path);
  const icon = h('span', { className: 'filecard-icon' });
  icon.innerHTML = ICON_FILE;
  const size = fmtSize(file.size);
  const main = h('button', { type: 'button', className: 'filecard-main', title: 'Open the preview', onclick: () => open(file) },
    icon,
    h('span', { className: 'filecard-text' },
      h('b', { textContent: fileName(file.path) }),
      h('small', { textContent: [label, ext && ext.toUpperCase(), size].filter(Boolean).join(' · ') })));
  const saveBtn = h('button', { type: 'button', className: 'filecard-save', textContent: 'Save', title: 'Save a copy of this file', onclick: () => save(file) });
  const editBtn = edit && ['text', 'code', 'markdown', 'html', 'svg', 'csv', 'json'].includes(kind)
    ? h('button', { type: 'button', className: 'filecard-save', textContent: 'Edit', title: 'Open in the code editor', onclick: () => edit(file) }) : null;
  return h('div', { className: 'filecard' }, main, ...(editBtn ? [editBtn] : []), saveBtn);
}

/** Loads a file's content: { text } for a file the assistant wrote, otherwise reads it from the workspace. */
export async function loadFile(file) {
  const { kind } = fileKind(file.path);
  if (file.text != null) return { text: file.text };
  const bytes = await invoke('ws_read_bytes', { root: file.root, path: file.path });
  const data = { bytes };
  if (TEXT_KINDS.includes(kind)) data.text = new TextDecoder().decode(bytes);
  return data;
}

/** Saves a copy: the browser or desktop app's own Save window decides where it goes. */
export function saveFile(file, data) {
  const { mime } = fileKind(file.path);
  const blob = new Blob([data.bytes ?? data.text ?? ''], { type: mime });
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: fileName(file.path) }).click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// The app's security policy lets pictures load only from data: addresses, so images are turned into one.
const dataUrl = (bytes, mime) => new Promise((ok, no) => {
  const reader = new FileReader();
  reader.onload = () => ok(reader.result);
  reader.onerror = () => no(reader.error);
  reader.readAsDataURL(new Blob([bytes], { type: mime }));
});

/** Converts an image to PNG so it can be put on the clipboard. */
export async function imageToPng(data, mime) {
  const img = new Image();
  img.src = await dataUrl(data.bytes, mime);
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error('The image could not be copied.'))), 'image/png'));
}

function parseCsv(text, delim, maxRows) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length && rows.length <= maxRows; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const note = (title, text) => h('div', { className: 'file-note' }, h('b', { textContent: title }), h('p', { textContent: text }));
const cut = text => (text.length > SHOWN_CHARS ? text.slice(0, SHOWN_CHARS) : text);
const cutNote = text => (text.length > SHOWN_CHARS ? [h('p', { className: 'hint', textContent: `Showing the first ${SHOWN_CHARS.toLocaleString()} characters. Save keeps the whole file.` })] : []);


// PDF, Word, Excel and PowerPoint previews come from the optional Preview package (Settings, Packages).
let previewLib = null;
async function loadPreviewLib() {
  if (previewLib) return previewLib;
  const part = async name => new Blob([await invoke('pkg_read_file', { id: 'preview', name })], { type: 'text/javascript' });
  const script = h('script', { src: URL.createObjectURL(await part('preview.js')) });
  await new Promise((ok, no) => { script.onload = ok; script.onerror = () => no(new Error('The Preview package could not be loaded. Remove it in Settings, Packages and download it again.')); document.head.append(script); });
  if (!window.KhanPreview) throw new Error('The Preview package could not be loaded. Remove it in Settings, Packages and download it again.');
  previewLib = { api: window.KhanPreview, worker: URL.createObjectURL(await part('pdf.worker.js')) };
  return previewLib;
}

function packagePreview(data, ext) {
  const box = h('div', { className: 'file-office' }, h('p', { className: 'hint', textContent: 'Loading the preview…' }));
  (async () => {
    const { api, worker } = await loadPreviewLib();
    // a copy, because the library may take over the buffer it is given and Save still needs the original
    const buf = (data.bytes instanceof ArrayBuffer ? data.bytes : new Uint8Array(data.bytes).buffer).slice(0);
    if (ext === 'pdf') {
      const pages = h('div', { className: 'file-pdf' });
      box.replaceChildren(pages);
      const r = await api.pdf(buf, worker, pages);
      if (r.pages > r.shown) pages.after(h('p', { className: 'hint', textContent: `Showing the first ${r.shown} of ${r.pages} pages. Save keeps the whole file.` }));
    } else if (ext === 'docx') {
      const html = await api.docx(buf);
      if (!html.trim()) { box.replaceChildren(note('This document is empty', 'There is no text to show.')); return; }
      const doc = h('div', { className: 'body file-md file-doc' });
      doc.innerHTML = html;
      box.replaceChildren(doc, h('p', { className: 'hint', textContent: 'A simple view of the text, pictures and tables. Save keeps the original with its exact look.' }));
    } else if (ext === 'pptx') {
      const slides = await api.pptx(buf);
      if (!slides.length) { box.replaceChildren(note('No slides found', 'This file has no slides to show.')); return; }
      box.replaceChildren(...slides.map(sl => h('div', { className: 'file-slide' },
        h('b', { textContent: `Slide ${sl.n}` }),
        ...sl.paragraphs.map(t => h('p', { textContent: t })),
        ...sl.images.map(src => h('img', { src, alt: '' })))),
      h('p', { className: 'hint', textContent: 'A basic view of each slide\'s text and pictures. Save keeps the original with its exact look.' }));
    } else {
      const sheets = await api.xlsx(buf);
      box.replaceChildren(...sheets.map(sh => {
        const [head = [], ...body] = sh.rows;
        const cut = sh.totalRows > sh.rows.length || sh.totalCols > head.length;
        return h('div', {}, h('b', { textContent: sh.name }),
          h('div', { className: 'file-table' }, h('table', {}, h('thead', {}, h('tr', {}, ...head.map(c => h('th', { textContent: c })))),
            h('tbody', {}, ...body.map(r => h('tr', {}, ...r.map(c => h('td', { textContent: c }))))))),
          ...(cut ? [h('p', { className: 'hint', textContent: `Showing the first ${sh.rows.length} rows and ${head.length} columns. Save keeps the whole file.` })] : []));
      }));
    }
  })().catch(e => box.replaceChildren(note('The preview could not be shown', String(e?.message || e))));
  return box;
}

/** The preview for every kind except web pages and SVG, which the app shows in its sandboxed frame. */
export function previewNode(file, data) {
  const { kind, label, mime, ext } = fileKind(file.path);
  const text = data.text;
  if (kind === 'image') {
    const img = h('img', { alt: fileName(file.path) });
    const box = h('div', { className: 'file-image' }, img);
    dataUrl(data.bytes, mime).then(url => { img.src = url; }, () => box.replaceChildren(note('The picture could not be shown', 'Use Save to keep a copy.')));
    return box;
  }
  if (kind === 'markdown') {
    const box = h('div', { className: 'body file-md' });
    box.innerHTML = render(cut(text));
    return h('div', {}, box, ...cutNote(text));
  }
  if (kind === 'csv') {
    const rows = parseCsv(cut(text), ext === 'tsv' ? '\t' : ',', 500);
    if (!rows.length) return note('Empty table', 'This file has no rows.');
    const head = rows[0], body = rows.slice(1, 501);
    const table = h('table', {}, h('thead', {}, h('tr', {}, ...head.map(c => h('th', { textContent: c })))),
      h('tbody', {}, ...body.map(r => h('tr', {}, ...r.map(c => h('td', { textContent: c }))))));
    return h('div', {}, h('div', { className: 'file-table' }, table),
      ...(rows.length > 501 ? [h('p', { className: 'hint', textContent: 'Showing the first 500 rows. Save keeps the whole file.' })] : cutNote(text)));
  }
  if (kind === 'json') {
    let pretty = text;
    try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* show the file as it is */ }
    return h('div', {}, h('pre', {}, h('code', { textContent: cut(pretty) })), ...cutNote(pretty));
  }
  if (TEXT_KINDS.includes(kind)) return h('div', {}, h('pre', {}, h('code', { textContent: cut(text) })), ...cutNote(text));
  if (kind === 'pdf' || ['docx', 'xlsx', 'xlsm', 'pptx'].includes(ext)) return packagePreview(data, ext);
  if (kind === 'office') return note(`${label} files in the old format cannot be previewed`, 'Only .docx, .xlsx and .pptx files can be previewed. Use Save to keep a copy and open it in Word, Excel or PowerPoint.');
  return note('No preview for this file type', 'Use Save to keep a copy.');
}

/** Lists a folder's files so a command's new and changed files can be found by comparing two lists. */
export async function snapshotFolder(root) {
  return JSON.parse(await invoke('ws_snapshot', { root }));
}
export function newFiles(before, after, root, limit = 12) {
  if (!before || !after || before.truncated || after.truncated) return [];
  const out = [];
  for (const [path, [modified, size]] of Object.entries(after.files)) {
    const old = before.files[path];
    if (!old || old[0] !== modified || old[1] !== size) out.push({ path, size, root });
  }
  return out.slice(0, limit);
}

/** The files to show cards for under one tool step. */
export function filesFor(call, result, state, resultText) {
  const out = [];
  if (call?.tool === 'write_file' && state === 'done' && call.path && !/\[The user did not approve/.test(resultText || '')) {
    const path = String(call.path).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    const content = String(call.content ?? '');
    out.push({ path, text: content, size: new TextEncoder().encode(content).length });
  }
  for (const f of result?.madeFiles || []) out.push(f);
  return out.slice(0, 12);
}
