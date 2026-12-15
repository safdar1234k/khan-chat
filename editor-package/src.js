// Entry of the KHAN Editor package. It wraps the Monaco code editor in a small, plain API
// (window.KhanEditor) so the app never touches Monaco directly. Everything runs on the user's computer.
import * as monaco from 'monaco-editor/esm/vs/editor/editor.main.js';

import { KEYWORDS, SNIPPETS } from './words.js';

const VERSION = '1.0.1';

// The app gives the address of each worker file (blob: addresses it made from the package files).
let workerUrls = {};
self.MonacoEnvironment = {
  getWorker(_id, label) {
    const kind = label === 'json' ? 'json'
      : ['css', 'scss', 'less'].includes(label) ? 'css'
      : ['html', 'handlebars', 'razor'].includes(label) ? 'html'
      : ['typescript', 'javascript'].includes(label) ? 'ts' : 'editor';
    return new Worker(workerUrls[kind] || workerUrls.editor);
  },
};

// There is no node_modules next to the user's files here, so "cannot find module" is not an error worth showing.
try {
  const ts = monaco.languages.typescript || monaco.typescript;
  if (ts) {
    const options = {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.NodeJs,
      allowNonTsExtensions: true, allowJs: true, esModuleInterop: true,
    };
    const diagnostics = { noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: [2307, 2792, 7016, 1259] };
    for (const defaults of [ts.javascriptDefaults, ts.typescriptDefaults]) {
      defaults.setCompilerOptions(options);
      defaults.setDiagnosticsOptions(diagnostics);
    }
  }
} catch { /* the editor still works without the extra settings */ }

const NAMED_KEYS = { enter: 'Enter', escape: 'Escape', space: 'Space', tab: 'Tab', backspace: 'Backspace', up: 'UpArrow', down: 'DownArrow', left: 'LeftArrow', right: 'RightArrow' };
/** Turns a text like "ctrl+shift+k" into a Monaco key code. */
function keyBinding(spec) {
  let code = 0;
  for (const part of String(spec).toLowerCase().split('+')) {
    if (part === 'ctrl' || part === 'cmd') code |= monaco.KeyMod.CtrlCmd;
    else if (part === 'shift') code |= monaco.KeyMod.Shift;
    else if (part === 'alt') code |= monaco.KeyMod.Alt;
    else if (/^[a-z]$/.test(part)) code |= monaco.KeyCode['Key' + part.toUpperCase()];
    else if (/^[0-9]$/.test(part)) code |= monaco.KeyCode['Digit' + part];
    else if (NAMED_KEYS[part]) code |= monaco.KeyCode[NAMED_KEYS[part]];
  }
  return code;
}

const SEVERITY = { 8: 'error', 4: 'warning', 2: 'info', 1: 'hint' };
const HEX = /^#[0-9a-f]{6}$/i;

function create(container, opts = {}) {
  workerUrls = opts.workers || workerUrls;
  const listeners = {};
  const emit = (name, ...args) => { for (const fn of listeners[name] || []) { try { fn(...args); } catch (e) { console.error(e); } } };
  const files = new Map();   // path -> { model, saved (alternative version id), view }
  let active = null;
  let themeName = 'khan-light';

  const uri = path => monaco.Uri.from({ scheme: 'khan', path: '/' + path });
  const pathOf = model => model.uri.path.replace(/^\//, '');
  const editor = monaco.editor.create(container, {
    model: null, automaticLayout: true, theme: 'vs',
    fontSize: opts.fontSize || 14, tabSize: opts.tabSize || 2, insertSpaces: true,
    wordWrap: opts.wordWrap ? 'on' : 'off', minimap: { enabled: opts.minimap !== false },
    fontFamily: opts.fontFamily || 'ui-monospace, "Cascadia Code", Consolas, Menlo, monospace',
    scrollBeyondLastLine: false, renderWhitespace: 'selection', bracketPairColorization: { enabled: true },
    smoothScrolling: true, cursorSmoothCaretAnimation: 'on', fixedOverflowWidgets: true, padding: { top: 8 },
  });

  const splits = [];
  const isDirty = path => { const f = files.get(path); return !!f && f.model.getAlternativeVersionId() !== f.saved; };

  function track(path, model) {
    const f = { model, saved: model.getAlternativeVersionId(), view: null };
    files.set(path, f);
    model.onDidChangeContent(() => emit('change', path, isDirty(path)));
    return f;
  }


  // ---------- Suggestions, hover actions, snippets (set up once per editor) ----------
  const extSnippets = new Map();   // owner -> [{ language, prefix, body, description }]
  let inlineFn = null;
  const kinds = monaco.languages.CompletionItemKind;
  const FN = /\b(?:def|function|func|fn|fun|sub)\s+([A-Za-z_]\w*)/g, CLS = /\b(?:class|struct|interface|enum|trait|record|module)\s+([A-Za-z_]\w*)/g;
  const WORD = /[A-Za-z_][A-Za-z0-9_]{2,}/g;
  const builtIn = new Set(['javascript', 'typescript', 'json', 'jsonc', 'css', 'scss', 'less', 'html', 'handlebars', 'razor']);
  const disposables = [];
  for (const lang of Object.keys(KEYWORDS)) {
    if (builtIn.has(lang)) continue;
    disposables.push(monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: [],
      provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position);
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
        const items = [], seen = new Set();
        const add = (label, kind, extra = {}) => { if (seen.has(label)) return; seen.add(label); items.push({ label, kind, insertText: label, range, ...extra }); };
        const text = model.getValue();
        for (const m of text.matchAll(FN)) add(m[1], kinds.Function, { detail: 'in this file', sortText: '1' + m[1] });
        for (const m of text.matchAll(CLS)) add(m[1], kinds.Class, { detail: 'in this file', sortText: '1' + m[1] });
        for (const k of KEYWORDS[lang]) add(k, kinds.Keyword, { sortText: '2' + k });
        for (const [label, body, doc] of SNIPPETS[lang] || []) {
          items.push({ label, kind: kinds.Snippet, insertText: body, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, documentation: doc, detail: 'snippet', range, sortText: '0' + label });
        }
        const here = model.getLineContent(position.lineNumber).slice(word.startColumn - 1, word.endColumn - 1);
        for (const m of text.matchAll(WORD)) if (m[0] !== here) add(m[0], kinds.Variable, { detail: 'in this file', sortText: '3' + m[0] });
        return { suggestions: items };
      },
    }));
  }
  // snippets that come from installed extensions
  // one provider per language: Monaco only asks the lower-scored '*' group when the specific one returns nothing
  for (const { id: langId } of monaco.languages.getLanguages()) disposables.push(monaco.languages.registerCompletionItemProvider(langId, {
    provideCompletionItems(model, position) {
      const lang = model.getLanguageId();
      const word = model.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
      const out = [];
      for (const list of extSnippets.values()) for (const sn of list) {
        if (sn.language && sn.language !== lang) continue;
        out.push({ label: sn.prefix, kind: kinds.Snippet, insertText: sn.body, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, documentation: sn.description || '', detail: 'snippet', range, sortText: '0' + sn.prefix });
      }
      return { suggestions: out };
    },
  }));

  const markerArg = (model, m) => ({ path: pathOf(model), line: m.startLineNumber, column: m.startColumn, endLine: m.endLineNumber, endColumn: m.endColumn, message: m.message, severity: SEVERITY[m.severity] || 'info', source: m.source || '', code: typeof m.code === 'object' ? m.code?.value : m.code });
  monaco.editor.registerCommand('khan.problem', (_accessor, action, arg) => emit('problem', action, arg));
  const link = (label, action, arg) => `[${label}](command:khan.problem?${encodeURIComponent(JSON.stringify([action, arg]))})`;
  // the pop-up when the pointer rests on an underlined mistake: the message, then Fix / View problem / Explain
  disposables.push(monaco.languages.registerHoverProvider('*', {
    provideHover(model, position) {
      if (model.uri.scheme !== 'khan') return null;
      const hit = monaco.editor.getModelMarkers({ resource: model.uri }).find(m => m.severity >= 4 && position.lineNumber >= m.startLineNumber && position.lineNumber <= m.endLineNumber
        && (position.lineNumber !== m.startLineNumber || position.column >= m.startColumn) && (position.lineNumber !== m.endLineNumber || position.column <= m.endColumn));
      if (!hit) return null;
      const arg = markerArg(model, hit);
      return { range: new monaco.Range(hit.startLineNumber, hit.startColumn, hit.endLineNumber, hit.endColumn),
        contents: [{ value: `${link('Fix with KHAN', 'fix', arg)} &nbsp;·&nbsp; ${link('View problem', 'view', arg)} &nbsp;·&nbsp; ${link('Explain', 'explain', arg)}`, isTrusted: true }] };
    },
  }));
  disposables.push(monaco.languages.registerCodeActionProvider('*', {
    provideCodeActions(model, _range, context) {
      if (model.uri.scheme !== 'khan') return { actions: [], dispose() {} };
      const actions = context.markers.filter(m => m.severity >= 4).flatMap(m => {
        const arg = markerArg(model, m);
        return [{ title: 'Fix with KHAN', kind: 'quickfix', diagnostics: [m], isPreferred: false, command: { id: 'khan.problem', title: 'Fix with KHAN', arguments: ['fix', arg] } },
          { title: 'Explain this problem with KHAN', kind: 'quickfix', diagnostics: [m], command: { id: 'khan.problem', title: 'Explain', arguments: ['explain', arg] } }];
      });
      return { actions, dispose() {} };
    },
  }, { providedCodeActionKinds: ['quickfix'] }));
  // grey "ghost" text as you type, when the app gives a function for it
  disposables.push(monaco.languages.registerInlineCompletionsProvider('*', {
    async provideInlineCompletions(model, position, _ctx, token) {
      if (!inlineFn || model.uri.scheme !== 'khan') return { items: [] };
      await new Promise(r => setTimeout(r, 600));
      if (token.isCancellationRequested) return { items: [] };
      const ctl = new AbortController();
      token.onCancellationRequested(() => ctl.abort());
      const offset = model.getOffsetAt(position), text = model.getValue();
      try {
        const out = await inlineFn({ path: pathOf(model), language: model.getLanguageId(), prefix: text.slice(Math.max(0, offset - 3000), offset), suffix: text.slice(offset, offset + 1000), signal: ctl.signal });
        if (!out || token.isCancellationRequested) return { items: [] };
        return { items: [{ insertText: out, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
      } catch { return { items: [] }; }
    },
    freeInlineCompletions() {},
  }));

  const api = {
    version: VERSION,
    monacoVersion: monaco.version || '',
    on(name, fn) { (listeners[name] ||= []).push(fn); return () => { listeners[name] = (listeners[name] || []).filter(x => x !== fn); }; },

    /** Opens a file (a no-op when it is already open) and shows it unless activate is false. */
    open(path, text, { activate = true } = {}) {
      if (!files.has(path)) track(path, monaco.editor.createModel(String(text ?? ''), undefined, uri(path)));
      if (activate) api.activate(path);
    },
    activate(path) {
      const f = files.get(path);
      if (!f) return false;
      if (active && files.has(active)) files.get(active).view = editor.saveViewState();
      active = path;
      editor.setModel(f.model);
      if (f.view) editor.restoreViewState(f.view);
      emit('active', path);
      return true;
    },
    close(path) {
      const f = files.get(path);
      if (!f) return;
      if (active === path) { editor.setModel(null); active = null; }
      for (const v of splits) if (v.path() === path) v.show(null);
      f.model.dispose();
      files.delete(path);
    },
    has: path => files.has(path),
    paths: () => [...files.keys()],
    active: () => active,
    isDirty,
    getText(path = active) { return files.get(path)?.model.getValue() ?? null; },
    /** Replaces the whole text and keeps the undo history. markSaved is true after a reload from disk. */
    setText(path, text, { markSaved = false } = {}) {
      const f = files.get(path);
      if (!f) return;
      if (f.model.getValue() !== text) f.model.pushEditOperations([], [{ range: f.model.getFullModelRange(), text }], () => null);
      if (markSaved) api.markSaved(path);
    },
    markSaved(path) {
      const f = files.get(path);
      if (!f) return;
      f.saved = f.model.getAlternativeVersionId();
      emit('change', path, false);
    },
    /** Moves an open file to a new path (after a rename on disk). */
    rename(from, to) {
      const f = files.get(from);
      if (!f || files.has(to)) return;
      const dirty = isDirty(from), wasActive = active === from;
      const view = wasActive ? editor.saveViewState() : f.view;
      const text = f.model.getValue();
      if (wasActive) { editor.setModel(null); active = null; }
      const inSplit = splits.filter(v => v.path() === from);
      inSplit.forEach(v => v.show(null));
      f.model.dispose();
      files.delete(from);
      const made = track(to, monaco.editor.createModel(text, undefined, uri(to)));
      if (dirty) made.saved = -1;
      made.view = view;
      inSplit.forEach(v => v.show(to));
      if (wasActive) api.activate(to);
    },
    selection() {
      const model = editor.getModel(), sel = editor.getSelection();
      if (!model || !sel) return null;
      return {
        path: pathOf(model), text: model.getValueInRange(sel), empty: sel.isEmpty(),
        startLine: sel.startLineNumber, endLine: sel.endLineNumber, startColumn: sel.startColumn, endColumn: sel.endColumn,
        startOffset: model.getOffsetAt(sel.getStartPosition()), endOffset: model.getOffsetAt(sel.getEndPosition()),
      };
    },
    /** Replaces the current selection, or inserts at the cursor when nothing is selected. */
    replaceSelection(text) {
      const sel = editor.getSelection();
      if (!sel || !editor.getModel()) return;
      editor.executeEdits('khan', [{ range: sel, text, forceMoveMarkers: true }]);
      editor.focus();
    },
    /** Replaces a range of lines (1-based, inclusive) in an open file. */
    replaceLines(path, startLine, endLine, text) {
      const f = files.get(path);
      if (!f) return;
      const m = f.model;
      const range = new monaco.Range(startLine, 1, endLine, m.getLineMaxColumn(endLine));
      m.pushEditOperations([], [{ range, text }], () => null);
    },
    reveal(path, line = 1, column = 1) {
      if (active !== path) api.activate(path);
      editor.revealLineInCenter(line);
      editor.setPosition({ lineNumber: line, column });
      editor.focus();
    },
    position() { const p = editor.getPosition(); return p ? { line: p.lineNumber, column: p.column } : null; },
    language(path = active) { return files.get(path)?.model.getLanguageId() || 'plaintext'; },
    eol(path = active) { return files.get(path)?.model.getEOL() === '\r\n' ? 'CRLF' : 'LF'; },
    markers() {
      return monaco.editor.getModelMarkers({}).filter(m => m.resource.scheme === 'khan').map(m => ({
        path: m.resource.path.replace(/^\//, ''), line: m.startLineNumber, column: m.startColumn, endLine: m.endLineNumber, endColumn: m.endColumn,
        message: m.message, severity: SEVERITY[m.severity] || 'info', source: m.source || '',
      }));
    },
    /** Marks problems found by the app (for example by a Python check). list: [{ line, column, endLine, endColumn, message, severity: 'error'|'warning'|'info', source }]. An empty list clears them. */
    setMarkers(path, owner, list) {
      const f = files.get(path);
      if (!f) return;
      const sev = { error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning, info: monaco.MarkerSeverity.Info };
      monaco.editor.setModelMarkers(f.model, 'khan-' + owner, (list || []).map(m => {
        const line = Math.max(1, Math.min(f.model.getLineCount(), m.line | 0 || 1));
        const col = Math.max(1, m.column | 0 || 1);
        const end = m.endLine ? { l: Math.min(f.model.getLineCount(), m.endLine | 0), c: Math.max(1, m.endColumn | 0 || col + 1) } : { l: line, c: Math.max(col + 1, f.model.getLineMaxColumn(line)) };
        return { severity: sev[m.severity] || sev.error, message: String(m.message || ''), source: m.source || owner, startLineNumber: line, startColumn: col, endLineNumber: end.l, endColumn: end.c };
      }));
    },
    /** Snippets from extensions. owner identifies the extension; an empty list removes them. */
    setSnippets(owner, list) { if (list?.length) extSnippets.set(owner, list); else extSnippets.delete(owner); },
    /** Adds a colour theme (Monaco theme data: { base, inherit, rules, colors }) and switches to it. */
    defineTheme(name, data) { monaco.editor.defineTheme(name, data); },
    useTheme(name) { monaco.editor.setTheme(name || themeName); },
    /** fn({ path, language, prefix, suffix, signal }) returns text to suggest, or null to turn ghost text off. */
    setInlineProvider(fn) { inlineFn = fn || null; editor.updateOptions({ inlineSuggest: { enabled: !!fn } }); },
    /** A second view of the open files next to the first (split editor). Typing in one shows in the other. */
    split(box) {
      const second = monaco.editor.create(box, { model: null, automaticLayout: true, theme: themeName, fontSize: editor.getOption(monaco.editor.EditorOption.fontSize),
        fontFamily: opts.fontFamily || 'ui-monospace, "Cascadia Code", Consolas, Menlo, monospace', minimap: { enabled: false }, scrollBeyondLastLine: false, fixedOverflowWidgets: true, padding: { top: 8 } });
      let showing = null;
      const view = {
        show(path) { const f = files.get(path); showing = f ? path : null; second.setModel(f ? f.model : null); },
        path: () => showing,
        layout() { second.layout(); },
        focus() { second.focus(); },
        dispose() { second.dispose(); const i = splits.indexOf(view); if (i >= 0) splits.splice(i, 1); },
      };
      splits.push(view);
      return view;
    },
    setOptions(o) {
      const next = {};
      if (o.fontSize) next.fontSize = o.fontSize;
      if (o.tabSize) next.tabSize = o.tabSize;
      if (o.wordWrap != null) next.wordWrap = o.wordWrap ? 'on' : 'off';
      if (o.minimap != null) next.minimap = { enabled: !!o.minimap };
      if (o.fontFamily) next.fontFamily = o.fontFamily;
      editor.updateOptions(next);
      if (o.tabSize) for (const f of files.values()) f.model.updateOptions({ tabSize: o.tabSize });
    },
    /** dark: true or false; background and foreground are optional #rrggbb colours that match the app theme. */
    setTheme({ dark, background, foreground, line } = {}) {
      const colors = {};
      if (HEX.test(background || '')) colors['editor.background'] = background;
      if (HEX.test(foreground || '')) colors['editor.foreground'] = foreground;
      if (HEX.test(line || '')) { colors['editorLineNumber.foreground'] = line; colors['editorWidget.border'] = line; }
      themeName = 'khan-' + (dark ? 'dark' : 'light') + '-' + Object.values(colors).join('').replace(/#/g, '');
      monaco.editor.defineTheme(themeName, { base: dark ? 'vs-dark' : 'vs', inherit: true, rules: [], colors });
      monaco.editor.setTheme(themeName);
    },
    focus() { editor.focus(); },
    layout() { editor.layout(); },
    /** Runs one of the editor's own commands, for example "actions.find" or "editor.action.formatDocument". */
    trigger(id, arg) { editor.focus(); return editor.trigger('khan', id, arg ?? null); },
    addAction({ id, label, keys, menu = true, order = 1, run }) {
      return editor.addAction({
        id, label, keybindings: keys ? [keyBinding(keys)] : undefined,
        contextMenuGroupId: menu ? 'khan' : undefined, contextMenuOrder: order, run: () => run(),
      });
    },
    /** Shows two texts side by side (or in one column) inside `el`. Returns { getModified, dispose }. */
    diff(el, { path, original, modified, inline = false }) {
      const diffEditor = monaco.editor.createDiffEditor(el, {
        automaticLayout: true, renderSideBySide: !inline, originalEditable: false, readOnly: false,
        scrollBeyondLastLine: false, fontSize: editor.getOption(monaco.editor.EditorOption.fontSize), fixedOverflowWidgets: true,
        renderSideBySideInlineBreakpoint: 700,
      });
      const o = monaco.editor.createModel(original, undefined, monaco.Uri.from({ scheme: 'khan-before', path: '/' + path }));
      const m = monaco.editor.createModel(modified, undefined, monaco.Uri.from({ scheme: 'khan-after', path: '/' + path }));
      diffEditor.setModel({ original: o, modified: m });
      return {
        getModified: () => m.getValue(),
        changes: () => diffEditor.getLineChanges()?.length ?? 0,
        dispose() { diffEditor.dispose(); o.dispose(); m.dispose(); },
      };
    },
    dispose() {
      for (const f of files.values()) f.model.dispose();
      files.clear();
      editor.dispose();
    },
  };

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => emit('save', active));
  editor.onDidChangeCursorPosition(e => emit('cursor', { line: e.position.lineNumber, column: e.position.column }));
  editor.onDidChangeCursorSelection(() => emit('selection'));
  monaco.editor.onDidChangeMarkers(() => emit('markers'));
  editor.onDidBlurEditorText(() => emit('blur'));
  api.setTheme({ dark: !!opts.dark, background: opts.background, foreground: opts.foreground, line: opts.line });
  return api;
}

window.KhanEditor = { version: VERSION, create };
