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

  // 搜索引擎自带的摘要卡排在最前面。它是引擎把多个来源整合过的一段结构化回答，
  // 信息密度比单篇正文高，1000 多字就能把骨架讲清楚；但它不是原文，
  // 具体数字还得靠后面 [1][2] 的正文来背书。
  if (opt.summary && opt.summary.text) {
    const sMax = opt.summaryBudget || 1600;
    const body = opt.summary.text.slice(0, sMax);
    const label = opt.summaryLabel || '搜索引擎摘要';
    const seg = `[S] ${label}（引擎生成，不是原文；用来看结构和术语，具体数字以 [1][2] 的原文为准）\n${body}`;
    segments.push(seg);
    used += seg.length + 8;
    picked.push({
      index: 'S',
      title: label,
      url: '',
      site: opt.summarySite || '',
      tier: '引擎摘要',
      chars: body.length,
      truncated: body.length < opt.summary.text.length,
    });
  }

  docs.forEach((doc, i) => {
    const body = (doc.text || doc.snippet || '').replace(/\s+/g, ' ').trim();
    if (!body) return;
    const remain = budget - used;
    if (remain < 300) return;

    const slice = body.slice(0, Math.min(perDoc, remain));
    // 编号只数正文，跟摘要的 [S] 分开，否则第一篇会变成 [2]
    const idx = picked.filter((p) => p.index !== 'S').length + 1;
    const dateLine = opt.withDate !== false && doc.date ? `（${doc.date}）` : '';
    // 告诉模型这篇来自什么档次的站：它需要知道哪条能当事实、哪条只能当说法
    const tierLine = doc.tier ? `｜${doc.tier}` : '';
    const head = `[${idx}] ${doc.title || '无标题'}${dateLine}${tierLine}\n${doc.url}`;
    const seg = `${head}\n${slice}`;
    segments.push(seg);
    used += seg.length + 2;
    picked.push({
      index: idx,
      title: doc.title,
      url: doc.url,
      site: doc.site,
      tier: doc.tier,
      chars: slice.length,
      truncated: slice.length < body.length,
    });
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
    '1. 每一条事实结论后面用 [编号] 标注来源，可以多个；引用开头那段引擎摘要就写 [S]；',
    '2. [S] 是搜索引擎自己整合的摘要，可以用它把握结构和术语，但具体数字、结论要以 [1][2] 这些原文为准；' +
      '两边不一致时以原文为准并说明；',
    '3. 资料里没有的不要编，缺什么就直说资料不足；',
    '4. 资料之间说法冲突时，把冲突点摆出来，不要自己选一个当真；',
    '5. 资料标题后标了来源档次（权威 / 媒体 / 门户 / 自媒体）。权威档可以直接当事实陈述；' +
      '自媒体、门户档如果出现精确数字、技术术语缩写、内部消息，而你无法从权威档交叉验证，' +
      '要写成「有文章称…」并提示读者核实，不要复述成定论；',
    '6. 回答用中文，先给结论，再给依据；不要在结尾复述结论。',
  ].join('\n');
}

module.exports = { buildContext, buildPrompt };