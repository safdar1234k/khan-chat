// Safe, dependency-free Markdown: all input is escaped before any tag is added.
// Images are deliberately not loaded, so a reply cannot send data to another site.
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const KEYWORDS = new Set(('and as async await break case catch class const continue def default del do elif else enum except export extends final finally for from func function if implements import in interface is lambda let match new nil not null None or package pass private public raise return self static struct super switch this throw try type typeof var void while with yield true false True False SELECT FROM WHERE INSERT UPDATE DELETE JOIN').split(' '));

function highlight(code, lang) {
  const hash = /^(py|python|sh|bash|shell|yaml|yml|rb|ruby|toml)$/i.test(lang);
  const comment = hash ? '#[^\\n]*' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  const re = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b([A-Za-z_]\\w*)\\b`, 'g');
  let out = '', last = 0, m;
  while ((m = re.exec(code))) {
    const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'n' : KEYWORDS.has(m[4]) ? 'k' : '';
    out += esc(code.slice(last, m.index)) + (cls ? `<span class="t-${cls}">${esc(m[0])}</span>` : esc(m[0]));
    last = re.lastIndex;
  }
  return out + esc(code.slice(last));
}

function inline(text) {
  const saved = [];
  const keep = html => `\u0000${saved.push(html) - 1}\u0000`;
  text = text.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
  text = text.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g,
    (_, label, url) => keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`));
  text = esc(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*\n]*)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => saved[i]);
}

const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const isBlockStart = l => /^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(l);

export function render(source) {
  const lines = source.replace(/\u0000/g, '').replace(/\r/g, '').split('\n');
  let html = '', i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = line.match(/^\s*(`{3,})\s*([\w+#.-]*)/))) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(m[1])) code.push(lines[i++]);
      i++;
      const previewable = /^(html?|svg)$/i.test(m[2]);
      html += `<div class="code"><div class="code-head"><span>${esc(m[2] || 'code')}</span><span>${previewable ? '<button type="button" class="preview-code">Preview</button>' : ''}<button type="button" class="apply-code" title="Replace the selection in the open file, after you review it">Apply</button><button type="button" class="edit-code" title="Put this code in a new file in the code editor">Open in editor</button><button type="button" class="copy-code">Copy</button></span></div><pre><code>${highlight(code.join('\n'), m[2])}</code></pre></div>`;
    } else if ((m = line.match(/^(#{1,6})\s+(.*)/))) {
      html += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html += '<hr>'; i++;
    } else if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] || '')) {
      html += `<div class="table"><table><thead><tr>${cells(line).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && lines[i].includes('|')) html += `<tr>${cells(lines[i++]).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`;
      html += '</tbody></table></div>';
    } else if (/^>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^>/.test(lines[i])) quote.push(lines[i++].replace(/^>\s?/, ''));
      html += `<blockquote>${quote.map(inline).join('<br>')}</blockquote>`;
    } else if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+/))) {
      const ordered = /\d/.test(m[1]);
      html += ordered ? `<ol start="${parseInt(m[1])}">` : '<ul>';
      let item;
      while (i < lines.length && (item = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)/))) {
        html += `<li style="margin-left:${Math.min(item[1].length, 12) * 0.5}em">${inline(item[3])}</li>`; i++;
      }
      html += ordered ? '</ol>' : '</ul>';
    } else if (!line.trim()) {
      i++;
    } else {
      const para = [lines[i++]];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++]);
      html += `<p>${para.map(inline).join('<br>')}</p>`;
    }
  }
  return html;
}
