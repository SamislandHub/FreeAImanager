'use strict';

/**
 * web-search-kit 的 HTTP 服务外壳。
 * 零依赖（只用 node 内置 http），方便被 Electron 主进程 fork，或被别的前端直接调。
 *
 * 启动：
 *   node server.js                 # 默认 http://127.0.0.1:7711
 *   node server.js --port=8080
 *   PORT=8080 node server.js
 *
 * 接口：
 *   GET  /api/search?q=关键词&engines=baidu,bing&limit=8
 *   POST /api/search   { "q": "关键词", "engines": ["baidu","bing"], "limit": 8 }
 *   GET  /api/engines  列出可用引擎
 *   GET  /health
 *   GET  /             演示页面
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createSearcher } = require('./index');
const { createCurlFetch } = require('./src/fetcher-curl');
const { read, readMany } = require('./src/reader');
const { buildContext, buildPrompt } = require('./src/context');

const PORT = Number(
  (process.argv.find((a) => a.startsWith('--port=')) || '').split('=')[1] || process.env.PORT || 7711
);

// 默认用系统 curl 抓：undici 的 TLS 指纹会被必应识别，直接回空 body。
// 加 --fetch=node 可切回原生 fetch 对比。
const useNodeFetch = process.argv.includes('--fetch=node');
const curlFetch = useNodeFetch ? undefined : createCurlFetch();

const searcher = createSearcher({
  engines: ['baidu', 'bing', 'sogou'],
  fetch: useNodeFetch ? undefined : curlFetch,
  timeout: 12000,
  retry: 1,
});

/** 60 秒内的同一查询直接回缓存；全引擎失败时退回过期缓存，避免前端直接空屏 */
const cache = new Map();
const CACHE_TTL = 60 * 1000;
const inflight = new Map();

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) return null;
  return { ...hit.value, cached: true };
}

function cacheGetStale(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  const v = hit.value;
  const total = v.merged ? (v.results || []).length : (v.groups || []).reduce((n, g) => n + (g.count || 0), 0);
  if (!total) return null;
  const age = Math.round((Date.now() - hit.at) / 1000);
  return { ...v, cached: true, stale: true, cacheAge: age };
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  saveDisk();
}

/* ---------- 磁盘缓存 ----------
 * 引擎被限流时（这类抓页面方案一定会遇到）至少要保证「重启后还有旧数据」，
 * 否则界面直接空屏。缓存文件放在包内 .cache/ 下，可随时删。 */
const CACHE_FILE = path.join(__dirname, '.cache', 'search-cache.json');

function loadDisk() {
  try {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    Object.entries(raw).forEach(([k, v]) => {
      if (!v || !v.at || !v.value) return;
      const val = v.value;
      const total = val.merged
        ? (val.results || []).length
        : (val.groups || []).reduce((n, g) => n + (g.count || 0), 0);
      if (total) cache.set(k, v);
    });
  } catch {
    /* 没缓存就空着 */
  }
}

function saveDisk() {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    const obj = {};
    // 只留最近 100 条，别让文件无限长
    [...cache.entries()]
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 100)
      .forEach(([k, v]) => (obj[k] = v));
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj));
  } catch {
    /* 只读目录就算了 */
  }
}

loadDisk();

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

async function handleSearch(params) {
  const q = String(params.q || params.query || '').trim();
  if (!q) return { status: 400, body: { ok: false, error: '缺少参数 q' } };

  const engines = String(params.engines || 'baidu,bing,sogou')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const limit = Math.min(20, Math.max(1, Number(params.limit) || 10));
  // 默认不融合：各引擎各出各的，界面上分栏展示
  const merge = String(params.merge || '0') === '1';

  const key = `${q}|${engines.join(',')}|${limit}|${merge ? 1 : 0}`;
  const cached = cacheGet(key);
  if (cached) return { status: 200, body: { ok: true, ...cached } };

  // 同一查询并发进来只打一发，别把引擎打到封 IP
  if (inflight.has(key)) {
    try {
      const out = await inflight.get(key);
      return { status: 200, body: { ok: true, ...out } };
    } catch (err) {
      return { status: 500, body: { ok: false, error: (err && err.message) || String(err) } };
    }
  }

  const job = searcher(q, { engines, limit, merge });
  inflight.set(key, job);
  try {
    const out = await job;
    const hit = out.merged ? out.results.length : out.groups.reduce((n, g) => n + g.count, 0);
    if (hit) {
      cacheSet(key, out);
      return { status: 200, body: { ok: true, ...out } };
    }

    // 一条都没抓到：退回上次的旧结果，别让界面空着
    const stale = cacheGetStale(key);
    if (stale) return { status: 200, body: { ok: true, ...stale } };
    return { status: 200, body: { ok: true, ...out } };
  } catch (err) {
    const stale = cacheGetStale(key);
    if (stale) return { status: 200, body: { ok: true, ...stale } };
    return { status: 500, body: { ok: false, error: (err && err.message) || String(err) } };
  } finally {
    inflight.delete(key);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, '');

  try {
    if (p === '/health') {
      return send(res, 200, { ok: true, uptime: Math.round(process.uptime()), engines: searcher.engines() });
    }

    if (p === '/api/engines') {
      return send(res, 200, { ok: true, engines: searcher.engines() });
    }

    if (p === '/api/search') {
      const params =
        req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams.entries());
      const { status, body } = await handleSearch(params);
      return send(res, status, body);
    }

    // 单篇正文提取
    if (p === '/api/read') {
      const target = url.searchParams.get('url');
      if (!target) return send(res, 400, { ok: false, error: '缺少 url' });
      try {
        const doc = await read(target, { fetch: curlFetch, timeout: 15000 });
        return send(res, 200, { ok: true, ...doc });
      } catch (err) {
        return send(res, 200, { ok: false, url: target, error: err.message });
      }
    }

    // 搜索 → 抓正文 → 打包成上下文（不调模型，交给宿主自己发）
    if (p === '/api/context') {
      const params =
        req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams.entries());
      const q = String(params.q || '').trim();
      if (!q) return send(res, 400, { ok: false, error: '缺少参数 q' });

      const engines = String(params.engines || 'bing')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const budget = Math.min(40000, Math.max(2000, Number(params.budget) || 12000));
      const perDoc = Math.min(8000, Math.max(500, Number(params.perDoc) || 3000));
      const topN = Math.min(8, Math.max(1, Number(params.top) || 4));

      const t0 = Date.now();
      const found = await searcher(q, { engines, limit: 10 });
      const candidates = found.groups
        .filter((g) => g.ok)
        .flatMap((g) => g.items)
        .slice(0, topN * 3);

      // 多读几篇备选：百度百科、知乎这类站经常反爬，抓不到就顺延下一篇
      const { docs, failed } = await readMany(
        candidates.map((c) => ({ url: c.url, title: c.title })),
        { fetch: curlFetch, concurrency: 3, max: Math.min(10, topN * 3), timeout: 15000 }
      );
      const picked = docs.slice(0, topN);
      const ctx = buildContext(picked, { budget, perDoc });
      const prompt = buildPrompt(q, ctx, { today: new Date().toISOString().slice(0, 10) });

      return send(res, 200, {
        ok: true,
        query: q,
        tookMs: Date.now() - t0,
        context: ctx.text,
        sources: ctx.used,
        prompt,
        chars: ctx.chars,
        read: { ok: picked.length, tried: candidates.length, failed },
      });
    }

    if (p === '/' || p === '/index.html' || p === '/demo') {
      const file = path.join(__dirname, 'demo', 'index.html');
      const html = fs.readFileSync(file);
      return send(res, 200, html, 'text/html; charset=utf-8');
    }

    return send(res, 404, { ok: false, error: 'not found' });
  } catch (err) {
    return send(res, 500, { ok: false, error: (err && err.message) || String(err) });
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`web-search-kit 服务已启动: http://127.0.0.1:${PORT}`);
    console.log(`  API     http://127.0.0.1:${PORT}/api/search?q=关键词`);
    console.log(`  Demo    http://127.0.0.1:${PORT}/`);
  });
}

module.exports = { server, searcher };