'use strict';

const { text, splitBlocks, cleanSnippet, cleanTitle, decodeEntities } = require('../html');

/**
 * Google 网页搜索（HTML 版）。
 * 国内直连不通，必须走代理，所以 needsProxy: true。
 * 结构：结果块 div.g / div.MjjYud，标题 h3，链接在 h3 外层或 /url?q= 里。
 */
function unwrap(href) {
  let u = decodeEntities(href || '').trim();
  if (u.startsWith('//')) u = 'https:' + u;
  const m = /[?&](?:q|url)=([^&]+)/.exec(u);
  if (m && /^\/url\?|google\.[a-z.]+\/url\?/i.test(u)) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return u;
    }
  }
  return u;
}

module.exports = {
  id: 'google',
  name: 'Google',
  weight: 1,
  homepage: 'https://www.google.com',
  // 国内直连基本不通，需要代理
  needsProxy: true,

  buildRequest(query, opts = {}) {
    const start = Math.max(0, (opts.page || 0) * 10);
    const url =
      `https://www.google.com/search?q=${encodeURIComponent(query)}&num=10&hl=zh-CN` +
      (start ? `&start=${start}` : '');
    return { url, headers: { Referer: 'https://www.google.com/' } };
  },

  parse(html) {
    if (!html) return [];
    if (/unusual traffic|not a robot|enablejs/i.test(html) && html.length < 60000) {
      throw new Error('被 Google 要求人机验证（需要代理或换 IP）');
    }
    const blocks = splitBlocks(html, /<div[^>]+class="[^"]*(?:\bg\b|MjjYud)[^"]*"/gi);
    const out = [];
    for (const block of blocks) {
      const titleM = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
      if (!titleM) continue;
      const title = cleanTitle(text(titleM[1]));
      const hrefM = /<a[^>]+href="([^"]+)"/i.exec(block);
      const url = hrefM ? unwrap(hrefM[1]) : '';
      if (!title || !/^https?:\/\//i.test(url) || /google\.[a-z.]+\//i.test(url)) continue;

      let snippet = '';
      const sn = /<div[^>]+class="[^"]*(?:VwiC3b|IsZvec)[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
      if (sn) snippet = cleanSnippet(text(sn[1]));
      out.push({ title, url, snippet });
    }
    return out;
  },
};