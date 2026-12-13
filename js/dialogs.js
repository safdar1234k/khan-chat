// KHAN Chat style replacements for the browser's confirm() and prompt() boxes,
// so every question looks like the app instead of a Windows or browser popup.
let queue = Promise.resolve();

function open({ title, message, field, yes, no, danger, cancelValue }) {
  const run = () => new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask';
    dlg.setAttribute('aria-labelledby', 'ask-title');
    const form = document.createElement('form');
    const h2 = Object.assign(document.createElement('h2'), { id: 'ask-title', textContent: title });
    form.append(h2);
    if (message) form.append(Object.assign(document.createElement('p'), { textContent: message }));
    let input = null;
    if (field) {
      input = document.createElement(field.multiline ? 'textarea' : 'input');
      input.value = field.value || '';
      if (field.maxLength) input.maxLength = field.maxLength;
      if (field.multiline) input.rows = 5; else input.type = 'text';
      input.autocomplete = 'off';
      input.setAttribute('aria-label', title);
      form.append(input);
    }
    const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: no });
    const ok = Object.assign(document.createElement('button'), { type: 'submit', textContent: yes, className: 'primary' + (danger ? ' danger' : '') });
    const row = Object.assign(document.createElement('div'), { className: 'row end' });
    row.append(cancel, ok);
    form.append(row);
    dlg.append(form);
    document.body.append(dlg);

    let done = false;
    const finish = accepted => {
      if (done) return;
      done = true;
      const value = accepted ? (input ? input.value : true) : cancelValue;
      dlg.close();
      dlg.remove();
      resolve(value);
    };
    form.addEventListener('submit', e => { e.preventDefault(); finish(true); });
    cancel.addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', e => { e.preventDefault(); finish(false); }); // Esc key
    // A click on the dim background cancels a plain question, but never throws away text the user is typing.
    if (!input) dlg.addEventListener('mousedown', e => { if (e.target === dlg) finish(false); });
    if (input && field.multiline) input.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });

    dlg.showModal();
    if (input) input.select(); else (danger ? cancel : ok).focus();
  });
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

/** Asks a yes/no question. Resolves true for the yes button, false for cancel, Esc or a click outside. */
export const askConfirm = ({ title, message = '', yes = 'OK', no = 'Cancel', danger = false }) =>
  open({ title, message, yes, no, danger, cancelValue: false });

/** Asks for some text. Resolves with the text, or null when cancelled. */
export const askText = ({ title, message = '', value = '', yes = 'Save', no = 'Cancel', multiline = false, maxLength }) =>
  open({ title, message, field: { value, multiline, maxLength }, yes, no, danger: false, cancelValue: null });

/**
 * Asks a question with several buttons. choices: [{ label, value, primary, danger }].
 * Resolves with the chosen value, or null for Esc or a click outside.
 */
export function askChoice({ title, message = '', choices }) {
  const run = () => new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask';
    const form = document.createElement('form');
    form.append(Object.assign(document.createElement('h2'), { textContent: title }));
    if (message) form.append(Object.assign(document.createElement('p'), { textContent: message }));
    const row = Object.assign(document.createElement('div'), { className: 'row end' });
    row.style.flexWrap = 'wrap';
    let done = false;
    const finish = value => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(value); };
    for (const c of choices) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: c.label, className: (c.primary ? 'primary' : '') + (c.danger ? ' danger' : '') });
      b.addEventListener('click', () => finish(c.value));
      row.append(b);
    }
    form.append(row);
    dlg.append(form);
    document.body.append(dlg);
    dlg.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
    dlg.showModal();
    (row.querySelector('.primary') || row.lastElementChild)?.focus();
  });
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}
