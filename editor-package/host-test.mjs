// Tests the editor screen inside KHAN Chat (explorer, tabs, saving, panels, AI changes and undo) in a real browser.
// The Monaco editor is replaced by a tiny stand-in (stub/khan-editor-stub.js) and the desktop app's commands by an
// in-memory folder, so this checks the app's own code, not Monaco (test.mjs checks the real package).
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/json' };
const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  let file = normalize(join(root, url === '/' ? 'index.html' : url));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  let body = readFileSync(file);
  if (file.endsWith('index.html')) {   // the same changes the desktop build makes to the security rules
    body = Buffer.from(String(body).replace("script-src 'self';", "script-src 'self' blob:;").replace("object-src 'none';", "object-src 'none'; worker-src blob:; font-src data: blob:;"));
  }
  res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
  res.end(body);
}).listen(8767);

const stubJs = readFileSync(join(root, 'editor-package/stub/khan-editor-stub.js'), 'utf8');

// Runs in the page before the app starts: a fake desktop app with an in-memory folder.
const fakeDesktop = stub => {
  const files = new Map([
    ['README.md', '# Demo\n'], ['src/app.js', 'const a = 1;\nconsole.log(a);\n'], ['src/util.js', 'export const x = 2;\n'], ['notes/todo.txt', 'TODO one\n'],
  ]);
  const dirs = new Set(['', 'src', 'notes']);
  const trash = new Map();
  const enc = new TextEncoder(), dec = new TextDecoder();
  const ls = d => {
    const out = [];
    for (const dd of dirs) if (dd && dd.split('/').slice(0, -1).join('/') === d) out.push({ name: dd.split('/').pop(), dir: true, size: 0, modified: 1 });
    for (const [p, t] of files) if (p.split('/').slice(0, -1).join('/') === d) out.push({ name: p.split('/').pop(), dir: false, size: t.length, modified: 1 });
    return out.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  };
  const ensure = p => { let d = ''; for (const part of p.split('/').slice(0, -1)) { d = d ? d + '/' + part : part; dirs.add(d); } };
  const calls = [];
  window.__calls = calls; window.__files = files;
  const handlers = {
    pkg_list: () => JSON.stringify({ editor: { version: '1.0.0' } }),
    pkg_read_file: ({ name }) => enc.encode(name === 'editor.js' ? stub : '').buffer,
    ws_readdir: ({ path }) => JSON.stringify({ entries: ls(path), truncated: false }),
    ws_stat: ({ path }) => JSON.stringify(dirs.has(path) ? { name: path, dir: true, size: 0, modified: 1 } : files.has(path) ? { name: path, dir: false, size: files.get(path).length, modified: 1 } : null),
    ws_read_bytes: ({ path }) => { if (!files.has(path)) throw new Error('not found'); return enc.encode(files.get(path)).buffer; },
    ws_write: ({ path, content }) => { ensure(path); files.set(path, content); return 'ok'; },
    ws_mkdir: ({ path }) => { dirs.add(path); return 'ok'; },
    ws_rename: ({ from, to }) => { files.set(to, files.get(from)); files.delete(from); return 'ok'; },
    ws_trash: ({ path }) => { const id = 't' + trash.size; trash.set(id, [path, files.get(path)]); files.delete(path); return id; },
    ws_restore: ({ id }) => { const [p, t] = trash.get(id); files.set(p, t); return p; },
    ws_search: ({ query }) => JSON.stringify({ hits: [...files].flatMap(([p, t]) => t.split('\n').map((l, i) => [p, i + 1, l]).filter(x => x[2].includes(query)).map(x => ({ path: x[0], line: x[1], text: x[2] }))), truncated: false }),
    ws_run: ({ command }) => 'ran: ' + command,
  };
  window.__TAURI__ = {
    core: { invoke: async (cmd, args) => { calls.push(cmd); if (!handlers[cmd]) throw new Error('no fake for ' + cmd); return handlers[cmd](args || {}); } },
    event: { listen: async () => () => {} }, app: { getVersion: async () => '0.6.0' },
    dialog: { open: async () => '/other/folder' }, opener: { openUrl() {}, revealItemInDir() {} },
  };
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error' && !/api\.github\.com|Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.addInitScript(fakeDesktop, stubJs);
await page.addInitScript(() => { try { indexedDB.deleteDatabase('khanchat'); } catch {} });

let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`); if (!ok) failed++; };

// The editing rules the assistant's edit_file tool follows (plain functions, no browser needed).
const { applyEdit, lineRange } = await import(new URL('../js/tools.js', import.meta.url));
const throws = fn => { try { fn(); return ''; } catch (e) { return e.message; } };
check('edit_file replaces one exact match', applyEdit('a b c', { old: 'b', new: 'X' }) === 'a X c');
check('edit_file refuses text that appears twice', /2 times/.test(throws(() => applyEdit('b b', { old: 'b', new: 'X' }))));
check('edit_file can replace every match with "all"', applyEdit('b b', { old: 'b', new: 'X', all: true }) === 'X X');
check('edit_file refuses text that is not there', /not found/.test(throws(() => applyEdit('abc', { old: 'z', new: 'X' }))));
check('edit_file keeps $ in the new text as written', applyEdit('a', { old: 'a', new: '$&$1' }) === '$&$1');
check('read_file line ranges are numbered', lineRange('x\ny\nz', 2, 3) === '2: y\n3: z');

const text = sel => page.locator(sel).first().innerText();
const wait = (fn, arg, ms = 4000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

await page.goto('http://localhost:8767/');
await page.waitForSelector('#editor-btn:not([hidden])');
if (await page.locator('#profile[open]').count()) { await page.fill('#profile-name', 'Tester'); await page.click('#profile-form button[type=submit]'); await page.waitForSelector('#profile:not([open])', { state: 'attached' }); }
check('sidebar shows "Code editor" in the desktop app', true);

// Point the app at the workspace folder, then open the editor.
await page.evaluate(async () => {
  const open = indexedDB.open('khanchat'); await new Promise(r => { open.onsuccess = r; open.onupgradeneeded = r; });
});
await page.evaluate(() => { location.hash = 'settings/personalization'; });
await page.waitForSelector('#tools-folder');
await page.fill('#tools-folder', '/work/demo'); await page.locator('#tools-folder').dispatchEvent('change');
await page.evaluate(() => { location.hash = ''; });
await page.click('#editor-btn');
check('editor opens at #editor', await wait(() => location.hash === '#editor' && document.getElementById('ed-app')?.hidden === false));
check('chat moved into the right panel', await wait(() => document.getElementById('ed-chat').contains(document.getElementById('scroller')) && document.getElementById('ed-chat').contains(document.getElementById('composer-wrap'))));
check('explorer lists the folder', await wait(() => /README\.md/.test(document.getElementById('ed-side').innerText) && /src/.test(document.getElementById('ed-side').innerText)));

if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-empty.png') });
// Open a file
await page.getByRole('button', { name: 'README.md' }).first().click();
check('opening a file adds a tab and shows the text', await wait(() => document.querySelector('.ed-tab.active')?.innerText.includes('README.md') && document.querySelector('.stub-monaco').value === '# Demo\n'));

// Edit and save
await page.fill('.stub-monaco', '# Demo\nmore\n');
check('typing marks the tab unsaved', await wait(() => !!document.querySelector('.ed-tab.active .ed-dot')));
await page.keyboard.press('Control+s');
check('Ctrl+S writes the file', await wait(() => window.__files.get('README.md') === '# Demo\nmore\n'));
check('saved state clears the dot', await wait(() => !document.querySelector('.ed-tab.active .ed-dot')));

// Quick open
await page.keyboard.press('Control+p');
await page.keyboard.type('util');
check('Ctrl+P finds files by name', await wait(() => /util\.js/.test(document.querySelector('.ed-palette-list')?.innerText || '')));
await page.keyboard.press('Enter');
check('quick open opens the file', await wait(() => document.querySelector('.ed-tab.active')?.innerText.includes('util.js')));

// Search
await page.keyboard.press('Control+Shift+f');
await page.keyboard.type('TODO'); await page.keyboard.press('Enter');
check('search in files lists matches', await wait(() => /notes\/todo\.txt/.test(document.querySelector('.ed-results')?.innerText || '')));
await page.locator('.ed-hit').first().click();
check('clicking a match opens the file', await wait(() => document.querySelector('.ed-tab.active')?.innerText.includes('todo.txt')));

// Panels: activity bar icons open and close the side panel, like VS Code
const sideW = () => page.evaluate(() => document.getElementById('ed-side').offsetWidth);
check('no toggle icons are left in the page header', await page.locator('header #ed-toggle-side, header #ed-toggle-chat').count() === 0);
await page.click('#ed-activity [data-view=files]');   // Search was showing, so this switches to Explorer
await wait(() => !document.querySelector('.ed-tree-box').closest('.ed-view').hidden);
await page.click('#ed-activity [data-view=files]');
check('clicking the open Explorer icon closes the side panel', await wait(() => document.getElementById('ed-side').offsetWidth === 0));
await page.click('#ed-activity [data-view=files]');
check('clicking it again opens the Explorer', await wait(() => document.getElementById('ed-side').offsetWidth > 100 && !document.querySelector('.ed-tree-box').hidden));
await page.click('#ed-activity [data-view=search]');
check('the Search icon switches the panel to Search', await wait(() => !document.querySelector('.ed-search').hidden && document.querySelector('.ed-tree-box').closest('.ed-view').hidden));
await page.click('#ed-activity [data-view=run]');
check('the Run icon shows the Run view', await wait(() => /Run/.test(document.querySelector('.ed-run').innerText) && !document.querySelector('.ed-run').hidden));
await page.click('#ed-activity [data-view=files]');
await page.click('#ed-titlebar .ed-tb-group button:nth-child(3)');
check('title bar button hides the chat panel', await wait(() => document.getElementById('ed-chat').offsetWidth === 0));
await page.click('#ed-titlebar .ed-tb-group button:nth-child(3)');
check('and shows it again', await wait(() => document.getElementById('ed-chat').offsetWidth > 100));
await page.click('#ed-chat-head button[title^="Close the chat"]');
check('the chat panel has its own close button', await wait(() => document.getElementById('ed-chat').offsetWidth === 0));
await page.keyboard.press('Control+j');
check('Ctrl+J brings the chat back', await wait(() => document.getElementById('ed-chat').offsetWidth > 100));
const asideW = () => page.evaluate(() => document.querySelector('aside').offsetWidth);
await page.click('#ed-titlebar > button:first-child');
check('title bar button hides the KHAN Chat sidebar (chats, projects)', await wait(() => document.querySelector('aside').offsetWidth === 0));
await page.click('#ed-titlebar > button:first-child');
check('and shows it again', await wait(() => document.querySelector('aside').offsetWidth > 100));

// Sidebar: name, icon, hover opening and its setting
check('the sidebar shows the KHAN Chat name above New chat', await page.evaluate(() => { const b = document.querySelector('.side-brand'); const n = document.getElementById('new-chat'); return /KHAN Chat/.test(b.innerText) && b.getBoundingClientRect().bottom <= n.getBoundingClientRect().top + 1 && b.querySelector('#side-toggle').getBoundingClientRect().left < b.querySelector('.brand-name').getBoundingClientRect().left; }));
await page.click('#side-toggle');
check('the icon closes the sidebar', await wait(() => document.querySelector('aside').offsetWidth === 0 && document.body.classList.contains('side-closed')));
await page.mouse.move(400, 300); await page.mouse.move(3, 300);
check('moving the cursor to the left edge opens it', await wait(() => document.body.classList.contains('side-peek') && document.querySelector('aside').offsetWidth > 100));
await page.mouse.move(40, 300); await page.mouse.move(700, 300, { steps: 12 }); await page.mouse.move(900, 500, { steps: 4 });
await new Promise(r => setTimeout(r, 1500));
console.log('STATE', JSON.stringify(await page.evaluate(() => ({ c: document.body.className, w: document.querySelector('aside').offsetWidth, r: document.querySelector('aside').getBoundingClientRect().right, vw: innerWidth, hover: [...document.querySelectorAll(':hover')].map(n => n.tagName + '#' + n.id).join(' ') }))));
check('moving away closes it again', await wait(() => !document.body.classList.contains('side-peek') && document.querySelector('aside').offsetWidth === 0, undefined, 6000));
await page.mouse.move(3, 300); await wait(() => document.body.classList.contains('side-peek'));
await page.click('#side-toggle');
check('the icon keeps a hover-opened sidebar open', await wait(() => !document.body.classList.contains('side-closed') && document.querySelector('aside').offsetWidth > 100));
await page.mouse.move(700, 300);
check('and it stays open after the cursor leaves', await wait(() => document.querySelector('aside').offsetWidth > 100));
await page.click('#side-toggle'); await page.mouse.move(400, 300);
await page.evaluate(() => { location.hash = 'settings/personalization'; });
await page.waitForSelector('#side-hover');
await page.uncheck('#side-hover');
await page.evaluate(() => { location.hash = 'editor'; });
await page.mouse.move(400, 300); await page.mouse.move(3, 300); await page.waitForTimeout(500);
check('with the setting off the hover does not open it', await page.evaluate(() => document.querySelector('aside').offsetWidth === 0));
await page.evaluate(() => { location.hash = 'settings/personalization'; });
await page.waitForSelector('#side-hover'); await page.check('#side-hover');
await page.evaluate(() => { location.hash = 'editor'; });
await page.click('#side-open');
check('the icon in the header opens the sidebar again', await wait(() => document.querySelector('aside').offsetWidth > 100));

// AI change: review (Manual) then Accept
const result = page.evaluate(() => document.getElementById('editor-view').khanEditor.change({ tool: 'edit_file', path: 'src/app.js', old: 'const a = 1;', new: 'const a = 2;' }, { auto: false }));
check('manual mode shows the review view', await wait(() => !!document.querySelector('.ed-review .stub-diff-after')));
await page.click('.ed-review .primary');
const r1 = await result;
check('accepting writes the file', /Edited src\/app\.js/.test(r1) && (await page.evaluate(() => window.__files.get('src/app.js'))).startsWith('const a = 2;'), r1);
const r2 = await page.evaluate(() => document.getElementById('editor-view').khanEditor.change({ tool: 'edit_file', path: 'src/app.js', old: 'nothing like this', new: 'x' }, { auto: false }));
check('a wrong "old" text is reported to the assistant', /not found/.test(r2), r2);
const rej = page.evaluate(() => document.getElementById('editor-view').khanEditor.change({ tool: 'write_file', path: 'src/new.js', content: 'hi' }, { auto: false }));
await wait(() => !!document.querySelector('.ed-review'));
await page.keyboard.press('Escape');
check('Esc rejects and nothing is written', /rejected/.test(await rej) && !(await page.evaluate(() => window.__files.has('src/new.js'))));
const r3 = await page.evaluate(() => document.getElementById('editor-view').khanEditor.change({ tool: 'write_file', path: 'src/auto.js', content: 'auto' }, { auto: true }));
check('auto mode writes at once and opens the file', /Created src\/auto\.js/.test(r3) && await wait(() => document.querySelector('.ed-tab.active')?.innerText.includes('auto.js')), r3);
check('status bar offers undo', await wait(() => /Undo 2 AI changes/.test(document.getElementById('ed-status').innerText)));
await page.evaluate(() => document.getElementById('editor-view').khanEditor.undo());
check('Undo AI changes restores the old file and removes the new one', await wait(() => window.__files.get('src/app.js') === 'const a = 1;\nconsole.log(a);\n' && !window.__files.has('src/auto.js')));

if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
// Context for the assistant
const ctxText = await page.evaluate(() => document.getElementById('editor-view').khanEditor.context());
check('assistant context names the folder, active file and tabs', /Open tabs:/.test(ctxText) && /Active file:/.test(ctxText), ctxText.slice(0, 200));

// Close button and chats: leaving the editor keeps the open files
await page.click('#ed-titlebar button[title^="Close the editor"]');
check('the X in the title bar closes the editor', await wait(() => location.hash === '' && document.getElementById('editor-view').hidden));
await page.click('#editor-btn');
check('reopening shows the same open files', await wait(() => document.querySelectorAll('.ed-tab').length >= 4));
await page.evaluate(() => { document.getElementById('new-chat').click(); });
check('clicking New chat or a chat leaves the editor', await wait(() => location.hash === '' && document.getElementById('editor-view').hidden));
await page.click('#editor-btn'); await wait(() => !document.getElementById('ed-app').hidden);
await page.click('#ed-chat-head button[title="New chat"]');
check('the + in the editor chat panel stays in the editor', await wait(() => location.hash === '#editor'));
// Leave the editor: chat goes home
await page.evaluate(() => { location.hash = ''; });
check('leaving the editor moves the chat back', await wait(() => document.querySelector('main').contains(document.getElementById('scroller')) && document.getElementById('editor-view').hidden));

check('no errors in the page', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
