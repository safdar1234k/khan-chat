// Small IndexedDB wrapper. Stores: chats, projects, and kv (settings and usage).
let dbPromise;
function open() {
  return dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('khanchat', 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('chats')) d.createObjectStore('chats', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export const allChats = () => run('chats', 'readonly', s => s.getAll());
export const saveChat = chat => run('chats', 'readwrite', s => s.put(chat));
export const deleteChat = id => run('chats', 'readwrite', s => s.delete(id));
export const getKV = key => run('kv', 'readonly', s => s.get(key));
export const setKV = (key, value) => run('kv', 'readwrite', s => s.put(value, key));
export const allProjects = () => run('projects', 'readonly', s => s.getAll());
export const saveProject = project => run('projects', 'readwrite', s => s.put(project));
export const deleteProject = id => run('projects', 'readwrite', s => s.delete(id));
