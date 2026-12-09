'use strict';

const { text, splitBlocks, cleanSnippet, cleanTitle, decodeEntities } = require('../html');

/**
 * 搜狗网页搜索。
 * 结构：结果块是 div.reactResult 或 div.vrwrap，标题在 h3.vr-title 里，
 * 但 <a> 是包在 h3 外面的，所以取链接要在块内找第一个 a[href]。
 * 链接形如 /link?url=… 需要后续解析真实地址。
 */
function normalizeHref(href) {
  let u = decodeEntities(href || '').trim();
  if (!u || u.startsWith('javascript:')) return '';
  if (u.startsWith('//')) u = 'https:' + u;
  else if (u.startsWith('/')) u = 'https://www.sogou.com' + u;
  return u;
}

module.exports = {
  id: 'sogou',
  name: '搜狗',
  weight: 1,
  homepage: 'https://www.sogou.com',

  buildRequest(query, opts = {}) {
    const page = Math.max(1, (opts.page || 0) + 1);
    const url = `https://www.sogou.com/web?query=${encodeURIComponent(query)}${page > 1 ? `&page=${page}` : ''}`;
    return { url, headers: { Referer: 'https://www.sogou.com/' } };
  },

  parse(html) {
    if (!html) return [];
    if (/请输入验证码|antispider|安全验证/.test(html) && html.length < 60000) {
      throw new Error('被搜狗反爬拦截（需要验证码）');
    }
    const blocks = splitBlocks(html, /<div[^>]+class="[^"]*(?:vrwrap|reactResult)[^"]*"/gi);
    const out = [];
    for (const block of blocks) {
      const titleM = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(block);
      if (!titleM) continue;
      const title = cleanTitle(text(titleM[1]));
      const hrefM = /<a[^>]+href="([^"]+)"/i.exec(block);
      const url = hrefM ? normalizeHref(hrefM[1]) : '';
      if (!title || !/^https?:\/\//i.test(url)) continue;

      let snippet = '';
      const sn = /<div[^>]+class="[^"]*(?:text-layout|space-txt|fz-mid)[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
      if (sn) snippet = cleanSnippet(text(sn[1]));
      if (!snippet) snippet = cleanSnippet(text(block).replace(title, ' '));

      out.push({ title, url, snippet });
    }
    return out;
  },
};