// The code editor screen (desktop app only). It sits at #editor, uses the KHAN Editor package (Monaco) for the text area,
// and moves the normal chat into its right-hand panel, so the same chats, models and Usage keep working.
import { askConfirm, askChoice, askText } from '../dialogs.js';
import { $, el, icon, iconButton, popMenu, closeMenu } from './dom.js';
const VIEWS = [['files', 'files', 'Explorer (Ctrl+Shift+E)', 'Explorer'], ['search', 'search', 'Search (Ctrl+Shift+F)', 'Search'], ['run', 'play', 'Run', 'Run']];
import { workspaceApi, norm, join, dirname, basename, extname, isInside, moved, looksBinary, sizeLabel } from './fs.js';
import * as host from './host.js';
import { createExplorer } from './explorer.js';
import { createAi } from './ai.js';

const DEFAULTS = { view: 'files', side: true, chat: true, bottom: false, sideW: 260, chatW: 420, bottomH: 200, fontSize: 14, tabSize: 2, wordWrap: false, minimap: true, autosave: false, recents: [], session: null };
const RUN = { js: 'node', mjs: 'node', cjs: 'node', py: 'python', sh: 'bash', ts: 'npx tsx', rb: 'ruby', php: 'php', go: 'go run', ps1: 'powershell -File', bat: 'cmd /c' };
const SKIP_DIRS = /^(node_modules|\.git|target|dist|build|__pycache__|\.venv|\.next)$/;
const BIG_FILE = 5 * 1024 * 1024;
const CHIPS = [
  ['Explain', 'Explain what the open file does, in simple words.'],
  ['Fix problems', 'Fix the problems shown for the open file. Use edit_file.'],
  ['Add comments', 'Add short, useful comments to the open file. Do not change what the code does.'],
  ['Write tests', 'Write tests for the open file and put them in a new file next to it.'],
];

const isDesktop = () => !!window.__TAURI__?.core?.invoke;

/**
 * app: {
 *   settings(), persist(), toast(text), quick(system, user) -> Promise<string>,
 *   mount: { view, scroller, composerWrap, input, composer, main }   // existing page elements
 * }
 */
export function initEditor(app) {
  const st = { lib: null, ed: null, ws: null, root: '', saved: new Map(), open: false, built: false, index: null, trashed: [], chatHome: null };
  let explorer = null, ai = null;
  let ui = {};

  const cfg = () => { const s = app.settings(); s.editor = Object.assign({}, DEFAULTS, s.editor); return s.editor; };
  let persistTimer = 0;
  const persistSoon = () => { clearTimeout(persistTimer); persistTimer = setTimeout(() => app.persist(), 400); };
  const toast = t => app.toast(t);

  // ---------- Screens: gate (no package yet) and the editor itself ----------
  function build() {
    if (st.built) return;
    st.built = true;
    const view = app.mount.view;
    ui.gate = el('div', { id: 'ed-gate' });
    ui.side = el('div', { id: 'ed-side' });
    ui.center = el('div', { id: 'ed-center' });
    ui.chat = el('div', { id: 'ed-chat' });

    // title bar: the buttons that hide and show the panels
    ui.tbAside = iconButton('menu', 'Hide or show the KHAN Chat sidebar (chats and projects)', () => toggleAside());
    ui.cmdBox = el('button', { type: 'button', id: 'ed-cmdbox', title: 'Go to file (Ctrl+P)', onclick: () => quickOpen() });
    ui.tbSide = iconButton('panelLeft', 'Hide or show the side panel (Ctrl+B)', () => setPanel('side'));
    ui.tbBottom = iconButton('panelBottom', 'Hide or show the bottom panel (Ctrl+`)', () => setPanel('bottom'));
    ui.tbChat = iconButton('panelRight', 'Hide or show the chat (Ctrl+J)', () => setPanel('chat'));
    ui.tbClose = iconButton('close', 'Close the editor (your open files are remembered)', () => app.mount.leave());
    ui.titlebar = el('div', { id: 'ed-titlebar' }, ui.tbAside, el('span', { className: 'spacer' }), ui.cmdBox, el('span', { className: 'spacer' }),
      el('span', { className: 'ed-tb-group' }, ui.tbSide, ui.tbBottom, ui.tbChat, ui.tbClose));

    // activity bar: one icon for each side view. Clicking the open one closes the side panel.
    ui.act = {};
    ui.activity = el('div', { id: 'ed-activity', role: 'toolbar', 'aria-orientation': 'vertical', 'aria-label': 'Views' },
      ...VIEWS.map(([id, ico, title]) => (ui.act[id] = iconButton(ico, title, () => showView(id), { dataset: { view: id } }))),
      el('span', { className: 'spacer' }),
      iconButton('gear', 'Editor settings', e => settingsMenu(e)));

    // side panel views: Explorer, Search, Run
    ui.folderName = el('button', { type: 'button', className: 'ed-folder', textContent: 'No folder', onclick: e => folderMenu(e) });
    ui.tree = el('div', { className: 'ed-tree-box', tabIndex: 0 });
    ui.searchBox = buildSearch();
    ui.runInfo = el('p', { className: 'hint' });
    ui.runGo = el('button', { type: 'button', className: 'primary', textContent: 'Run', onclick: () => runActive() });
    ui.sideTitle = el('span', { className: 'ed-side-title' });
    ui.views = {
      files: el('div', { className: 'ed-view' },
        el('div', { className: 'ed-side-head' }, ui.folderName, el('span', { className: 'spacer' }),
          iconButton('newfile', 'New file', () => explorer.create(explorer.selectedDir(), false)),
          iconButton('newfolder', 'New folder', () => explorer.create(explorer.selectedDir(), true)),
          iconButton('refresh', 'Refresh', () => explorer.refresh()),
          iconButton('collapse', 'Collapse all', () => explorer.collapseAll())),
        ui.tree),
      search: ui.searchBox.root,
      run: el('div', { className: 'ed-view ed-run' }, ui.runInfo, ui.runGo,
        el('p', { className: 'hint', textContent: 'The result appears in the Output panel at the bottom. Commands run on your computer, hidden, and stop after 60 seconds.' })),
    };
    ui.side.append(el('div', { className: 'ed-side-top' }, ui.sideTitle), ...Object.values(ui.views));
    ui.body = el('div', { id: 'ed-body' }, ui.activity, ui.side, resizer('side'), ui.center, resizer('chat'), ui.chat);
    ui.app = el('div', { id: 'ed-app', hidden: true }, ui.titlebar, ui.body);
    view.append(ui.gate, ui.app);

    // center: tabs, stage, bottom panel, status
    ui.tabs = el('div', { id: 'ed-tabs', role: 'tablist' });
    ui.runBtn = iconButton('play', 'Run this file (needs the program installed)', () => runActive());
    ui.monaco = el('div', { id: 'ed-monaco' });
    ui.empty = el('div', { id: 'ed-empty' });
    ui.stage = el('div', { id: 'ed-stage' }, ui.monaco, ui.empty);
    ui.out = el('pre', { id: 'ed-output', textContent: 'Output of Run appears here.' });
    ui.problems = el('div', { id: 'ed-problems' });
    ui.btabOut = el('button', { type: 'button', textContent: 'Output', className: 'chosen', onclick: () => bottomTab('out') });
    ui.btabPro = el('button', { type: 'button', textContent: 'Problems', onclick: () => bottomTab('problems') });
    ui.bottom = el('div', { id: 'ed-bottom' },
      el('div', { className: 'ed-bottom-head' }, ui.btabOut, ui.btabPro, el('span', { className: 'spacer' }),
        iconButton('close', 'Close panel', () => setPanel('bottom', false))),
      ui.out, ui.problems);
    ui.stPath = el('span', { className: 'ed-st-path' });
    ui.stPos = el('span'); ui.stLang = el('span'); ui.stEol = el('span'); ui.stDirty = el('span');
    ui.stProb = el('button', { type: 'button', className: 'ed-st-btn', onclick: () => { setPanel('bottom', true); bottomTab('problems'); } });
    ui.stAi = el('button', { type: 'button', className: 'ed-st-btn', onclick: () => undoAi(), title: 'Undo the changes the assistant made' });
    ui.status = el('div', { id: 'ed-status' }, ui.stProb, ui.stAi, ui.stPath, el('span', { className: 'spacer' }), ui.stDirty, ui.stPos, ui.stLang, ui.stEol);
    ui.center.append(
      el('div', { id: 'ed-tabbar' }, ui.tabs, ui.runBtn),
      ui.stage, resizer('bottom'), ui.bottom, ui.status);

    // chat panel header and quick actions (the real chat is moved in by showChat)
    ui.modeSel = el('select', { 'aria-label': 'When the assistant changes files', onchange: e => { app.settings().toolsMode = e.target.value; app.persist(); } },
      el('option', { value: 'manual', textContent: 'Review each change' }), el('option', { value: 'auto', textContent: 'Apply changes automatically' }));
    ui.undoBtn = el('button', { type: 'button', textContent: 'Undo AI changes', onclick: () => undoAi() });
    ui.chatHead = el('div', { id: 'ed-chat-head' }, el('b', { textContent: 'Chat' }), el('span', { className: 'spacer' }), ui.modeSel, ui.undoBtn,
      iconButton('plus', 'New chat', () => app.mount.newChat()),
      iconButton('close', 'Close the chat panel (Ctrl+J)', () => setPanel('chat', false)));
    ui.chips = el('div', { id: 'ed-chips' }, ...CHIPS.map(([label, prompt]) => el('button', { type: 'button', textContent: label, onclick: () => sendPrompt(prompt) })));
    ui.chat.append(ui.chatHead);

    explorer = createExplorer(ui.tree, {
      open: path => openFile(path),
      toast,
      copyText: t => navigator.clipboard?.writeText(t).then(() => toast('Copied'), () => toast('Could not copy')),
      reveal: path => revealInManager(path),
      created: (path, isDir) => { st.index = null; if (!isDir) openFile(path); },
      renamed: (from, to) => onRenamed(from, to),
      removed: (path, id) => onRemoved(path, id),
    });

    ai = createAi({
      ed: () => st.ed, ws: () => st.ws, stage: () => ui.stage, toast,
      quick: app.quick,
      saved: (path, text, opts) => onWritten(path, text, opts),
      removed: path => onRemoved(path, null),
    });

    document.addEventListener('keydown', onKey, true);
    addEventListener('focus', () => { if (st.open && st.ed) syncDisk(); });
    addEventListener('beforeunload', () => { if (st.ed) remember(); });
    new MutationObserver(() => syncTheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    ui.empty.addEventListener('click', e => { const b = e.target.closest('button'); if (b?.dataset.act === 'open') folderMenu(e); });
  }

  function resizer(which) {
    const bar = el('div', { className: `ed-resizer ed-resizer-${which === 'bottom' ? 'h' : 'v'}`, dataset: { which }, role: 'separator', 'aria-orientation': which === 'bottom' ? 'horizontal' : 'vertical', tabIndex: 0 });
    bar.addEventListener('pointerdown', e => {
      e.preventDefault(); bar.setPointerCapture(e.pointerId);
      const c = cfg(), x0 = e.clientX, y0 = e.clientY, w0 = which === 'side' ? c.sideW : c.chatW, h0 = c.bottomH;
      const move = ev => {
        if (which === 'side') c.sideW = Math.max(160, Math.min(520, w0 + ev.clientX - x0));
        else if (which === 'chat') c.chatW = Math.max(280, Math.min(760, w0 - (ev.clientX - x0)));
        else c.bottomH = Math.max(80, Math.min(innerHeight - 240, h0 - (ev.clientY - y0)));
        layout();
      };
      const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); persistSoon(); st.ed?.layout(); };
      bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up);
    });
    return bar;
  }

  /** Applies the panel sizes and which panels are shown. */
  function layout() {
    if (!st.built) return;
    const c = cfg();
    if (!VIEWS.some(v => v[0] === c.view)) c.view = 'files';
    ui.app.style.setProperty('--ed-side-w', c.side ? c.sideW + 'px' : '0px');
    ui.app.style.setProperty('--ed-chat-w', c.chat ? c.chatW + 'px' : '0px');
    ui.app.style.setProperty('--ed-bottom-h', c.bottomH + 'px');
    ui.app.classList.toggle('no-side', !c.side);
    ui.app.classList.toggle('no-chat', !c.chat);
    ui.app.classList.toggle('no-bottom', !c.bottom);
    for (const [id, , , title] of VIEWS) {
      ui.views[id].hidden = id !== c.view;
      const on = c.side && id === c.view;
      ui.act[id].classList.toggle('active', on);
      ui.act[id].setAttribute('aria-pressed', String(on));
      if (id === c.view) ui.sideTitle.textContent = title;
    }
    for (const [btn, key] of [[ui.tbSide, 'side'], [ui.tbBottom, 'bottom'], [ui.tbChat, 'chat']]) {
      btn.classList.toggle('active', !!c[key]); btn.setAttribute('aria-pressed', String(!!c[key]));
    }
    const open = !app.mount.sidebarClosed?.();
    ui.tbAside.classList.toggle('active', open); ui.tbAside.setAttribute('aria-pressed', String(open));
    st.ed?.layout();
  }
  function setPanel(which, on) {
    const c = cfg();
    c[which] = on === undefined ? !c[which] : on;
    layout(); persistSoon();
    if (which === 'chat' && c.chat) app.mount.input.focus();
  }
  /** Clicking an activity icon opens its view; clicking the open one closes the side panel. */
  function showView(view) {
    const c = cfg();
    if (c.side && c.view === view) c.side = false;
    else { c.view = view; c.side = true; }
    layout(); persistSoon();
    if (c.side && view === 'search') ui.searchBox.focus();
    if (c.side && view === 'files') ui.tree.focus();
  }
  function toggleAside() { app.mount.toggleSidebar?.(); layout(); }

  function bottomTab(tab) {
    ui.btabOut.classList.toggle('chosen', tab === 'out');
    ui.btabPro.classList.toggle('chosen', tab === 'problems');
    ui.out.hidden = tab !== 'out'; ui.problems.hidden = tab !== 'problems';
    if (tab === 'problems') renderProblems();
  }

  // ---------- Entering and leaving ----------
  async function show() {
    if (st.open) return;
    st.open = true;
    build();
    document.body.classList.add('view-editor');
    app.mount.view.hidden = false;
    showChat(true);
    layout();
    ui.modeSel.value = app.settings().toolsMode === 'auto' ? 'auto' : 'manual';
    await prepare();
  }
  function hide() {
    if (!st.open) return;
    st.open = false;
    ai?.cancelReview();
    if (st.ed) remember();
    document.body.classList.remove('view-editor');
    app.mount.view.hidden = true;
    showChat(false);
  }
  const isOpen = () => st.open && !!st.ed && !!st.ws;

  /** Moves the normal chat into the editor's right panel, or back. */
  function showChat(inside) {
    const { scroller, composerWrap, main } = app.mount;
    if (inside) { ui.chat.append(ui.chips, scroller, composerWrap); }
    else { ui.chips.remove(); main.append(scroller, composerWrap); }
    app.mount.onChatMoved?.(inside);
  }

  /** Works out what to show: the desktop-only page, the download page, or the editor. */
  async function prepare() {
    if (!isDesktop()) return gate('desktop');
    const pkg = await host.installedPackage();
    if (!pkg) return gate('download');
    try {
      st.lib ||= await host.loadEditorLib();
    } catch (e) { return gate('error', e.message); }
    ui.gate.hidden = true; ui.app.hidden = false;
    if (!st.ed) {
      const c = cfg();
      st.ed = st.lib.api.create(ui.monaco, { workers: st.lib.workers, fontSize: c.fontSize, tabSize: c.tabSize, wordWrap: c.wordWrap, minimap: c.minimap });
      wireEditor();
      syncTheme();
    }
    await setFolder(app.settings().toolsFolder || '', { restore: true });
    layout();
    st.ed.layout();
  }

  function gate(kind, message) {
    ui.app.hidden = true; ui.gate.hidden = false;
    const box = el('div', { className: 'ed-gate-box' });
    box.append(el('div', { className: 'ed-gate-ico', innerHTML: icon('code', 40) }), el('h1', { textContent: 'KHAN Editor' }));
    if (kind === 'desktop') {
      box.append(el('p', { textContent: 'The code editor works in the KHAN Chat desktop app only. It edits real files on your computer, which a website is not allowed to do.' }),
        el('button', { type: 'button', className: 'primary', textContent: 'Get the desktop app', onclick: () => { location.hash = 'settings/download'; } }));
    } else if (kind === 'error') {
      box.append(el('p', { className: 'error', textContent: message }),
        el('button', { type: 'button', textContent: 'Open Settings → Packages', onclick: () => { location.hash = 'settings/packages'; } }));
    } else {
      const status = el('p', { className: 'hint', textContent: 'Checking the package list…' });
      const bar = el('progress', { max: 100, value: 0, hidden: true });
      const go = el('button', { type: 'button', className: 'primary', textContent: 'Download KHAN Editor', disabled: true });
      box.append(el('p', { textContent: 'Write and edit code here, with the assistant next to your files. The editor is an optional package, so it is not part of the installer. Download it once and it works offline.' }), status, bar, go,
        el('p', { className: 'hint', textContent: 'You can also manage it in Settings → Packages.' }));
      host.findInRegistry().then(found => {
        if (found.error) { status.textContent = found.error; return; }
        status.textContent = `Version ${found.pkg.version}${found.asset.size ? ` · ${sizeLabel(found.asset.size)}` : ''}`;
        go.disabled = false;
        go.onclick = async () => {
          go.disabled = true; bar.hidden = false; bar.removeAttribute('value'); status.textContent = 'Downloading…';
          try {
            await host.downloadPackage(found, p => { if (p != null) bar.value = p; });
            status.textContent = 'Installed.';
            st.lib = null;
            await prepare();
          } catch (e) { status.textContent = `Could not download. ${e?.message || e}`; go.disabled = false; bar.hidden = true; }
        };
      });
    }
    ui.gate.replaceChildren(box);
  }

  // ---------- Editor wiring ----------
  function wireEditor() {
    const ed = st.ed;
    ed.on('change', (path, dirty) => { renderTabs(); status(); if (dirty && cfg().autosave) autosave(path); });
    ed.on('active', path => { renderTabs(); status(); explorer.setActive(path || ''); ui.empty.hidden = !!path; if (path) explorer.reveal(path); });
    ed.on('save', path => save(path));
    ed.on('cursor', () => status());
    ed.on('markers', () => { status(); if (!ui.problems.hidden) renderProblems(); });
    ed.addAction({ id: 'khan.edit', label: 'Edit with KHAN', keys: 'alt+k', order: 1, run: () => ai.inlineEdit() });
    ed.addAction({ id: 'khan.ask', label: 'Ask KHAN about this', keys: 'alt+l', order: 2, run: () => askAbout() });
    ui.empty.hidden = false;
    renderEmpty();
  }

  function renderEmpty() {
    const row = (label, keys, fn) => el('button', { type: 'button', className: 'ed-welcome-row', onclick: fn },
      el('span', { textContent: label }), el('span', { className: 'ed-keys' }, ...keys.map(k => el('kbd', { textContent: k }))));
    const logo = el('div', { className: 'ed-watermark', innerHTML: icon('code', 220) });
    ui.empty.replaceChildren(logo, el('div', { className: 'ed-welcome' },
      ...(st.root ? [] : [el('button', { type: 'button', className: 'primary', textContent: 'Open folder…', dataset: { act: 'open' } })]),
      row('Open Chat', ['Ctrl', 'J'], () => setPanel('chat', true)),
      row('Go to File', ['Ctrl', 'P'], () => quickOpen()),
      row('Show All Commands', ['Ctrl', 'Shift', 'P'], () => commandPalette()),
      row('Edit with KHAN', ['Alt', 'K'], () => toast('Open a file, select some code, then press Alt+K.'))));
  }

  async function setFolder(root, { restore = false } = {}) {
    root = String(root || '');
    if (root === st.root && st.ws) { await syncDisk(); return; }
    if (st.ed && st.root && !await closeAll()) return false;
    st.root = root; st.index = null; st.saved.clear(); ai.clear();
    st.ws = root ? workspaceApi(root) : null;
    ui.folderName.textContent = root ? basename(root.replace(/[\\/]+$/, '')) || root : 'Open folder…';
    ui.cmdBox.textContent = root ? basename(root.replace(/[\\/]+$/, '')) || root : 'KHAN Editor';
    ui.folderName.title = root;
    await explorer.setRoot(st.ws);
    renderEmpty(); renderTabs(); status();
    if (root) {
      const c = cfg();
      c.recents = [root, ...c.recents.filter(r => r !== root)].slice(0, 8);
      persistSoon();
      if (restore && c.session?.root === root) {
        for (const p of c.session.files || []) await openFile(p, 0, { quiet: true });
        if (c.session.active && st.ed.has(c.session.active)) st.ed.activate(c.session.active);
      }
    }
    return true;
  }
  function remember() {
    const c = cfg();
    if (st.root) c.session = { root: st.root, files: st.ed.paths(), active: st.ed.active() };
    app.persist();
  }

  async function folderMenu(e) {
    const rect = e.currentTarget?.getBoundingClientRect?.() || { left: 200, bottom: 200 };
    const items = [['Choose a folder…', pickFolder]];
    const recents = cfg().recents.filter(r => r !== st.root);
    if (recents.length) items.push('sep', ...recents.map(r => [r, () => chooseFolder(r)]));
    popMenu(rect.left, rect.bottom + 4, items);
  }
  async function pickFolder() {
    try {
      const dir = await window.__TAURI__.dialog.open({ directory: true, multiple: false, title: 'Open a folder' });
      if (dir) await chooseFolder(dir);
    } catch (e) { toast(`Could not open the folder picker. ${e?.message || ''}`); }
  }
  async function chooseFolder(dir) {
    if (!await setFolder(dir)) return;
    const s = app.settings(); s.toolsFolder = dir; app.persist();
    app.mount.onFolderChanged?.(dir);
  }

  // ---------- Files and tabs ----------
  async function openFile(path, line = 0, { quiet = false } = {}) {
    path = norm(path);
    if (!st.ed || !st.ws || !path) return;
    if (st.ed.has(path)) { st.ed.activate(path); if (line) st.ed.reveal(path, line); return; }
    let info;
    try { info = await st.ws.stat(path); } catch (e) { if (!quiet) toast(String(e?.message || e)); return; }
    if (!info || info.dir) { if (!quiet) toast(`${path} was not found.`); return; }
    if (info.size > BIG_FILE && !await askConfirm({ title: 'Open a large file?', message: `${basename(path)} is ${sizeLabel(info.size)}. Large files can make the editor slow.`, yes: 'Open anyway' })) return;
    try {
      const bytes = await st.ws.readBytes(path);
      if (looksBinary(bytes)) { if (!quiet) toast(`${basename(path)} is not a text file, so it cannot be edited here.`); return; }
      const text = new TextDecoder().decode(bytes);
      st.saved.set(path, text);
      st.ed.open(path, text);
      if (line) st.ed.reveal(path, line);
    } catch (e) { if (!quiet) toast(String(e?.message || e)); }
  }

  function renderTabs() {
    if (!ui.tabs || !st.ed) return;
    const active = st.ed.active();
    ui.tabs.replaceChildren(...st.ed.paths().map(p => {
      const dirty = st.ed.isDirty(p);
      const close = el('button', { type: 'button', className: 'ed-tab-x', title: 'Close', 'aria-label': `Close ${basename(p)}`, onclick: e => { e.stopPropagation(); closeFile(p); } });
      close.innerHTML = dirty ? '<span class="ed-dot"></span>' : icon('close', 12);
      const tab = el('div', { className: 'ed-tab' + (p === active ? ' active' : ''), role: 'tab', tabIndex: 0, title: p, 'aria-selected': String(p === active),
        onclick: () => st.ed.activate(p), onauxclick: e => { if (e.button === 1) closeFile(p); },
        onkeydown: e => { if (e.key === 'Enter') st.ed.activate(p); } },
        el('span', { className: 'ed-tab-name', textContent: basename(p) }), close);
      return tab;
    }));
    ui.tabs.querySelector('.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  async function closeFile(path, { discard = false } = {}) {
    if (!discard && st.ed.isDirty(path)) {
      const choice = await askChoice({ title: `Save changes to ${basename(path)}?`, message: 'Your changes will be lost if you do not save them.',
        choices: [{ label: 'Cancel', value: 'cancel' }, { label: 'Do not save', value: 'discard', danger: true }, { label: 'Save', value: 'save', primary: true }] });
      if (!choice || choice === 'cancel') return false;
      if (choice === 'save' && !await save(path)) return false;
    }
    st.ed.close(path); st.saved.delete(path); ai.forget(path);
    renderTabs(); status();
    return true;
  }
  async function closeAll() {
    for (const p of [...st.ed.paths()]) if (!await closeFile(p)) return false;
    return true;
  }

  async function save(path = st.ed?.active()) {
    if (!path || !st.ed?.has(path)) return false;
    const text = st.ed.getText(path);
    try {
      const info = await st.ws.stat(path);
      if (info && !info.dir) {
        let disk = null;
        try { disk = await st.ws.readText(path); } catch { /* unreadable: treat as unchanged */ }
        if (disk !== null && disk !== st.saved.get(path) && disk !== text) {
          const choice = await askChoice({ title: `${basename(path)} changed on disk`, message: 'The file was changed by something else since you opened it.',
            choices: [{ label: 'Cancel', value: 'cancel' }, { label: 'Load the disk version', value: 'reload' }, { label: 'Overwrite', value: 'overwrite', primary: true, danger: true }] });
          if (choice === 'reload') { st.saved.set(path, disk); st.ed.setText(path, disk, { markSaved: true }); return false; }
          if (choice !== 'overwrite') return false;
        }
      }
      await st.ws.write(path, text);
      st.saved.set(path, text); st.ed.markSaved(path);
      ai.forget(path);   // the user's own save takes over from the assistant's change
      explorer.refresh(dirname(path));
      renderTabs(); status();
      return true;
    } catch (e) { toast(`Could not save ${basename(path)}. ${e?.message || e}`); return false; }
  }
  async function saveAll() { for (const p of st.ed.paths()) if (st.ed.isDirty(p)) await save(p); }
  const autosaveTimers = new Map();
  function autosave(path) {
    clearTimeout(autosaveTimers.get(path));
    autosaveTimers.set(path, setTimeout(() => { if (st.ed?.has(path) && st.ed.isDirty(path)) save(path); }, 1000));
  }

  /** Re-reads the folder and any open file that changed outside the editor. */
  async function syncDisk() {
    if (!st.ed || !st.ws) return;
    await explorer.refresh(); st.index = null;
    for (const p of [...st.ed.paths()]) {
      let info; try { info = await st.ws.stat(p); } catch { continue; }
      if (!info) { if (!st.ed.isDirty(p)) { st.ed.close(p); st.saved.delete(p); } continue; }
      if (st.ed.isDirty(p)) continue;
      try { const t = await st.ws.readText(p); if (t !== st.ed.getText(p)) { st.ed.setText(p, t, { markSaved: true }); st.saved.set(p, t); } } catch { /* ignore */ }
    }
    renderTabs(); status();
  }

  // Called when the assistant (or its undo) wrote a file.
  function onWritten(path, text, { ai: byAi } = {}) {
    st.saved.set(path, text); st.index = null;
    if (st.ed.has(path)) st.ed.setText(path, text, { markSaved: true });
    else if (byAi) st.ed.open(path, text);
    explorer.reveal(path).then(() => explorer.refresh());
    renderTabs(); status();
  }
  function onRemoved(path, trashId) {
    for (const p of st.ed.paths()) if (isInside(p, path)) { st.ed.close(p); st.saved.delete(p); ai.forget(p); }
    if (trashId) st.trashed.push(trashId);
    st.index = null; explorer.refresh(); renderTabs(); status();
  }
  function onRenamed(from, to) {
    for (const p of [...st.ed.paths()]) if (isInside(p, from)) {
      const n = moved(p, from, to);
      st.ed.rename(p, n);
      if (st.saved.has(p)) { st.saved.set(n, st.saved.get(p)); st.saved.delete(p); }
      ai.renamed(p, n);
    }
    st.index = null; renderTabs(); status();
  }
  async function restoreDeleted() {
    const id = st.trashed.pop();
    if (!id) { toast('Nothing to restore from this session.'); return; }
    try { const path = await st.ws.restore(id); await explorer.refresh(); toast(`Restored ${path}`); } catch (e) { st.trashed.push(id); toast(String(e?.message || e)); }
  }

  // ---------- Status bar, problems ----------
  function status() {
    if (!st.ed || !ui.status) return;
    const path = st.ed.active();
    ui.stPath.textContent = path || '';
    const pos = path && st.ed.position();
    ui.stPos.textContent = pos ? `Ln ${pos.line}, Col ${pos.column}` : '';
    ui.stLang.textContent = path ? st.ed.language(path) : '';
    ui.stEol.textContent = path ? st.ed.eol(path) : '';
    ui.stDirty.textContent = path ? (st.ed.isDirty(path) ? 'Unsaved' : 'Saved') : '';
    const marks = st.ed.markers();
    const errors = marks.filter(m => m.severity === 'error').length, warns = marks.filter(m => m.severity === 'warning').length;
    ui.stProb.textContent = `${errors} errors, ${warns} warnings`;
    const n = ai.count();
    ui.stAi.hidden = !n; ui.stAi.textContent = `Undo ${n} AI ${n === 1 ? 'change' : 'changes'}`;
    ui.undoBtn.disabled = !n;
    ui.runBtn.disabled = !path || !RUN[extname(path)];
    ui.runGo.disabled = ui.runBtn.disabled;
    ui.runInfo.textContent = !path ? 'Open a file which can be run.' : RUN[extname(path)] ? `Run ${basename(path)} with: ${RUN[extname(path)]}` : `${basename(path)} cannot be run from here. You can run JavaScript, Python, TypeScript, shell, Ruby, PHP, Go, PowerShell and batch files.`;
  }
  function renderProblems() {
    const marks = st.ed.markers().filter(m => m.severity === 'error' || m.severity === 'warning');
    ui.problems.replaceChildren(...(marks.length ? marks.map(m => el('button', { type: 'button', className: 'ed-problem ' + m.severity,
      onclick: () => openFile(m.path, m.line) }, el('b', { textContent: `${m.path}:${m.line}` }), ` ${m.message}`))
      : [el('p', { className: 'hint', textContent: 'No problems in the files you have open.' })]));
  }

  // ---------- Run, search, palettes ----------
  async function runActive() {
    const path = st.ed?.active();
    const runner = path && RUN[extname(path)];
    if (!runner) { toast('There is no run command for this file type.'); return; }
    if (st.ed.isDirty(path) && !await save(path)) return;
    setPanel('bottom', true); bottomTab('out');
    ui.out.textContent = `$ ${runner} ${path}\n…`;
    try { ui.out.textContent = `$ ${runner} ${path}\n${await st.ws.run(`${runner} "${path.replace(/"/g, '')}"`)}`; }
    catch (e) { ui.out.textContent = `$ ${runner} ${path}\n${e?.message || e}`; }
    syncDisk();
  }

  function buildSearch() {
    const input = el('input', { type: 'search', placeholder: 'Search in files', 'aria-label': 'Search in files' });
    const caseBtn = el('button', { type: 'button', className: 'ed-case', textContent: 'Aa', title: 'Match case', 'aria-pressed': 'false' });
    const results = el('div', { className: 'ed-results' });
    let seq = 0;
    caseBtn.onclick = () => { caseBtn.setAttribute('aria-pressed', String(caseBtn.getAttribute('aria-pressed') !== 'true')); run(); };
    async function run() {
      const q = input.value;
      const mine = ++seq;
      if (!q.trim() || !st.ws) { results.replaceChildren(); return; }
      results.replaceChildren(el('p', { className: 'hint', textContent: 'Searching…' }));
      try {
        const r = await st.ws.search(q, caseBtn.getAttribute('aria-pressed') === 'true');
        if (mine !== seq) return;
        if (!r.hits.length) { results.replaceChildren(el('p', { className: 'hint', textContent: 'No matches.' })); return; }
        const groups = new Map();
        for (const h of r.hits) (groups.get(h.path) || groups.set(h.path, []).get(h.path)).push(h);
        const nodes = [];
        for (const [path, hits] of groups) {
          nodes.push(el('div', { className: 'ed-hit-file', textContent: `${path} (${hits.length})`, title: path }));
          for (const h of hits) nodes.push(el('button', { type: 'button', className: 'ed-hit', onclick: () => openFile(path, h.line), title: `${path}:${h.line}` },
            el('span', { className: 'ed-hit-line', textContent: String(h.line) }), el('span', { textContent: h.text.trim().slice(0, 160) })));
        }
        if (r.truncated) nodes.push(el('p', { className: 'hint', textContent: 'Only the first matches are shown. Search for something more specific.' }));
        results.replaceChildren(...nodes);
      } catch (e) { if (mine === seq) results.replaceChildren(el('p', { className: 'error', textContent: String(e?.message || e) })); }
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
    let t = 0; input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 350); });
    const root = el('div', { className: 'ed-search', hidden: true }, el('div', { className: 'ed-search-row' }, input, caseBtn), results);
    return { root, focus: () => { input.focus(); input.select(); }, setQuery: q => { input.value = q; run(); } };
  }
  function searchFor(text) { const c = cfg(); c.view = 'search'; c.side = true; layout(); persistSoon(); ui.searchBox.focus(); if (text) ui.searchBox.setQuery(text); }

  async function fileIndex() {
    if (st.index) return st.index;
    const out = [], stack = [''];
    while (stack.length && out.length < 8000) {
      const dir = stack.pop();
      let r; try { r = await st.ws.list(dir); } catch { continue; }
      for (const e of r.entries) { const p = join(dir, e.name); if (e.dir) { if (!SKIP_DIRS.test(e.name)) stack.push(p); } else out.push(p); }
    }
    return st.index = out.sort();
  }
  const score = (path, q) => {   // lower is better; null when q is not found in order
    const p = path.toLowerCase(), name = basename(p);
    if (name.includes(q)) return name.indexOf(q) + (name.length - q.length) / 100;
    let i = -1, gaps = 0;
    for (const ch of q) { const n = p.indexOf(ch, i + 1); if (n < 0) return null; gaps += n - i - 1; i = n; }
    return 100 + gaps;
  };
  async function quickOpen() {
    if (!st.ws) { toast('Open a folder first.'); return; }
    const files = await fileIndex();
    palette({ placeholder: 'Go to file…', items: q => {
      const w = q.trim().toLowerCase();
      const list = w ? files.map(p => [p, score(p, w)]).filter(x => x[1] !== null).sort((a, b) => a[1] - b[1]).map(x => x[0]) : [...st.ed.paths(), ...files.filter(p => !st.ed.has(p))];
      return list.slice(0, 60).map(p => ({ label: basename(p), hint: dirname(p), run: () => openFile(p) }));
    } });
  }
  function commands() {
    const act = st.ed?.active();
    return [
      ['Open folder…', pickFolder], ['Go to file…', quickOpen],
      ['Save', () => save()], ['Save all', saveAll], ['Close tab', () => act && closeFile(act)], ['Close all tabs', closeAll],
      ['New file', () => explorer.create(explorer.selectedDir(), false)], ['New folder', () => explorer.create(explorer.selectedDir(), true)],
      ['Search in files', () => searchFor()], ['Toggle side panel', () => setPanel('side')], ['Toggle the KHAN Chat sidebar', toggleAside], ['Toggle chat', () => setPanel('chat')],
      ['Toggle bottom panel', () => setPanel('bottom')], ['Close the editor', () => app.mount.leave()], ['Run this file', runActive],
      ['Edit with KHAN (Alt+K)', () => ai.inlineEdit()], ['Ask KHAN about the selection (Alt+L)', askAbout],
      ['Undo AI changes', undoAi], ['Restore the last deleted file', restoreDeleted],
      ['Refresh files', syncDisk], ['Format document', () => st.ed.trigger('editor.action.formatDocument')],
      ['Find in file', () => st.ed.trigger('actions.find')], ['Go to line…', () => st.ed.trigger('editor.action.gotoLine')],
      ['Toggle word wrap', () => { const c = cfg(); c.wordWrap = !c.wordWrap; st.ed.setOptions({ wordWrap: c.wordWrap }); persistSoon(); }],
    ];
  }
  function commandPalette() {
    if (!st.ed) return;
    const all = commands();
    palette({ placeholder: 'Type a command…', items: q => all.filter(c => c[0].toLowerCase().includes(q.trim().toLowerCase())).map(c => ({ label: c[0], run: c[1] })) });
  }

  /** A small search-as-you-type list. items(query) returns [{ label, hint, run }]. */
  function palette({ placeholder, items }) {
    document.querySelector('.ed-palette')?.remove();
    const input = el('input', { type: 'text', placeholder, 'aria-label': placeholder, autocomplete: 'off', spellcheck: false });
    const list = el('div', { className: 'ed-palette-list', role: 'listbox' });
    const box = el('div', { className: 'ed-palette' }, el('div', { className: 'ed-palette-box' }, input, list));
    let shown = [], sel = 0;
    const close = () => { box.remove(); st.ed?.focus(); };
    const paint = () => {
      shown = items(input.value); sel = Math.min(sel, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.map((it, i) => el('button', { type: 'button', role: 'option', className: i === sel ? 'sel' : '', onmousemove: () => { sel = i; mark(); },
        onclick: () => { close(); it.run(); } }, el('span', { textContent: it.label }), it.hint ? el('small', { textContent: it.hint }) : null)));
      if (!shown.length) list.append(el('p', { className: 'hint', textContent: 'Nothing found.' }));
    };
    const mark = () => { [...list.children].forEach((n, i) => n.classList?.toggle('sel', i === sel)); list.children[sel]?.scrollIntoView?.({ block: 'nearest' }); };
    input.addEventListener('input', () => { sel = 0; paint(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); const it = shown[sel]; if (it) { close(); it.run(); } }
    });
    box.addEventListener('pointerdown', e => { if (e.target === box) close(); });
    app.mount.view.append(box);
    paint(); input.focus();
  }

  function settingsMenu(e) {
    const c = cfg();
    const r = e.currentTarget.getBoundingClientRect();
    const toggle = (label, key, apply) => [`${c[key] ? '✓ ' : '   '}${label}`, () => { c[key] = !c[key]; apply?.(); persistSoon(); }];
    const size = d => () => { c.fontSize = Math.max(10, Math.min(28, c.fontSize + d)); st.ed.setOptions({ fontSize: c.fontSize }); persistSoon(); };
    popMenu(r.right - 220, r.bottom + 4, [
      [`Bigger text (${c.fontSize}px)`, size(1)], ['Smaller text', size(-1)], 'sep',
      toggle('Word wrap', 'wordWrap', () => st.ed.setOptions({ wordWrap: c.wordWrap })),
      toggle('Minimap', 'minimap', () => st.ed.setOptions({ minimap: c.minimap })),
      toggle('Save automatically', 'autosave'),
      [`Tab size: ${c.tabSize} (click to switch to ${c.tabSize === 2 ? 4 : 2})`, () => { c.tabSize = c.tabSize === 2 ? 4 : 2; st.ed.setOptions({ tabSize: c.tabSize }); persistSoon(); }],
    ]);
  }

  // ---------- AI helpers ----------
  function askAbout() {
    const input = app.mount.input;
    const sel = st.ed?.selection();
    if (!sel) return;
    const lang = st.ed.language(sel.path);
    const text = sel.empty
      ? `About \`${sel.path}\` (line ${sel.startLine}): `
      : `About \`${sel.path}\` lines ${sel.startLine}-${sel.endLine}:\n\`\`\`${lang}\n${sel.text.slice(0, 8000)}\n\`\`\`\n`;
    setPanel('chat', true);
    input.value = text; input.dispatchEvent(new Event('input')); input.focus();
    input.setSelectionRange(text.length, text.length);
  }
  function sendPrompt(text) {
    if (!st.ed?.active()) { toast('Open a file first.'); return; }
    app.mount.input.value = text; app.mount.input.dispatchEvent(new Event('input'));
    app.mount.composer.requestSubmit();
  }
  async function undoAi() { await ai.undo(true); await syncDisk(); }

  // ---------- Shortcuts ----------
  function onKey(e) {
    if (!st.open || !st.ed || document.querySelector('dialog[open]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let fn = null;
    if (ctrl && !e.shiftKey && !e.altKey && k === 'p') fn = quickOpen;
    else if (ctrl && e.shiftKey && k === 'p') fn = commandPalette;
    else if (ctrl && !e.shiftKey && k === 'b') fn = () => setPanel('side');
    else if (ctrl && !e.shiftKey && k === 'j') fn = () => setPanel('chat');
    else if (ctrl && (k === '`' || e.code === 'Backquote')) fn = () => setPanel('bottom');
    else if (ctrl && e.shiftKey && k === 'f') fn = () => searchFor(st.ed.selection()?.empty === false ? st.ed.selection().text.split('\n')[0] : '');
    else if (ctrl && e.shiftKey && k === 'e') fn = () => { const c = cfg(); c.view = 'files'; c.side = true; layout(); persistSoon(); ui.tree.focus(); };
    else if (ctrl && !e.shiftKey && k === 's') fn = () => save();
    else if (e.altKey && !ctrl && k === 'k') fn = () => ai.inlineEdit();
    else if (e.altKey && !ctrl && k === 'l') fn = askAbout;
    if (!fn) return;
    e.preventDefault(); e.stopPropagation();
    fn();
  }

  function syncTheme() {
    if (!st.ed) return;
    const css = getComputedStyle(document.body);
    st.ed.setTheme({
      dark: /dark/.test(css.colorScheme || ''), background: css.getPropertyValue('--code').trim() || css.getPropertyValue('--bg').trim(),
      foreground: css.getPropertyValue('--text').trim(), line: css.getPropertyValue('--line').trim(),
    });
  }
  async function revealInManager(path) {
    const full = `${st.root.replace(/[\\/]+$/, '')}/${path}`;
    try { await window.__TAURI__.opener.revealItemInDir(full); } catch (e) { toast(`Could not open the file manager. ${e?.message || ''}`); }
  }

  // ---------- What the rest of the app uses ----------
  const api = {
    show, hide, isOpen, syncDisk, undo: () => undoAi(),
    /** Text added to the assistant's instructions while the editor is open. */
    context: () => (isOpen() ? ai.context(explorer) : ''),
    /** Handles write_file and edit_file with the review view. Returns the tool result text. */
    change: (call, opts) => ai.change(call, opts),
    /** Opens a file from outside (for example the "Open in editor" button on a code block). */
    async openFile(path, line) { location.hash = 'editor'; await new Promise(r => setTimeout(r, 0)); await prepareReady(); return openFile(path, line); },
    /** Opens text that is not in a file yet as a new file in the folder. */
    async newFileWith(name, text) {
      location.hash = 'editor'; await prepareReady();
      if (!st.ws) { toast('Open a folder in the editor first.'); return; }
      let path = norm(name), n = 1;
      while (await st.ws.stat(path)) { const ext = extname(name); path = name.replace(/(\.[^.]*)?$/, `-${++n}$1`); if (n > 50) break; }
      await st.ws.write(path, text); st.index = null; await explorer.refresh(); await openFile(path);
    },
    /** The "Apply" button on a code block: replaces the selection (or inserts at the cursor) after a review. */
    async applyCode(code) {
      if (!isOpen() || !st.ed.active()) { toast('Open a file in the editor first.'); return; }
      const path = st.ed.active(), sel = st.ed.selection(), text = st.ed.getText(path);
      const after = text.slice(0, sel.startOffset) + String(code).replace(/\n$/, '') + text.slice(sel.endOffset);
      const out = await ai.show(path, text, after, { title: `Apply code to ${path}` });
      if (out !== null) { st.ed.setText(path, out); st.ed.focus(); }
    },
    undoCount: () => ai?.count() || 0,
  };
  app.mount.view.khanEditor = api;   // lets tests and the app reach the controller
  return api;

  async function prepareReady() {
    for (let i = 0; i < 100 && !(st.ed && st.ws) && st.open; i++) await new Promise(r => setTimeout(r, 50));
  }
}
