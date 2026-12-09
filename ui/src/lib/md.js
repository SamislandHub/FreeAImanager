export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 极简 Markdown → HTML，和旧版 renderer 保持一致 */
export function mdToHtml(src) {
  const blocks = [];
  let s = String(src ?? '').replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code) => {
    blocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });

  s = escapeHtml(s);
  s = s
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/^&gt; (.*)$/gm, '<blockquote>$1</blockquote>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');

  const lines = s.split('\n');
  const out = [];
  let list = null;
  const flush = () => {
    if (!list) return;
    const tag = list.type;
    out.push(`<${tag}>${list.items.join('')}</${tag}>`);
    list = null;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) {
      flush();
      continue;
    }
    if (/^\|.*\|$/.test(line)) {
      const rows = [];
      let j = idx;
      while (j < lines.length && /^\|.*\|$/.test(lines[j].trim())) {
        rows.push(lines[j].trim());
        j++;
      }
      const cells = (r) =>
        r
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const isSep = (r) => cells(r).every((c) => /^:?-{2,}:?$/.test(c));
      if (rows.length >= 2 && isSep(rows[1])) {
        flush();
        const head = cells(rows[0]);
        const bodyRows = rows.slice(2).filter((r) => !isSep(r)).map(cells);
        const th = head.map((c) => `<th>${c}</th>`).join('');
        const tb = bodyRows.map((r) => `<tr>${head.map((_h, i) => `<td>${r[i] || ''}</td>`).join('')}</tr>`).join('');
        out.push(`<div class="md-table"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
        idx = j - 1;
        continue;
      }
    }
    if (/^-{3,}$|^\*{3,}$/.test(line)) {
      flush();
      out.push('<hr>');
      continue;
    }
    let m = line.match(/^\d+\.\s+(.*)$/);
    if (m) {
      if (!list || list.type !== 'ol') {
        flush();
        list = { type: 'ol', items: [] };
      }
      list.items.push(`<li>${m[1]}</li>`);
      continue;
    }
    m = line.match(/^[-*]\s+(.*)$/);
    if (m) {
      if (!list || list.type !== 'ul') {
        flush();
        list = { type: 'ul', items: [] };
      }
      list.items.push(`<li>${m[1]}</li>`);
      continue;
    }
    flush();
    out.push(/^<(h\d|pre|blockquote)/.test(line) ? line : `<p>${line}</p>`);
  }
  flush();

  return out.join('').replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)]);
}