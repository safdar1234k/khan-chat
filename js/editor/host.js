// Finds, downloads and loads the KHAN Editor package (the Monaco editor), the same way the Preview package is loaded.
const invoke = (...a) => window.__TAURI__.core.invoke(...a);
const REGISTRY = 'https://safdar1234k.github.io/khan-chat/packages.json';
export const PACKAGE_ID = 'editor';
const FILES = { js: 'editor.js', css: 'editor.css', workers: { editor: 'editor.worker.js', json: 'json.worker.js', css: 'css.worker.js', html: 'html.worker.js', ts: 'ts.worker.js' } };

const platformKey = () => {
  const ua = navigator.userAgent || '';
  const plat = navigator.userAgentData?.platform || navigator.platform || '';
  if (/win/i.test(plat) || /windows/i.test(ua)) return 'windows';
  if (/mac/i.test(plat) || /mac os/i.test(ua)) return 'mac-arm';
  return 'linux';
};
const versionParts = v => String(v || '').replace(/^\D+/, '').split('.').map(n => parseInt(n, 10) || 0);
export function newerOrSame(a, b) {   // is version a >= version b
  const x = versionParts(a), y = versionParts(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return true;
}

/** { version } when the package is on this computer, otherwise null. */
export async function installedPackage() {
  try { return JSON.parse(await invoke('pkg_list'))[PACKAGE_ID] || null; } catch { return null; }
}

/** The registry entry for the package: { pkg, asset } or { error }. */
export async function findInRegistry() {
  try {
    const res = await fetch(REGISTRY, { cache: 'no-cache' });
    if (!res.ok) throw new Error('status ' + res.status);
    const pkg = ((await res.json()).packages || []).find(p => p.id === PACKAGE_ID);
    if (!pkg) return { error: 'The editor package has not been published yet. Please try again later.' };
    const asset = pkg.assets?.[platformKey()];
    if (!asset) return { error: 'The editor package is not available for this system.' };
    return { pkg, asset };
  } catch (e) { return { error: `Could not load the package list. ${e.message}` }; }
}

/** Downloads the package. onProgress(percent or null) is called while it downloads. */
export async function downloadPackage({ pkg, asset }, onProgress) {
  let stop = null;
  try { stop = await window.__TAURI__.event?.listen?.('pkg-progress', e => { const { id, done, total } = e.payload || {}; if (id === PACKAGE_ID) onProgress?.(total ? Math.min(100, Math.round(done / total * 100)) : null); }); } catch { /* progress is optional */ }
  try { await invoke('pkg_install', { id: PACKAGE_ID, version: pkg.version, url: asset.url, sha256: asset.sha256 }); }
  finally { stop?.(); }
}

let loaded = null;
/** Loads the editor into this page once. Returns { api, workers }. */
export function loadEditorLib() {
  return loaded ||= (async () => {
    const fail = () => new Error('The editor package could not be loaded. Remove it in Settings, Packages and download it again.');
    const read = name => invoke('pkg_read_file', { id: PACKAGE_ID, name });
    const blobUrl = (data, type) => URL.createObjectURL(new Blob([data], { type }));
    const css = new TextDecoder().decode(await read(FILES.css));
    const style = Object.assign(document.createElement('style'), { textContent: css });
    style.setAttribute('data-khan-editor', '1');
    document.head.append(style);
    const workers = {};
    for (const [kind, file] of Object.entries(FILES.workers)) workers[kind] = blobUrl(await read(file), 'text/javascript');
    const script = Object.assign(document.createElement('script'), { src: blobUrl(await read(FILES.js), 'text/javascript') });
    await new Promise((ok, no) => { script.onload = ok; script.onerror = () => no(fail()); document.head.append(script); });
    if (!window.KhanEditor) throw fail();
    return { api: window.KhanEditor, workers };
  })().catch(e => { loaded = null; throw e; });
}
