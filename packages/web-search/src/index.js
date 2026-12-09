'use strict';

const { fuse, runEngine, normalizeUrl } = require('./aggregate');
const { needsResolve, resolveRedirect, defaultFetch } = require('./fetcher');

const BUILTIN = ['baidu', 'bing', 'duckduckgo'];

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
    settled.forEach((s) => {
      stats.push(s.info);
      if (s.ok) lists.push(s.value);
      else errors[s.engine] = s.error;
    });

    let results = fuse(lists, { k: opts.rrfK || options.rrfK || 60, limit });

    // 百度的结果链接是 baidu.com/link?url=… 形式，解出真实地址，
    // 否则模型拿到的引用全是跳转壳。只处理前几条，控制额外耗时。
    const doResolve = opts.resolve !== undefined ? opts.resolve : options.resolve !== false;
    if (doResolve) {
      const fetchImpl = engineOpts.fetch || defaultFetch;
      const targets = results.filter((r) => needsResolve(r.url)).slice(0, 10);
      const CONC = 5;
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
    results = results.filter(
      (r) => !/^https?:\/\/(?:[a-z0-9-]+\.)*(?:baidu|bing|sogou|duckduckgo|google)\.[a-z.]+\/(?:s|search|web)\?/i.test(r.url)
    );
    results.forEach((r, i) => (r.rank = i + 1));

    return {
      query: q,
      tookMs: Date.now() - t0,
      results,
      errors,
      stats,
      engines: lists.map((l) => ({ id: l.engine, count: l.items.length, ms: l.ms })),
    };
  }

  search.engines = () => Array.from(registry.values()).map((p) => ({ id: p.id, name: p.name }));
  search.plugin = (id) => registry.get(id);
  return search;
}

module.exports = { createSearcher, BUILTIN };