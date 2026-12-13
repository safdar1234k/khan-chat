// Settings > Packages: optional add-ons that are downloaded separately and then connected to the chatbot.
import { askConfirm } from './dialogs.js';
const REGISTRY = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || window.__TAURI__
  ? 'https://safdar1234k.github.io/khan-chat/packages.json' : 'packages.json';
const $ = id => document.getElementById(id);
const tauri = () => window.__TAURI__;
const invoke = (...a) => tauri().core.invoke(...a);

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') n.className = v;
    else if (k === 'textContent') n.textContent = v;
    else if (k.startsWith('on')) n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.filter(Boolean));
  return n;
}
const mb = bytes => (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0) + ' MB';

function platformKey(macType) {
  const ua = navigator.userAgent || '';
  const plat = navigator.userAgentData?.platform || navigator.platform || '';
  if (/win/i.test(plat) || /windows/i.test(ua)) return 'windows';
  if (/mac/i.test(plat) || /mac os/i.test(ua)) return macType === 'intel' ? 'mac-x64' : 'mac-arm';
  if (/linux|x11|cros/i.test(plat + ua)) return 'linux';
  return '';
}

const parts = v => String(v || '').replace(/^\D+/, '').split('.').map(n => parseInt(n, 10) || 0);
const atLeast = (a, b) => { if (!a) return true; const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return true; };

export const sandboxConnected = settings => !!settings.packages?.sandbox?.connected;

export function initPackages({ getSettings, persist, toast, onChange }) {
  let registry = null, installed = {}, loadError = '', macType = 'arm', appVersion = '';
  tauri()?.app?.getVersion?.().then(v => { appVersion = v; }, () => {});
  const busy = new Map(); // id -> { done, total } while downloading

  async function refreshInstalled() {
    if (!tauri()?.core) { installed = {}; return; }
    try { installed = JSON.parse(await invoke('pkg_list')); } catch { installed = {}; }
  }
  async function load() {
    loadError = '';
    try {
      const res = await fetch(REGISTRY, { cache: 'no-cache' });
      if (!res.ok) throw new Error('status ' + res.status);
      registry = (await res.json()).packages || [];
    } catch (e) { registry = null; loadError = `Could not load the package list. ${e.message}`; }
    await refreshInstalled();
  }

  async function install(pkg, asset) {
    busy.set(pkg.id, { done: 0, total: asset.size || 0 }); render();
    try {
      await invoke('pkg_install', { id: pkg.id, version: pkg.version, url: asset.url, sha256: asset.sha256 });
      toast(`${pkg.name} downloaded`);
    } catch (e) { toast(String(e?.message || e)); }
    busy.delete(pkg.id); await refreshInstalled(); render();
  }
  async function fromFile(pkg, asset) {
    try {
      const path = await tauri().dialog.open({ multiple: false, directory: false, title: `Choose the ${pkg.name} file` });
      if (!path) return;
      await invoke('pkg_import', { id: pkg.id, version: pkg.version, path, sha256: asset.sha256 });
      toast(`${pkg.name} installed`);
    } catch (e) { toast(String(e?.message || e)); }
    await refreshInstalled(); render();
  }
  async function remove(pkg) {
    if (!await askConfirm({ title: `Remove ${pkg.name}?`, message: `Remove ${pkg.name} from this computer?`, yes: 'Remove', danger: true })) return;
    try { await invoke('pkg_remove', { id: pkg.id }); } catch (e) { toast(String(e?.message || e)); return; }
    const s = getSettings(); if (s.packages?.[pkg.id]) delete s.packages[pkg.id];
    if (pkg.kind === 'sandbox' && s.toolsWhere === 'sandbox') s.toolsWhere = 'host';
    await persist(); await refreshInstalled(); render(); onChange?.();
  }
  async function disconnect(pkg) {
    const s = getSettings(); delete s.packages?.[pkg.id];
    if (pkg.kind === 'sandbox' && s.toolsWhere === 'sandbox') s.toolsWhere = 'host';
    await persist(); render(); onChange?.();
  }

  // The window that connects an installed package to the chatbot. Nothing is shared unless switched on here.
  function connectWindow(pkg) {
    const s = getSettings();
    const mine = s.packages?.[pkg.id]?.perms || {};
    const net = h('input', { type: 'checkbox' }); net.checked = !!mine.network;
    const ws = h('input', { type: 'checkbox' }); ws.checked = !!mine.workspace && !!s.toolsFolder; ws.disabled = !s.toolsFolder;
    const dlg = $('pkg-dialog');
    $('pkg-title').textContent = `Add ${pkg.name} to KHAN Chat`;
    $('pkg-body').replaceChildren(
      h('p', { textContent: pkg.description }),
      h('p', { className: 'hint', textContent: 'The assistant can only use what you switch on here. Everything is off until you allow it, and you can change it any time in Settings, Packages.' }),
      h('label', { className: 'check' }, net, h('span', { textContent: 'Allow network access inside the sandbox' })),
      h('label', { className: 'check' }, ws, h('span', { textContent: s.toolsFolder ? `Let the sandbox see my workspace folder (${s.toolsFolder}). Changes it makes will be shown to me for approval first.` : 'Let the sandbox see my workspace folder (choose a workspace folder in Personalization first)' })),
      h('p', { className: 'hint', textContent: 'Anything else it needs, it will ask you for first.' }));
    const cancel = h('button', { type: 'button', textContent: 'Cancel', onclick: () => dlg.close() });
    const ok = h('button', { type: 'button', className: 'primary', textContent: 'Connect', onclick: async () => {
      const st = getSettings();
      if (pkg.kind === 'sandbox') {
        ok.disabled = true; ok.textContent = 'Preparing…';
        try { await invoke('sbx_prepare', { version: installed[pkg.id]?.version || pkg.version }); }
        catch (e) { ok.disabled = false; ok.textContent = 'Connect'; toast(String(e?.message || e)); return; }
      }
      st.packages = { ...st.packages, [pkg.id]: { connected: true, version: installed[pkg.id]?.version || pkg.version, perms: { network: net.checked, workspace: ws.checked } } };
      await persist(); dlg.close(); toast(`${pkg.name} is connected`); render(); onChange?.();
    } });
    $('pkg-actions').replaceChildren(cancel, ok);
    dlg.showModal();
  }

  function card(pkg) {
    const s = getSettings(), app = !!tauri()?.core;
    const have = installed[pkg.id], link = s.packages?.[pkg.id];
    const asset = pkg.assets?.[platformKey(macType)];
    const row = h('div', { className: 'row' });
    const note = h('p', { className: 'hint' });
    const meta = [pkg.version && `Version ${pkg.version}`, asset?.size && mb(asset.size)].filter(Boolean).join(' · ');
    if (pkg.status === 'soon' && !(pkg.minApp && appVersion && atLeast(appVersion, pkg.minApp))) { row.append(h('button', { type: 'button', disabled: '', textContent: 'Coming soon' })); }
    else if (busy.has(pkg.id)) {
      const b = busy.get(pkg.id), pct = b.total ? Math.min(100, Math.round(b.done / b.total * 100)) : 0;
      row.append(h('progress', { max: '100', value: String(pct) }), h('span', { className: 'hint', textContent: b.total ? `${pct}% of ${mb(b.total)}` : 'Downloading…' }));
    } else if (!app) { row.append(h('button', { type: 'button', disabled: '', textContent: 'Desktop app only' })); note.textContent = 'Packages are downloaded in the KHAN Chat desktop app.'; }
    else if (pkg.minApp && !atLeast(appVersion, pkg.minApp)) { row.append(h('button', { type: 'button', disabled: '', textContent: `Needs app ${pkg.minApp} or newer` })); note.textContent = appVersion ? `This is app ${appVersion}. Update the desktop app first (Settings, Update).` : 'Update the desktop app first (Settings, Update).'; }
    else if (have && (pkg.kind === 'preview' || pkg.kind === 'editor')) {
      row.append(h('span', { className: 'badge', textContent: 'Installed ✓' }));
      if (pkg.kind === 'editor') row.append(h('button', { type: 'button', className: 'primary', textContent: 'Open editor', onclick: () => { location.hash = 'editor'; } }));
      if (pkg.version && have.version !== pkg.version && asset) row.append(h('button', { type: 'button', textContent: `Update to ${pkg.version}`, onclick: () => install(pkg, asset) }));
      row.append(h('button', { type: 'button', textContent: 'Remove', onclick: () => remove(pkg) }));
    }
    else if (have) {
      if (link?.connected) row.append(h('span', { className: 'badge', textContent: 'Connected ✓' }), h('button', { type: 'button', textContent: 'Permissions', onclick: () => connectWindow(pkg) }), h('button', { type: 'button', textContent: 'Disconnect', onclick: () => disconnect(pkg) }), ...(pkg.kind === 'sandbox' ? [h('button', { type: 'button', textContent: 'Reset sandbox', title: 'Wipe the sandbox\'s working files', onclick: async () => { if (await askConfirm({ title: 'Reset sandbox?', message: 'Wipe everything in the sandbox\'s working folder? Your real files are not touched.', yes: 'Reset', danger: true })) { try { await invoke('sbx_reset'); toast('Sandbox reset'); } catch (e) { toast(String(e?.message || e)); } } } })] : []));
      else row.append(h('button', { type: 'button', className: 'primary', textContent: 'Add to KHAN Chat', onclick: () => connectWindow(pkg) }));
      if (pkg.version && have.version !== pkg.version && asset) row.append(h('button', { type: 'button', textContent: `Update to ${pkg.version}`, onclick: () => install(pkg, asset) }));
      row.append(h('button', { type: 'button', textContent: 'Remove', onclick: () => remove(pkg) }));
    } else if (!asset) { row.append(h('button', { type: 'button', disabled: '', textContent: 'Not available for this system' })); }
    else {
      row.append(h('button', { type: 'button', className: 'primary', textContent: 'Download', onclick: () => install(pkg, asset) }),
        h('button', { type: 'button', textContent: 'Install from file…', onclick: () => fromFile(pkg, asset) }));
      if (platformKey() === 'mac-arm') {
        const pick = h('select', { 'aria-label': 'Mac type' }, h('option', { value: 'arm', textContent: 'Apple Silicon Mac' }), h('option', { value: 'intel', textContent: 'Intel Mac' }));
        pick.value = macType; pick.onchange = () => { macType = pick.value; render(); };
        row.append(pick);
      }
    }
    return h('div', { className: 'pkg-card' }, h('h3', { textContent: pkg.name }), h('p', { textContent: pkg.description }), meta && h('p', { className: 'hint', textContent: meta }), row, note.textContent && note);
  }

  function render() {
    const box = $('pkg-list');
    if (!box) return;
    if (loadError) { box.replaceChildren(h('p', { className: 'hint', textContent: loadError }), h('button', { type: 'button', textContent: 'Try again', onclick: show })); return; }
    if (!registry) { box.textContent = 'Loading…'; return; }
    box.replaceChildren(...(registry.length ? registry.map(card) : [h('p', { className: 'hint', textContent: 'No packages yet.' })]));
  }
  async function show() { $('pkg-list').textContent = 'Loading…'; await load(); render(); }

  tauri()?.event?.listen?.('pkg-progress', e => {
    const { id, done, total } = e.payload || {};
    if (busy.has(id)) { busy.set(id, { done, total }); render(); }
  });
  return { show };
}
