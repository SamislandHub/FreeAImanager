'use strict';

const { text, splitBlocks, clip, cleanSnippet, cleanTitle } = require('../html');

/**
 * 百度 PC 结果页。
 * 结构参考 SearXNG 的 baidu 引擎：以 div.result.c-container 为一条结果，
 * 标题在 h3 > a，摘要在 .c-abstract / .content-right_* 里。
 * 无 Cookie 时百度可能返回安全验证页，此时解析结果为空，由调用方降级。
 */
module.exports = {
  id: 'baidu',
  name: '百度',
  weight: 1,
  homepage: 'https://www.baidu.com',

  buildRequest(query, opts = {}) {
    const pn = Math.max(0, (opts.page || 0)) * 10;
    const url = `https://www.baidu.com/s?ie=utf-8&wd=${encodeURIComponent(query)}${pn ? `&pn=${pn}` : ''}`;
    return { url, headers: { Referer: 'https://www.baidu.com/' } };
  },

  parse(html) {
    if (!html) return [];
    // 百度风控：302 跳到 seccaptcha 的验证页（bioc-static / wappass）。
    // 这种情况必须让调用方知道是"被拦"而不是"没结果"。
    if (/seccaptcha|bioc-static|wappass\.baidu|ds_svcp|百度安全验证|请完成安全验证/i.test(html) && html.length < 40000) {
      throw new Error('被百度安全验证拦截（该 IP 请求过频，等几分钟或改用隐藏窗口抓取）');
    }
    const blocks = splitBlocks(html, /<div[^>]+class="[^"]*\bresult\b[^"]*\bc-container\b/gi);
    const out = [];
    for (const block of blocks) {
      // 推广位：百度会给广告块加 ec-tuiguang / ad 标记，标题往往是「…报告附下载」
      if (/ec-tuiguang|ec_ad|推广链接|商业推广/.test(block)) continue;

      const a = /<h3[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
      if (!a) continue;
      const href = a[1].replace(/&amp;/g, '&');
      const title = cleanTitle(text(a[2]));
      if (!title || !/^https?:\/\//i.test(href)) continue;
      if (/报告附下载|附下载|立即下载|免费下载|pdf下载/i.test(title)) continue;

      let snippet = '';
      const abs = /<div[^>]+class="[^"]*(?:c-abstract|content-right)[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
      if (abs) snippet = cleanSnippet(text(abs[1]));
      if (!snippet) {
        // 退一步：拿整块文本，去掉标题后的前一段
        snippet = cleanSnippet(text(block).replace(title, ' '));
      }
      out.push({ title, url: href, snippet });
    }
    return out;
  },
};