// The file explorer: the folder tree on the left of the editor, with the file actions.
import { askConfirm, askText } from '../dialogs.js';
import { el, icon, popMenu } from './dom.js';
import { norm, join, dirname, basename, isInside, moved, fileToBase64 } from './fs.js';

const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/;
const MAX_UPLOAD = 25 * 1024 * 1024;

/**
 * hooks: { open(path), renamed(from, to), removed(path, trashId), created(path, isDir), toast(text), reveal(path), copyText(text) }
 */
export function createExplorer(box, hooks) {
  let ws = null;
  const cache = new Map();      // folder path -> { entries, truncated }
  const expanded = new Set(['']);
  let selected = '';
  let activePath = '';
  let dragging = null;

  const kindOf = e => (e.dir ? 'dir' : 'file');
  const entryOf = path => cache.get(dirname(path))?.entries.find(e => e.name === basename(path));
  const isDir = path => path === '' || !!entryOf(path)?.dir;

  async function load(dir) {
    try { cache.set(dir, await ws.list(dir)); return true; }
    catch (e) { cache.delete(dir); if (dir === '') hooks.toast(String(e?.message || e)); return false; }
  }
  async function refresh(dir) {
    if (!ws) return;
    const dirs = dir === undefined ? [...expanded] : [dir];
    await Promise.all(dirs.map(d => load(d)));
    paint();
  }
  async function toggle(dir) {
    if (expanded.has(dir)) expanded.delete(dir);
    else { expanded.add(dir); if (!cache.has(dir)) await load(dir); }
    paint();
  }
  /** Expands the folders above a path so the path is visible, and selects it. */
  async function reveal(path) {
    path = norm(path);
    let dir = '';
    for (const part of dirname(path).split('/').filter(Boolean)) {
      dir = join(dir, part);
      expanded.add(dir);
      if (!cache.has(dir)) await load(dir);
    }
    selected = path;
    paint();
    box.querySelector('.ed-row.selected')?.scrollIntoView?.({ block: 'nearest' });
  }

  function validName(name) {
    if (!name || name === '.' || name === '..' || BAD_NAME.test(name)) { hooks.toast('Names cannot be empty or contain \\ / : * ? " < > |'); return false; }
    return true;
  }

  async function create(dir, isFolder) {
    const name = (await askText({ title: isFolder ? 'New folder' : 'New file', message: dir ? `In ${dir}` : 'In the workspace folder', yes: 'Create', maxLength: 120 }))?.trim();
    if (!name) return;
    const parts = name.replace(/\\/g, '/').split('/').filter(Boolean);
    if (!parts.length || !parts.every(validName)) return;
    const path = join(dir, parts.join('/'));
    try {
      if ((await ws.stat(path))) { hooks.toast(`${basename(path)} already exists.`); return; }
      if (isFolder) await ws.mkdir(path); else await ws.write(path, '');
    } catch (e) { hooks.toast(String(e?.message || e)); return; }
    expanded.add(dir);
    for (let d = dirname(path); d !== dir; d = dirname(d)) expanded.add(d);
    await refresh();
    await reveal(path);
    hooks.created(path, isFolder);
  }

  async function rename(path) {
    const name = (await askText({ title: 'Rename', value: basename(path), yes: 'Rename', maxLength: 120 }))?.trim();
    if (!name || name === basename(path) || !validName(name)) return;
    await move(path, join(dirname(path), name));
  }
  async function move(from, to) {
    if (from === to || isInside(to, from)) return;
    try { await ws.rename(from, to); } catch (e) { hooks.toast(String(e?.message || e)); await refresh(); return; }
    const was = expanded.has(from);
    for (const d of [...expanded]) if (isInside(d, from)) { expanded.delete(d); expanded.add(moved(d, from, to)); }
    if (was) expanded.add(to);
    for (const d of [...cache.keys()]) if (isInside(d, from)) cache.delete(d);
    await refresh(dirname(from));
    if (dirname(to) !== dirname(from)) { expanded.add(dirname(to)); await refresh(dirname(to)); }
    selected = to;
    paint();
    hooks.renamed(from, to);
  }
  async function duplicate(path) {
    const base = basename(path), dot = base.lastIndexOf('.');
    let n = 1, target;
    do {
      const label = n === 1 ? ' copy' : ` copy ${n}`;
      target = join(dirname(path), dot > 0 ? `${base.slice(0, dot)}${label}${base.slice(dot)}` : `${base}${label}`);
      n++;
    } while (await ws.stat(target));
    try { await ws.copy(path, target); } catch (e) { hooks.toast(String(e?.message || e)); return; }
    await refresh(dirname(path));
    await reveal(target);
    hooks.created(target, isDir(path));
  }
  async function remove(path) {
    const what = isDir(path) ? 'folder' : 'file';
    if (!await askConfirm({ title: `Delete ${what}?`, message: `Move “${basename(path)}” to the trash? You can bring it back with “Undo delete” in the command list (Ctrl+Shift+P).`, yes: 'Delete', danger: true })) return;
    let id;
    try { id = await ws.trash(path); } catch (e) { hooks.toast(String(e?.message || e)); return; }
    for (const d of [...expanded]) if (isInside(d, path)) expanded.delete(d);
    for (const d of [...cache.keys()]) if (isInside(d, path)) cache.delete(d);
    await refresh(dirname(path));
    hooks.removed(path, id);
  }

  async function upload(dir, files) {
    let n = 0;
    for (const file of files) {
      if (file.size > MAX_UPLOAD) { hooks.toast(`${file.name} is over 25 MB.`); continue; }
      if (!validName(file.name)) continue;
      const path = join(dir, file.name);
      try {
        if (await ws.stat(path) && !await askConfirm({ title: 'Replace file?', message: `${file.name} already exists here.`, yes: 'Replace', danger: true })) continue;
        await ws.writeBase64(path, await fileToBase64(file));
        n++;
      } catch (e) { hooks.toast(String(e?.message || e)); }
    }
    if (n) { expanded.add(dir); await refresh(); hooks.toast(`${n} ${n === 1 ? 'file' : 'files'} added`); }
  }

  function menuFor(path, x, y) {
    const dir = path === '' || isDir(path);
    const parent = dir ? path : dirname(path);
    popMenu(x, y, [
      ...(path && !dir ? [['Open', () => hooks.open(path)], 'sep'] : []),
      ['New file…', () => create(parent, false)],
      ['New folder…', () => create(parent, true)],
      ...(path ? ['sep', ['Rename…', () => rename(path)], ['Duplicate', () => duplicate(path)], ['Delete', () => remove(path), { danger: true }],
        'sep', ['Copy path', () => hooks.copyText(`${ws.root.replace(/[\\/]+$/, '')}/${path}`)], ['Copy relative path', () => hooks.copyText(path)]] : []),
      ['Show in file manager', () => hooks.reveal(path)],
      ['Refresh', () => refresh()],
    ]);
  }

  function row(path, name, e, depth) {
    const dir = e.dir;
    const open = dir && expanded.has(path);
    const chev = el('span', { className: 'ed-chev' + (open ? ' open' : '') });
    chev.innerHTML = dir ? icon('chevron', 14) : '';
    const glyph = el('span', { className: 'ed-glyph ' + (dir ? 'dir' : 'file') });
    glyph.innerHTML = icon(dir ? 'folder' : 'file', 16);
    const li = el('li', { role: 'treeitem' });
    const btn = el('button', {
      type: 'button', className: 'ed-row' + (path === selected ? ' selected' : '') + (path === activePath ? ' active' : ''),
      draggable: true, title: path, dataset: { path, kind: kindOf(e) },
    }, chev, glyph, el('span', { className: 'ed-name', textContent: name }));
    btn.style.paddingLeft = 8 + depth * 14 + 'px';
    btn.onclick = () => { selected = path; if (dir) toggle(path); else { paint(); hooks.open(path); } };
    btn.oncontextmenu = ev => { ev.preventDefault(); selected = path; paint(); menuFor(path, ev.clientX, ev.clientY); };
    btn.ondragstart = ev => { dragging = path; ev.dataTransfer.setData('text/plain', path); ev.dataTransfer.effectAllowed = 'move'; };
    btn.ondragend = () => { dragging = null; box.querySelectorAll('.dropping').forEach(n => n.classList.remove('dropping')); };
    const target = dir ? path : dirname(path);
    btn.ondragover = ev => { ev.preventDefault(); ev.stopPropagation(); ev.dataTransfer.dropEffect = dragging ? 'move' : 'copy'; btn.classList.toggle('dropping', dir); };
    btn.ondragleave = () => btn.classList.remove('dropping');
    btn.ondrop = ev => dropOn(ev, target);
    li.append(btn);
    if (open) li.append(list(path, depth + 1));
    return li;
  }
  function list(dir, depth) {
    const data = cache.get(dir);
    const ul = el('ul', { role: 'group' });
    if (!data) return ul;
    for (const e of data.entries) ul.append(row(join(dir, e.name), e.name, e, depth));
    if (data.truncated) ul.append(el('li', { className: 'hint ed-note', textContent: 'Only the first 5,000 entries are shown.' }));
    return ul;
  }
  async function dropOn(ev, dir) {
    ev.preventDefault(); ev.stopPropagation();
    box.querySelectorAll('.dropping').forEach(n => n.classList.remove('dropping'));
    if (dragging) {
      const from = dragging; dragging = null;
      if (dirname(from) !== dir) await move(from, join(dir, basename(from)));
    } else if (ev.dataTransfer.files?.length) await upload(dir, [...ev.dataTransfer.files]);
  }

  function paint() {
    if (!ws) { box.replaceChildren(); return; }
    const top = list('', 0);
    top.className = 'ed-tree';
    if (!top.children.length && cache.has('')) top.append(el('li', { className: 'hint ed-note', textContent: 'This folder is empty. Right-click to add a file.' }));
    box.replaceChildren(top);
  }

  box.addEventListener('contextmenu', ev => { if (ev.target === box || ev.target.classList?.contains('ed-tree') || ev.target.classList?.contains('ed-note')) { ev.preventDefault(); menuFor('', ev.clientX, ev.clientY); } });
  box.addEventListener('dragover', ev => { ev.preventDefault(); });
  box.addEventListener('drop', ev => dropOn(ev, ''));
  box.addEventListener('keydown', ev => {
    if (!selected) return;
    if (ev.key === 'F2') { ev.preventDefault(); rename(selected); }
    else if (ev.key === 'Delete') { ev.preventDefault(); remove(selected); }
  });

  return {
    async setRoot(api) {
      ws = api; cache.clear(); expanded.clear(); expanded.add(''); selected = '';
      if (api) { await load(''); paint(); } else paint();
    },
    refresh, reveal, create, rename, remove, duplicate, upload,
    collapseAll() { expanded.clear(); expanded.add(''); paint(); },
    setActive(path) { activePath = path || ''; paint(); },
    selectedDir() { return selected && isDir(selected) ? selected : selected ? dirname(selected) : ''; },
    /** A short text list of the folders that have been opened, for the AI's context. */
    outline(limit = 150) {
      const lines = [];
      const walk = (dir, depth) => {
        for (const e of cache.get(dir)?.entries || []) {
          if (lines.length >= limit) return;
          lines.push(`${'  '.repeat(depth)}${e.name}${e.dir ? '/' : ''}`);
          if (e.dir && expanded.has(join(dir, e.name))) walk(join(dir, e.name), depth + 1);
        }
      };
      walk('', 0);
      return lines.join('\n');
    },
    /** Every file path the explorer knows about (opened folders only). */
    knownFiles() {
      const out = [];
      for (const [dir, data] of cache) for (const e of data.entries) if (!e.dir) out.push(join(dir, e.name));
      return out;
    },
  };
}
