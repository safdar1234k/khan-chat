// The editor's view of the workspace folder: paths, and wrappers around the desktop app's file commands.
const invoke = (...a) => window.__TAURI__.core.invoke(...a);

/** Paths inside the workspace always use / and never start with ./ or /. */
export const norm = p => String(p ?? '').replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
export const join = (dir, name) => (dir ? `${norm(dir)}/${name}` : name);
export const dirname = p => { const i = norm(p).lastIndexOf('/'); return i < 0 ? '' : norm(p).slice(0, i); };
export const basename = p => norm(p).split('/').pop();
export const extname = p => { const m = /\.([A-Za-z0-9]+)$/.exec(basename(p)); return m ? m[1].toLowerCase() : ''; };
export const isInside = (path, folder) => path === folder || path.startsWith(folder + '/');
/** Moves a path that was inside `from` so it is inside `to` instead. */
export const moved = (path, from, to) => (path === from ? to : to + path.slice(from.length));

/** Names the editor must never send to an AI model unless the user allows it. */
const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|credentials(\..*)?|secrets?(\..*)?|.*\.secrets?)$/i;
export const isSecretName = p => SECRET.test(norm(p));

export function sizeLabel(bytes) {
  if (!(bytes >= 0)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function workspaceApi(root) {
  const json = async (cmd, args) => JSON.parse(await invoke(cmd, { root, ...args }));
  return {
    root,
    /** { entries: [{ name, dir, size, modified }], truncated } */
    list: path => json('ws_readdir', { path: norm(path) }),
    /** { name, dir, size, modified } or null when it does not exist. */
    stat: path => json('ws_stat', { path: norm(path) }),
    readBytes: path => invoke('ws_read_bytes', { root, path: norm(path) }),
    async readText(path) { return new TextDecoder().decode(await invoke('ws_read_bytes', { root, path: norm(path) })); },
    write: (path, content) => invoke('ws_write', { root, path: norm(path), content: String(content) }),
    writeBase64: (path, data) => invoke('ws_write_base64', { root, path: norm(path), data }),
    mkdir: path => invoke('ws_mkdir', { root, path: norm(path) }),
    rename: (from, to) => invoke('ws_rename', { root, from: norm(from), to: norm(to) }),
    copy: (from, to) => invoke('ws_copy', { root, from: norm(from), to: norm(to) }),
    trash: path => invoke('ws_trash', { root, path: norm(path) }),
    restore: id => invoke('ws_restore', { root, id }),
    /** { hits: [{ path, line, text }], truncated } */
    search: (query, matchCase) => json('ws_search', { query, matchCase: !!matchCase }),
    run: command => invoke('ws_run', { root, command }),
  };
}

/** Reads a File from the system (drag and drop) as base64 text. */
export function fileToBase64(file) {
  return new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => no(r.error);
    r.readAsDataURL(file);
  });
}

/** True when the bytes look like a binary file (a zero byte early on). */
export const looksBinary = bytes => new Uint8Array(bytes.slice(0, 8192)).includes(0);
