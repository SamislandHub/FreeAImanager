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
const { createLLM } = require('./src/llm');
const { decide } = require('./src/router');
const { runAgent } = require('./src/agent');
const { blocksOf, score } = require('./src/relevance');
const { rankCandidates, tierOf } = require('./src/rank');

const PORT = Number(
  (process.argv.find((a) => a.startsWith('--port=')) || '').split('=')[1] || process.env.PORT || 7711
);

/* ---------- 模型配置 ----------
 * 优先环境变量，其次包内的 config.local.json（不进仓库），最后回落默认值。
 * 这个 key 只在服务端用，前端永远拿不到。 */
function loadAskConfig() {
  const cfg = { baseUrl: '', apiKey: '', model: '' };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf8'));
    Object.assign(cfg, {
      baseUrl: raw.baseUrl || '',
      apiKey: raw.apiKey || '',
      model: raw.model || '',
    });
  } catch {
    /* 没有配置文件就走环境变量 */
  }
  return {
    baseUrl: process.env.ASK_BASE_URL || cfg.baseUrl,
    apiKey: process.env.ASK_API_KEY || cfg.apiKey,
    model: process.env.ASK_MODEL || cfg.model,
  };
}

const askCfg = loadAskConfig();
const llm = createLLM(askCfg);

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

    // 前端需要知道用的是什么模型（不含 key）
    if (p === '/api/config') {
      return send(res, 200, {
        ok: true,
        model: llm.model || null,
        llmReady: llm.ready(),
      });
    }

    // 搜索 → 抓正文 → 打包 → 调模型 → 流式吐答案
    if (p === '/api/ask') {
      const params =
        req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams.entries());
      const q = String(params.q || params.question || '').trim();
      if (!q) return send(res, 400, { ok: false, error: '缺少参数 q' });
      if (!llm.ready()) {
        return send(res, 503, { ok: false, error: '模型未配置：请在 config.local.json 或环境变量里填 baseUrl/apiKey/model' });
      }

      const engines = String(params.engines || 'bing')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const budget = Math.min(40000, Math.max(2000, Number(params.budget) || 9000));
      const perDoc = Math.min(8000, Math.max(500, Number(params.perDoc) || 2200));
      const topN = Math.min(8, Math.max(1, Number(params.top) || 3));

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'X-Accel-Buffering': 'no',
      });
      const sse = (obj) => {
        try {
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
        } catch {
          /* 客户端断开 */
        }
      };

      const t0 = Date.now();
      try {
        /* ---------- 先决定走哪条路 ----------
         * agent（默认）：把 web_search / read_url 注册成工具，让模型自己在推理里决定调什么、去哪找。
         *   实测这台模型原生支持 function calling，且会并行发多个 query、自己挑引擎。
         * auto：先用 120 token 的极短调用快速判断要不要联网，要搜再进工具循环。
         *   不搜的问题不用付"带工具思考"的 6 秒首字代价。
         * always：强制进工具循环，第一轮只许调工具。
         * never：不传工具，直接用自身知识答。
         * judge：旧的两段式（判断 + 固定管线，只能给一个 query），留作对比。
         */
        const mode = ['agent', 'auto', 'always', 'never', 'judge'].includes(String(params.mode))
          ? String(params.mode)
          : 'agent';

        const today = new Date().toISOString().slice(0, 10);

        // 不用联网时直接用自身知识答，要求它别拿旧知识硬编数字
        const answerDirect = async (why) => {
          sse({ type: 'stage', stage: 'answer', direct: true });
          let n = 0;
          for await (const c of llm.stream(
            [
              {
                role: 'system',
                content:
                  '你是一个简洁、诚实的助手。用你自己的知识回答，先给结论再给依据。' +
                  `今天是 ${today}。` +
                  '不确定的地方要直说不确定，不要编造具体数字或日期。' +
                  '如果你的知识可能已经过时（价格、政策、版本号、比分），要提醒用户这一点。',
              },
              { role: 'user', content: q },
            ],
            { maxTokens: 1600, thinking: false }
          )) {
            if (c.type === 'delta') {
              n += c.text.length;
              sse({ type: 'delta', text: c.text });
            }
          }
          sse({ type: 'done', direct: true, why, tookMs: Date.now() - t0, chars: n, read: { ok: 0, tried: 0 } });
          res.end();
        };

        if (mode === 'auto') {
          sse({ type: 'stage', stage: 'judge' });
          const d = await decide(llm, q, { today });
          sse({ type: 'decision', search: d.search, why: d.why, query: d.query || q, source: d.source, mode });
          if (!d.search) return answerDirect(d.why);
        }

        if (mode === 'agent' || mode === 'always' || mode === 'auto') {
          sse({ type: 'stage', stage: 'agent' });
          const out = await runAgent({
            llm,
            searcher,
            curlFetch,
            engines,
            question: q,
            top: topN,
            perDoc,
            today,
            forceSearch: mode === 'always',
            onEvent: (evt) => sse(evt),
          });
          sse({
            type: 'done',
            direct: out.sources.length === 0,
            tookMs: Date.now() - t0,
            chars: out.chars,
            read: { ok: out.sources.length, tried: out.sources.length },
            wrote: out.sources.length > 0,
            sources: out.sources,
          });
          res.end();
          return;
        }

        // 只剩两档：never（直答）和 judge（两段式判断）
        let decision;
        if (mode === 'never') {
          return answerDirect('已设为不联网');
        }
        {
          sse({ type: 'stage', stage: 'judge' });
          decision = await decide(llm, q, { today });
        }
        sse({
          type: 'decision',
          search: decision.search,
          why: decision.why,
          query: decision.query || q,
          source: decision.source,
          mode,
        });

        // 不用搜：直接用自己的知识答，省掉 4-15 秒的搜索抓取
        if (!decision.search) {
          return answerDirect(decision.why);
        }

        // 用改写后的检索词去搜：模型把「九章四号量子计算原型机有什么突破」
        // 压成「九章四号 量子计算原型机 突破」，引擎命中率高不少
        const searchQuery = decision.query && decision.query.trim() ? decision.query.trim() : q;
        sse({ type: 'stage', stage: 'search', engines, query: searchQuery });

        const found = await searcher(searchQuery, { engines, limit: 10 });
        const groups = (found.groups || []).map((g) => ({
          id: g.id,
          name: g.name,
          ok: g.ok,
          count: g.count,
          error: g.error,
        }));
        // 相关性过了不代表值得读：同等相关时权威来源优先，别让自媒体洗稿文排前面
        let candidates = rankCandidates(
          (found.groups || []).filter((g) => g.ok).flatMap((g) => g.items),
          q
        ).slice(0, topN * 3);

        // 相关性全灭就是没搜到真东西。曾经这里会关掉校验再搜一次"捡漏"，
// 结果必然捡回一批「九_百度百科」这种降级结果喂给模型——宁可直说没搜到。
        if (!candidates.length) {
          const why = (found.groups || [])
            .map((g) => `${g.name}${g.ok ? ` ${g.count} 条` : '（' + (g.error || '失败') + '）'}`)
            .join('，');
          sse({ type: 'error', error: `没有搜到与问题相关的结果（${why}）。换个引擎或换个说法再试。` });
          res.end();
          return;
        }

        if (!candidates.length) {
          sse({ type: 'error', error: '所有引擎都没返回可用结果' });
          res.end();
          return;
        }
        sse({ type: 'stage', stage: 'read', total: candidates.length, groups });

        const { docs, failed } = await readMany(
          candidates.map((c) => ({ url: c.url, title: c.title })),
          { fetch: curlFetch, concurrency: 5, max: Math.min(10, topN * 3), want: topN, timeout: 10000 }
        );
        const picked = docs.slice(0, topN).map((d) => {
          const host = String(d.finalUrl || d.url || '')
            .replace(/^https?:\/\//, '')
            .split('/')[0]
            .replace(/^www\./, '');
          return { ...d, site: host, tier: tierOf(d.finalUrl || d.url) };
        });

        if (!picked.length) {
          sse({ type: 'error', error: `抓不到正文（尝试 ${candidates.length} 篇，全部被反爬或正文过短）` });
          res.end();
          return;
        }

        // 引擎自带的摘要卡（百度 AI 摘要 / 必应 Copilot）。多引擎都有时取最长的那份。
        const withSummary = (found.groups || []).filter((g) => g.summary && g.summary.text);
        withSummary.sort((a, b) => b.summary.chars - a.summary.chars);
        const summaryGroup = withSummary[0] || null;
        const summary = summaryGroup ? summaryGroup.summary : null;
        if (summary) sse({ type: 'stage', stage: 'summary', kind: summary.kinds, chars: summary.chars });

        const ctx = buildContext(picked, {
          budget,
          perDoc,
          summary,
          summaryLabel: summaryGroup ? `${summaryGroup.name} AI 摘要` : undefined,
          summarySite: summaryGroup ? summaryGroup.name : '',
        });
        sse({
          type: 'sources',
          sources: ctx.used,
          summary: summary ? { chars: summary.chars, kinds: summary.kinds } : null,
          read: { ok: picked.length, tried: candidates.length },
        });
        sse({ type: 'stage', stage: 'answer' });

        const prompt = buildPrompt(q, ctx, { today: new Date().toISOString().slice(0, 10) });
        let chars = 0;
        for await (const c of llm.stream(
          [
            { role: 'system', content: '你是搜索助手。只用给定的资料回答，不许编造。' },
            { role: 'user', content: prompt },
          ],
          { maxTokens: 1400, thinking: false }
        )) {
          if (c.type === 'delta') {
            chars += c.text.length;
            sse({ type: 'delta', text: c.text });
          } else if (c.type === 'reasoning') {
            sse({ type: 'reasoning' });
          }
        }

        sse({
          type: 'done',
          tookMs: Date.now() - t0,
          chars,
          read: { ok: picked.length, tried: candidates.length, failed },
        });
        res.end();
        return;
      } catch (err) {
        sse({ type: 'error', error: (err && err.message) || String(err) });
        try {
          res.end();
        } catch {
          /* 已断开 */
        }
        return;
      }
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
        { fetch: curlFetch, concurrency: 5, max: Math.min(10, topN * 3), want: topN, timeout: 10000 }
      );
      const picked = docs.slice(0, topN);
      const summary = (found.groups || [])
        .map((g) => g.summary)
        .filter((s) => s && s.text)
        .sort((a, b) => b.chars - a.chars)[0] || null;
      const ctx = buildContext(picked, { budget, perDoc, summary, summaryLabel: '搜索引擎 AI 摘要' });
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