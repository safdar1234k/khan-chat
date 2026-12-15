import { initPackages, sandboxConnected } from './packages.js';
import { askConfirm, askText } from './dialogs.js';
import { fileCard, fileKind, fileName, loadFile, saveFile, imageToPng, previewNode, TWO_VIEW_KINDS, snapshotFolder, newFiles, filesFor } from './files.js';
import { TOOL_PROMPT, TOOL_NAMES, toolsAvailable, findCalls, isRisky, describe, runTool, stripTool, toolLabel, toolText, SANDBOX_PROMPT, EDITOR_TOOL_PROMPT, describeChanges, hasChanges } from './tools.js';
import * as db from './db.js?v=24';
import { PROVIDERS, listModels, streamChat, supportsEffort, generateImage, isImageModel, IMAGE_ORDER, IMAGE_DEFAULTS, NATIVE_SEARCH, webSearch, isChatListed, byNewest } from './providers.js?v=24';
import { estimateTokens, fmtTokens, fmtCost, priceKey, priceFor, costOf, summarize, chartSVG } from './usage.js?v=24';
import { render } from './markdown.js';
import { initEditor } from './editor/index.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let settings = { provider: 'openrouter', models: {}, modelLists: {}, keys: {}, system: '', temperature: '', maxTokens: '', theme: 'auto', profile: null, customModels: {}, reasoningModels: {}, effort: 'medium', mode: 'manual', voice: '', speechLang: '', prices: {}, listPrices: {}, imageModel: 'auto', imagePrices: {}, searchKey: '', updateMode: 'ask', toolsOn: false, toolsFolder: '', toolsMode: 'manual', toolsWhere: 'host', packages: {} };
let chats = [];
let current = null;   // null means an unsaved new chat
let temporary = false;   // true while a temporary chat is open or about to start
let ledger = [];      // one entry per finished reply, used by the Usage tab
let projects = [];
let newChatArtifact = false;   // the next new chat is an artifact-builder chat
let newChatProject = null;   // project a not-yet-created chat will belong to
let usageRange = '30d';
let active = null;    // { chat, controller, done } while a reply is streaming

// Temporary chats are never written to the device.
const store = chat => (chat.temp ? Promise.resolve() : db.saveChat(chat));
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
  renderToolbar();
}
async function loadModels(id) {
  const used = JSON.stringify(settings.keys[id]);
  const list = await listModels(id, settings.keys[id]);
  const models = [...list].sort();
  if (used !== JSON.stringify(settings.keys[id])) return;   // key changed while loading
  settings.modelLists[id] = models;
  settings.reasoningModels[id] = list.reasoning || [];
  for (const [model, price] of Object.entries(list.prices || {})) settings.listPrices[priceKey(id, model)] = price;
  refreshed.add(id);
  renderToolbar();
  await persist();
}
function closeMenu() {
  $('model-menu').hidden = true;
  $('model-sub').hidden = true;
  $('model-btn').setAttribute('aria-expanded', 'false');
  subProvider = null;
}
function openMenu() {
  closePop();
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
  const custom = settings.customModels[id] || [];
  const all = [...new Set([...custom, ...(settings.modelLists[id] || []).filter(isChatListed)])];
  const q = $('model-search').value.trim().toLowerCase();
  // Image models first, newest first; the rest keep the provider's order.
  const imageFirst = [...all.filter(isImageModel).sort(byNewest), ...all.filter(m => !isImageModel(m))];
  const shown = imageFirst.filter(m => m.toLowerCase().includes(q));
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
  renderTemporary();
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

/* ---------- toolbar: effort, tool permission ---------- */
const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High' };
const MODES = {
  manual: ['Manual', 'Ask me before using a tool'],
  auto: ['Auto', 'Use tools without asking'],
};
const effortAvailable = () => supportsEffort(settings.provider, selectedModel(), settings.reasoningModels[settings.provider]);

function renderToolbar() {
  $('effort-btn').textContent = EFFORTS[settings.effort];
  const on = effortAvailable();
  $('effort-btn').classList.toggle('off', !on);
  $('effort-btn').setAttribute('aria-disabled', String(!on));
  $('effort-btn').title = on ? 'Thinking effort' : 'This model has no effort setting';
  $('mode-btn').textContent = MODES[settings.mode][0];
  $('mode-btn').title = MODES[settings.mode][1];
}
function closePop() {
  $('tool-pop').hidden = true;
  $('tool-pop').dataset.owner = '';
}
function togglePop(owner, side, ...nodes) {
  const pop = $('tool-pop');
  if (!pop.hidden && pop.dataset.owner === owner) { closePop(); return; }
  closeMenu();
  pop.dataset.owner = owner;
  pop.className = side;
  pop.replaceChildren(...nodes);
  pop.hidden = false;
}
function choiceButton(label, detail, chosen, pick) {
  const button = el('button', { type: 'button', className: chosen ? 'chosen' : '' }, el('span', { textContent: label }));
  if (detail) button.append(el('small', { textContent: detail }));
  button.setAttribute('aria-pressed', String(chosen));
  button.onclick = async () => { pick(); renderToolbar(); closePop(); await persist(); };
  return button;
}
function openEffort() {
  if (!effortAvailable()) { toast(selectedModel() ? 'This model has no effort setting.' : 'Choose a model first.'); return; }
  togglePop('effort', 'right', ...Object.entries(EFFORTS).map(([id, label]) => choiceButton(label, '', settings.effort === id, () => (settings.effort = id))));
}
function openMode() {
  togglePop('mode', 'right',
    ...Object.entries(MODES).map(([id, [label, detail]]) => choiceButton(label, detail, settings.mode === id, () => (settings.mode = id))),
    el('p', { className: 'hint', textContent: 'Web search: Manual asks before searching when a question needs fresh information. Auto searches by itself. Start a message with /search to search for sure.' }));
}

/* ---------- attachments ---------- */
let pending = [];
const MAX_FILES = 5;
const TEXT_NAME = /\.(txt|md|csv|json|js|ts|py|java|c|cpp|h|html|css|xml|yml|yaml|sql|sh|log)$/i;
const readDataURL = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
async function readAttachment(file) {
  if (file.type.startsWith('image/')) {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 1568 / Math.max(image.width, image.height));
    const canvas = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { kind: 'image', name: file.name, data: canvas.toDataURL('image/jpeg', 0.9) };
  }
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > 10e6) throw new Error('PDFs must be under 10 MB.');
    const data = (await readDataURL(file)).replace(/^data:[^;,]*/, 'data:application/pdf');
    return { kind: 'pdf', name: file.name, data };
  }
  if (file.type.startsWith('text/') || TEXT_NAME.test(file.name)) {
    if (file.size > 300e3) throw new Error('Text files must be under 300 KB.');
    return { kind: 'text', name: file.name, data: await file.text() };
  }
  throw new Error('Only images, PDFs and text files can be attached.');
}
async function addFiles(files) {
  for (const file of files) {
    if (pending.length >= MAX_FILES) { toast(`You can attach up to ${MAX_FILES} files.`); break; }
    try { pending.push(await readAttachment(file)); }
    catch (e) { toast(`${file.name}: ${e.message}`); }
  }
  renderAttachments();
}
function renderAttachments() {
  $('attachments').replaceChildren(...pending.map((file, i) => el('span', { className: 'chip' },
    el('span', { textContent: file.name }),
    el('button', { type: 'button', textContent: '✕', ariaLabel: `Remove ${file.name}`, onclick: () => { pending.splice(i, 1); renderAttachments(); } }))));
}
function canRead(messages) {
  const hasPdf = messages.some(m => m.files?.some(f => f.kind === 'pdf'));
  if (!hasPdf || ['anthropic', 'gemini'].includes(settings.provider)) return true;
  toast('Only Claude and Gemini can read PDFs. Choose one of them, or start a new chat.');
  return false;
}

/* ---------- voice ---------- */
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const LANGUAGES = { '': 'Device default', 'en-US': 'English (US)', 'en-GB': 'English (UK)', 'ur-PK': 'Urdu', 'hi-IN': 'Hindi', 'ar-SA': 'Arabic', 'es-ES': 'Spanish', 'fr-FR': 'French', 'de-DE': 'German', 'zh-CN': 'Chinese' };
let recognition = null;
let voiceSession = 0;   // changes whenever voice chat stops, which ends the old loop
let voiceOn = false;
let stopSpeaking = null;

const press = (id, on) => { $(id).setAttribute('aria-pressed', String(on)); };
function listen({ continuous, onText }) {
  return new Promise(resolve => {
    const r = new Speech();
    let heard = '', error = '';
    r.lang = settings.speechLang || navigator.language;
    r.continuous = continuous;
    r.interimResults = true;
    r.onresult = e => { heard = [...e.results].map(x => x[0].transcript).join('').trim(); onText?.(heard); };
    r.onerror = e => {
      error = e.error;
      if (error === 'not-allowed' || error === 'service-not-allowed') toast('Allow the microphone in your browser to use voice.');
      else if (error !== 'no-speech' && error !== 'aborted') toast(`Voice input failed (${error}).`);
    };
    r.onend = () => { if (recognition === r) recognition = null; resolve({ text: heard, error }); };
    recognition = r;
    try { r.start(); } catch { recognition = null; resolve({ text: '', error: 'start-failed' }); }
  });
}
async function dictate() {
  if (!Speech) { toast('This browser does not support voice input.'); return; }
  if (voiceOn) stopVoice();
  if (recognition) { recognition.stop(); return; }
  const before = $('input').value.trim();
  press('mic', true);
  await listen({ continuous: true, onText: text => { $('input').value = [before, text].filter(Boolean).join(' '); grow(); } });
  press('mic', false);
}
function speak(markdown) {
  const plain = markdown.replace(/```[\s\S]*?(```|$)/g, ' Code is shown on screen. ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_#>`|~]/g, '');
  // Short pieces, because some browsers cut off long speech.
  const pieces = (plain.match(/[^.!?۔।\n]+[.!?۔।]*/g) || []).flatMap(s => s.match(/.{1,200}(\s|$)|.{1,200}/g) || []).map(s => s.trim()).filter(Boolean);
  if (!pieces.length) return Promise.resolve();
  const voice = speechSynthesis.getVoices().find(v => v.voiceURI === settings.voice);
  return new Promise(resolve => {
    stopSpeaking = resolve;
    pieces.forEach((piece, i) => {
      const u = new SpeechSynthesisUtterance(piece);
      if (voice) u.voice = voice;
      u.lang = voice?.lang || settings.speechLang || navigator.language;
      if (i === pieces.length - 1) u.onend = u.onerror = () => resolve();
      speechSynthesis.speak(u);
    });
  });
}
function stopVoice() {
  if (!voiceOn) return;
  voiceOn = false;
  voiceSession++;
  recognition?.abort();
  speechSynthesis.cancel();
  stopSpeaking?.();
  press('voice-btn', false);
}
async function voiceChat() {
  if (voiceOn) { stopVoice(); toast('Voice chat ended'); return; }
  if (!Speech || !window.speechSynthesis) { toast('This browser does not support voice chat.'); return; }
  if (!ready()) return;
  recognition?.abort();
  voiceOn = true;
  const session = ++voiceSession;
  press('voice-btn', true);
  toast('Voice chat on. Speak now. Press the voice button again to end.');
  let quiet = 0;
  while (session === voiceSession) {
    const { text, error } = await listen({ continuous: false, onText: t => { $('input').value = t; grow(); } });
    if (session !== voiceSession) break;
    if (error && error !== 'no-speech') break;
    if (!text) { if (++quiet >= 3) break; continue; }
    quiet = 0;
    $('input').value = text;
    const reply = await send();
    if (session !== voiceSession || !reply || reply.error) break;
    await speak(reply.content);
  }
  if (session === voiceSession) { stopVoice(); toast('Voice chat ended'); }
}
function openVoiceOptions() {
  if (!window.speechSynthesis) { toast('This browser does not support voices.'); return; }
  const picker = (label, key, entries) => {
    const select = el('select', {}, ...entries.map(([value, textContent]) => el('option', { value, textContent })));
    select.value = settings[key];
    if (select.selectedIndex < 0) select.value = '';
    select.onchange = async () => { settings[key] = select.value; await persist(); };
    return el('label', {}, label, select);
  };
  togglePop('voice', 'left',
    picker('Reading voice', 'voice', [['', 'Device default'], ...speechSynthesis.getVoices().map(v => [v.voiceURI, `${v.name} (${v.lang})`])]),
    picker('Your speaking language', 'speechLang', Object.entries(LANGUAGES)));
}

/* ---------- temporary chat ---------- */
function renderTemporary() {
  $('input').placeholder = !current && newChatArtifact ? 'Describe what to build…' : 'Write to KHAN Chat…';
  const name = settings.profile?.name;
  $('greeting').textContent = temporary ? 'Temporary chat' : !current && newChatArtifact ? 'What shall we build?' : name ? `Hello, ${name}` : 'Hello';
  $('temp-note').hidden = !temporary;
  $('temp-pill').hidden = !(temporary || current?.temp);
  $('temp-chat').setAttribute('aria-pressed', String(temporary));
}
async function toggleTemporary() {
  document.body.classList.remove('menu-open');
  if (temporary) {
    // Turning the mode off keeps the chat: it becomes an ordinary saved chat and stays open.
    temporary = false;
    if (current?.temp) {
      delete current.temp;
      chats.push(current);
      try { await store(current); } catch { toast('Could not save. Your device storage may be full.'); }
      toast('Chat saved');
    }
    renderSidebar(); renderTemporary();
  } else {
    stopVoice();
    await keepTempChat(null);
    temporary = true;
    newChatProject = null;
    current = null;   // a new, unsaved chat starts
    renderSidebar(); renderMessages(); renderTemporary();
  }
  $('input').focus();
}

/* ---------- sidebar ---------- */
const RECENT_LIMIT = 7;
let showAllRecents = false;
function closeRowMenu() { document.querySelector('.row-menu')?.remove(); }
function rowMenu(button, items) {
  closeRowMenu();
  const menu = el('div', { className: 'row-menu', role: 'menu' }, ...items.map(([label, fn, danger]) =>
    el('button', { type: 'button', role: 'menuitem', className: danger ? 'danger' : '', textContent: label, onclick: () => { closeRowMenu(); fn(); } })));
  document.body.append(menu);
  const r = button.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8) + 'px';
  setTimeout(() => addEventListener('click', closeRowMenu, { once: true }), 0);
}
async function togglePinChat(chat) { chat.pinned = !chat.pinned; await store(chat); renderSidebar(); }
async function togglePinProject(project) {
  project.pinned = !project.pinned;
  await db.saveProject(project);
  renderSidebar();
  if (/^#project\//.test(location.hash)) route();
}
function chatRow(chat) {
  const more = el('button', { className: 'more', type: 'button', textContent: '⋯', title: 'More', ariaLabel: `Options for ${chat.title}` });
  more.onclick = e => { e.stopPropagation(); rowMenu(more, [[chat.pinned ? 'Unpin' : 'Pin', () => togglePinChat(chat)], ['Rename', () => rename(chat)], ['Delete', () => remove(chat), true]]); };
  return el('li', { className: chat === current && !/^#(project|compare|artifacts)/.test(location.hash) ? 'selected' : '' },
    el('button', { className: 'title', title: chat.title, onclick: () => select(chat) }, el('span', { textContent: chat.title })), more);
}
function projectRow(project) {
  const more = el('button', { className: 'more', type: 'button', textContent: '⋯', title: 'More', ariaLabel: `Options for ${project.name}` });
  more.onclick = e => { e.stopPropagation(); rowMenu(more, [[project.pinned ? 'Unpin' : 'Pin', () => togglePinProject(project)]]); };
  const icon = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" class="ico" viewBox="0 0 24 24"><path d="M8 4.5h8M6.5 8h11"/><rect x="4.5" y="11.5" width="15" height="8" rx="2"/></svg>', 'image/svg+xml').documentElement;
  return el('li', { className: location.hash === `#project/${project.id}` ? 'selected' : '' },
    el('button', { className: 'title', title: project.name, onclick: () => { document.body.classList.remove('menu-open'); location.hash = `project/${project.id}`; } }, icon, el('span', { textContent: project.name })), more);
}
function renderSidebar() {
  const q = $('search').value.trim().toLowerCase();
  const collapsed = settings.side || {};
  const matches = chats
    .filter(c => !q || c.title.toLowerCase().includes(q) || c.messages.some(m => m.content.toLowerCase().includes(q)))
    .sort((a, b) => b.updated - a.updated);
  const pinnedChats = matches.filter(c => c.pinned);
  const pinnedProjects = projects.filter(p => p.pinned && (!q || p.name.toLowerCase().includes(q)));
  const recents = matches.filter(c => !c.pinned);
  $('pinned-sec').hidden = !pinnedChats.length && !pinnedProjects.length;
  $('pinned-head').setAttribute('aria-expanded', String(!collapsed.pinned));
  $('pinned-list').hidden = !!collapsed.pinned;
  $('pinned-list').replaceChildren(...pinnedProjects.map(projectRow), ...pinnedChats.map(chatRow));
  $('recents-head').setAttribute('aria-expanded', String(!collapsed.recents));
  $('chat-list').hidden = !!collapsed.recents;
  const limited = !q && !showAllRecents;
  $('chat-list').replaceChildren(...(limited ? recents.slice(0, RECENT_LIMIT) : recents).map(chatRow));
  $('view-all').hidden = !!collapsed.recents || !!q || recents.length <= RECENT_LIMIT;
  $('view-all').textContent = showAllRecents ? 'Show less' : 'View all';
}
// A temporary chat that is left by opening another chat or starting a new one is kept as an ordinary chat.
async function keepTempChat(next) {
  const left = current;
  if (!left?.temp || left === next || !left.messages.length) return;
  delete left.temp;
  chats.push(left);
  try { await db.saveChat(left); toast('Temporary chat saved'); } catch { toast('Could not save. Your device storage may be full.'); }
}
function select(chat, inEditor = false) {
  keepTempChat(chat);
  stopVoice();
  if (!inEditor) leaveViews();
  if (chat) { temporary = false; newChatProject = null; newChatArtifact = false; }
  current = chat;
  document.body.classList.remove('menu-open');
  renderSidebar(); renderMessages(); renderTemporary();
}
async function rename(chat) {
  const title = (await askText({ title: 'Rename chat', value: chat.title, yes: 'Rename', maxLength: 200 }))?.trim();
  if (!title) return;
  chat.title = title;
  await db.saveChat(chat);
  renderSidebar();
}
async function remove(chat) {
  if (!await askConfirm({ title: 'Delete chat?', message: `Delete "${chat.title}"?`, yes: 'Delete', danger: true })) return;
  if (current === chat) stopVoice();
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
const isLive = message => active?.reply === message;
function fillBody(body, message, result) {
  if (message.role === 'user') {
    const files = (message.files || []).map(f => f.kind === 'image'
      ? el('img', { className: 'attached', src: f.data, alt: f.name })
      : el('span', { className: 'chip', textContent: f.name }));
    body.replaceChildren(...(files.length ? [el('div', { className: 'files' }, ...files)] : []), message.content);
  }
  else if (message.images?.length) {
    body.replaceChildren(...message.images.map(i => el('img', { className: 'generated', src: i.data, alt: message.imagePrompt || 'Generated image' })),
      el('p', { className: 'hint', textContent: message.content + (message.model ? ` · Made with ${message.model}` : '') }));
  }
  else {
    const calls = message.content.includes('```khan-tool') ? findCalls(message.content) : null;
    const shown = calls ? stripTool(message.content) : message.content;
    body.innerHTML = render(shown) || (message.error || !isLive(message) || calls ? '' :
      `<p class="typing"><img class="think-logo" src="icons/logo.png" alt=""><span class="shimmer">${message.imagePrompt ? 'Creating your image' : message.status || 'Thinking'}</span><span class="wave"><i></i><i></i><i></i></span></p>`);
    if (calls) body.append(toolRow(message, calls[0], result));
    else if (message.content && isLive(message)) {
      body.insertAdjacentHTML('beforeend', '<div class="live"><span class="wave"><i></i><i></i><i></i></span><span class="shimmer">Writing</span></div>');
    }
  }
}
function who(message) {
  const avatar = el('span', { className: 'avatar small' });
  const mine = message.role === 'user';
  const name = mine ? settings.profile?.name || 'You' : message.model || 'Assistant';
  paintAvatar(avatar, mine ? name : 'K', mine ? settings.profile?.picture : '');
  return el('div', { className: 'who' }, avatar, name);
}
const openTools = new WeakSet();
const ICON_COPY = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
function plate(text) {
  const multi = text.includes('\n');
  const btn = el('button', { type: 'button', className: 'icon-copy', title: 'Copy', 'aria-label': 'Copy', onclick: () => copy(text) });
  btn.innerHTML = ICON_COPY;
  return el('div', { className: `plate${multi ? ' multi' : ''}` }, el('pre', { textContent: text }), btn);
}
function toolRow(message, call, result) {
  const text = result?.content.replace(/^Result of [^\n]*:\n/, '');
  const state = !call ? 'work' : !result ? (toolBusy ? 'work' : 'skip') : /^The user denied/.test(text) ? 'denied' : /^Error|^Exit code: (?!0\b)/.test(text) ? 'failed' : 'done';
  const label = el('span', { className: state === 'work' ? 'shimmer' : '', textContent: call ? toolLabel(call, state === 'work') : 'Preparing an action' });
  const head = el('button', { type: 'button', className: 'toolhead', 'aria-expanded': String(openTools.has(message)) }, label,
    ...(state === 'failed' || state === 'denied' ? [el('span', { className: 'bad', textContent: state === 'denied' ? 'Denied' : 'Failed' })] : []),
    el('span', { className: 'chev', textContent: '›' }));
  const detail = el('div', { className: 'tooldetail', hidden: !openTools.has(message) });
  if (call) detail.append(plate(toolText(call)));
  if (text) detail.append(plate(text));
  head.onclick = () => {
    const open = detail.hidden;
    detail.hidden = !open; head.setAttribute('aria-expanded', String(open));
    open ? openTools.add(message) : openTools.delete(message);
  };
  const made = filesFor(call, result, state, text);
  const cards = made.length ? [el('div', { className: 'filecards' }, ...made.map(f => fileCard(f, { open: openFile, save: saveMadeFile, edit: IS_APP && (!f.root || f.root === settings.toolsFolder) ? f => editor?.openFile(f.path) : undefined })))] : [];
  return el('div', { className: 'toolrow' }, head, detail, ...cards);
}
function agentNode(items) {
  const msgs = items.filter(([m]) => m.role === 'assistant');
  const node = el('article', { className: 'assistant' }, who(msgs[0][0]));
  items.forEach(([m], k) => {
    if (m.role !== 'assistant') return;
    const body = el('div', { className: 'body' });
    const next = items[k + 1]?.[0];
    fillBody(body, m, next?.toolResult ? next : undefined);
    node.append(body);
  });
  const last = msgs.at(-1)[0];
  const text = msgs.map(([m]) => stripTool(m.content)).filter(Boolean).join('\n\n');
  const src = sourcesNode(last);
  if (src) node.append(src);
  if (last.error) node.append(el('div', { className: 'error', textContent: last.content ? last.error : `${last.error} This message will not be sent again unless you press Retry.` }));
  const actions = el('div', { className: 'actions' }, el('button', { textContent: 'Copy', onclick: () => copy(text) }));
  if (!active) actions.append(el('button', { textContent: last.content ? 'Regenerate' : 'Retry', onclick: () => regenerate(items[0][1]) }));
  if (current?.projectId && last.content && projectById(current.projectId)) actions.append(el('button', { textContent: 'Remember', title: 'Save this to the project memory', onclick: () => remember(last) }));
  if (last.images?.length) actions.append(el('button', { textContent: 'Download', onclick: () => downloadImage(last) }));
  if (last.usage) actions.append(el('span', { className: 'meta', textContent: usageLine(last), title: 'Tokens used by this reply' }));
  node.append(actions);
  return node;
}
function messageNode(message, index) {
  const body = el('div', { className: 'body' });
  fillBody(body, message);
  const actions = el('div', { className: 'actions' },
    el('button', { textContent: 'Copy', onclick: () => copy(message.content) }));
  if (!active) {
    if (message.role === 'user' && !message.toolResult) actions.append(el('button', { textContent: 'Edit', onclick: () => edit(index) }));
    else actions.append(el('button', { textContent: message.content ? 'Regenerate' : 'Retry', onclick: () => regenerate(index) }));
  }
  if (current?.projectId && message.content && projectById(current.projectId)) {
    actions.append(el('button', { textContent: 'Remember', title: 'Save this to the project memory', onclick: () => remember(message) }));
  }
  if (message.images?.length) actions.append(el('button', { textContent: 'Download', onclick: () => downloadImage(message) }));
  if (message.usage) actions.append(el('span', { className: 'meta', textContent: usageLine(message), title: 'Tokens used by this reply' }));
  const node = el('article', { className: message.toolResult ? 'user tool' : message.role },
    message.toolResult ? el('div', { className: 'who' }, 'Tool result') : who(message), body);
  const src = message.role === 'assistant' && sourcesNode(message);
  if (src) node.append(src);
  if (message.error) node.append(el('div', { className: 'error', textContent: message.content ? message.error : `${message.error} This message will not be sent again unless you press Retry.` }));
  node.append(actions);
  return node;
}
function renderMessages() {
  const box = $('messages');
  const list = current?.messages || [];
  $('welcome').hidden = list.length > 0;
  const turns = [];
  list.forEach((m, i) => {
    const last = turns.at(-1);
    if ((m.role === 'assistant' || m.toolResult) && last?.agent) last.items.push([m, i]);
    else if (m.role === 'assistant') turns.push({ agent: true, items: [[m, i]] });
    else turns.push({ items: [[m, i]] });
  });
  box.replaceChildren(...turns.map(t => (t.agent ? agentNode(t.items) : messageNode(t.items[0][0], t.items[0][1]))));
  $('scroller').scrollTop = $('scroller').scrollHeight;
  $('send').hidden = !!active;
  $('stop').hidden = !active;
  renderProjectPill(); renderChatUsage();
}


/* ---------- artifact preview ---------- */
let artifact = null;   // { code, lang, view }
function artifactDoc() {
  return /^svg$/i.test(artifact.lang) ? `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;min-height:100vh">${artifact.code}</body>` : artifact.code;
}
function renderArtifact() {
  const box = $('art-body');
  $('artifact').hidden = !artifact;
  if (!artifact) { box.replaceChildren(); return; }
  $('art-title').textContent = artifact.title || (/^svg$/i.test(artifact.lang) ? 'SVG preview' : 'Web page preview');
  $('art-view-preview').classList.toggle('chosen', artifact.view === 'preview');
  $('art-view-code').classList.toggle('chosen', artifact.view === 'code');
  const file = artifact.file;
  const fileType = file ? fileKind(file.path).kind : '';
  $('art-view-preview').parentElement.hidden = !!file && !TWO_VIEW_KINDS.includes(fileType);
  $('art-copy').hidden = !!file && artifact.data.text == null && fileType !== 'image';
  if (file) {
    $('art-copy').innerHTML = ICON_COPY; $('art-copy').title = 'Copy'; $('art-copy').setAttribute('aria-label', 'Copy');
    $('art-download').textContent = 'Save'; $('art-download').title = 'Save a copy of this file';
  } else {
    $('art-copy').textContent = 'Copy'; $('art-copy').title = ''; $('art-copy').removeAttribute('aria-label');
    $('art-download').textContent = 'Download'; $('art-download').title = '';
  }
  if (file && artifact.view === 'preview' && fileType !== 'html' && fileType !== 'svg') { box.replaceChildren(previewNode(file, artifact.data)); return; }
  if (artifact.view === 'code') { box.replaceChildren(el('pre', {}, el('code', { textContent: artifact.code }))); return; }
  const frame = el('iframe', { title: 'Preview', src: 'sandbox.html' });
  frame.setAttribute('sandbox', 'allow-scripts');
  const html = artifactDoc();
  const onMessage = e => { if (e.source === frame.contentWindow && e.data?.ready) { frame.contentWindow.postMessage({ html }, '*'); } };
  addEventListener('message', onMessage);
  frame.addEventListener('load', () => setTimeout(() => removeEventListener('message', onMessage), 3000));
  box.replaceChildren(frame);
}
function openArtifact(code, lang, title, view = 'preview') {
  artifact = { code, lang: lang || 'html', view, title };
  renderArtifact();
}
function closeArtifact() { artifact = null; $('artifact').classList.remove('full'); renderArtifact(); }
// A file the assistant made: opens in the same preview panel, with Save and Copy.
async function openFile(file) {
  let data;
  try { data = await loadFile(file); } catch (e) { toast(String(e?.message || e)); return; }
  closeArtifact();
  artifact = { code: data.text ?? '', lang: fileKind(file.path).kind === 'svg' ? 'svg' : 'html', view: 'preview', title: fileName(file.path), file, data };
  renderArtifact();
}
async function saveMadeFile(file) {
  try { saveFile(file, await loadFile(file)); } catch (e) { toast(String(e?.message || e)); }
}
async function copyArtifact() {
  if (artifact.file && artifact.data.text == null) {
    try {
      const png = await imageToPng(artifact.data, fileKind(artifact.file.path).mime);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      toast('Copied');
    } catch { toast('Copy failed.'); }
    return;
  }
  copy(artifact.code);
}
function downloadArtifact() {
  if (artifact.file) { saveFile(artifact.file, artifact.data); return; }
  const svg = /^svg$/i.test(artifact.lang);
  const url = URL.createObjectURL(new Blob([artifact.code], { type: svg ? 'image/svg+xml' : 'text/html' }));
  el('a', { href: url, download: svg ? 'image.svg' : 'page.html' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------- artifacts page and builder chat ---------- */
const ARTIFACT_PROMPT = 'You are building an artifact: one self-contained web page that the user sees in a preview panel next to the chat. '
  + 'When the user asks you to build or change something, reply with one short sentence, then ONE complete ```html code block holding the whole page '
  + '(inline CSS and JavaScript only; no external files, fonts, images or network calls; it must work on a phone). For a drawing you may use one ```svg block instead. '
  + 'When changing something, send the full updated file, not a patch. Keep any explanation after the code to two sentences.';
// The first complete HTML or SVG code block in a reply, with a readable title.
function firstArtifact(text) {
  const m = /```(html?|svg)[^\n]*\n([\s\S]*?)```/i.exec(text || '');
  if (!m) return null;
  const code = m[2].replace(/\n$/, '');
  const title = (/<title[^>]*>([^<]{1,80})<\/title>/i.exec(code) || /<h1[^>]*>([^<]{1,80})<\/h1>/i.exec(code) || [])[1]?.trim();
  return { lang: m[1].toLowerCase().startsWith('h') ? 'html' : 'svg', code, title };
}
function allArtifacts() {
  const out = [];
  for (const chat of chats) chat.messages.forEach((m, index) => {
    const made = m.role === 'assistant' && firstArtifact(m.content);
    if (!made) return;
    const ask = chat.messages[index - 1]?.role === 'user' ? chat.messages[index - 1].content : '';
    out.push({ chat, index, ...made, name: made.title || ask.slice(0, 60) || chat.title });
  });
  return out.sort((a, b) => b.chat.updated - a.chat.updated || b.index - a.index);
}
function startArtifactChat() {
  temporary = false; newChatProject = null; newChatArtifact = true;
  select(null);
  $('input').placeholder = 'Describe what to build…';
  $('input').focus();
}
function renderArtifactsView() {
  const list = allArtifacts();
  const wrap = el('div', { className: 'pj-wrap' },
    el('h1', { textContent: 'Artifacts' }),
    el('p', { className: 'hint', textContent: 'Pages and drawings that KHAN Chat has built for you in any chat. Open one to see it running, or switch to its code.' }),
    el('button', { type: 'button', className: 'primary', textContent: 'New artifact', onclick: startArtifactChat }));
  const rows = el('div', { className: 'art-list' });
  if (!list.length) rows.append(el('p', { className: 'hint', textContent: 'Nothing here yet. Press New artifact and describe what you want, or ask for a web page or SVG in any chat.' }));
  for (const a of list) {
    const when = new Date(a.chat.updated).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    rows.append(el('div', { className: 'art-row' },
      el('div', { className: 'info' }, el('b', { textContent: a.name }), el('span', { textContent: `${a.lang === 'svg' ? 'SVG' : 'Web page'} · ${a.chat.title} · ${when}` })),
      el('div', { className: 'row' },
        el('button', { type: 'button', textContent: 'Open', onclick: () => openArtifact(a.code, a.lang, a.name) }),
        el('button', { type: 'button', textContent: 'Code', onclick: () => openArtifact(a.code, a.lang, a.name, 'code') }),
        el('button', { type: 'button', textContent: 'Open chat', onclick: () => select(a.chat) }))));
  }
  wrap.append(rows);
  $('artifacts-view').replaceChildren(wrap);
}

/* ---------- compare two models ---------- */
const SEP = '\u0001';
let cmp = { running: null, prompt: '', sides: [null, null] };   // sides: { provider, model, reply, body }
function compareChoices() {
  const out = [];
  for (const id of Object.keys(PROVIDERS).filter(isConnected)) {
    const models = [...new Set([...(settings.customModels[id] || []), ...(settings.modelLists[id] || []).filter(m => isChatListed(m) && !isImageModel(m))])];
    if (models.length) out.push({ id, models });
  }
  return out;
}
function modelSelect(choices, saved, fallback) {
  const select = el('select', { 'aria-label': 'Model' });
  for (const { id, models } of choices) {
    const group = el('optgroup', { label: PROVIDERS[id].name });
    for (const m of models) group.append(el('option', { value: id + SEP + m, textContent: m }));
    select.append(group);
  }
  const want = saved && [...select.options].some(o => o.value === saved) ? saved : fallback;
  if (want) select.value = want;
  return select;
}
function renderCompare() {
  const view = $('compare-view');
  const choices = compareChoices();
  const wrap = el('div', { className: 'pj-wrap' }, el('h1', { textContent: 'Compare models' }));
  if (!choices.length) {
    wrap.append(el('p', { className: 'hint', textContent: 'Connect a provider and let its models load first. Open Settings, add an API key, then pick a model once so the list is loaded.' }));
    view.replaceChildren(wrap); return;
  }
  wrap.append(el('p', { className: 'hint', textContent: 'Send one question to two models and read both answers side by side. Text only. Press "Use this answer" to keep one as a normal chat and continue it. Both answers count in Usage.' }));
  const first = choices[0].id + SEP + choices[0].models[0];
  const second = choices.length > 1 || choices[0].models.length > 1 ? (choices[1] ? choices[1].id + SEP + choices[1].models[0] : choices[0].id + SEP + choices[0].models[1]) : first;
  const saved = settings.compare || [];
  const selects = [modelSelect(choices, saved[0], first), modelSelect(choices, saved[1], second)];
  const input = el('textarea', { rows: 2, placeholder: 'Ask both models…', ariaLabel: 'Question', value: cmp.prompt });
  const go = el('button', { type: 'button', className: 'primary', textContent: 'Send to both' });
  const stop = el('button', { type: 'button', textContent: 'Stop', hidden: true });
  const cols = el('div', { className: 'cmp-cols', id: 'cmp-cols' });
  const syncButtons = () => { go.hidden = !!cmp.running; stop.hidden = !cmp.running; };
  go.onclick = async () => {
    const text = input.value.trim();
    if (!text) return;
    cmp.prompt = text;
    settings.compare = selects.map(s => s.value); persist();
    await runCompare(text, selects.map(s => s.value), cols, syncButtons);
  };
  stop.onclick = () => cmp.running?.abort();
  input.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go.click(); };
  wrap.append(el('div', { className: 'cmp-pick' }, ...selects), el('div', { className: 'cmp-ask' }, input, go, stop), cols);
  view.replaceChildren(wrap);
  if (cmp.sides[0]) { drawColumns(cols); }
  syncButtons();
}
function drawColumns(cols) {
  cols.replaceChildren(...cmp.sides.map((s, i) => {
    const body = el('div', { className: 'body' });
    s.body = body;
    const actions = el('div', { className: 'actions' },
      el('button', { type: 'button', textContent: 'Copy', onclick: () => copy(s.reply.content) }),
      el('button', { type: 'button', textContent: 'Use this answer', onclick: () => useCompareAnswer(i) }));
    s.actions = actions;
    const col = el('div', { className: 'cmp-col' }, el('h3', { textContent: `${PROVIDERS[s.provider].name} · ${s.model}` }), body, actions);
    paintSide(s);
    return col;
  }));
}
function paintSide(s) {
  if (!s.body) return;
  const live = cmp.running && !s.reply.done;
  s.body.innerHTML = render(s.reply.content) || (live ? '<p class="typing"><img class="think-logo" src="icons/logo.png" alt=""><span class="shimmer">Thinking</span><span class="wave"><i></i><i></i><i></i></span></p>' : '');
  s.body.parentElement.querySelectorAll('.error, .meta').forEach(n => n.remove());
  if (s.reply.error) s.body.after(el('div', { className: 'error', textContent: s.reply.error }));
  if (s.reply.usage && s.reply.done) s.actions.append(el('span', { className: 'meta', textContent: usageLine(s.reply) }));
}
async function runCompare(text, values, cols, syncButtons) {
  if (cmp.running) return;
  const controller = new AbortController();
  cmp.running = controller;
  cmp.sides = values.map(v => {
    const [provider, model] = v.split(SEP);
    return { provider, model, reply: { role: 'assistant', content: '', model, provider } };
  });
  drawColumns(cols); syncButtons();
  const history = [{ role: 'user', content: text }];
  const system = settings.system || '';
  await Promise.allSettled(cmp.sides.map(async s => {
    let queued = false;
    try {
      const stream = streamChat(s.provider, settings.keys[s.provider], {
        model: s.model, messages: history, system,
        temperature: settings.temperature, maxTokens: settings.maxTokens, signal: controller.signal,
        onUsage: u => { s.reply.usage = { ...s.reply.usage, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)) }; },
        effort: supportsEffort(s.provider, s.model, settings.reasoningModels[s.provider]) ? settings.effort : undefined,
      });
      for await (const piece of stream) {
        s.reply.content += piece;
        if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paintSide(s); }); }
      }
      if (!s.reply.content) s.reply.error = 'The model returned an empty reply.';
    } catch (e) {
      s.reply.error = e.name === 'AbortError' ? 'Stopped.' : e.message;
    } finally {
      s.reply.done = true;
      finishUsage(s.reply, system, history, {});
      paintSide(s);
    }
  }));
  cmp.running = null;
  if (location.hash === '#compare') syncButtons();
}
async function useCompareAnswer(i) {
  const s = cmp.sides[i];
  if (!s?.reply.content) { toast('This model gave no answer to keep.'); return; }
  const now = Date.now();
  const { done, ...reply } = s.reply;
  const chat = { id: newId(), title: cmp.prompt.slice(0, 48), created: now, updated: now,
    messages: [{ role: 'user', content: cmp.prompt }, { ...reply, error: undefined }] };
  chats.push(chat);
  settings.provider = s.provider; settings.models[s.provider] = s.model;
  await db.saveChat(chat); await persist();
  renderModelButton();
  history.replaceState(null, '', location.pathname + location.search);
  route();
  select(chat);
  toast('Saved as a chat. You can continue it here.');
}

/* ---------- web search ---------- */
const canSearch = id => NATIVE_SEARCH.includes(id) || !!settings.searchKey;
// Wording that usually needs fresh information. Used to decide when to ask (Manual) or use the search key (Auto).
const needsWeb = t => /\b(latest|news|today|tonight|yesterday|tomorrow|current|currently|right now|recent|recently|breaking|price of|prices|cost of|weather|forecast|score|scores|release date|who won|stock|exchange rate|this week|this month|this year|trending|202\d)\b/i.test(t);
function addSource(reply, s) {
  if (!s?.url || !/^https?:\/\//.test(s.url)) return;
  reply.sources ||= [];
  const known = reply.sources.find(x => x.url === s.url);
  if (known) { if (s.cited) known.cited = true; return; }
  reply.sources.push({ url: s.url, title: s.title || s.url, ...(s.cited && { cited: true }) });
}
// Cited pages first; if the provider named none, show everything it found.
const shownSources = reply => { const all = reply.sources || []; const cited = all.filter(s => s.cited); return (cited.length ? cited : all).slice(0, 8); };
function sourcesNode(message) {
  const list = shownSources(message);
  if (!list.length) return null;
  return el('div', { className: 'sources' }, el('b', { textContent: 'Sources' }),
    ...list.map((s, i) => el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', textContent: `${i + 1}. ${s.title}`, title: s.url })));
}

/* ---------- image generation ---------- */
// 'yes' = clearly asks for a picture, 'maybe' = mentions one, 'no' = ordinary text.
function imageIntent(text) {
  const t = text.trim();
  if (/\b(svg|html|css|canvas|ascii|code|script|function|program|emoji|regex)\b/i.test(t)) return 'no';
  const thing = '(image|picture|photo|photograph|illustration|drawing|painting|sketch|logo|poster|icon|wallpaper|portrait|artwork|render|cartoon|avatar|banner|thumbnail)';
  if (new RegExp(`^(please\\s+)?(can|could|would|will)?\\s*(you\\s+)?(please\\s+)?(draw|paint|sketch|illustrate|generate|create|make|design|render|produce|imagine)\\b.{0,40}\\b${thing}\\b`, 'i').test(t)) return 'yes';
  if (/^(please\s+)?(draw|paint|sketch|illustrate)\b/i.test(t) && t.length < 200) return 'yes';
  if (new RegExp(`\\b${thing}\\s+of\\b`, 'i').test(t) && /\b(generate|create|make|draw|show|give|want|need|produce)\b/i.test(t)) return 'yes';
  if (new RegExp(`\\b${thing}\\b`, 'i').test(t) && /\b(generate|create|make|draw|design|want|need|show)\b/i.test(t)) return 'maybe';
  return 'no';
}
function imageCandidates() {
  const out = [];
  for (const id of IMAGE_ORDER.filter(isConnected)) {
    const names = [...new Set([...(settings.customModels[id] || []), ...(settings.modelLists[id] || [])])].filter(isImageModel);
    const list = [...new Set([IMAGE_DEFAULTS[id], ...names])];
    for (const model of list) out.push({ provider: id, model });
  }
  return out;
}
// Picks the image model: the user's choice, or the first connected provider in the automatic order.
function imageTarget() {
  const choice = settings.imageModel;
  if (choice === 'off') return null;
  if (choice && choice !== 'auto') {
    const [provider, model] = choice.split(SEP);
    return PROVIDERS[provider] && isConnected(provider) ? { provider, model } : null;
  }
  // An image model picked in the chat menu is used for pictures too.
  const picked = selectedModel();
  if (picked && IMAGE_ORDER.includes(settings.provider) && isConnected(settings.provider) && isImageModel(picked)) return { provider: settings.provider, model: picked };
  for (const id of IMAGE_ORDER.filter(isConnected)) {
    const names = [...new Set([...(settings.customModels[id] || []), ...(settings.modelLists[id] || [])])].filter(isImageModel);
    return { provider: id, model: names.includes(IMAGE_DEFAULTS[id]) ? IMAGE_DEFAULTS[id] : names[0] || IMAGE_DEFAULTS[id] };
  }
  return null;
}
function renderImageSetting() {
  const select = $('image-model');
  select.replaceChildren(el('option', { value: 'auto', textContent: 'Automatic' }),
    ...imageCandidates().map(c => el('option', { value: c.provider + SEP + c.model, textContent: `${c.model} (${shortName(c.provider)})` })),
    el('option', { value: 'off', textContent: 'Off (never make pictures)' }));
  select.value = [...select.options].some(o => o.value === settings.imageModel) ? settings.imageModel : 'auto';
}
let intentAnswer = null;
function askBar(question, yes, no) {
  $('intent-text').textContent = question; $('intent-yes').textContent = yes; $('intent-no').textContent = no;
  $('intent-bar').hidden = false;
  return new Promise(resolve => {
    intentAnswer?.(false);
    intentAnswer = answer => { intentAnswer = null; $('intent-bar').hidden = true; resolve(answer); };
  });
}
const askImage = () => askBar('Make this an image?', 'Make an image', 'Send as text');
const askSearch = () => askBar('Search the web for this?', 'Search the web', 'Answer without searching');
function downloadImage(message) {
  const data = message.images[0].data;
  const ext = (data.match(/^data:image\/(\w+)/) || [])[1] || 'png';
  el('a', { href: data, download: `khan-chat-image.${ext === 'jpeg' ? 'jpg' : ext}` }).click();
}
async function sendImage(prompt, target) {
  if (active) { toast('Wait for the current reply, or press Stop.'); return; }
  const raw = $('input').value.trim();
  if (!current) {
    current = { id: newId(), title: prompt.slice(0, 48), messages: [], created: Date.now(), updated: Date.now(), ...(temporary && { temp: true }), ...(newChatProject && { projectId: newChatProject }) };
    newChatProject = null;
    if (!temporary) chats.push(current);
  }
  current.messages.push({ role: 'user', content: raw });
  $('input').value = ''; grow();
  await imageReply(current, prompt, target);
}
async function imageReply(chat, prompt, target = imageTarget()) {
  if (!target) { toast('No image model found. Connect OpenAI, Gemini, xAI, Together or OpenRouter in Settings.'); return; }
  const reply = { role: 'assistant', content: '', model: target.model, provider: target.provider, imagePrompt: prompt };
  chat.messages.push(reply);
  chat.updated = Date.now();
  const controller = new AbortController();
  let finish;
  active = { chat, controller, reply, done: new Promise(r => (finish = r)) };
  renderSidebar(); renderMessages();
  try {
    await store(chat);
    const { data } = await generateImage(target.provider, settings.keys[target.provider], { model: target.model, prompt, signal: controller.signal });
    reply.images = [{ data }];
    reply.content = `Image for: “${prompt.length > 160 ? prompt.slice(0, 160) + '…' : prompt}”`;
    if (!chat.temp) logUsage({ t: Date.now(), p: target.provider, m: target.model, i: 0, o: 0, g: 1 });
  } catch (e) {
    reply.error = e.name === 'AbortError' ? 'Stopped.' : e.message;
  } finally {
    active = null;
    try { await store(chat); } catch { toast('Could not save. Your device storage may be full.'); }
    finish();
    renderSidebar(); renderMessages();
  }
}

/* ---------- sending ---------- */
function ready() {
  if (active) { toast('Wait for the current reply, or press Stop.'); return false; }
  if (!selectedModel()) { openMenu(); toast('Choose a model first.'); return false; }
  return true;
}
// A turn that got no reply is never sent again by itself; only Retry sends it.
function sendable(list) {
  const out = [];
  for (const m of list) {
    if (m.role === 'assistant' && !m.content) { if (out.at(-1)?.role === 'user') out.pop(); continue; }
    out.push(m);
  }
  return out;
}
const textLength = list => list.reduce((n, m) => n + (m.content || '').length + (m.files || []).reduce((k, f) => k + (f.kind === 'text' ? f.data.length : 0), 0), 0);
// Uses the provider's own counts when it sent them, and an estimate (about 4 characters per token) otherwise.
function finishUsage(reply, system, history, chat) {
  const reported = reply.usage;
  if (!reply.content && !reported) return;
  let input = reported?.input, output = reported?.output, estimated = false;
  if (!input) { input = Math.ceil((system.length + textLength(history)) / 4); estimated = true; }
  if (!output) { output = estimateTokens(reply.content); estimated = true; }
  reply.usage = { input, output, ...(reported?.thinking > 0 && { thinking: reported.thinking }), ...(estimated && { estimated: true }) };
  if (!chat.temp) logUsage({ t: Date.now(), p: reply.provider, m: reply.model, i: input, o: output, ...(estimated && { e: 1 }) });
}
async function generate(chat, { search = false } = {}) {
  const providerId = settings.provider;
  const model = selectedModel();
  const history = sendable(chat.messages);
  const project = chat.projectId && projectById(chat.projectId);
  let system = [settings.system, project && projectContext(project), chat.kind === 'artifact' && ARTIFACT_PROMPT, toolsOn() && TOOL_PROMPT, toolsOn() && inSandbox() && SANDBOX_PROMPT, editorActive() && EDITOR_TOOL_PROMPT, editorActive() && editor.context()].filter(Boolean).join('\n\n');
  const reply = { role: 'assistant', content: '', model, provider: providerId };
  chat.messages.push(reply);
  chat.updated = Date.now();
  const controller = new AbortController();
  let finish;
  active = { chat, controller, reply, done: new Promise(r => (finish = r)) };
  renderSidebar(); renderMessages();

  let queued = false;
  const paint = () => {
    queued = false;
    if (current !== chat || !active) return;
    const body = [...($('messages').lastElementChild?.querySelectorAll('.body') || [])].pop();
    if (!body) return;
    const s = $('scroller');
    const atBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    fillBody(body, reply);
    if (atBottom) s.scrollTop = s.scrollHeight;
  };
  try {
    await store(chat);
    let nativeSearch = search && NATIVE_SEARCH.includes(providerId);
    if (search && !nativeSearch) {
      // The provider has no search of its own: look the question up first and hand the results to the model.
      reply.status = 'Searching the web'; paint();
      try {
        const query = [...history].reverse().find(m => m.role === 'user')?.content || '';
        const found = await webSearch(settings.searchKey, query, controller.signal);
        if (found.length) {
          for (const r of found) addSource(reply, { ...r, cited: true });
          system = [system, 'Web search results for the latest question. Use them when helpful and cite them as [1], [2] by number:\n' +
            found.map((r, i) => `[${i + 1}] ${r.title} (${r.url})\n${r.content}`).join('\n\n')].filter(Boolean).join('\n\n');
        }
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        toast(`${e.message} Answering without the web.`);
      }
      delete reply.status;
    }
    const stream = streamChat(providerId, settings.keys[providerId], {
      model, messages: history, system,
      search: nativeSearch,
      onSource: s => addSource(reply, s),
      onStatus: t => { if (!reply.content) { reply.status = t || undefined; paint(); } },
      temperature: settings.temperature, maxTokens: settings.maxTokens, signal: controller.signal,
      onUsage: u => { reply.usage = { ...reply.usage, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)) }; },
      effort: supportsEffort(providerId, model, settings.reasoningModels[providerId]) ? settings.effort : undefined,
    });
    for await (const piece of stream) {
      reply.content += piece;
      if (!queued) { queued = true; requestAnimationFrame(paint); }
    }
    if (!reply.content) reply.error = 'The model returned an empty reply.';
  } catch (e) {
    reply.error = e.name === 'AbortError' ? 'Stopped.' : e.message;
  } finally {
    delete reply.status;
    active = null;
    finishUsage(reply, system, history, chat);
    try { await store(chat); } catch { toast('Could not save. Your device storage may be full.'); }
    finish();
    renderSidebar(); renderMessages();
    if (chat.kind === 'artifact' && !reply.error && current === chat) { const made = firstArtifact(reply.content); if (made) openArtifact(made.code, made.lang, made.title); }
  }
  if (!reply.error && current === chat && toolsOn()) await toolStep(chat, reply);
  return reply;
}
let packages = null;
let editor = null;   // the code editor (desktop app), created in init()
const editorActive = () => !!editor?.isOpen();
// While the editor is open every tool works on the real folder the editor shows, never on a sandbox copy.
const inSandbox = () => settings.toolsWhere === 'sandbox' && sandboxConnected(settings) && !editorActive();
const toolsOn = () => (settings.toolsOn || editorActive()) && toolsAvailable() && (inSandbox() || !!settings.toolsFolder);
async function runInSandbox(call) {
  const invoke = window.__TAURI__.core.invoke;
  const perms = settings.packages?.sandbox?.perms || {};
  const workspace = perms.workspace && settings.toolsFolder ? settings.toolsFolder : null;
  let result;
  if (call.tool === 'run_command') result = await invoke('sbx_run', { command: String(call.command || ''), network: !!perms.network, workspace });
  else result = await runTool(await invoke('sbx_work', { workspace }), call);
  if (workspace && (call.tool === 'run_command' || call.tool === 'write_file')) {
    const ch = JSON.parse(await invoke('sbx_changes'));
    if (hasChanges(ch)) {
      const ok = await askBar(`The sandbox changed your workspace copy (${describeChanges(ch)}). Apply to your real folder?`, 'Apply', 'Do not apply');
      await invoke('sbx_resolve', { approve: ok });
      result += ok ? '\n[The user approved the file changes and they were applied to the real workspace folder.]'
        : '\n[The user did not approve the file changes. They were undone in the sandbox.]';
    }
  }
  return result;
}
let toolBusy = false;
async function toolStep(chat, reply) {
  const [call] = findCalls(reply.content);
  if (!call) return;
  toolBusy = true;
  try { await toolStepInner(chat, call); } finally { toolBusy = false; }
}
// Notes which files are in the folder before a command runs. The function it returns lists the files the command made or changed.
async function watchFiles() {
  try {
    const invoke = window.__TAURI__.core.invoke;
    let root = settings.toolsFolder, readRoot = root;
    if (inSandbox()) {
      const perms = settings.packages?.sandbox?.perms || {};
      const workspace = perms.workspace && settings.toolsFolder ? settings.toolsFolder : null;
      root = await invoke('sbx_work', { workspace });
      readRoot = workspace || root;
    }
    if (!root) return null;
    const before = await snapshotFolder(root);
    return async () => { try { return newFiles(before, await snapshotFolder(root), readRoot); } catch { return []; } };
  } catch { return null; }
}
async function toolStepInner(chat, call) {
  chat._steps = (chat._steps || 0) + 1;
  let result, made = [];
  if (call.tool === 'invalid') result = `Error: ${call.error}`;
  else {
    const viaEditor = editorActive() && (call.tool === 'write_file' || call.tool === 'edit_file');
    const ask = !viaEditor && (settings.toolsMode !== 'auto' || isRisky(call));
    let allowed = true;
    if (ask) allowed = await askBar(`${isRisky(call) ? 'Careful: ' : ''}Allow this? ${describe(call).slice(0, 140)}`, 'Allow', 'Deny');
    if (!allowed) result = 'The user denied this action.';
    else {
      const finishWatch = call.tool === 'run_command' ? await watchFiles() : null;
      try {
        // In the editor, file changes go through its review view (or are applied and remembered for "Undo AI changes").
        if (viaEditor) result = await editor.change(call, { auto: settings.toolsMode === 'auto' });
        else result = inSandbox() ? await runInSandbox(call) : await runTool(settings.toolsFolder, call);
      }
      catch (e) { result = `Error: ${e?.message || e}`; }
      if (finishWatch) made = await finishWatch();
      if (editorActive() && !viaEditor) await editor.syncDisk().catch(() => {});
    }
  }
  if (current !== chat) return;
  chat.messages.push({ role: 'user', toolResult: true, content: `Result of ${TOOL_NAMES[call.tool] || 'tool'}:\n${result}`, ...(made.length && { madeFiles: made }) });
  await store(chat);
  await generate(chat);
}
// One short model call outside the chat (used by the editor's Alt+K). It still counts in Usage.
async function quickComplete(system, user) {
  if (!ready()) throw new Error('Choose a model first.');
  const providerId = settings.provider, model = selectedModel();
  const messages = [{ role: 'user', content: user }];
  const reply = { role: 'assistant', content: '', model, provider: providerId };
  const stream = streamChat(providerId, settings.keys[providerId], {
    model, messages, system, temperature: settings.temperature, maxTokens: settings.maxTokens,
    onUsage: u => { reply.usage = { ...reply.usage, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)) }; },
  });
  for await (const piece of stream) reply.content += piece;
  finishUsage(reply, system, messages, {});
  return reply.content;
}
const FENCE_EXT = { javascript: 'js', typescript: 'ts', python: 'py', bash: 'sh', shell: 'sh', rust: 'rs', markdown: 'md', yaml: 'yml', csharp: 'cs', 'c++': 'cpp', ruby: 'rb', golang: 'go' };
const fenceExt = lang => { const l = String(lang || '').toLowerCase().trim(); return /^[a-z0-9+#]{1,10}$/.test(l) && l !== 'code' ? (FENCE_EXT[l] || l.replace(/[^a-z0-9]/g, '')) : 'txt'; };
async function send() {
  const raw = $('input').value.trim();
  if (!raw && !pending.length) return;
  if (!pending.length && settings.imageModel !== 'off') {
    const forced = raw.match(/^\/image\s+([\s\S]+)/i);
    const target = imageTarget();
    if (forced && !target) { toast('No image model found. Connect OpenAI, Gemini, xAI, Together or OpenRouter in Settings.'); return; }
    if (target && (forced || imageIntent(raw) === 'yes' || (imageIntent(raw) === 'maybe' && await askImage()))) {
      return sendImage(forced ? forced[1].trim() : raw, target);
    }
    $('intent-bar').hidden = true;
  }
  const text = $('input').value.trim();
  if ((!text && !pending.length) || !ready()) return;
  const forcedSearch = !pending.length && text.match(/^\/search\s+([\s\S]+)/i);
  const message = { role: 'user', content: forcedSearch ? forcedSearch[1].trim() : text, ...(pending.length && { files: pending }) };
  if (!canRead(sendable([...(current?.messages || []), message]))) return;
  let search = false;
  if (forcedSearch) {
    search = canSearch(settings.provider);
    if (!search) toast('Web search needs a provider with built-in search (Claude, OpenAI, Gemini, xAI) or a search key in Settings. Answering without it.');
  } else if (canSearch(settings.provider) && !pending.length) {
    if (settings.mode === 'auto') search = NATIVE_SEARCH.includes(settings.provider) || needsWeb(text);
    else if (needsWeb(text)) search = await askSearch();
    if (active) { toast('Wait for the current reply, or press Stop.'); return; }
  }
  if (!current) {
    current = { id: newId(), title: (text || pending[0].name).slice(0, 48), messages: [], created: Date.now(), updated: Date.now(), ...(temporary && { temp: true }), ...(newChatProject && { projectId: newChatProject }), ...(newChatArtifact && { kind: 'artifact' }) };
    newChatProject = null; newChatArtifact = false;
    if (!temporary) chats.push(current);
  }
  current._steps = 0;
  current.messages.push(message);
  pending = [];
  renderAttachments();
  $('input').value = ''; grow();
  return generate(current, { search });
}
async function regenerate(index) {
  if (!ready()) return;
  if (index < current.messages.length - 1 && !await askConfirm({ title: 'Regenerate this reply?', message: 'This removes the messages after this reply. Continue?', yes: 'Continue' })) return;
  if (!canRead(current.messages.slice(0, index))) return;
  const imagePrompt = current.messages[index].imagePrompt;
  current.messages.splice(index);
  if (imagePrompt) { await imageReply(current, imagePrompt); return; }
  await generate(current);
}
async function edit(index) {
  if (!ready()) return;
  const text = (await askText({ title: 'Edit your message', message: 'Later messages will be replaced.', value: current.messages[index].content, multiline: true }))?.trim();
  if (!text) return;
  const { files } = current.messages[index];
  if (!canRead(current.messages.slice(0, index + 1))) return;
  current.messages.splice(index);
  current.messages.push({ role: 'user', content: text, ...(files && { files }) });
  await generate(current);
}

/* ---------- settings page ---------- */
const THEMES = { auto: 'Match device', light: 'Light', dark: 'Dark', ocean: 'Ocean', forest: 'Forest', sunset: 'Sunset', purple: 'Purple' };
const TABS = ['models', 'themes', 'personalization', 'usage', 'packages', 'download', 'update', 'feedback'];
// Settings > Personalization is a drop-down group holding two pages: Customization and Themes.
const inPersonalization = tab => tab === 'personalization' || tab === 'themes';
function setPersonalizationOpen(open) {
  $('personalization-toggle').setAttribute('aria-expanded', String(open));
  $('personalization-sub').hidden = !open;
}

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
  renderImageSetting();
  $('system').value = settings.system;
  $('search-key').value = settings.searchKey || '';
  $('side-hover').checked = settings.sideHover !== false;
  $('tools-on').checked = !!settings.toolsOn; $('tools-folder').value = settings.toolsFolder || ''; $('tools-mode').value = settings.toolsMode || 'manual';
  $('tools-where').value = settings.toolsWhere === 'sandbox' && sandboxConnected(settings) ? 'sandbox' : 'host';
  $('tools-where').querySelector('[value=sandbox]').disabled = !sandboxConnected(settings);
  for (const id of ['tools-on', 'tools-folder', 'tools-mode', 'tools-browse', 'tools-where']) $(id).disabled = !toolsAvailable();
  $('tools-note').textContent = toolsAvailable() ? 'The assistant can read and write files and run commands, only inside the folder you choose. In Manual it asks before every action.' : 'Only available in the desktop app. Download it from Settings → Download.';
  $('temperature').value = settings.temperature;
  $('max-tokens').value = settings.maxTokens;
  renderThemes();
}
// The settings page lives at #settings/<tab>, so the Back button returns to the chat.
function route() {
  const hash = location.hash;
  const match = hash.match(/^#settings(?:\/(\w+))?$/);
  const page = $('settings-page');
  const view = hash.match(/^#projects$|^#project\/([\w-]+)$/);
  const compare = hash === '#compare';
  const artifactsPage = hash === '#artifacts';
  document.body.classList.toggle('view-projects', !!view || compare || artifactsPage);
  if (editor) { if (hash === '#editor' || (match && settingsFrom === 'editor')) editor.show(); else editor.hide(); }
  $('projects-view').hidden = !view;
  $('compare-view').hidden = !compare;
  $('artifacts-view').hidden = !artifactsPage;
  if (artifactsPage) renderArtifactsView();
  if (view) renderProjectsView(view[1]);
  if (compare) renderCompare();
  renderSidebar();
  if (!match) { page.hidden = true; return; }
  const tab = TABS.includes(match[1]) ? match[1] : 'models';
  if (page.hidden) { fillSettings(); page.hidden = false; }
  for (const b of page.querySelectorAll('[data-tab]')) b.classList.toggle('chosen', b.dataset.tab === tab);
  for (const panel of page.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== tab;
  if (inPersonalization(tab)) setPersonalizationOpen(true);
  $('personalization-toggle').classList.toggle('chosen', inPersonalization(tab) && $('personalization-sub').hidden);
  if (tab === 'usage') renderUsage();
  if (tab === 'download') renderDownload();
  if (tab === 'packages') packages?.show();
  if (tab === 'update') renderUpdate();
}

// ---------- Desktop download ----------
const RELEASES_URL = 'https://github.com/safdar1234k/khan-chat/releases';
let releaseCache = null;
function detectOS() {
  const ua = navigator.userAgent || '';
  const plat = navigator.userAgentData?.platform || navigator.platform || '';
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/win/i.test(plat) || /windows/i.test(ua)) return 'windows';
  if (/mac/i.test(plat) || /mac os/i.test(ua)) return 'mac';
  if (/linux|x11|cros/i.test(plat + ua)) return 'linux';
  return 'unknown';
}
const OS_NAMES = { windows: 'Windows', mac: 'Mac', linux: 'Linux' };
const OS_PICK = { windows: [/x64-setup\.exe$/i, /\.msi$/i], mac: [/\.dmg$/i], linux: [/\.AppImage$/i, /\.deb$/i, /\.rpm$/i] };
function osOfAsset(name) {
  if (/\.(exe|msi)$/i.test(name)) return 'windows';
  if (/\.dmg$/i.test(name)) return 'mac';
  if (/\.(AppImage|deb|rpm)$/i.test(name)) return 'linux';
  return null;
}
function assetSize(a) { return (a.size / 1048576).toFixed(a.size < 10485760 ? 1 : 0) + ' MB'; }
async function renderDownload() {
  const main = $('dl-main'), others = $('dl-others');
  main.textContent = 'Looking for the latest version...'; others.textContent = '';
  const os = detectOS();
  try {
    if (!releaseCache) {
      const res = await fetch('https://api.github.com/repos/safdar1234k/khan-chat/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error('status ' + res.status);
      releaseCache = await res.json();
    }
    const assets = (releaseCache.assets || []).filter(a => osOfAsset(a.name));
    main.textContent = '';
    let mine = null;
    for (const rx of OS_PICK[os] || []) { mine = assets.find(a => rx.test(a.name)); if (mine) break; }
    const note = document.createElement('p');
    const dmgs = os === 'mac' ? assets.filter(a => /\.dmg$/i.test(a.name)) : [];
    if (mine) {
      for (const asset of dmgs.length > 1 ? dmgs : [mine]) {
        const a = document.createElement('a');
        a.className = 'dl-btn'; a.href = asset.browser_download_url; a.style.marginRight = '8px';
        const chip = dmgs.length > 1 ? (/aarch64|arm64/i.test(asset.name) ? ' (Apple Silicon)' : ' (Intel)') : '';
        a.textContent = `Download for ${OS_NAMES[os]}${chip} (${assetSize(asset)})`;
        main.append(a);
      }
      note.className = 'hint';
      note.textContent = os === 'mac'
        ? 'Not sure which Mac you have? Open the Apple menu and choose About This Mac: a chip named M1, M2 or similar is Apple Silicon, and "Intel" is Intel. The app is not signed, so right-click it and choose Open the first time.'
        : os === 'windows' ? 'It is not signed, so Windows may say "Windows protected your PC". Choose More info, then Run anyway.' : 'Make the AppImage runnable first: right-click it, open Properties, and allow running it as a program.';
    } else {
      note.className = 'hint';
      note.textContent = os === 'android' || os === 'ios'
        ? 'The desktop app is for Windows, Mac and Linux. On your phone, install this website from your browser menu instead (Add to Home screen).'
        : 'We could not tell which system you use. Choose a file below.';
    }
    main.append(note);
    const list = document.createElement('div');
    for (const a of assets) {
      const row = document.createElement('div'); row.className = 'mrow';
      const l = document.createElement('a'); l.href = a.browser_download_url; l.textContent = a.name;
      const s = document.createElement('span'); s.className = 'meta'; s.textContent = `${OS_NAMES[osOfAsset(a.name)]} · ${assetSize(a)}`;
      row.append(l, s); list.append(row);
    }
    others.append(list);
    const v = document.createElement('p'); v.className = 'hint';
    v.textContent = `Latest version: ${releaseCache.tag_name.replace(/^desktop-/, '')}`;
    others.append(v);
  } catch {
    main.textContent = '';
    const p = document.createElement('p'); p.className = 'hint';
    p.textContent = 'Could not load the download list right now. ';
    const a = document.createElement('a'); a.href = RELEASES_URL; a.textContent = 'Open the downloads page'; a.className = 'dl-btn';
    main.append(p, a);
  }
}
let settingsFrom = null;   // 'editor' when Settings was opened from the code editor, so Back returns there
function openSettings() {
  settingsFrom = location.hash === '#editor' ? 'editor' : (location.hash.startsWith('#settings') ? settingsFrom : null);
  stopVoice(); closePop();
  closeMenu();
  document.body.classList.remove('menu-open');
  location.hash = 'settings/models';
}
function closeSettings() {
  if (settingsFrom === 'editor') { settingsFrom = null; location.hash = 'editor'; return; }
  history.replaceState(null, '', location.pathname + location.search);
  route();
}
function exportData() {
  // API keys are never included in the export.
  const data = { app: 'khanchat', version: 2, chats, projects, settings: { system: settings.system, temperature: settings.temperature, maxTokens: settings.maxTokens } };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: `khanchat-backup-${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const validFile = f => f && typeof f.name === 'string' && typeof f.data === 'string' && (f.kind === 'text' ||
  (f.kind === 'image' && f.data.startsWith('data:image/')) || (f.kind === 'pdf' && f.data.startsWith('data:application/pdf')));
const validChat = c => c && typeof c.id === 'string' && typeof c.title === 'string' && Array.isArray(c.messages) &&
  c.messages.every(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' &&
    (m.files === undefined || (Array.isArray(m.files) && m.files.every(validFile))));
const validProject = p => p && typeof p.id === 'string' && typeof p.name === 'string' &&
  (p.description === undefined || typeof p.description === 'string') && (p.instructions === undefined || typeof p.instructions === 'string') &&
  (p.files === undefined || (Array.isArray(p.files) && p.files.every(f => f && f.kind === 'text' && typeof f.name === 'string' && typeof f.data === 'string'))) &&
  (p.memory === undefined || (Array.isArray(p.memory) && p.memory.every(m => m && typeof m.id === 'string' && typeof m.text === 'string')));
async function importData(file) {
  try {
    if (active) throw new Error('busy');
    const data = JSON.parse(await file.text());
    const incoming = data.projects ?? [];
    if (data.app !== 'khanchat' || !Array.isArray(data.chats) || !data.chats.every(validChat) || !Array.isArray(incoming) || !incoming.every(validProject)) throw new Error('invalid');
    let added = 0, addedProjects = 0;
    for (const project of incoming) {
      if (projects.some(p => p.id === project.id)) continue;
      const full = { description: '', instructions: '', files: [], memory: [], useMemory: true, created: Date.now(), updated: Date.now(), ...project };
      await db.saveProject(full); projects.push(full); addedProjects++;
    }
    for (const chat of data.chats) {
      if (chats.some(c => c.id === chat.id)) continue;   // keep the local copy
      await db.saveChat(chat); chats.push(chat); added++;
    }
    renderSidebar();
    toast(`Imported ${added} chats and ${addedProjects} projects`);
  } catch (e) {
    toast(e.message === 'busy' ? 'Stop the current reply before importing.' : 'That file is not a valid backup.');
  }
}

/* ---------- usage ---------- */
const shortName = id => (PROVIDERS[id]?.name || id).replace(/ \(.*\)$/, '');
function logUsage(entry) {
  ledger.push(entry);
  if (ledger.length > 5000) ledger.splice(0, ledger.length - 5000);
  db.setKV('usage', ledger).catch(() => {});
}
function usageLine(message) {
  const u = message.usage;
  const price = priceFor(settings, message.provider, message.model);
  const approx = u.estimated ? '~' : '';
  return `${approx}${fmtTokens(u.input)} in · ${approx}${fmtTokens(u.output)} out${u.thinking ? ` (incl. ${fmtTokens(u.thinking)} thinking)` : ''}${price ? ` · ${approx}${fmtCost(costOf(u, price))}` : ''}`;
}
function renderChatUsage() {
  let input = 0, output = 0, cost = 0, priced = true, any = false;
  for (const m of current?.messages || []) {
    if (!m.usage) continue;
    any = true; input += m.usage.input; output += m.usage.output;
    const price = priceFor(settings, m.provider, m.model);
    if (price) cost += costOf(m.usage, price); else priced = false;
  }
  const button = $('chat-usage');
  button.hidden = !any;
  if (!any) return;
  button.textContent = `${fmtTokens(input + output)} tokens${priced ? ` · ${fmtCost(cost)}` : ''}`;
  button.title = `This chat: ${input.toLocaleString()} in, ${output.toLocaleString()} out. Click for details.`;
}
async function setPrice(key, inValue, outValue) {
  const input = parseFloat(inValue), output = parseFloat(outValue);
  if (!(input >= 0) && !(output >= 0)) delete settings.prices[key];
  else settings.prices[key] = { in: input >= 0 ? input : 0, out: output >= 0 ? output : 0 };
  await persist();
  renderUsage(true);
  renderChatUsage();
}
function renderUsage(keepPrices = false) {
  for (const b of $('range').children) b.classList.toggle('chosen', b.dataset.range === usageRange);
  const s = summarize(ledger, usageRange);
  let cost = 0, unpriced = 0, anyPriced = false, unpricedImages = 0;
  const rows = [...s.models.values()].map(m => {
    const price = priceFor(settings, m.provider, m.model);
    const each = settings.imagePrices?.[priceKey(m.provider, m.model)];
    let own = null;
    if (m.input || m.output) {
      if (price) { anyPriced = true; own = costOf(m, price); } else unpriced += m.input + m.output;
    }
    if (m.images) {
      if (each) { anyPriced = true; own = (own || 0) + m.images * each; } else unpricedImages += m.images;
    }
    if (own !== null) cost += own;
    return { ...m, cost: own };
  }).sort((a, b) => (b.input + b.output + b.images * 1000) - (a.input + a.output + a.images * 1000));

  const card = (label, value, note) => el('div', { className: 'card' }, el('small', { textContent: label }), el('b', { textContent: value }), el('small', { textContent: note }));
  $('usage-cards').replaceChildren(
    card('Tokens', fmtTokens(s.input + s.output), `${fmtTokens(s.input)} in · ${fmtTokens(s.output)} out`),
    card('Cost', anyPriced ? fmtCost(cost) : '—', unpriced || unpricedImages ? 'Some usage has no price set' : anyPriced ? 'Using the prices below' : 'Set a price below'),
    card('Replies', String(s.replies), s.estimated ? `${s.estimated} counted by estimate (~)` : 'Counted by the provider'),
    ...(s.images ? [card('Images', String(s.images), 'Pictures made')] : []));
  $('usage-chart').innerHTML = s.replies ? chartSVG(s.buckets) : '';
  if (!s.replies) $('usage-chart').textContent = s.images ? 'No token usage in this period.' : 'No usage in this period yet.';

  const top = Math.max(1, ...rows.map(r => r.input + r.output));
  $('usage-models').replaceChildren(...(rows.length ? rows.map(r => el('div', { className: 'mrow' },
    el('div', { className: 'top' },
      el('span', { textContent: `${r.model} (${shortName(r.provider)})` }),
      el('span', { textContent: `${[r.input + r.output ? `${fmtTokens(r.input + r.output)} tokens` : '', r.images ? `${r.images} ${r.images === 1 ? 'image' : 'images'}` : ''].filter(Boolean).join(' · ')}${r.cost === null ? '' : ` · ${fmtCost(r.cost)}`}` })),
    el('div', { className: 'bar' }, el('i', { style: `width:${Math.round(((r.input + r.output || top) / top) * 100)}%` })))) : [el('p', { className: 'hint', textContent: 'Nothing to show yet.' })]));

  if (keepPrices) return;
  const everUsed = [...summarize(ledger, 'all').models.values()];
  $('usage-prices').replaceChildren(...(everUsed.length ? everUsed.map(m => {
    const key = priceKey(m.provider, m.model);
    if (m.images && !m.input && !m.output) {
      const field = el('input', { type: 'number', min: '0', step: 'any', value: settings.imagePrices?.[key] ?? '', placeholder: '0' });
      field.onchange = async () => {
        settings.imagePrices = { ...settings.imagePrices };
        if (field.value === '' || !(+field.value >= 0)) delete settings.imagePrices[key]; else settings.imagePrices[key] = +field.value;
        await persist(); renderUsage(true);
      };
      return el('div', { className: 'price-row' }, el('span', { textContent: `${m.model} (${shortName(m.provider)})` }), el('label', {}, 'Price per image $', field));
    }
    const set = settings.prices[key], auto = settings.listPrices[key];
    const inField = el('input', { type: 'number', min: '0', step: 'any', value: set?.in ?? '', placeholder: auto ? String(+auto.in.toFixed(4)) : '0' });
    const outField = el('input', { type: 'number', min: '0', step: 'any', value: set?.out ?? '', placeholder: auto ? String(+auto.out.toFixed(4)) : '0' });
    inField.onchange = outField.onchange = () => setPrice(key, inField.value, outField.value);
    return el('div', { className: 'price-row' },
      el('span', { textContent: `${m.model} (${shortName(m.provider)})` }),
      el('label', {}, 'Input $ per 1M', inField), el('label', {}, 'Output $ per 1M', outField));
  }) : [el('p', { className: 'hint', textContent: 'Models you use will appear here.' })]));
}

/* ---------- projects ---------- */
const MAX_PROJECT_FILES = 10;
const MAX_MEMORY = 50;
const TEXT_ACCEPT = 'text/*,.md,.csv,.json,.js,.ts,.py,.java,.c,.cpp,.h,.html,.css,.xml,.yml,.yaml,.sql,.sh,.log';
const projectById = id => projects.find(p => p.id === id);
const saveProject = project => { project.updated = Date.now(); return db.saveProject(project); };
// Everything a project adds to the start of every chat in it.
function projectContext(project) {
  const parts = [];
  if (project.instructions?.trim()) parts.push(`Project instructions:\n${project.instructions.trim()}`);
  for (const f of project.files || []) parts.push(`Project file "${f.name}":\n${f.data}`);
  if (project.useMemory !== false && project.memory?.length) parts.push(`Things to remember for this project:\n${project.memory.map(m => `- ${m.text}`).join('\n')}`);
  return parts.join('\n\n');
}
function leaveViews() {
  if (!/^#(project|compare|artifacts|editor)/.test(location.hash)) return;
  history.replaceState(null, '', location.pathname + location.search);
  route();
}
function renderProjectPill() {
  const builder = current?.kind === 'artifact' || (!current && newChatArtifact);
  $('artifact-pill').hidden = !builder;
  $('artifact-pill').onclick = () => { location.hash = 'artifacts'; };
  const id = current?.projectId || (!current && newChatProject);
  const project = id && projectById(id);
  const pill = $('project-pill');
  pill.hidden = !project;
  if (!project) return;
  pill.textContent = project.name;
  pill.title = `Project: ${project.name}. Click to open it.`;
  pill.onclick = () => { location.hash = `project/${project.id}`; };
}
function openDialog(title, nodes, buttons) {
  $('pj-title').textContent = title;
  $('pj-body').replaceChildren(...nodes);
  $('pj-actions').replaceChildren(...buttons.map(b => el('button', { type: 'button', className: b.primary ? 'primary' : '', textContent: b.label, onclick: b.onclick })));
  $('pj-dialog').showModal();
}
const closeDialog = () => $('pj-dialog').close();

function renderProjectsView(id) {
  const project = id && projectById(id);
  $('projects-view').replaceChildren(project ? projectPage(project) : id ? notFound() : projectList());
}
const notFound = () => el('div', { className: 'pj-wrap' }, el('p', { textContent: 'That project was not found.' }), el('a', { href: '#projects', textContent: 'Back to projects' }));
function projectList() {
  const sorted = [...projects].sort((a, b) => b.updated - a.updated);
  return el('div', { className: 'pj-wrap' },
    el('div', { className: 'pj-head' }, el('h1', { textContent: 'Projects' }), el('button', { className: 'primary', textContent: '+ New project', onclick: () => projectDetailsDialog() })),
    sorted.length ? el('div', { className: 'pj-cards' }, ...sorted.map(p => {
      const count = chats.filter(c => c.projectId === p.id).length;
      return el('button', { className: 'pj-card', onclick: () => { location.hash = `project/${p.id}`; } },
        el('b', { textContent: p.name }), el('span', { textContent: p.description || 'No description' }),
        el('span', { textContent: `${count} ${count === 1 ? 'chat' : 'chats'}` }));
    })) : el('p', { className: 'hint', textContent: 'No projects yet. A project keeps instructions, files and memory for a group of chats.' }));
}
function projectPage(p) {
  const box = el('textarea', { rows: 3, placeholder: `New chat in ${p.name}`, ariaLabel: 'First message' });
  const start = () => startProjectChat(p, box.value);
  box.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); start(); }
  };
  const inProject = chats.filter(c => c.projectId === p.id).sort((a, b) => b.updated - a.updated);
  const row = (label, note, action, onclick) => el('div', { className: 'pj-row' },
    el('div', {}, el('b', { textContent: label }), el('small', { textContent: note })), el('button', { type: 'button', textContent: action, onclick }));
  const context = projectTokens(p);
  return el('div', { className: 'pj-wrap' },
    el('nav', { className: 'crumbs' }, el('a', { href: '#projects', textContent: 'Projects' }), ' / ', p.name),
    el('div', { className: 'pj-grid' },
      el('div', { className: 'pj-main' },
        el('h1', { textContent: p.name }),
        el('p', { className: 'pj-desc', textContent: p.description || 'No description' }),
        el('div', { className: 'pj-box' }, box,
          el('div', { className: 'row' },
            el('span', { className: 'hint', textContent: selectedModel() ? `Model: ${selectedModel()}` : 'Choose a model in the chat first' }),
            el('button', { className: 'primary', type: 'button', textContent: 'Start chat', onclick: start }))),
        el('h2', { textContent: 'Chats' }),
        ...(inProject.length ? inProject.map(c => el('button', { className: 'pj-chat', onclick: () => select(c) },
          el('span', { textContent: c.title }), el('span', { textContent: new Date(c.updated).toLocaleDateString('en', { day: 'numeric', month: 'short' }) })))
          : [el('p', { className: 'hint', textContent: 'No chats in this project yet.' })])),
      el('div', { className: 'pj-side' },
        row('Instructions', p.instructions?.trim() ? p.instructions.trim().slice(0, 80) : 'Not set', p.instructions?.trim() ? 'Edit' : 'Add', () => instructionsDialog(p)),
        row('Files', p.files.length ? `${p.files.length} text ${p.files.length === 1 ? 'file' : 'files'}` : 'None', 'Add', () => filesDialog(p)),
        row('Memory', p.memory.length ? `${p.memory.length} saved${p.useMemory === false ? ' (turned off)' : ''}` : 'Nothing saved', 'View', () => memoryDialog(p)),
        el('p', { className: 'hint', textContent: context ? `These add about ${fmtTokens(context)} tokens to every message in this project.` : 'Nothing is added to messages yet.' }),
        el('div', { className: 'row' },
          el('button', { type: 'button', textContent: p.pinned ? 'Unpin' : 'Pin', onclick: () => togglePinProject(p) }),
          el('button', { type: 'button', textContent: 'Edit details', onclick: () => projectDetailsDialog(p) }),
          el('button', { type: 'button', className: 'danger', textContent: 'Delete project', onclick: () => deleteProject(p) })))));
}
const projectTokens = p => estimateTokens(projectContext(p));

function projectDetailsDialog(project) {
  const name = el('input', { maxLength: 60, value: project?.name || '', autocomplete: 'off' });
  const desc = el('textarea', { rows: 3, maxLength: 300, value: project?.description || '' });
  openDialog(project ? 'Edit project details' : 'New project',
    [el('label', {}, 'Project name', name), el('label', {}, 'Description (optional)', desc)],
    [{ label: 'Cancel', onclick: closeDialog }, {
      label: project ? 'Save' : 'Create', primary: true,
      onclick: async () => {
        const n = name.value.trim();
        if (!n) { toast('Give the project a name.'); return; }
        if (project) {
          Object.assign(project, { name: n, description: desc.value.trim() });
          await saveProject(project); closeDialog(); renderProjectsView(project.id); renderProjectPill();
        } else {
          const created = { id: newId(), name: n, description: desc.value.trim(), instructions: '', files: [], memory: [], useMemory: true, created: Date.now(), updated: Date.now() };
          projects.push(created); await saveProject(created); closeDialog(); location.hash = `project/${created.id}`;
        }
      },
    }]);
  name.focus();
}
function instructionsDialog(p) {
  const text = el('textarea', { rows: 8, value: p.instructions || '', placeholder: 'Example: Answer as a patient tutor. Use short sentences.' });
  openDialog('Project instructions', [el('p', { className: 'hint', textContent: 'The assistant follows these in every chat in this project.' }), text],
    [{ label: 'Cancel', onclick: closeDialog }, { label: 'Save', primary: true, onclick: async () => {
      p.instructions = text.value; await saveProject(p); closeDialog(); renderProjectsView(p.id);
    } }]);
}
function filesDialog(p) {
  const picker = el('input', { type: 'file', multiple: true, hidden: true, accept: TEXT_ACCEPT });
  const body = () => [
    el('p', { className: 'hint', textContent: `Text files only, up to ${MAX_PROJECT_FILES} files of 300 KB. They are sent with every message in this project (about ${fmtTokens(projectTokens(p))} tokens now), so keep them short.` }),
    ...(p.files.length ? p.files.map((f, i) => el('div', { className: 'file-row' },
      el('span', { textContent: `${f.name} (${Math.ceil(f.data.length / 1024)} KB)` }),
      el('button', { type: 'button', textContent: '✕', ariaLabel: `Remove ${f.name}`, onclick: async () => { p.files.splice(i, 1); await saveProject(p); refresh(); } })))
      : [el('p', { className: 'hint', textContent: 'No files yet.' })]),
    picker,
  ];
  const refresh = () => { $('pj-body').replaceChildren(...body()); renderProjectsView(p.id); };
  picker.onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    for (const file of files) {
      if (p.files.length >= MAX_PROJECT_FILES) { toast(`A project can hold ${MAX_PROJECT_FILES} files.`); break; }
      if (!(file.type.startsWith('text/') || TEXT_NAME.test(file.name))) { toast(`${file.name}: only text files can be added.`); continue; }
      if (file.size > 300e3) { toast(`${file.name} is over 300 KB.`); continue; }
      p.files.push({ kind: 'text', name: file.name, data: await file.text() });
    }
    await saveProject(p); refresh();
  };
  openDialog('Project files', body(), [{ label: 'Add files', primary: true, onclick: () => picker.click() }, { label: 'Close', onclick: closeDialog }]);
}
function memoryDialog(p) {
  const input = el('input', { maxLength: 500, placeholder: 'Something to remember…', autocomplete: 'off' });
  const toggle = el('input', { type: 'checkbox', checked: p.useMemory !== false });
  toggle.onchange = async () => { p.useMemory = toggle.checked; await saveProject(p); renderProjectsView(p.id); };
  const add = async () => {
    const text = input.value.trim();
    if (!text) return;
    if (p.memory.length >= MAX_MEMORY) { toast(`Memory holds ${MAX_MEMORY} items. Forget some first.`); return; }
    p.memory.push({ id: newId(), text, created: Date.now() });
    input.value = ''; await saveProject(p); refresh();
  };
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  const body = () => [
    el('label', { className: 'check' }, toggle, "Use memory in this project's chats"),
    el('p', { className: 'hint', textContent: 'Memory belongs to this project only. Press Remember under any message in a project chat to save it here.' }),
    ...(p.memory.length ? p.memory.map(m => el('div', { className: 'mem' }, el('span', { textContent: m.text }),
      el('button', { type: 'button', textContent: '✕', ariaLabel: 'Forget this', title: 'Forget this', onclick: async () => { p.memory = p.memory.filter(x => x !== m); await saveProject(p); refresh(); } })))
      : [el('p', { className: 'hint', textContent: 'Nothing saved yet.' })]),
    el('div', { className: 'row add-model' }, input, el('button', { type: 'button', textContent: 'Add', onclick: add })),
  ];
  const refresh = () => { $('pj-body').replaceChildren(...body()); renderProjectsView(p.id); input.focus(); };
  openDialog('Project memory', body(), [{ label: 'Close', onclick: closeDialog }]);
}
async function remember(message) {
  const project = projectById(current?.projectId);
  if (!project) return;
  if (project.memory.length >= MAX_MEMORY) { toast(`Memory holds ${MAX_MEMORY} items. Forget some first.`); return; }
  const text = (await askText({ title: 'Save to project memory', message: 'You can shorten or edit it.', value: message.content.slice(0, 300), multiline: true, maxLength: 500 }))?.trim().slice(0, 500);
  if (!text) return;
  project.memory.push({ id: newId(), text, created: Date.now() });
  await saveProject(project);
  toast('Saved to the project memory');
}
async function startProjectChat(project, text) {
  text = text.trim();
  if (!text) { toast('Type your first message.'); return; }
  temporary = false;
  newChatProject = project.id;
  select(null);
  $('input').value = text; grow();
  await send();
}
async function deleteProject(project) {
  if (!await askConfirm({ title: 'Delete project?', message: `Delete the project "${project.name}"? Its chats stay in your history, but its instructions, files and memory are removed.`, yes: 'Delete', danger: true })) return;
  for (const chat of chats.filter(c => c.projectId === project.id)) { delete chat.projectId; await db.saveChat(chat); }
  await db.deleteProject(project.id);
  projects = projects.filter(p => p !== project);
  location.hash = 'projects';
}

/* ---------- startup ---------- */
function grow() {
  const i = $('input');
  i.style.height = 'auto';
  i.style.height = Math.min(i.scrollHeight, 200) + 'px';
}
/* ---------- feedback and opening links ---------- */
const REPO_URL = 'https://github.com/safdar1234k/khan-chat';
function openExternal(url) {
  const opener = window.__TAURI__?.opener;
  if (opener?.openUrl) opener.openUrl(url).catch(() => {});
  else window.open(url, '_blank', 'noopener,noreferrer');
}
async function sendFeedback() {
  const title = $('fb-title').value.trim();
  const details = $('fb-body').value.trim();
  if (!title || !details) { toast('Please add a title and some details.'); return; }
  let tech = '';
  if ($('fb-tech').checked) {
    let version = 'website';
    if (IS_APP) { try { version = 'desktop ' + await window.__TAURI__.app.getVersion(); } catch { version = 'desktop'; } }
    tech = `\n\n---\nTechnical details: ${version}; ${navigator.userAgent}`;
  }
  const body = `${details}${tech}\n\n<!-- khan-chat-feedback -->`.slice(0, 6000);
  const url = `${REPO_URL}/issues/new?title=${encodeURIComponent(`[${$('fb-type').value}] ${title}`.slice(0, 120))}&body=${encodeURIComponent(body)}&labels=feedback`;
  openExternal(url);
  toast('GitHub is opening. Press Submit new issue there to send it.');
}

/* ---------- desktop updates ---------- */
const IS_APP = !!window.__TAURI__;
let pendingUpdate = null;     // the update object from the updater, when one is ready to install
let updateInfo = null;        // { current, latest, releases, installer }
const nativeFetch = (...args) => (window.__TAURI__?.http?.fetch || fetch)(...args);
const versionParts = v => String(v || '').replace(/^\D+/, '').split('.').map(n => parseInt(n, 10) || 0);
function newerThan(a, b) {
  const x = versionParts(a), y = versionParts(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
async function loadReleases() {
  const res = await nativeFetch('https://api.github.com/repos/safdar1234k/khan-chat/releases?per_page=6', { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub returned error ${res.status}.`);
  return (await res.json()).filter(r => /^desktop-v/.test(r.tag_name) && !r.draft);
}
function installerFor(release) {
  const os = detectOS();
  if (os === 'mac' && (release.assets || []).filter(a => /\.dmg$/i.test(a.name)).length > 1) return release.html_url;   // two Mac versions: let the person choose
  for (const rx of OS_PICK[os] || []) {
    const hit = (release.assets || []).find(a => rx.test(a.name) && osOfAsset(a.name) === os);
    if (hit) return hit.browser_download_url;
  }
  return release.html_url;
}
// Looks for a newer version. Returns { current, latest, available, releases }.
async function lookForUpdate() {
  let current = null;
  try { current = await window.__TAURI__.app.getVersion(); } catch { /* shown as unknown */ }
  const releases = await loadReleases();
  const latest = releases[0];
  const latestVersion = latest?.tag_name.replace(/^desktop-v/, '');
  pendingUpdate = null;
  let signed = false;
  try {
    const found = await window.__TAURI__.updater.check();
    if (found) { pendingUpdate = found; signed = true; }
  } catch { /* the updater is not available in this build; the manual route still works */ }
  const available = signed || (current && latestVersion && newerThan(latestVersion, current));
  updateInfo = { current, latest: latestVersion, available, signed, releases, installer: latest ? installerFor(latest) : null };
  return updateInfo;
}
async function installUpdate(progress) {
  if (!pendingUpdate) return false;
  let total = 0, done = 0;
  await pendingUpdate.downloadAndInstall(ev => {
    if (ev.event === 'Started') total = ev.data?.contentLength || 0;
    if (ev.event === 'Progress') { done += ev.data?.chunkLength || 0; progress?.(total ? Math.min(100, Math.round(done / total * 100)) : null); }
    if (ev.event === 'Finished') progress?.(100);
  });
  return true;
}
const restartApp = () => window.__TAURI__.process.relaunch();
function renderNotes(releases) {
  const box = $('up-notes');
  if (!releases?.length) { box.textContent = 'No release notes found yet.'; return; }
  box.replaceChildren(...releases.map((r, i) => {
    const d = el('details', {}, el('summary', { textContent: `${r.tag_name.replace(/^desktop-/, '')} · ${new Date(r.published_at || r.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` }));
    d.open = i === 0;
    d.append(el('div', { innerHTML: render(r.body || 'No notes for this version.') }));
    return d;
  }));
}
function showUpdateResult(info) {
  $('up-current').textContent = info.current ? 'v' + info.current : 'unknown';
  $('up-install').hidden = !info.signed;
  $('up-manual').hidden = !(info.available && info.installer);
  if (info.installer) $('up-manual').href = info.installer;
  $('up-status').textContent = info.available
    ? `Version ${info.latest || ''} is available.${info.signed ? '' : ' Automatic install is not ready for this version, so download the installer and run it.'}`
    : 'You have the latest version.';
  renderNotes(info.releases);
}
async function renderUpdate() {
  $('up-web').hidden = IS_APP; $('up-app').hidden = !IS_APP;
  if (!IS_APP) return;
  $('up-mode').value = settings.updateMode || 'ask';
  $('up-status').textContent = 'Checking…';
  try { showUpdateResult(await lookForUpdate()); }
  catch (e) { $('up-status').textContent = `Could not check for updates. ${e.message}`; }
}
async function runInstall(setStatus) {
  try {
    await installUpdate(p => setStatus(p === null ? 'Downloading the update…' : `Downloading the update… ${p}%`));
    setStatus('The update is installed. Restart to finish.');
    return true;
  } catch (e) { setStatus(`The update could not be installed. ${e.message || e}`); return false; }
}
function showBanner(text, { install } = {}) {
  $('update-text').textContent = text;
  $('update-now').hidden = !install;
  $('update-banner').hidden = false;
}
// Runs once after the app opens.
async function startupUpdateCheck() {
  if (!IS_APP || settings.updateMode === 'off') return;
  try {
    const info = await lookForUpdate();
    if (!info.available) return;
    if (settings.updateMode === 'auto' && info.signed) {
      showBanner(`Downloading version ${info.latest}…`);
      const ok = await runInstall(t => { $('update-text').textContent = t; });
      if (ok) { $('update-now').textContent = 'Restart now'; $('update-now').hidden = false; $('update-now').onclick = restartApp; }
      return;
    }
    showBanner(`Version ${info.latest} is available.`, { install: info.signed });
    if (!info.signed) { $('update-now').hidden = false; $('update-now').textContent = 'Download'; $('update-now').onclick = () => openExternal(info.installer); }
  } catch { /* offline or rate limited: stay quiet */ }
}
function wireUpdates() {
  if (!IS_APP) return;
  $('tab-update').hidden = false;
  $('up-mode').onchange = async e => { settings.updateMode = e.target.value; await persist(); toast('Saved'); };
  $('up-check').onclick = renderUpdate;
  $('up-install').onclick = async () => {
    $('up-install').disabled = true;
    const ok = await runInstall(t => { $('up-status').textContent = t; });
    $('up-install').disabled = false;
    $('up-install').hidden = ok; $('up-restart').hidden = !ok;
  };
  $('up-restart').onclick = restartApp;
  $('update-now').onclick = async () => {
    $('update-now').hidden = true;
    const ok = await runInstall(t => { $('update-text').textContent = t; });
    if (ok) { $('update-now').textContent = 'Restart now'; $('update-now').hidden = false; $('update-now').onclick = restartApp; }
  };
  $('update-notes').onclick = () => { location.hash = 'settings/update'; };
  $('update-later').onclick = () => { $('update-banner').hidden = true; };
  setTimeout(startupUpdateCheck, 4000);
}

// The sidebar (chats and projects): closes with the icon next to the name; while closed it can open
// when the cursor touches the left edge, and closes again when the cursor leaves it.
let peekTimer = 0;
function applySidebar() {
  const b = document.body.classList;
  b.toggle('side-closed', !!settings.sideClosed);
  b.toggle('side-hover', settings.sideHover !== false);
  if (!settings.sideClosed) b.remove('side-peek');
}
function setSidebarClosed(closed) {
  settings.sideClosed = !!closed;
  document.body.classList.remove('side-peek');
  applySidebar(); persist();
}
function initSidebar() {
  applySidebar();
  $('side-toggle').onclick = () => setSidebarClosed(true);   // while peeking, the icon pins the sidebar open instead (see below)
  $('side-open').onclick = () => setSidebarClosed(false);
  const peek = on => {
    clearTimeout(peekTimer);
    if (on) document.body.classList.add('side-peek');
    else peekTimer = setTimeout(() => document.body.classList.remove('side-peek'), 250);
  };
  $('side-edge').addEventListener('mouseenter', () => peek(true));
  document.querySelector('aside').addEventListener('mouseenter', () => { if (document.body.classList.contains('side-peek')) peek(true); });
  document.querySelector('aside').addEventListener('mouseleave', () => peek(false));
  // safety net: if the pointer is clearly outside the peeking sidebar, close it even when no leave event came
  document.addEventListener('mousemove', e => {
    if (!document.body.classList.contains('side-peek') || peekTimer && e.clientX <= 0) return;
    if (e.clientX > document.querySelector('aside').getBoundingClientRect().right + 12) peek(false);
  });
  $('side-toggle').addEventListener('click', e => {
    // opened by hovering: the icon keeps it open instead of closing it
    if (document.body.classList.contains('side-closed') && document.body.classList.contains('side-peek')) { e.stopImmediatePropagation(); setSidebarClosed(false); }
  }, true);
  $('side-hover').onchange = async e => { settings.sideHover = e.target.checked; applySidebar(); await persist(); toast('Saved'); };
}
async function init() {
  settings = { ...settings, ...(await db.getKV('settings')) };
  chats = await db.allChats();
  projects = await db.allProjects();
  ledger = (await db.getKV('usage')) || [];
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
  $('attach').onclick = () => $('file-input').click();
  $('file-input').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; await addFiles(files); };
  $('mic').onclick = dictate;
  $('voice-btn').onclick = voiceChat;
  $('voice-more').onclick = openVoiceOptions;
  $('effort-btn').onclick = openEffort;
  $('mode-btn').onclick = openMode;
  addEventListener('pointerdown', e => {
    if (!e.target.closest('#model-menu, #model-btn')) closeMenu();
    if (!e.target.closest('#tool-pop, #voice-more, #effort-btn, #mode-btn')) closePop();
  });
  addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); closePop(); } });
  $('composer').onsubmit = e => { e.preventDefault(); send(); };
  $('input').oninput = grow;
  $('input').onkeydown = e => {
    // Enter sends on desktop; on touch screens it adds a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); send(); }
  };
  $('stop').onclick = () => active?.controller.abort();
  $('new-chat').onclick = () => { temporary = false; newChatProject = null; newChatArtifact = false; select(null); $('input').focus(); };
  $('temp-chat').onclick = toggleTemporary;
  $('intent-yes').onclick = () => intentAnswer?.(true);
  $('intent-no').onclick = () => intentAnswer?.(false);
  $('image-model').onchange = async e => { settings.imageModel = e.target.value; await persist(); };
  $('artifacts-btn').onclick = () => { document.body.classList.remove('menu-open'); location.hash = 'artifacts'; };
  $('fb-send').onclick = sendFeedback;
  if (IS_APP) document.addEventListener('click', e => {
    const link = e.target.closest?.('a[href^="http"]');
    if (link) { e.preventDefault(); openExternal(link.href); }
  });
  $('compare-btn').onclick = () => { document.body.classList.remove('menu-open'); location.hash = 'compare'; };
  $('projects-btn').onclick = () => { document.body.classList.remove('menu-open'); location.hash = 'projects'; };
  $('chat-usage').onclick = () => { location.hash = 'settings/usage'; };
  for (const b of $('range').children) b.onclick = () => { usageRange = b.dataset.range; renderUsage(); };
  $('clear-usage').onclick = async () => {
    if (!await askConfirm({ title: 'Clear usage history?', message: 'The counts shown under each reply stay.', yes: 'Clear', danger: true })) return;
    ledger = []; await db.setKV('usage', ledger); renderUsage();
  };
  $('search').oninput = renderSidebar;
  $('search-btn').onclick = () => {
    const row = $('search-row');
    row.hidden = !row.hidden;
    if (row.hidden) { $('search').value = ''; renderSidebar(); } else $('search').focus();
  };
  $('search').onkeydown = e => { if (e.key === 'Escape') $('search-btn').click(); };
  for (const [id, key] of [['pinned-head', 'pinned'], ['recents-head', 'recents']]) {
    $(id).onclick = async () => { settings.side = { ...settings.side, [key]: !settings.side?.[key] }; await persist(); renderSidebar(); };
  }
  $('view-all').onclick = () => { showAllRecents = !showAllRecents; renderSidebar(); };
  $('get-app').onclick = () => { document.body.classList.remove('menu-open'); location.hash = 'settings/download'; };
  if (window.__TAURI__) $('get-app').hidden = true;
  addEventListener('keydown', e => { if (e.key === 'Escape') closeRowMenu(); });
  $('menu').onclick = () => document.body.classList.toggle('menu-open');
  initSidebar();
  $('shade').onclick = () => document.body.classList.remove('menu-open');
  $('open-settings').onclick = openSettings;
  $('settings-back').onclick = closeSettings;
  $('edit-profile').onclick = openProfile;
  for (const b of $('settings-page').querySelectorAll('[data-tab]')) {
    b.onclick = () => { history.replaceState(null, '', `#settings/${b.dataset.tab}`); route(); };
  }
  $('personalization-toggle').onclick = () => {
    const btn = $('personalization-toggle');
    const open = btn.getAttribute('aria-expanded') !== 'true';
    setPersonalizationOpen(open);
    const tab = location.hash.match(/^#settings\/(\w+)$/)?.[1];
    if (open && !inPersonalization(tab)) { history.replaceState(null, '', '#settings/personalization'); route(); }
    else btn.classList.toggle('chosen', !open && inPersonalization(tab));
  };
  for (const [input, key] of [['system', 'system'], ['temperature', 'temperature'], ['max-tokens', 'maxTokens'], ['search-key', 'searchKey']]) {
    $(input).onchange = async () => { settings[key] = $(input).value; await persist(); toast('Saved'); };
  }
  addEventListener('hashchange', route);
  document.body.classList.toggle('desktop', IS_APP);
  if (IS_APP) {
    $('editor-btn').hidden = false;
    $('editor-btn').onclick = () => { document.body.classList.remove('menu-open'); location.hash = 'editor'; };
    editor = initEditor({
      settings: () => settings, persist, toast, quick: quickComplete,
      mount: { view: $('editor-view'), scroller: $('scroller'), composerWrap: $('composer-wrap'), input: $('input'), composer: $('composer'), main: document.querySelector('main'),
        leave: leaveViews, newChat: () => { temporary = false; newChatProject = null; newChatArtifact = false; select(null, true); $('input').focus(); },
        toggleSidebar: () => setSidebarClosed(!settings.sideClosed), sidebarClosed: () => !!settings.sideClosed },
    });
  }
  route();
  $('export').onclick = exportData;
  $('import').onclick = () => $('import-file').click();
  $('import-file').onchange = e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; };
  $('messages').onclick = $('compare-view').onclick = e => {
    if (e.target.classList.contains('copy-code')) copy(e.target.closest('.code').querySelector('code').textContent);
    if (e.target.classList.contains('edit-code') || e.target.classList.contains('apply-code')) {
      const box = e.target.closest('.code');
      const code = box.querySelector('code').textContent, lang = box.querySelector('.code-head span').textContent;
      if (e.target.classList.contains('apply-code')) editor?.applyCode(code);
      else editor?.newFileWith(`snippet.${fenceExt(lang)}`, code);
    }
    if (e.target.classList.contains('preview-code')) {
      const box = e.target.closest('.code');
      openArtifact(box.querySelector('code').textContent, box.querySelector('.code-head span').textContent);
    }
  };
  $('art-view-preview').onclick = () => { artifact.view = 'preview'; renderArtifact(); };
  $('art-view-code').onclick = () => { artifact.view = 'code'; renderArtifact(); };
  $('art-copy').onclick = copyArtifact;
  $('art-download').onclick = downloadArtifact;
  $('art-full').onclick = () => $('artifact').classList.toggle('full');
  $('art-close').onclick = closeArtifact;
  addEventListener('keydown', e => { if (e.key === 'Escape' && artifact && !$('settings-page').offsetParent) closeArtifact(); });
  let installPrompt;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; $('install').hidden = false; });
  $('install').onclick = async () => { await installPrompt.prompt(); $('install').hidden = true; };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  if (window.__TAURI__) $('tab-download').hidden = true;
  $('tools-on').onchange = async e => { settings.toolsOn = e.target.checked; await persist(); };
  $('tools-folder').onchange = async e => { settings.toolsFolder = e.target.value.trim(); await persist(); toast('Saved'); };
  $('tools-browse').onclick = async () => {
    try {
      const dir = await window.__TAURI__.dialog.open({ directory: true, multiple: false, title: 'Choose the workspace folder' });
      if (!dir) return;
      settings.toolsFolder = dir; $('tools-folder').value = dir; await persist(); toast('Saved');
    } catch (e) { toast(`Could not open the folder picker. Type the path instead. ${e?.message || ''}`); }
  };
  $('tools-where').onchange = async e => { settings.toolsWhere = e.target.value; await persist(); };
  packages = initPackages({ getSettings: () => settings, persist, toast, onChange: fillSettings });
  $('tools-mode').onchange = async e => { settings.toolsMode = e.target.value; await persist(); };
  wireUpdates();
  if ('serviceWorker' in navigator && !window.__TAURI__) navigator.serviceWorker.register('./sw.js');
}
init().catch(e => toast(`The app could not start: ${e.message}`));
