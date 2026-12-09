'use strict';

/**
 * 相关性校验。
 *
 * 为什么需要：搜索引擎会在识别不出查询时"降级"而不是报错。
 * 实测请求 `九章四号 量子计算`，必应直接返回一屏「九（汉语文字）_百度百科」，
 * 状态 200、结构完整、解析得出 10 条——如果不校验，这 10 条会被当成资料喂给模型。
 *
 * 分词用 2-gram 而不是空格切分：中文查询经常整个句子没有空格
 * （"九章四号量子计算原型机有什么突破"），按空格切会得到一整个 17 字的"词"，
 * 于是所有结果都命中 0 个词，被误判成引擎降级。
 * 2-gram 之后按「块内命中率」评分，长查询和短查询都能得到合理分数。
 */

/** 疑问词、虚词：不参与匹配，切掉后剩下的才是实体 */
const CUT =
  /(有什么|是什么|是啥|怎么样|怎么|如何|哪些|哪个|为什么|多少|是否|能不能|可不可以|有没有|介绍一下|介绍|一下|最新|进展|消息|新闻|情况|相关|关于)/g;

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[，。、；：？！,.;:?!"'“”‘’（）()\[\]【】《》…—\-_/|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 一个词块切成用于匹配的最小单位：英文整词，中文 2-gram */
function grams(word) {
  const s = String(word || '');
  if (!s) return [];
  if (/^[\x00-\x7f]+$/.test(s)) return s.length >= 2 ? [s] : [];
  if (s.length < 2) return [];
  if (s.length === 2) return [s];
  const out = [];
  for (let i = 0; i + 2 <= s.length; i += 1) out.push(s.slice(i, i + 2));
  return out;
}

/** 把查询拆成若干「块」，每块再拆成 gram */
function blocksOf(query) {
  const q = norm(query).replace(CUT, ' ');
  return norm(q)
    .split(' ')
    .filter((b) => b.length >= 2)
    .map((b) => ({ block: b, grams: grams(b) }))
    .filter((b) => b.grams.length);
}

/**
 * 一条结果的相关度：0~1。
 * 按块算"块内 gram 命中率"，再对所有块取平均——短块（专有名词）命中就接近满分，
 * 长块需要命中大部分 gram 才给分。
 */
function score(item, blocks) {
  const hay = norm(`${item.title || ''} ${item.snippet || ''}`);
  if (!hay || !blocks.length) return 0;
  let sum = 0;
  for (const b of blocks) {
    let hit = 0;
    for (const g of b.grams) if (hay.includes(g)) hit += 1;
    sum += hit / b.grams.length;
  }
  return sum / blocks.length;
}

/**
 * @param {Array} items 引擎返回的原始结果
 * @param {string} query
 * @param {object} opt minScore 低于此分丢弃（默认 0.3）
 * @returns {{ kept: Array, dropped: number, degraded: boolean, blocks: Array, scores: number[] }}
 */
function filterRelevant(items, query, opt = {}) {
  const blocks = blocksOf(query);
  if (!blocks.length || !items.length) {
    return { kept: items, dropped: 0, degraded: false, blocks, scores: [] };
  }

  const minScore = opt.minScore == null ? 0.3 : opt.minScore;
  const kept = [];
  const scores = [];
  let dropped = 0;

  for (const it of items) {
    const s = score(it, blocks);
    scores.push(Number(s.toFixed(2)));
    // 至少命中一个 gram 才可能得分，score>0 已隐含这个条件
    if (s >= minScore) kept.push(it);
    else dropped += 1;
  }

  const degraded = kept.length === 0;
  return { kept, dropped, degraded, blocks, scores };
}

module.exports = { filterRelevant, blocksOf, grams, score };