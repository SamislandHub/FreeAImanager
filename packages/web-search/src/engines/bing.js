'use strict';

const { text, splitBlocks, clip, cleanSnippet, cleanTitle } = require('../html');

/**
 * 必应结果页（www.bing.com / cn.bing.com）。
 * 结构参考 SearXNG 的 bing 引擎：li.b_algo 为一条结果，
 * 标题 h2 > a，摘要在 .b_caption p 或 .b_lineclamp*。
 */
module.exports = {
  id: 'bing',
  name: '必应',
  weight: 1,
  homepage: 'https://www.bing.com',

  buildRequest(query, opts = {}) {
    const first = Math.max(1, (opts.page || 0) * 10 + 1);
    const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&first=${first}&setlang=zh-CN`;
    return { url, headers: { Referer: 'https://cn.bing.com/' } };
  },

  parse(html) {
    if (!html) return [];
    const blocks = splitBlocks(html, /<li[^>]+class="[^"]*\bb_algo\b/gi);
    const out = [];
    for (const block of blocks) {
      const a = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!a) continue;
      const href = a[1].replace(/&amp;/g, '&');
      const title = cleanTitle(text(a[2]));
      if (!title || !/^https?:\/\//i.test(href)) continue;

      let snippet = '';
      const cap = /<(?:p|div)[^>]+class="[^"]*(?:b_caption|b_lineclamp|b_snippet)[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div)>/i.exec(block);
      if (cap) snippet = cleanSnippet(text(cap[1]));
      if (!snippet) snippet = cleanSnippet(text(block).replace(title, ' '));

      out.push({ title, url: href, snippet });
    }
    return out;
  },
};