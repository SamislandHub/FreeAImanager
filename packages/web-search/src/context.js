'use strict';

/**
 * 把读到的文档打包成可以塞进模型的上下文。
 *
 * 三条约束决定了这里的设计：
 *   1. 免费模型的上下文有限，必须按预算截断，不能全塞；
 *   2. 模型必须能引用，所以每篇要有稳定编号和 URL；
 *   3. 摘要片段本身也有价值（正文抓不到时要靠它），所以 snippet 可以作为兜底。
 */

/**
 * @param {Array<{title,url,text,snippet,date}>} docs
 * @param {object} opt
 *   budget      总字符预算，默认 12000（中文约 8k token）
 *   perDoc      单篇上限，默认 3000
 *   withDate    是否带上发布日期，默认 true
 * @returns {{ text: string, used: Array, chars: number }}
 */
function buildContext(docs, opt = {}) {
  const budget = opt.budget || 12000;
  const perDoc = opt.perDoc || 3000;
  const segments = [];
  let used = 0;
  const picked = [];

  docs.forEach((doc, i) => {
    const body = (doc.text || doc.snippet || '').replace(/\s+/g, ' ').trim();
    if (!body) return;
    const remain = budget - used;
    if (remain < 300) return;

    const slice = body.slice(0, Math.min(perDoc, remain));
    const idx = picked.length + 1;
    const dateLine = opt.withDate !== false && doc.date ? `（${doc.date}）` : '';
    const head = `[${idx}] ${doc.title || '无标题'}${dateLine}\n${doc.url}`;
    const seg = `${head}\n${slice}`;
    segments.push(seg);
    used += seg.length + 2;
    picked.push({ index: idx, title: doc.title, url: doc.url, chars: slice.length, truncated: slice.length < body.length });
  });

  return { text: segments.join('\n\n---\n\n'), used: picked, chars: used };
}

/**
 * 生成给模型的前置提示。引用格式定成 [1][2]，
 * 前端渲染时按 used 数组里的 url 反查即可做成可点击的来源。
 */
function buildPrompt(question, ctx, opt = {}) {
  const today = opt.today || new Date().toISOString().slice(0, 10);
  return [
    `今天是 ${today}。以下是刚刚从网上抓到的资料，编号 [1]…[${ctx.used.length}]。`,
    '',
    ctx.text,
    '',
    '---',
    '',
    `请只依据上面的资料回答「${question}」。要求：`,
    '1. 每一条事实结论后面用 [编号] 标注来源，可以多个；',
    '2. 资料里没有的不要编，缺什么就直说资料不足；',
    '3. 资料之间说法冲突时，把冲突点摆出来，不要自己选一个当真；',
    '4. 回答用中文，先给结论，再给依据。',
  ].join('\n');
}

module.exports = { buildContext, buildPrompt };