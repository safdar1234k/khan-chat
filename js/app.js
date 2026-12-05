import * as db from './db.js';
import { PROVIDERS, listModels, streamChat } from './providers.js';
import { render } from './markdown.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let settings = { provider: 'openrouter', models: {}, modelLists: {}, keys: {}, system: '', temperature: '', maxTokens: '', theme: 'auto', profile: null };
let chats = [];
let current = null;   // null means an unsaved new chat
let active = null;    // { chat, controller, done } while a reply is streaming

const persist = () => db.setKV('settings', settings);
const newId = () => crypto.randomUUID();

function toast(text) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(t.timer);
  t.timer = setTimeout(() => (t.hidden = true), 4000);
}
const applyTheme = () => {
  document.documentElement.dataset.theme = settings.theme === 'auto'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : settings.theme;
};

/* ---------- provider and model picker ---------- */
function renderPicker() {
  $('provider').value = settings.provider;
  $('model').value = settings.models[settings.provider] || '';
  $('model-list').replaceChildren(...(settings.modelLists[settings.provider] || []).map(id => el('option', { value: id })));
}
async function loadModels(id = settings.provider, quiet = false) {
  try {
    const models = (await listModels(id, settings.keys[id])).sort();
    settings.modelLists[id] = models;
    await persist();
    renderPicker();
    if (!quiet) toast(`${models.length} models loaded. Click the model box to pick one.`);
  } catch (e) {
    if (!quiet) toast(e.message);
  }
}

/* ---------- profile ---------- */
let draftPicture = '';
function paintAvatar(node, name, picture, empty = '?') {
  if (picture) node.replaceChildren(el('img', { src: picture, alt: '' }));
  else node.textContent = name?.trim()[0]?.toUpperCase() || empty;
}
function renderProfile() {
  const { name = '', picture = '' } = settings.profile || {};
  $('me-name').textContent = name;
  paintAvatar($('me-avatar'), name, picture);
  $('greeting').textContent = name ? `Hello, ${name}` : 'Hello';
}
function openProfile() {
  draftPicture = settings.profile?.picture || '';
  $('profile-name').value = settings.profile?.name || '';
  $('profile-title').textContent = settings.profile ? 'Your profile' : 'Welcome to KHAN Chat';
  $('profile-cancel').hidden = !settings.profile;
  paintAvatar($('profile-preview'), '', draftPicture, '📷');
  document.body.classList.remove('menu-open');
  $('profile').showModal();
}
// Crop to a small square so the stored picture stays light.
async function pickPicture(file) {
  try {
    const image = await createImageBitmap(file);
    const side = Math.min(image.width, image.height);
    const canvas = el('canvas', { width: 192, height: 192 });
    canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 192, 192);
    draftPicture = canvas.toDataURL('image/jpeg', 0.85);
    paintAvatar($('profile-preview'), '', draftPicture, '📷');
  } catch {
    toast('That picture could not be read. Try a JPG or PNG.');
  }
}
async function saveProfile(e) {
  e.preventDefault();
  const name = $('profile-name').value.trim();
  if (!name) { toast('Please type your name.'); return; }
  settings.profile = { name, picture: draftPicture };
  await persist();
  $('profile').close();
  renderProfile(); renderMessages();
}

/* ---------- sidebar ---------- */
function renderSidebar() {
  const q = $('search').value.trim().toLowerCase();
  const shown = chats
    .filter(c => !q || c.title.toLowerCase().includes(q) || c.messages.some(m => m.content.toLowerCase().includes(q)))
    .sort((a, b) => b.updated - a.updated);
  $('chat-list').replaceChildren(...shown.map(chat => el('li', { className: chat === current ? 'selected' : '' },
    el('button', { className: 'title', textContent: chat.title, onclick: () => select(chat) }),
    el('button', { className: 'icon', textContent: '✎', title: 'Rename', ariaLabel: 'Rename chat', onclick: () => rename(chat) }),
    el('button', { className: 'icon', textContent: '🗑', title: 'Delete', ariaLabel: 'Delete chat', onclick: () => remove(chat) }),
  )));
}
function select(chat) {
  current = chat;
  document.body.classList.remove('menu-open');
  renderSidebar(); renderMessages();
}
async function rename(chat) {
  const title = prompt('Rename chat', chat.title)?.trim();
  if (!title) return;
  chat.title = title;
  await db.saveChat(chat);
  renderSidebar();
}
async function remove(chat) {
  if (!confirm(`Delete "${chat.title}"?`)) return;
  if (active?.chat === chat) { active.controller.abort(); await active.done; }
  await db.deleteChat(chat.id);
  chats = chats.filter(c => c !== chat);
  if (current === chat) current = null;
  renderSidebar(); renderMessages();
}

/* ---------- messages ---------- */
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch { toast('Copy failed. Select the text and copy it manually.'); }
}
function fillBody(body, message) {
  if (message.role === 'user') body.textContent = message.content;
  else body.innerHTML = render(message.content) || (message.error ? '' : '<p class="typing">Thinking…</p>');
}
function who(message) {
  const avatar = el('span', { className: 'avatar small' });
  const mine = message.role === 'user';
  const name = mine ? settings.profile?.name || 'You' : message.model || 'Assistant';
  paintAvatar(avatar, mine ? name : 'K', mine ? settings.profile?.picture : '');
  return el('div', { className: 'who' }, avatar, name);
}
function messageNode(message, index) {
  const body = el('div', { className: 'body' });
  fillBody(body, message);
  const actions = el('div', { className: 'actions' },
    el('button', { textContent: 'Copy', onclick: () => copy(message.content) }));
  if (!active) {
    if (message.role === 'user') actions.append(el('button', { textContent: 'Edit', onclick: () => edit(index) }));
    else actions.append(el('button', { textContent: 'Regenerate', onclick: () => regenerate(index) }));
  }
  const node = el('article', { className: message.role },
    who(message), body);
  if (message.error) node.append(el('div', { className: 'error', textContent: message.error }));
  node.append(actions);
  return node;
}
function renderMessages() {
  const box = $('messages');
  const list = current?.messages || [];
  $('welcome').hidden = list.length > 0;
  box.replaceChildren(...list.map(messageNode));
  $('scroller').scrollTop = $('scroller').scrollHeight;
  $('send').hidden = !!active;
  $('stop').hidden = !active;
}

/* ---------- sending ---------- */
function ready() {
  if (active) { toast('Wait for the current reply, or press Stop.'); return false; }
  const id = settings.provider;
  if (!settings.keys[id]?.key && !PROVIDERS[id].keyOptional) { openSettings(); toast(`Add your ${PROVIDERS[id].name} API key to start.`); return false; }
  if (!$('model').value.trim()) { $('model').focus(); toast('Choose a model first. Press ⟳ to load the list.'); return false; }
  return true;
}
async function generate(chat) {
  const providerId = settings.provider;
  const model = $('model').value.trim();
  const history = chat.messages.slice();
  const reply = { role: 'assistant', content: '', model };
  chat.messages.push(reply);
  chat.updated = Date.now();
  const controller = new AbortController();
  let finish;
  active = { chat, controller, done: new Promise(r => (finish = r)) };
  renderSidebar(); renderMessages();

  let queued = false;
  const paint = () => {
    queued = false;
    if (current !== chat || !active) return;
    const body = $('messages').lastElementChild?.querySelector('.body');
    if (!body) return;
    const s = $('scroller');
    const atBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    fillBody(body, reply);
    if (atBottom) s.scrollTop = s.scrollHeight;
  };
  try {
    await db.saveChat(chat);
    const stream = streamChat(providerId, settings.keys[providerId], {
      model, messages: history, system: settings.system,
      temperature: settings.temperature, maxTokens: settings.maxTokens, signal: controller.signal,
    });
    for await (const piece of stream) {
      reply.content += piece;
      if (!queued) { queued = true; requestAnimationFrame(paint); }
    }
    if (!reply.content) reply.error = 'The model returned an empty reply.';
  } catch (e) {
    reply.error = e.name === 'AbortError' ? 'Stopped.' : e.message;
  } finally {
    active = null;
    try { await db.saveChat(chat); } catch { toast('Could not save. Your device storage may be full.'); }
    finish();
    renderSidebar(); renderMessages();
  }
}
async function send() {
  const text = $('input').value.trim();
  if (!text || !ready()) return;
  if (!current) {
    current = { id: newId(), title: text.slice(0, 48), messages: [], created: Date.now(), updated: Date.now() };
    chats.push(current);
  }
  current.messages.push({ role: 'user', content: text });
  $('input').value = ''; grow();
  await generate(current);
}
async function regenerate(index) {
  if (!ready()) return;
  if (index < current.messages.length - 1 && !confirm('This removes the messages after this reply. Continue?')) return;
  current.messages.splice(index);
  await generate(current);
}
async function edit(index) {
  if (!ready()) return;
  const text = prompt('Edit your message (later messages will be replaced)', current.messages[index].content)?.trim();
  if (!text) return;
  current.messages.splice(index);
  current.messages.push({ role: 'user', content: text });
  await generate(current);
}

/* ---------- settings, export, import ---------- */
function openSettings() {
  $('keys').replaceChildren(...Object.entries(PROVIDERS).map(([id, p]) => {
    const saved = settings.keys[id] || {};
    return el('details', { open: id === settings.provider },
      el('summary', { textContent: p.name + (saved.key ? ' ✓' : '') }),
      el('label', {}, p.keyOptional ? 'API key (optional)' : 'API key',
        el('input', { type: 'password', autocomplete: 'off', value: saved.key || '', id: `key-${id}` })),
      el('label', {}, 'Server address (change only if using a proxy)',
        el('input', { type: 'url', value: saved.base || '', placeholder: p.base, id: `base-${id}` })));
  }));
  $('system').value = settings.system;
  $('temperature').value = settings.temperature;
  $('max-tokens').value = settings.maxTokens;
  $('theme').value = settings.theme;
  $('settings').showModal();
}
async function saveSettings() {
  for (const id of Object.keys(PROVIDERS)) {
    settings.keys[id] = { key: $(`key-${id}`).value.trim(), base: $(`base-${id}`).value.trim() };
  }
  Object.assign(settings, { system: $('system').value, temperature: $('temperature').value, maxTokens: $('max-tokens').value, theme: $('theme').value });
  await persist();
  applyTheme();
  $('settings').close();
  toast('Settings saved');
  const id = settings.provider;
  if (settings.keys[id].key) loadModels(id, true);
}
function exportData() {
  // API keys are never included in the export.
  const data = { app: 'khanchat', version: 1, chats, settings: { system: settings.system, temperature: settings.temperature, maxTokens: settings.maxTokens } };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: `khanchat-backup-${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const validChat = c => c && typeof c.id === 'string' && typeof c.title === 'string' && Array.isArray(c.messages) &&
  c.messages.every(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string');
async function importData(file) {
  try {
    if (active) throw new Error('busy');
    const data = JSON.parse(await file.text());
    if (data.app !== 'khanchat' || !Array.isArray(data.chats) || !data.chats.every(validChat)) throw new Error('invalid');
    let added = 0;
    for (const chat of data.chats) {
      if (chats.some(c => c.id === chat.id)) continue;   // keep the local copy
      await db.saveChat(chat); chats.push(chat); added++;
    }
    renderSidebar();
    toast(`Imported ${added} chats`);
  } catch (e) {
    toast(e.message === 'busy' ? 'Stop the current reply before importing.' : 'That file is not a valid backup.');
  }
}

/* ---------- startup ---------- */
function grow() {
  const i = $('input');
  i.style.height = 'auto';
  i.style.height = Math.min(i.scrollHeight, 200) + 'px';
}
async function init() {
  settings = { ...settings, ...(await db.getKV('settings')) };
  chats = await db.allChats();
  navigator.storage?.persist?.();
  applyTheme();
  $('provider').replaceChildren(...Object.entries(PROVIDERS).map(([id, p]) => el('option', { value: id, textContent: p.name })));
  renderPicker(); renderProfile(); renderSidebar(); renderMessages();

  $('me').onclick = openProfile;
  $('profile-form').onsubmit = saveProfile;
  $('profile-picture').onchange = e => { if (e.target.files[0]) pickPicture(e.target.files[0]); e.target.value = ''; };
  $('profile-cancel').onclick = () => $('profile').close();
  // The first-visit screen stays until a name is saved.
  $('profile').oncancel = e => { if (!settings.profile) e.preventDefault(); };
  $('profile').onclose = () => { if (!settings.profile) openProfile(); };
  for (const button of document.querySelectorAll('.starters button')) {
    button.onclick = () => { $('input').value = button.dataset.prompt; grow(); $('input').focus(); };
  }
  if (!settings.profile) openProfile();

  $('provider').onchange = async e => {
    settings.provider = e.target.value;
    await persist(); renderPicker();
    if (!settings.modelLists[settings.provider]?.length && settings.keys[settings.provider]?.key) loadModels(settings.provider, true);
  };
  $('model').onchange = e => { settings.models[settings.provider] = e.target.value.trim(); persist(); };
  // Clear on focus so the browser shows every model, not only ones matching the current text.
  $('model').onfocus = e => { e.target.value = ''; };
  $('model').onblur = e => { e.target.value = settings.models[settings.provider] || ''; };
  $('refresh').onclick = () => loadModels();
  $('composer').onsubmit = e => { e.preventDefault(); send(); };
  $('input').oninput = grow;
  $('input').onkeydown = e => {
    // Enter sends on desktop; on touch screens it adds a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); send(); }
  };
  $('stop').onclick = () => active?.controller.abort();
  $('new-chat').onclick = () => { select(null); $('input').focus(); };
  $('search').oninput = renderSidebar;
  $('menu').onclick = () => document.body.classList.toggle('menu-open');
  $('shade').onclick = () => document.body.classList.remove('menu-open');
  $('open-settings').onclick = openSettings;
  $('save-settings').onclick = saveSettings;
  $('close-settings').onclick = () => $('settings').close();
  $('export').onclick = exportData;
  $('import').onclick = () => $('import-file').click();
  $('import-file').onchange = e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; };
  $('messages').onclick = e => {
    if (e.target.classList.contains('copy-code')) copy(e.target.closest('.code').querySelector('code').textContent);
  };
  let installPrompt;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; $('install').hidden = false; });
  $('install').onclick = async () => { await installPrompt.prompt(); $('install').hidden = true; };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
}
init().catch(e => toast(`The app could not start: ${e.message}`));
