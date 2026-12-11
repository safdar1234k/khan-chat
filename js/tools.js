// File and command tools for the desktop app. The assistant asks for a tool by writing a
// fenced block; this module finds the blocks and runs them through the app's Rust commands.
export const TOOL_NAMES = { list_files: 'List files', read_file: 'Read file', write_file: 'Write file', run_command: 'Run command' };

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
export const isRisky = call => call.tool === 'run_command' && RISKY.some(r => r.test(call.command || ''));

export const describe = call => ({
  list_files: `List the files in “${call.path || '.'}”`,
  read_file: `Read “${call.path}”`,
  write_file: `Write “${call.path}” (${String(call.content ?? '').length} characters)`,
  run_command: `Run: ${call.command}`,
}[call.tool] || 'Unknown tool');

export async function runTool(root, call) {
  if (!toolsAvailable()) throw new Error('Tools only work in the desktop app.');
  if (!root) throw new Error('No workspace folder is set. Choose one in Settings → Personalization.');
  const invoke = window.__TAURI__.core.invoke;
  switch (call.tool) {
    case 'list_files': return invoke('ws_list', { root, path: call.path || '.' });
    case 'read_file': return invoke('ws_read', { root, path: call.path || '' });
    case 'write_file': return invoke('ws_write', { root, path: call.path || '', content: String(call.content ?? '') });
    case 'run_command': return invoke('ws_run', { root, command: String(call.command || '') });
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
    list_files: [`Listing ${short(call.path)}`, `Listed ${short(call.path)}`],
  }[call.tool];
  return t ? t[busy ? 0 : 1] : 'Action';
}
/** What the expandable row shows as "the command". */
export const toolText = call => call.tool === 'run_command' ? String(call.command || '')
  : call.tool === 'write_file' ? `${call.path}\n\n${call.content ?? ''}` : String(call.path || '.');

export const SANDBOX_PROMPT = `Commands and files here live inside an isolated Linux sandbox (Alpine Linux, bash, git, python3, node, npm, curl). The working folder is /work and every path is relative to it. Network access may be off. The sandbox is separate from the user's computer. In the sandbox a command stops after 90 seconds (this replaces the 60 seconds mentioned above).`;

/** Short text listing what the sandbox changed, for the approval question. */
export function describeChanges(ch) {
  const parts = [['new', ch.added], ['changed', ch.modified], ['deleted', ch.deleted]].filter(([, l]) => l.length);
  const names = [...ch.added, ...ch.modified, ...ch.deleted];
  return `${parts.map(([k, l]) => `${l.length} ${k}`).join(', ')}: ${names.slice(0, 5).join(', ')}${names.length > 5 ? `, +${names.length - 5} more` : ''}`;
}
export const hasChanges = ch => !!(ch.added.length || ch.modified.length || ch.deleted.length);
