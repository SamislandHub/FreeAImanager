'use strict';

/**
 * 相关性校验。
 *
 * 为什么需要：搜索引擎会在识别不出查询时"降级"而不是报错。
 * 实测请求 `九章四号 量子计算`，必应直接返回一屏「九（汉语文字）_百度百科」，
 * 状态 200、结构完整、解析得出 10 条——如果不校验，这 10 条会被当成资料喂给模型。
 *
 * 所以这里做一道兜底：查询分词后，结果标题/摘要必须命中足够比例的关键词，
 * 否则判定为「引擎降级」，整批丢掉并让调用方重试。
 */

const STOP = new Set([
  '最新',
  '进展',
  '什么',
  '怎么',
  '如何',
  '哪些',
  '今天',
  '今日',
  '现在',
  '目前',
  'the',
  'and',
  'for',
  'news',
  '最新消息',
]);

/** 把查询切成有意义的词：中文按停用词/标点切，英文按单词 */
function tokens(query) {
  const q = String(query || '')
    .toLowerCase()
    .replace(/[，。、；：？！,.;:?!"'“”‘’()（）\[\]【】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q) return [];

  let parts = q.split(' ');
  // 没有空格的中文长句：按停用词位置粗切
  if (parts.length === 1 && q.length > 6) {
    parts = q.split(/(?:最新|进展|怎么样|如何|是什么|有哪些)/).filter(Boolean);
  }

  return parts
    .map((p) => p.trim())
    .filter((p) => p.length >= 2 && !STOP.has(p));
}

/** 一条结果命中多少个词（子串命中即可，容忍「量子计算机」含「量子计算」） */
function hitCount(item, toks) {
  const hay = `${item.title || ''} ${item.snippet || ''}`.toLowerCase();
  let n = 0;
  for (const t of toks) if (hay.includes(t)) n += 1;
  return n;
}

/**
 * @param {Array} items 引擎返回的原始结果
 * @param {string} query
 * @param {object} opt minRatio 至少命中多少比例（默认 0.5，且至少 1 个词）
 * @returns {{ kept: Array, dropped: number, degraded: boolean }}
 */
function filterRelevant(items, query, opt = {}) {
  const toks = tokens(query);
  if (!toks.length) return { kept: items, dropped: 0, degraded: false, toks };

  const need = Math.max(1, Math.ceil(toks.length * (opt.minRatio == null ? 0.5 : opt.minRatio)));
  const kept = [];
  let dropped = 0;
  for (const it of items) {
    if (hitCount(it, toks) >= need) kept.push(it);
    else dropped += 1;
  }

  // 全部被丢掉 = 引擎根本没搜到这个主题
  const degraded = items.length > 0 && kept.length === 0;
  return { kept, dropped, degraded, toks };
}

module.exports = { tokens, hitCount, filterRelevant };