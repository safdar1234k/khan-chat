// Small helpers for building the editor's screens.
export const $ = id => document.getElementById(id);

/** el('div', { className: 'x', onclick }, child, 'text') */
export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('aria-') || k === 'role') node.setAttribute(k, v);
    else node[k] = v;
  }
  node.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
  return node;
}

const PATHS = {
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  newfile: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 12v5M9.5 14.5h5"/>',
  newfolder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v5M9.5 12.5h5"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
  collapse: '<path d="M5 8h14M8 12h8M11 16h2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  files: '<path d="M14 3H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h4M4 8v12a1 1 0 0 0 1 1h9"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  play: '<path d="M7 5v14l12-7z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  panelLeft: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  panelRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>',
  panelBottom: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 14.5h17"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  code: '<path d="m8 8-5 4 5 4M16 8l5 4-5 4M14 5l-4 14"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
};
/** An inline SVG icon as a string, drawn in the current text colour. */
export const icon = (name, size = 18) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;

export function iconButton(name, title, onclick, extra = {}) {
  const b = el('button', { type: 'button', className: 'ed-ibtn', title, 'aria-label': title, onclick, ...extra });
  b.innerHTML = icon(name);
  return b;
}

/** A small floating menu next to a point. items: [label, fn, { danger, disabled }] or 'sep'. */
let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
export function popMenu(x, y, items) {
  closeMenu();
  const menu = el('div', { className: 'row-menu ed-menu', role: 'menu' }, ...items.map(it => it === 'sep'
    ? el('hr')
    : el('button', { type: 'button', role: 'menuitem', textContent: it[0], className: it[2]?.danger ? 'danger' : '', disabled: !!it[2]?.disabled, onclick: () => { closeMenu(); it[1](); } })));
  document.body.append(menu);
  menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
  openMenu = menu;
  setTimeout(() => addEventListener('pointerdown', e => { if (!menu.contains(e.target)) closeMenu(); }, { once: true, capture: true }), 0);
  return menu;
}
