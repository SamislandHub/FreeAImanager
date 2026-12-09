'use strict';

const { text, splitBlocks, clip, decodeEntities, cleanSnippet, cleanTitle } = require('../html');

/**
 * DuckDuckGo 免 JS 的 HTML 版结果页。
 * 结构参考 SearXNG 的 duckduckgo 引擎（html 端点）：
 * div.result 为一条结果，a.result__a 是标题链接，a.result__snippet 是摘要。
 * 链接是 //duckduckgo.com/l/?uddg=<encoded> 形式，需要解出真实地址。
 */
function unwrap(href) {
  let url = decodeEntities(href || '');
  if (url.startsWith('//')) url = 'https:' + url;
  const m = /[?&]uddg=([^&]+)/.exec(url);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return url;
    }
  }
  return url;
}

module.exports = {
  id: 'duckduckgo',
  name: 'DuckDuckGo',
  weight: 0.9,
  homepage: 'https://duckduckgo.com',
  // 国内直连基本不通，通常需要代理
  needsProxy: true,

  buildRequest(query) {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=cn-zh`;
    return { url, headers: { Referer: 'https://html.duckduckgo.com/' } };
  },

  parse(html) {
    if (!html || /anomaly-modal|challenge-form/.test(html)) return [];
    const blocks = splitBlocks(html, /<div[^>]+class="[^"]*\bresult\b[^"]*results_links/gi);
    const out = [];
    for (const block of blocks) {
      const a = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!a) continue;
      const url = unwrap(a[1]);
      const title = cleanTitle(text(a[2]));
      if (!title || !/^https?:\/\//i.test(url)) continue;

      let snippet = '';
      const sn = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (sn) snippet = cleanSnippet(text(sn[1]));
      out.push({ title, url, snippet });
    }
    return out;
  },
};