'use strict';

const { text, splitBlocks, clip, cleanSnippet, cleanTitle } = require('../html');

/**
 * 卡片正文清洗。
 * 百度的 AI 摘要卡是服务端渲染的，纯文本里混着零宽字符、来源角标（「百度百科 +2」）、
 * 展开按钮和页脚导航，直接丢给模型会变成噪音。
 */
function cleanCard(raw) {
  let s = String(raw || '')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '');

  // 页脚（「展开剩余65%内容」「AI总结9篇结果生成」「可以继续看看…」「相关搜索」）之后
  // 全是按钮、追问建议和推荐词
  const cut = s.search(
    /展开剩余\d+%|AI总结\d+篇|长按识别|以上内容均由AI生成|内容由AI生成|可以继续看看|你想了解|相关搜索|百度为您找到以下结果/
  );
  if (cut > 200) s = s.slice(0, cut);

  return s
    .split('\n')
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !/^(展开全部|展开|收起|查看更多|查看全部|换一换|相关搜索|时间不限|以上内容由AI生成|结果由AI生成|AI生成，仅供参考|听)$/.test(
          l
        ) &&
        // 视频卡：时间码 + 栏目名 + 频道 + 「N个月前」
        !/^\d{2}:\d{2}\s*\[/.test(l) &&
        !/^\d+\s*(分钟|小时|天|个月前|年前)$/.test(l)
    )
    .join('\n')
    // 摘要卡中间常插一条视频条目：02:47 [新闻直播间]“…” 央视网 6个月前
    .replace(/\d{2}:\d{2}\s*\[[^\]]{1,30}\][\s\S]{0,200}?\d+\s*(?:分钟|小时|天|个月前|年前)\s*/g, ' ')
    .replace(/\s*展开全部\s*$/, '')
    .replace(/^权威来源\s*/, '')
    .replace(/\s*[\u4e00-\u9fa5A-Za-z]{2,12}\s*\+\d+\s*/g, ' ') // 「百度百科 +2」「央广网 +1」
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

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

      // 短视频 / 动态卡片：标题是一串 hashtag，点进去是视频流而不是文章，
      // 抓正文只能拿到播放页外壳，留着只会把「#量子存储 #QRAM」喂给模型
      if ((title.match(/#[^#\s]{2,24}#?/g) || []).length >= 2) continue;
      // 百度把视频/直播结果放在同一个 result 块里，靠块内标记识别
      if (/data-module="(video|live)|class="[^"]*(?:video-|tv-card)/i.test(block.slice(0, 800))) continue;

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

  /**
   * 搜索引擎自带的摘要卡。这跟「结果摘要 snippet」不是一回事：
   * 是百度把多个来源整合成的一段结构化回答（服务端渲染，纯 HTTP 就能拿到，
   * 不用像 src/websearch.js 那样开 webContents）。
   *
   *   tpl="new_baikan_index"            → AI 摘要，带「核心性能参数 / 技术突破」这类分段
   *   tpl="right_citation_aggregated"   → 权威来源卡，百度百科 + 央视网等原文摘要
   */
  parseSummary(html) {
    if (!html) return null;
    const blocks = splitBlocks(html, /<div[^>]+class="[^"]*\bresult\b[^"]*\bc-container\b/gi);
    const parts = [];
    for (const b of blocks) {
      const tpl = (b.slice(0, 500).match(/tpl="([^"]+)"/) || [])[1];
      if (tpl !== 'new_baikan_index' && tpl !== 'right_citation_aggregated') continue;
      // text() 不造段落，先把块级标签换成换行，否则整张卡会连成一行
      const flat = b
        .replace(/<\/(?:div|p|li|h[1-6]|section|tr|td)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n');
      const t = cleanCard(text(flat));
      if (t.length < 80) continue;
      parts.push({
        kind: tpl === 'new_baikan_index' ? 'AI摘要' : '权威来源',
        text: t,
      });
    }
    if (!parts.length) return null;
    return {
      // AI 摘要排前面：它是整合过的，权威来源卡更像是原文摘录
      text: parts
        .sort((a, b) => (a.kind === 'AI摘要' ? -1 : 1))
        .map((p) => `【${p.kind}】\n${p.text}`)
        .join('\n\n'),
      kinds: parts.map((p) => p.kind),
      chars: parts.reduce((n, p) => n + p.text.length, 0),
    };
  },
};