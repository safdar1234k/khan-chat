import * as db from './db.js';
import { PROVIDERS, listModels, streamChat } from './providers.js';
import { render } from './markdown.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let settings = { provider: 'openrouter', models: {}, modelLists: {}, keys: {}, system: '', temperature: '', maxTokens: '', theme: 'auto', profile: null, customModels: {} };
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

/* ---------- model menu ---------- */
const refreshed = new Set();   // providers whose list was fetched since the app opened
let subProvider = null;
const isConnected = id => {
  const saved = settings.keys[id] || {};
  return !!(saved.key || (PROVIDERS[id].keyOptional && saved.base));
};
// Hover only where the list fits beside the menu; elsewhere a click or tap opens it.
const canHover = e => e.pointerType === 'mouse' && matchMedia('(min-width: 901px)').matches;
const selectedModel = () => (isConnected(settings.provider) && settings.models[settings.provider]) || '';

function renderModelButton() {
  $('model-btn').textContent = selectedModel() || 'Model';
  $('model-btn').title = selectedModel() ? `${PROVIDERS[settings.provider].name}: ${selectedModel()}` : 'Choose a model';
}
async function loadModels(id) {
  const used = JSON.stringify(settings.keys[id]);
  const models = (await listModels(id, settings.keys[id])).sort();
  if (used !== JSON.stringify(settings.keys[id])) return;   // key changed while loading
  settings.modelLists[id] = models;
  refreshed.add(id);
  await persist();
}
function closeMenu() {
  $('model-menu').hidden = true;
  $('model-sub').hidden = true;
  $('model-btn').setAttribute('aria-expanded', 'false');
  subProvider = null;
}
function openMenu() {
  const ids = Object.keys(PROVIDERS).filter(isConnected);
  $('provider-list').replaceChildren(...ids.map(id => {
    const row = el('button', { type: 'button', className: id === settings.provider && selectedModel() ? 'chosen' : '', onclick: () => openSub(id) },
      el('span', { textContent: PROVIDERS[id].name }), el('span', { textContent: '›' }));
    row.dataset.id = id;
    row.onpointerenter = e => { if (canHover(e)) openSub(id); };
    return row;
  }));
  $('model-sub').hidden = true;
  subProvider = null;
  $('model-menu').hidden = false;
  $('model-btn').setAttribute('aria-expanded', 'true');
}
function renderOptions(note) {
  const id = subProvider;
  if (!id) return;
  const all = [...new Set([...(settings.customModels[id] || []), ...(settings.modelLists[id] || [])])];
  const q = $('model-search').value.trim().toLowerCase();
  const shown = all.filter(m => m.toLowerCase().includes(q));
  const items = shown.map(model => el('button', {
    type: 'button', textContent: model,
    className: id === settings.provider && model === settings.models[id] ? 'chosen' : '',
    onclick: () => choose(id, model),
  }));
  if (note) items.unshift(el('p', { className: 'hint', textContent: note }));
  else if (!items.length) items.push(el('p', { className: 'hint', textContent: 'No models found.' }));
  $('model-options').replaceChildren(...items);
}
async function openSub(id) {
  if (subProvider === id) return;
  subProvider = id;
  for (const row of $('provider-list').children) row.classList.toggle('open', row.dataset.id === id);
  $('model-search').value = '';
  $('model-sub').hidden = false;
  const cached = settings.modelLists[id]?.length;
  renderOptions(cached ? '' : 'Loading models…');
  if (refreshed.has(id)) return;
  try {
    await loadModels(id);
    if (subProvider === id) renderOptions();
  } catch (e) {
    if (subProvider === id && !cached) renderOptions(e.message);
  }
}
async function choose(id, model) {
  settings.provider = id;
  settings.models[id] = model;
  closeMenu(); renderModelButton();
  $('input').focus();
  await persist();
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
  $('settings-name').textContent = name;
  paintAvatar($('settings-avatar'), name, picture);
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
  if (!selectedModel()) { openMenu(); toast('Choose a model first.'); return false; }
  return true;
}
async function generate(chat) {
  const providerId = settings.provider;
  const model = selectedModel();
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

/* ---------- settings page ---------- */
const THEMES = { auto: 'Match device', light: 'Light', dark: 'Dark', ocean: 'Ocean', forest: 'Forest', sunset: 'Sunset', purple: 'Purple' };
const TABS = ['models', 'themes', 'personalization'];

function renderThemes() {
  $('themes').replaceChildren(...Object.entries(THEMES).map(([id, name]) => {
    const preview = el('span', { className: `preview ${id}` }, el('i'), el('i'), el('i'));
    if (id !== 'auto') preview.dataset.theme = id;
    const card = el('button', {
      type: 'button', className: settings.theme === id ? 'chosen' : '',
      onclick: async () => { settings.theme = id; applyTheme(); renderThemes(); await persist(); },
    }, preview, name);
    card.setAttribute('aria-pressed', String(settings.theme === id));
    return card;
  }));
}
async function saveKey(id) {
  settings.keys[id] = { key: $(`key-${id}`).value.trim(), base: $(`base-${id}`).value.trim() };
  settings.modelLists[id] = [];
  refreshed.delete(id);
  await persist();
  $(`name-${id}`).textContent = PROVIDERS[id].name + (isConnected(id) ? ' ✓' : '');
  renderModelButton();
  if (!isConnected(id)) { toast('Saved'); return; }
  try {
    await loadModels(id);
    toast(`${PROVIDERS[id].name} connected`);
  } catch (e) {
    toast(`Saved, but the models could not be loaded. ${e.message}`);
  }
}
async function addModel(id) {
  const input = $(`add-${id}`);
  const name = input.value.trim();
  if (!name) { toast('Type a model name first.'); return; }
  const names = settings.customModels[id] || [];
  if (!names.includes(name)) settings.customModels[id] = [...names, name];
  input.value = '';
  await persist();
  toast(isConnected(id) ? `${name} added` : `${name} added. Connect ${PROVIDERS[id].name} to use it.`);
}
function addModelField(id) {
  const input = el('input', {
    id: `add-${id}`, autocomplete: 'off', spellcheck: false,
    onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); addModel(id); } },
  });
  return el('div', {},
    el('label', { htmlFor: `add-${id}`, textContent: 'Add model by name' }),
    el('div', { className: 'row add-model' }, input, el('button', { type: 'button', textContent: 'Add', onclick: () => addModel(id) })));
}
function fillSettings() {
  $('keys').replaceChildren(...Object.entries(PROVIDERS).map(([id, p]) => {
    const saved = settings.keys[id] || {};
    return el('details', {},
      el('summary', { id: `name-${id}`, textContent: p.name + (isConnected(id) ? ' ✓' : '') }),
      el('label', {}, p.keyOptional ? 'API key (optional)' : 'API key',
        el('input', { type: 'password', autocomplete: 'off', value: saved.key || '', id: `key-${id}`, onchange: () => saveKey(id) })),
      el('label', {}, p.keyOptional ? 'Server address (enter it to connect)' : 'Server address (change only if using a proxy)',
        el('input', { type: 'url', value: saved.base || '', placeholder: p.base, id: `base-${id}`, onchange: () => saveKey(id) })),
      addModelField(id));
  }));
  $('system').value = settings.system;
  $('temperature').value = settings.temperature;
  $('max-tokens').value = settings.maxTokens;
  renderThemes();
}
// The settings page lives at #settings/<tab>, so the Back button returns to the chat.
function route() {
  const match = location.hash.match(/^#settings(?:\/(\w+))?$/);
  const page = $('settings-page');
  if (!match) { page.hidden = true; return; }
  const tab = TABS.includes(match[1]) ? match[1] : 'models';
  if (page.hidden) { fillSettings(); page.hidden = false; }
  for (const b of page.querySelectorAll('[data-tab]')) b.classList.toggle('chosen', b.dataset.tab === tab);
  for (const panel of page.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== tab;
}
function openSettings() {
  closeMenu();
  document.body.classList.remove('menu-open');
  location.hash = 'settings/models';
}
function closeSettings() {
  history.replaceState(null, '', location.pathname + location.search);
  route();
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
  renderModelButton(); renderProfile(); renderSidebar(); renderMessages();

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

  $('model-btn').onclick = () => ($('model-menu').hidden ? openMenu() : closeMenu());
  $('manage-models').onclick = openSettings;
  $('manage-models').onpointerenter = e => {
    if (canHover(e)) { $('model-sub').hidden = true; subProvider = null; }
  };
  $('sub-back').onclick = () => { $('model-sub').hidden = true; subProvider = null; };
  $('model-search').oninput = () => renderOptions();
  addEventListener('pointerdown', e => { if (!e.target.closest('#model-menu, #model-btn')) closeMenu(); });
  addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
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
  $('settings-back').onclick = closeSettings;
  $('edit-profile').onclick = openProfile;
  for (const b of $('settings-page').querySelectorAll('[data-tab]')) {
    b.onclick = () => { history.replaceState(null, '', `#settings/${b.dataset.tab}`); route(); };
  }
  for (const [input, key] of [['system', 'system'], ['temperature', 'temperature'], ['max-tokens', 'maxTokens']]) {
    $(input).onchange = async () => { settings[key] = $(input).value; await persist(); toast('Saved'); };
  }
  addEventListener('hashchange', route);
  route();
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
