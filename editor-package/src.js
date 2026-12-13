// Entry of the KHAN Editor package. It wraps the Monaco code editor in a small, plain API
// (window.KhanEditor) so the app never touches Monaco directly. Everything runs on the user's computer.
import * as monaco from 'monaco-editor/esm/vs/editor/editor.main.js';

const VERSION = '1.0.0';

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

  const isDirty = path => { const f = files.get(path); return !!f && f.model.getAlternativeVersionId() !== f.saved; };

  function track(path, model) {
    const f = { model, saved: model.getAlternativeVersionId(), view: null };
    files.set(path, f);
    model.onDidChangeContent(() => emit('change', path, isDirty(path)));
    return f;
  }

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
      f.model.dispose();
      files.delete(from);
      const made = track(to, monaco.editor.createModel(text, undefined, uri(to)));
      if (dirty) made.saved = -1;
      made.view = view;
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
        path: m.resource.path.replace(/^\//, ''), line: m.startLineNumber, column: m.startColumn,
        message: m.message, severity: SEVERITY[m.severity] || 'info',
      }));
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
    trigger(id) { editor.focus(); return editor.trigger('khan', id, null); },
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
