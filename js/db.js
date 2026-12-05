// Small IndexedDB wrapper. Two stores: chats, and kv (settings).
let dbPromise;
function open() {
  return dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('khanchat', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('chats', { keyPath: 'id' });
      req.result.createObjectStore('kv');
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
