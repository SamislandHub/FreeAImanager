// RSS / Atom 抓取与解析
// 只做三件事：取文本、拆条目、清洗成短摘要。不引第三方依赖，避免 node_modules 体积。

const { net } = require('electron');

/** 内置新闻源（可在界面里关掉或加自己的） */
const DEFAULT_FEEDS = [
  { id: 'qbitai', name: '量子位', url: 'https://www.qbitai.com/feed', enabled: true },
  { id: 'infoq', name: 'InfoQ 中文', url: 'https://www.infoq.cn/feed', enabled: true },
  { id: 'googleai', name: 'Google AI Blog', url: 'https://blog.google/technology/ai/rss/', enabled: true },
];

const CHROME = (process.versions.chrome || '140').split('.')[0];
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME}.0.0.0 Safari/537.36`;

/** 带超时的文本抓取（走默认会话，不经过站点代理） */
async function fetchText(url, { timeoutMs = 12000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml, */*' },
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    let text = buf.toString('utf8');
    // 少数源是 gbk，靠 meta 声明识别（国内站点还可能用 GB2312 写法）
    const head = buf.slice(0, 1200).toString('latin1');
    const m = /charset\s*=\s*["']?([\w-]+)/i.exec(head);
    if (m && /gb/i.test(m[1])) {
      try {
        text = new TextDecoder('gb18030').decode(buf);
      } catch {}
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => safeChar(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function safeChar(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function stripCdata(s) {
  const t = String(s || '').trim();
  const m = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(t);
  return m ? m[1].trim() : t;
}

function stripHtml(s) {
  // 不少源的 description 把 HTML 转义成了 &lt;div&gt;，所以要「解实体 + 剥标签」来回两遍
  let t = String(s || '');
  for (let i = 0; i < 3; i++) {
    t = decodeEntities(t)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ');
  }
  return t
    .replace(/点击查看原文/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 取第一个同名标签的文本 */
function tagText(block, name) {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i');
  const m = re.exec(block);
  return m ? stripCdata(m[1]) : '';
}

/** Atom 的 <link> 常是自闭合带属性，单独处理 */
function atomLink(block) {
  const alt = /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i.exec(block);
  if (alt) return alt[1];
  const any = /<link\b[^>]*href=["']([^"']+)["']/i.exec(block);
  return any ? any[1] : '';
}

function blocks(xml, name) {
  const out = [];
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'gi');
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}

/** 解析 RSS 2.0 或 Atom，返回统一结构 */
function parseFeed(xml, sourceName) {
  const text = String(xml || '');
  const isAtom = /<feed[\s>]/i.test(text.slice(0, 4000));
  const raw = isAtom ? blocks(text, 'entry') : blocks(text, 'item');
  const items = [];
  for (const b of raw) {
    const title = stripHtml(tagText(b, 'title')).slice(0, 200);
    const link = decodeEntities(stripCdata(isAtom ? atomLink(b) : tagText(b, 'link') || atomLink(b))).trim();
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const dateRaw =
      tagText(b, 'pubDate') || tagText(b, 'published') || tagText(b, 'updated') || tagText(b, 'dc:date') || '';
    const ts = Date.parse(dateRaw) || 0;
    const summary = stripHtml(tagText(b, 'description') || tagText(b, 'summary') || tagText(b, 'content') || '');
    const cleanSum = /[\u4e00-\u9fa5A-Za-z]/.test(summary) && summary.length > 12 ? summary.slice(0, 240) : '';
    items.push({ title, link, ts, summary: cleanSum, source: sourceName });
  }
  return items;
}

/** 一个源抓失败不影响别的源；失败重试一次，海外源偶发连接被掐 */
async function fetchFeed(feed) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const xml = await fetchText(feed.url);
      const items = parseFeed(xml, feed.name);
      if (!items.length) {
        lastErr = new Error('解析不到条目');
        continue;
      }
      return { feed, ok: true, items };
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
    }
  }
  const msg = (lastErr && lastErr.name === 'AbortError' ? '超时' : (lastErr && lastErr.message) || String(lastErr)).slice(0, 80);
  return { feed, ok: false, error: msg, items: [] };
}

module.exports = { DEFAULT_FEEDS, fetchText, fetchFeed, parseFeed, stripHtml, decodeEntities };