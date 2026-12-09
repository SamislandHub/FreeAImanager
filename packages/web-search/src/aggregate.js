'use strict';

const { defaultFetch } = require('./fetcher');

/** 归一化 URL：去掉追踪参数与常见噪声，用于跨引擎判重 */
const TRACK_KEYS = /^(utm_\w+|gclid|fbclid|spm|scm|from|ref|ref_src|_t|wd|ie|rsv_\w+)$/i;

function normalizeUrl(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  if (!/^https?:\/\//i.test(s)) return s;
  try {
    const u = new URL(s);
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    if (u.protocol === 'http:') u.protocol = 'https:';
    const keep = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (TRACK_KEYS.test(k)) continue;
      keep.push([k, v]);
    }
    const qs = keep.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    u.search = qs ? `?${qs}` : '';
    let out = u.toString();
    out = out.replace(/\/$/, '');
    return out;
  } catch {
    return s;
  }
}

/** 标题归一化，用于「不同链接但同一篇文章」的兜底判重 */
function normTitle(t) {
  return (t || '')
    .toLowerCase()
    .replace(/[\s\-_|·—–:：,，.。!！?？'"“”‘’()（）\[\]【】]/g, '')
    .slice(0, 28);
}

/**
 * 用 RRF（Reciprocal Rank Fusion）融合多引擎结果。
 * 每个引擎贡献 weight / (k + rank)，被越多引擎同时命中的条目排得越前。
 * 这是信息检索里做多路召回合流的通用做法，SearXNG 内部排序思路类似。
 */
function fuse(lists, { k = 60, limit = 10 } = {}) {
  const byUrl = new Map();
  const byTitle = new Map();

  lists.forEach((list) => {
    const { engine, weight = 1, items = [] } = list;
    items.forEach((it, idx) => {
      if (!it || !it.url || !it.title) return;
      const key = normalizeUrl(it.url);
      if (!key) return;
      const tkey = normTitle(it.title);
      let hit = byUrl.get(key) || (tkey && byTitle.get(tkey));
      if (hit) {
        if (!hit.urls.includes(key)) hit.urls.push(key);
        if (!hit.engines.includes(engine)) hit.engines.push(engine);
        if (!hit.snippet && it.snippet) hit.snippet = it.snippet;
        if ((it.title || '').length > (hit.title || '').length) hit.title = it.title;
      } else {
        hit = {
          title: it.title,
          url: it.url,
          snippet: it.snippet || '',
          engines: [engine],
          urls: [key],
          score: 0,
        };
        byUrl.set(key, hit);
        if (tkey) byTitle.set(tkey, hit);
      }
      hit.score += weight / (k + idx + 1);
    });
  });

  const all = Array.from(new Set(byUrl.values()));
  all.sort((a, b) => b.score - a.score || a.title.length - b.title.length);

  return all.slice(0, limit).map((r, i) => ({
    rank: i + 1,
    title: r.title,
    url: r.url,
    normUrl: r.urls[0],
    snippet: r.snippet,
    engines: r.engines,
    score: Number(r.score.toFixed(6)),
  }));
}

async function runEngine(engine, query, opts) {
  const attempts = opts.retry == null ? 2 : opts.retry + 1;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await runOnce(engine, query, opts);
    } catch (err) {
      lastErr = err;
      // 被风控/验证拦截时重试只会更糟，直接抛出，让宿主去换抓取方式
      const msg = (err && err.message) || '';
      if (/拦截|captcha|验证/i.test(msg)) break;
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastErr;
}

async function runOnce(engine, query, opts) {
  const req = engine.buildRequest(query, opts) || {};
  if (!req.url) throw new Error('buildRequest 没有返回 url');
  const fetchImpl = opts.fetch || defaultFetch;
  const timeout = opts.timeout || 8000;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeout);
  const t0 = Date.now();
  try {
    const res = await fetchImpl(req.url, {
      headers: req.headers || {},
      timeout,
      signal: ctrl.signal,
    });
    const html = typeof res === 'string' ? res : res && res.html;
    if (!html) throw new Error('没有拿到页面内容');
    const items = engine.parse(html, { query, finalUrl: (res && res.finalUrl) || req.url }) || [];

    // 引擎自带的摘要卡（百度的 AI 摘要 / 必应的 Copilot 卡）。
    // 拿不到就当没有，绝不能因为它失败而让整个引擎失败。
    let summary = null;
    if (typeof engine.parseSummary === 'function' && opts.summary !== false) {
      try {
        summary = engine.parseSummary(html, { query });
      } catch {
        summary = null;
      }
    }

    return {
      engine: engine.id,
      weight: engine.weight == null ? 1 : engine.weight,
      items,
      summary,
      ms: Date.now() - t0,
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fuse, normalizeUrl, normTitle, runEngine };