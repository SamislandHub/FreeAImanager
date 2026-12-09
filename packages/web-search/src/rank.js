'use strict';

/**
 * 候选排序：相关性 + 来源可信度。
 *
 * 为什么需要：抓页面搜到的结果质量参差不齐。同一个查询里，
 * 中科院官网的技术说明和网易号洗稿文会一起出现，而洗稿文往往写得更"好读"、
 * 摘要里塞满术语，模型会优先采信它——实测出现过把 A3B 解释成
 * "Adaptive Attention with Bandwidth Optimization" 这种自媒体编造的东西。
 *
 * 所以按「相关度 × 0.7 + 来源权重」重排，同等相关时权威来源优先。
 */

const { blocksOf, score } = require('./relevance');

const RULES = [
  // 官方 / 学术：最可信
  { re: /(^|\.)(gov\.cn|edu\.cn|ac\.cn|edu|gov)$/, w: 3 },
  { re: /(qwenlm\.ai|ollama\.com|github\.com|githubusercontent|huggingface\.co|arxiv\.org|openai\.com|anthropic\.com|deepmind|microsoft\.com|ibm\.com|pytorch\.org)$/, w: 3 },
  // 主流媒体 / 垂类技术媒体
  { re: /(xinhuanet\.com|news\.cn|people\.com\.cn|thepaper\.cn|cctv\.com|cctv\.cn|cs\.com\.cn|chinanews\.com)/, w: 2.4 },
  { re: /(jiqizhixin\.com|qbitai\.com|36kr\.com|ithome\.com|infoq\.cn|cnbeta\.com|sspai\.com)/, w: 2.2 },
  // 门户转载：能看，但常是二手稿
  { re: /(163\.com|qq\.com|sohu\.com|sina\.com|ifeng\.com|toutiao\.com|baijiahao\.baidu\.com)/, w: 1.2 },
  // UGC / 百科 / 博客：只作参考
  { re: /(zhihu\.com|baike\.baidu\.com|wikipedia\.org|csdn\.net|jianshu\.com|weibo\.com|douban\.com|bilibili\.com)/, w: 0.5 },
];

function trustOf(url) {
  const host = String(url || '')
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .replace(/^www\./, '')
    .toLowerCase();
  for (const r of RULES) if (r.re.test(host)) return r.w;
  return 1;
}

/**
 * @returns 排好序的新数组（不改原数组）
 */
function rankCandidates(items, query, opt = {}) {
  const blocks = blocksOf(query);
  const relevW = opt.relevWeight == null ? 0.7 : opt.relevWeight;
  const trustW = opt.trustWeight == null ? 0.1 : opt.trustWeight;
  return items
    .map((it) => {
      const s = blocks.length ? score(it, blocks) : 0.5;
      return { it, s, t: trustOf(it.url), total: s * relevW + trustOf(it.url) * trustW };
    })
    .sort((a, b) => b.total - a.total)
    .map((x) => x.it);
}

function tierOf(url) {
  const w = trustOf(url);
  if (w >= 3) return '权威';
  if (w >= 2) return '媒体';
  if (w >= 1) return '门户';
  return '自媒体';
}

module.exports = { rankCandidates, trustOf, tierOf };