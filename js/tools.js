// File and command tools for the desktop app. The assistant asks for a tool by writing a
// fenced block; this module finds the blocks and runs them through the app's Rust commands.
export const TOOL_NAMES = {
  list_files: 'List files', read_file: 'Read file', write_file: 'Write file', run_command: 'Run command',
  edit_file: 'Edit file', delete_file: 'Delete file', rename_file: 'Rename file', make_dir: 'Make folder', search_files: 'Search files',
};

export const toolsAvailable = () => !!window.__TAURI__?.core?.invoke;

export const TOOL_PROMPT = `You can work with files and commands inside the user's workspace folder. To use a tool, write one fenced block, exactly like this, and then stop and wait for the result:
\`\`\`khan-tool
{"tool":"read_file","path":"notes.txt"}
\`\`\`
Tools:
- list_files: {"tool":"list_files","path":"."}  (path is relative to the workspace)
- read_file: {"tool":"read_file","path":"src/app.js"}
- write_file: {"tool":"write_file","path":"src/app.js","content":"the whole new file"}
- run_command: {"tool":"run_command","command":"npm test"}  (runs in the workspace folder, stops after 60 seconds)
Use one tool block per reply. Paths must stay inside the workspace. When you have what you need, answer normally without a block.`;

const BLOCK = /```khan-tool\s*\n([\s\S]*?)```/g;

/** Returns the tool calls found in a reply (only the first, one per reply). */
export function findCalls(text) {
  const calls = [];
  for (const m of String(text || '').matchAll(BLOCK)) {
    try {
      const call = JSON.parse(m[1]);
      if (call && TOOL_NAMES[call.tool]) calls.push(call);
      else calls.push({ tool: 'invalid', error: 'Unknown tool.' });
    } catch { calls.push({ tool: 'invalid', error: 'The tool block was not valid JSON.' }); }
  }
  return calls.slice(0, 1);
}

const RISKY = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive|-r)\b/i,
  /\brmdir\b.*\/s/i, /\bdel\b.*\/[sq]/i, /\brd\b.*\/s/i, /\bformat\b\s+[a-z]:/i,
  /\bmkfs\b/i, /\bdd\s+if=/i, /\bshutdown\b|\breboot\b|\bpoweroff\b/i,
  /(curl|wget|iwr|invoke-webrequest)[^|]*\|\s*(sh|bash|zsh|iex|powershell)/i,
  /\bsudo\b/i, /\bchmod\s+-R\b/i, /:\(\)\s*\{/, /\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f)/i,
];
export const isRisky = call => call.tool === 'delete_file' || (call.tool === 'run_command' && RISKY.some(r => r.test(call.command || '')));

/** Applies an edit_file call to some text: replaces exactly one place (or every place when all is true). */
export function applyEdit(text, call) {
  const from = String(call.old ?? ''), to = String(call.new ?? '');
  if (!from) throw new Error('edit_file needs "old", the exact text to replace.');
  const count = text.split(from).length - 1;
  if (count === 0) throw new Error('The text to replace was not found in the file. Read the file again and copy the text exactly.');
  if (count > 1 && !call.all) throw new Error(`The text to replace appears ${count} times. Add more surrounding lines so it matches once, or set "all":true.`);
  return call.all ? text.split(from).join(to) : text.replace(from, () => to);
}

/** The lines start..end (1-based, inclusive) of a text, with line numbers. */
export function lineRange(text, start, end) {
  const lines = text.split(/\r?\n/);
  const a = Math.max(1, parseInt(start, 10) || 1), b = Math.min(lines.length, parseInt(end, 10) || lines.length);
  return lines.slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join('\n') + (b < lines.length ? `\n…(${lines.length - b} more lines)` : '');
}

export const EDITOR_TOOL_PROMPT = `More tools, available because the user has the code editor open:
- edit_file: {"tool":"edit_file","path":"src/app.js","old":"exact text to replace","new":"replacement text"}  (use this for changes; "old" must match the file exactly and appear once, or add "all":true)
- read_file can read part of a file: {"tool":"read_file","path":"src/app.js","start":10,"end":60}  (line numbers, 1-based)
- delete_file: {"tool":"delete_file","path":"old.txt"}  (moves it to the trash; always asks the user)
- rename_file: {"tool":"rename_file","path":"a.js","to":"src/a.js"}  (also moves)
- make_dir: {"tool":"make_dir","path":"src/utils"}
- search_files: {"tool":"search_files","query":"TODO","match_case":false}  (finds lines in the workspace's text files)
Prefer edit_file for changes to existing files; use write_file only for new files or a complete rewrite. The user sees each change as a before-and-after view and may reject it. After a change, say in a sentence or two what you did; do not paste the whole file again.`;

export const describe = call => ({
  list_files: `List the files in “${call.path || '.'}”`,
  read_file: `Read “${call.path}”`,
  write_file: `Write “${call.path}” (${String(call.content ?? '').length} characters)`,
  run_command: `Run: ${call.command}`,
  edit_file: `Edit “${call.path}”`,
  delete_file: `Move “${call.path}” to the trash`,
  rename_file: `Rename “${call.path}” to “${call.to}”`,
  make_dir: `Make the folder “${call.path}”`,
  search_files: `Search the workspace for “${call.query}”`,
}[call.tool] || 'Unknown tool');

export async function runTool(root, call) {
  if (!toolsAvailable()) throw new Error('Tools only work in the desktop app.');
  if (!root) throw new Error('No workspace folder is set. Choose one in Settings → Personalization.');
  const invoke = window.__TAURI__.core.invoke;
  switch (call.tool) {
    case 'list_files': return invoke('ws_list', { root, path: call.path || '.' });
    case 'read_file': {
      if (call.start == null && call.end == null) return invoke('ws_read', { root, path: call.path || '' });
      const text = new TextDecoder().decode(await invoke('ws_read_bytes', { root, path: call.path || '' }));
      return lineRange(text, call.start, call.end);
    }
    case 'write_file': return invoke('ws_write', { root, path: call.path || '', content: String(call.content ?? '') });
    case 'run_command': return invoke('ws_run', { root, command: String(call.command || '') });
    case 'edit_file': {
      const path = call.path || '';
      const text = new TextDecoder().decode(await invoke('ws_read_bytes', { root, path }));
      const next = applyEdit(text, call);
      await invoke('ws_write', { root, path, content: next });
      return `Edited ${path} (${call.all ? 'every match' : '1 place'} replaced)`;
    }
    case 'delete_file': {
      const id = await invoke('ws_trash', { root, path: call.path || '' });
      return `Moved ${call.path} to the trash.\n[trash:${id}]`;
    }
    case 'rename_file': return invoke('ws_rename', { root, from: call.path || '', to: call.to || '' });
    case 'make_dir': return invoke('ws_mkdir', { root, path: call.path || '' });
    case 'search_files': {
      const r = JSON.parse(await invoke('ws_search', { root, query: String(call.query || ''), matchCase: !!(call.match_case ?? call.matchCase) }));
      if (!r.hits.length) return 'No matches.';
      return r.hits.map(h => `${h.path}:${h.line}: ${h.text}`).join('\n') + (r.truncated ? '\n…(more matches not shown)' : '');
    }
    default: throw new Error(call.error || 'Unknown tool.');
  }
}

/** Removes tool blocks (finished or still being written) from a reply. */
export const stripTool = text => String(text || '').replace(/```khan-tool[\s\S]*?(```|$)/g, '').trim();

const short = p => String(p || '.').slice(0, 60);
export function toolLabel(call, busy) {
  const t = {
    run_command: ['Running a command', 'Ran a command'],
    read_file: [`Reading ${short(call.path)}`, `Read ${short(call.path)}`],
    write_file: [`Writing ${short(call.path)}`, `Wrote ${short(call.path)}`],
    edit_file: [`Editing ${short(call.path)}`, `Edited ${short(call.path)}`],
    delete_file: [`Deleting ${short(call.path)}`, `Deleted ${short(call.path)}`],
    rename_file: [`Renaming ${short(call.path)}`, `Renamed ${short(call.path)}`],
    make_dir: [`Making ${short(call.path)}`, `Made ${short(call.path)}`],
    search_files: [`Searching for ${short(call.query)}`, `Searched for ${short(call.query)}`],
    list_files: [`Listing ${short(call.path)}`, `Listed ${short(call.path)}`],
  }[call.tool];
  return t ? t[busy ? 0 : 1] : 'Action';
}
/** What the expandable row shows as "the command". */
export const toolText = call => call.tool === 'run_command' ? String(call.command || '')
  : call.tool === 'write_file' ? `${call.path}\n\n${call.content ?? ''}`
  : call.tool === 'edit_file' ? `${call.path}\n\n--- replace\n${call.old ?? ''}\n--- with\n${call.new ?? ''}`
  : call.tool === 'rename_file' ? `${call.path} -> ${call.to}`
  : call.tool === 'search_files' ? String(call.query || '') : String(call.path || '.');

export const SANDBOX_PROMPT = `Commands and files here live inside an isolated Linux sandbox (Alpine Linux, bash, git, python3, node, npm, curl). The working folder is /work and every path is relative to it. Network access may be off. The sandbox is separate from the user's computer. In the sandbox a command stops after 90 seconds (this replaces the 60 seconds mentioned above).`;

/** Short text listing what the sandbox changed, for the approval question. */
export function describeChanges(ch) {
  const parts = [['new', ch.added], ['changed', ch.modified], ['deleted', ch.deleted]].filter(([, l]) => l.length);
  const names = [...ch.added, ...ch.modified, ...ch.deleted];
  return `${parts.map(([k, l]) => `${l.length} ${k}`).join(', ')}: ${names.slice(0, 5).join(', ')}${names.length > 5 ? `, +${names.length - 5} more` : ''}`;
}
export const hasChanges = ch => !!(ch.added.length || ch.modified.length || ch.deleted.length);
