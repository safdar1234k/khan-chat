// A very small stand-in for the KHAN Editor package, used only by host-test.mjs.
// It offers the same window.KhanEditor API as src.js, with plain textareas instead of Monaco,
// so the app's own editor screen can be tested without building Monaco.
(() => {
  const create = (container, opts = {}) => {
    const listeners = {};
    const emit = (n, ...a) => (listeners[n] || []).forEach(f => f(...a));
    const files = new Map();       // path -> { text, savedText }
    let active = null;
    const area = document.createElement('textarea');
    area.className = 'stub-monaco';
    area.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
    container.append(area);
    area.addEventListener('input', () => { if (active) { files.get(active).text = area.value; emit('change', active, api.isDirty(active)); } });
    const api = {
      version: 'stub', options: opts,
      on(n, f) { (listeners[n] ||= []).push(f); return () => {}; },
      open(path, text, { activate = true } = {}) { files.set(path, { text, savedText: text }); if (activate) api.activate(path); else emit('change', path, false); },
      activate(path) { if (!files.has(path)) return; active = path; area.value = files.get(path).text; emit('active', path); },
      close(path) { files.delete(path); if (active === path) { active = [...files.keys()].pop() || null; area.value = active ? files.get(active).text : ''; emit('active', active); } else emit('change', path, false); },
      has: p => files.has(p), paths: () => [...files.keys()], active: () => active,
      isDirty: p => !!files.get(p) && files.get(p).text !== files.get(p).savedText,
      getText: (p = active) => files.get(p)?.text ?? null,
      setText(p, text, { markSaved = false } = {}) { const f = files.get(p); if (!f) return; f.text = text; if (markSaved) f.savedText = text; if (p === active) area.value = text; emit('change', p, api.isDirty(p)); },
      markSaved(p) { const f = files.get(p); if (f) { f.savedText = f.text; emit('change', p, false); } },
      rename(a, b) { const f = files.get(a); files.delete(a); files.set(b, f); if (active === a) active = b; emit('change', b, api.isDirty(b)); emit('active', active); },
      selection() {
        if (!active) return null;
        const s = area.selectionStart, e = area.selectionEnd, t = area.value;
        const line = i => t.slice(0, i).split('\n').length;
        return { path: active, text: t.slice(s, e), empty: s === e, startLine: line(s), endLine: line(e), startColumn: 1, endColumn: 1, startOffset: s, endOffset: e };
      },
      replaceSelection(text) { area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); },
      replaceLines() {}, reveal(p, line) { if (active !== p) api.activate(p); window.__lastReveal = [p, line]; },
      position: () => ({ line: 1, column: 1 }), language: p => (/\.js$/.test(p || active || '') ? 'javascript' : 'plaintext'),
      eol: () => 'LF', markers: () => window.__markers || [],
      setOptions(o) { window.__options = { ...(window.__options || {}), ...o }; }, setTheme(t) { window.__theme = t; },
      focus() { area.focus(); }, layout() {}, trigger() {},
      addAction({ id, run }) { (window.__actions ||= {})[id] = run; return {}; },
      diff(el, { original, modified }) {
        const a = Object.assign(document.createElement('textarea'), { value: original, readOnly: true, className: 'stub-diff-before' });
        const b = Object.assign(document.createElement('textarea'), { value: modified, className: 'stub-diff-after' });
        el.append(a, b);
        return { getModified: () => b.value, changes: () => (original === modified ? 0 : 1), dispose() { a.remove(); b.remove(); } };
      },
      dispose() { area.remove(); },
    };
    return api;
  };
  window.KhanEditor = { version: 'stub', create };
})();
