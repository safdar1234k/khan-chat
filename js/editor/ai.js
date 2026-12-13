// The AI side of the editor: what the assistant is told about the open folder and file, review of its changes,
// "Undo AI changes", and the Alt+K "Edit with KHAN" action.
import { applyEdit } from '../tools.js';
import { askText } from '../dialogs.js';
import { el } from './dom.js';
import { norm, basename, isSecretName } from './fs.js';

const MAX_FILE_IN_CONTEXT = 30000;
const MAX_SELECTION = 8000;
const MAX_PROBLEMS = 15;

const stripFence = text => {
  const m = String(text).trim().match(/^```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  return m ? m[1] : String(text).replace(/^\n+|\n+$/g, '');
};

/**
 * h: {
 *   ed()             the editor instance, or null
 *   ws()             the workspace API (fs.js workspaceApi), or null
 *   stage()          the element the review view covers
 *   toast(text)
 *   quick(system, user, signal)  one short model call that returns text
 *   saved(path, text)  tells the screen a file was written: updates the tab, the tree and the status
 *   removed(path)      tells the screen a file was moved to the trash
 * }
 */
export function createAi(h) {
  const checkpoints = [];   // { path, before (null when the file did not exist), after }
  let review = null;        // the open review view: { done(text|null) }

  // ---------- What the assistant is told ----------
  function context(explorer) {
    const ed = h.ed();
    if (!ed) return '';
    const lines = [`The user has the code editor open. The workspace folder is the project root: "${basename(h.ws().root.replace(/[\\/]+$/, '')) || h.ws().root}". Paths in tool calls are relative to it.`];
    const outline = explorer?.outline(120);
    if (outline) lines.push('Folder (opened parts):\n' + outline);
    const tabs = ed.paths();
    if (tabs.length) lines.push('Open tabs: ' + tabs.map(p => p + (ed.isDirty(p) ? ' (unsaved)' : '')).join(', '));
    const path = ed.active();
    if (path) {
      const pos = ed.position();
      lines.push(`Active file: ${path} (${ed.language(path)})${pos ? `, cursor at line ${pos.line}` : ''}.`);
      const sel = ed.selection();
      if (sel && !sel.empty && !isSecretName(path)) {
        lines.push(`Selected code (lines ${sel.startLine}-${sel.endLine}):\n\`\`\`\n${sel.text.slice(0, MAX_SELECTION)}\n\`\`\``);
      }
      if (isSecretName(path)) lines.push('(This file looks like it holds secrets, so its content is not shown. Ask the user before reading it.)');
      else {
        const text = ed.getText(path) ?? '';
        lines.push(text.length <= MAX_FILE_IN_CONTEXT
          ? `Content of ${path}${ed.isDirty(path) ? ' (including unsaved changes)' : ''}:\n\`\`\`\n${text}\n\`\`\``
          : `${path} is large (${text.length} characters). Use read_file with start and end lines to read parts of it.`);
      }
      const problems = ed.markers().filter(m => m.path === path && (m.severity === 'error' || m.severity === 'warning')).slice(0, MAX_PROBLEMS);
      if (problems.length) lines.push('Problems the editor shows in this file:\n' + problems.map(m => `line ${m.line}: ${m.severity}: ${m.message}`).join('\n'));
    }
    return lines.join('\n\n');
  }

  // ---------- Review view ----------
  function show(path, before, after, { title, note } = {}) {
    review?.done(null);
    return new Promise(resolve => {
      const body = el('div', { className: 'ed-review-body' });
      const accept = el('button', { type: 'button', className: 'primary', textContent: 'Accept', title: 'Apply this change' });
      const reject = el('button', { type: 'button', textContent: 'Reject', title: 'Keep the file as it is (Esc)' });
      const overlay = el('div', { className: 'ed-review', role: 'dialog', 'aria-label': 'Review change' },
        el('div', { className: 'ed-review-head' },
          el('b', { textContent: title || `Change to ${path}` }),
          el('span', { className: 'hint', textContent: note || 'You can edit the right side before accepting.' }),
          el('span', { className: 'spacer' }), reject, accept),
        body);
      h.stage().append(overlay);
      let diff;
      try { diff = h.ed().diff(body, { path, original: before, modified: after }); }
      catch (e) { overlay.remove(); h.toast(`Could not show the change: ${e.message}`); resolve(null); return; }
      const finish = value => {
        if (!review || review.overlay !== overlay) return;
        review = null; removeEventListener('keydown', onKey, true);
        diff.dispose(); overlay.remove(); resolve(value);
      };
      const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
      addEventListener('keydown', onKey, true);
      review = { overlay, done: finish };
      accept.onclick = () => finish(diff.getModified());
      reject.onclick = () => finish(null);
      accept.focus();
    });
  }
  const cancelReview = () => review?.done(null);

  // ---------- Applying the assistant's file changes ----------
  async function current(path) {
    const ed = h.ed();
    if (ed.has(path)) return { text: ed.getText(path), exists: true };
    const st = await h.ws().stat(path);
    if (!st) return { text: '', exists: false };
    if (st.dir) throw new Error(`${path} is a folder.`);
    try { return { text: await h.ws().readText(path), exists: true }; }
    catch { throw new Error(`${path} cannot be read as text.`); }
  }

  /**
   * Handles a write_file or edit_file call from the assistant.
   * Returns the text to hand back to the assistant as the tool result.
   */
  async function change(call, { auto }) {
    const path = norm(call.path);
    if (!path) return 'Error: the call has no "path".';
    let before;
    try { before = await current(path); } catch (e) { return `Error: ${e.message}`; }
    let next;
    try { next = call.tool === 'edit_file' ? applyEdit(before.text, call) : String(call.content ?? ''); }
    catch (e) { return `Error: ${e.message}`; }
    if (before.exists && next === before.text) return 'No change was needed: the file already has this content.';
    let finalText = next;
    if (!auto) {
      finalText = await show(path, before.text, next, { title: `${before.exists ? 'Change to' : 'New file'} ${path}` });
      if (finalText === null) return 'The user rejected this change. The file was not changed.';
    }
    await h.ws().write(path, finalText);
    checkpoints.push({ path, before: before.exists ? before.text : null, after: finalText, time: Date.now() });
    h.saved(path, finalText, { ai: true });
    const edited = finalText !== next ? '\n[The user changed the proposed text before accepting it, so the saved file differs from what you wrote.]' : '';
    return (call.tool === 'edit_file' ? `Edited ${path}` : `${before.exists ? 'Wrote' : 'Created'} ${path} (${finalText.length} characters)`) + edited;
  }

  /** The user saved over what the assistant wrote, or the file changed: keep undo honest. */
  const count = () => checkpoints.length;
  function forget(path) { for (let i = checkpoints.length - 1; i >= 0; i--) if (checkpoints[i].path === path) checkpoints.splice(i, 1); }
  function renamed(from, to) { for (const c of checkpoints) if (c.path === from) c.path = to; }
  function clear() { checkpoints.length = 0; }

  async function undo(all = true) {
    if (!checkpoints.length) { h.toast('There are no AI changes to undo.'); return 0; }
    const ed = h.ed();
    const list = all ? checkpoints.splice(0).reverse() : [checkpoints.pop()];
    let undone = 0, skipped = [];
    for (const c of list) {
      try {
        const now = await current(c.path).catch(() => ({ exists: false, text: '' }));
        if (now.exists && now.text !== c.after && ed.isDirty(c.path)) { skipped.push(c.path); continue; }  // the user is editing it
        if (c.before === null) {
          if (now.exists) { await h.ws().trash(c.path); h.removed(c.path); }
        } else {
          await h.ws().write(c.path, c.before);
          h.saved(c.path, c.before, { ai: false });
        }
        undone++;
      } catch (e) { skipped.push(c.path); }
    }
    h.toast(skipped.length ? `Undid ${undone}. Skipped (unsaved edits or an error): ${skipped.join(', ')}` : `Undid ${undone} ${undone === 1 ? 'change' : 'changes'}.`);
    return undone;
  }

  // ---------- Alt+K: edit with KHAN ----------
  let inlineBusy = false;
  async function inlineEdit() {
    const ed = h.ed();
    const path = ed?.active();
    if (!path) { h.toast('Open a file first.'); return; }
    if (inlineBusy) { h.toast('KHAN is already working on an edit.'); return; }
    const sel = ed.selection();
    const instruction = await askText({
      title: 'Edit with KHAN',
      message: sel.empty ? `Describe the code to write at line ${sel.startLine}.` : `Describe how to change the selected code (lines ${sel.startLine}–${sel.endLine}).`,
      yes: 'Go', multiline: true, maxLength: 2000,
    });
    if (!instruction?.trim()) return;
    const text = ed.getText(path);
    inlineBusy = true;
    h.toast('KHAN is writing the edit…');
    try {
      const system = 'You are a code editing function inside a code editor. Reply with ONLY the code that replaces the selected code, or that is inserted at the cursor when nothing is selected. Keep the indentation style of the file. No explanations and no markdown fences.';
      const user = [
        `File: ${path} (${ed.language(path)})`,
        text.length <= MAX_FILE_IN_CONTEXT ? `Whole file:\n${text}` : `Code around the cursor:\n${text.slice(Math.max(0, sel.startOffset - 6000), sel.endOffset + 6000)}`,
        sel.empty ? `Insert at line ${sel.startLine}, column ${sel.startColumn}.` : `Selected code to replace:\n${sel.text.slice(0, MAX_SELECTION)}`,
        `Instruction: ${instruction.trim()}`,
      ].join('\n\n');
      const reply = stripFence(await h.quick(system, user));
      if (!reply) { h.toast('KHAN returned nothing. Try again.'); return; }
      const after = text.slice(0, sel.startOffset) + reply + text.slice(sel.endOffset);
      const out = await show(path, text, after, { title: `Edit with KHAN: ${path}` });
      if (out !== null) { ed.setText(path, out); ed.activate(path); ed.focus(); }
    } catch (e) { if (e.name !== 'AbortError') h.toast(String(e.message || e)); }
    finally { inlineBusy = false; }
  }

  return { context, change, undo, count, forget, renamed, clear, inlineEdit, cancelReview, show, isReviewing: () => !!review };
}
