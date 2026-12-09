'use strict';

const { fuse, runEngine, normalizeUrl } = require('./aggregate');
const { needsResolve, resolveRedirect, defaultFetch } = require('./fetcher');
const { filterRelevant } = require('./relevance');

const BUILTIN = ['baidu', 'bing', 'sogou', 'duckduckgo', 'google'];

function loadBuiltin(id) {
  try {
    return require(`./engines/${id}`);
  } catch {
    return null;
  }
}

/**
 * 创建一个搜索器。
 *
 * const search = createSearcher({ engines: ['baidu', 'bing'] });
 * const out = await search('关键词', { limit: 8 });
 *
 * 可选项：
 *   engines     启用的引擎 id 数组，默认 ['baidu','bing','duckduckgo']
 *   plugins     额外插件数组，或 { id: plugin } 对象；同名覆盖内置
 *   fetch       自定义抓取器 (url, {headers,timeout,signal}) => {html}
 *   timeout     单引擎超时，默认 8000ms
 *   concurrency 并发数，默认全部并发
 *   rrfK        RRF 平滑常数，默认 60
 *   onEngine    (info) => void，单个引擎完成/失败回调，便于 UI 显示进度
 */
function createSearcher(options = {}) {
  const registry = new Map();

  BUILTIN.forEach((id) => {
    const p = loadBuiltin(id);
    if (p) registry.set(p.id, p);
  });

  const extra = options.plugins || [];
  const addPlugin = (p) => {
    if (!p || !p.id || typeof p.buildRequest !== 'function' || typeof p.parse !== 'function') {
      throw new Error('插件必须包含 id / buildRequest / parse');
    }
    registry.set(p.id, p);
  };
  if (Array.isArray(extra)) extra.forEach(addPlugin);
  else Object.values(extra).forEach(addPlugin);

  const enabled = (options.engines && options.engines.length ? options.engines : BUILTIN)
    .map((id) => registry.get(id))
    .filter(Boolean);

  async function search(query, opts = {}) {
    const q = String(query || '').trim();
    if (!q) return { query: '', tookMs: 0, results: [], errors: {}, engines: [] };
    const t0 = Date.now();
    const limit = opts.limit || 10;
    const engineOpts = {
      ...options,
      ...opts,
      fetch: opts.fetch || options.fetch,
      timeout: opts.timeout || options.timeout || 8000,
    };

    const picked = opts.engines
      ? opts.engines.map((id) => registry.get(id)).filter(Boolean)
      : enabled;

    const settled = await Promise.all(
      picked.map((engine) => {
        const t0 = Date.now();
        return runEngine(engine, q, engineOpts)
          .then((r) => {
            const info = { id: engine.id, name: engine.name || engine.id, ok: true, count: r.items.length, ms: r.ms };
            options.onEngine && options.onEngine(info);
            return { ok: true, engine: engine.id, value: r, info };
          })
          .catch((err) => {
            const msg = (err && err.message) || String(err);
            const info = { id: engine.id, name: engine.name || engine.id, ok: false, count: 0, ms: Date.now() - t0, error: msg };
            options.onEngine && options.onEngine(info);
            return { ok: false, engine: engine.id, error: msg, info };
          });
      })
    );

    const errors = {};
    const stats = [];
    const lists = [];
    const groups = [];
    const relevance = {};
    const checkRelevance = opts.relevance !== false && options.relevance !== false;

    settled.forEach((s) => {
      stats.push(s.info);
      if (s.ok) {
        let items = s.value.items;
        // 相关性兜底：引擎识别不出查询时会降级返回另一批东西，
        // 这里把明显不相关的条目剔掉，全不相关就当作该引擎失败
        if (checkRelevance) {
          const r = filterRelevant(items, q);
          if (r.dropped) relevance[s.value.engine] = { kept: r.kept.length, dropped: r.dropped };
          items = r.kept;
        }
        const name = (registry.get(s.value.engine) || {}).name || s.value.engine;
        if (!items.length) {
          errors[s.value.engine] = '结果与查询不相关（引擎可能降级了），已丢弃';
          groups.push({
            id: s.value.engine,
            name,
            ok: false,
            ms: s.value.ms,
            count: 0,
            error: errors[s.value.engine],
            items: [],
          });
          return;
        }
        const value = { ...s.value, items };
        lists.push(value);
        groups.push({
          id: value.engine,
          name,
          ok: true,
          ms: value.ms,
          count: items.length,
          items: items.slice(0, limit),
          // 引擎自带的摘要卡（百度 AI 摘要），没有就是 null
          summary: value.summary || null,
        });
      } else {
        errors[s.engine] = s.error;
        groups.push({
          id: s.engine,
          name: (registry.get(s.engine) || {}).name || s.engine,
          ok: false,
          ms: s.info.ms,
          count: 0,
          error: s.error,
          items: [],
        });
      }
    });

    // merge === false：不融合，只按引擎分栏返回原始列表
    const merge = opts.merge !== false && options.merge !== false;

    let results = merge ? fuse(lists, { k: opts.rrfK || options.rrfK || 60, limit }) : [];

    const JUNK = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:baidu|bing|sogou|duckduckgo|google)\.[a-z.]+\/(?:s|search|web|sogou)\?/i;

    // 跳转链接（baidu.com/link、sogou.com/link）解成真实地址，
    // 否则模型拿到的引用全是壳。只处理前几条，控制额外耗时。
    const doResolve = opts.resolve !== undefined ? opts.resolve : options.resolve !== false;
    if (doResolve) {
      const fetchImpl = engineOpts.fetch || defaultFetch;
      const all = merge ? results : groups.flatMap((g) => g.items);
      const targets = all.filter((r) => needsResolve(r.url)).slice(0, 12);
      const CONC = 6;
      for (let i = 0; i < targets.length; i += CONC) {
        const batch = targets.slice(i, i + CONC);
        await Promise.all(
          batch.map(async (r) => {
            const real = await resolveRedirect(r.url, fetchImpl, Math.min(engineOpts.timeout, 2500));
            if (real && real !== r.url) {
              r.sourceRedirect = r.url;
              r.url = real;
              r.normUrl = normalizeUrl(real);
            }
          })
        );
      }
    }

    // 站内聚合页（百度的「最新相关信息」、百度学术聚合页等）对模型没价值，过滤掉
    results = results.filter((r) => !JUNK.test(r.url));
    results.forEach((r, i) => (r.rank = i + 1));

    groups.forEach((g) => {
      g.items = g.items.filter((r) => !JUNK.test(r.url));
      g.items.forEach((r, i) => (r.rank = i + 1));
      g.count = g.items.length;
    });

    return {
      query: q,
      tookMs: Date.now() - t0,
      merged: merge,
      results,
      groups,
      errors,
      relevance,
      stats,
      engines: lists.map((l) => ({ id: l.engine, count: l.items.length, ms: l.ms })),
    };
  }

  search.engines = () => Array.from(registry.values()).map((p) => ({ id: p.id, name: p.name }));
  search.plugin = (id) => registry.get(id);
  return search;
}

module.exports = { createSearcher, BUILTIN };