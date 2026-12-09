'use strict';

/**
 * 工具循环（function calling）
 *
 * 跟 router.js 的「先问一句要不要搜」是两条路：
 *   router.js  预判 → 固定管线（搜 → 读 → 打包 → 一次作答），快但只能给一个 query
 *   agent.js   把搜索/读页注册成工具，让模型自己在推理里决定调什么、调几次、几个 query
 *
 * 实测这台模型（qwen4-35b-a3b）原生支持 tools：
 *   - 「现在黄金多少钱一克」一次吐 2 个 web_search 并行（今日金价 + 国际金价换算）
 *   - 「JS 里 == 和 ===」完全不调工具，直接流式作答
 * 所以不再需要外挂判断器。router.js 留着是给"不想让模型思考、要极限低延迟"的场景用的。
 *
 * 关键坑：带 tools 时不能关思维链（enable_thinking:false）。
 * 实测关掉后模型不再调工具，直接拿旧知识硬答「黄金 1131 元/克」这种。
 */

const { rankCandidates, tierOf } = require('./rank');
const { filterRelevant } = require('./relevance');
const { readMany, read } = require('./reader');

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        '在互联网上搜索。用于实时数据（价格、比分、天气）、近期新闻、具体产品参数、政策法规、' +
        '你不确定或可能已过时的知识。可以用不同角度并行搜多次。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '精简的检索词，不要整句话，不要问句' },
          engines: { type: 'string', description: '可选，逗号分隔：baidu,bing,sogou' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_url',
      description: '抓取指定网页的正文全文。搜索结果里看到明显更权威的来源、或某篇看起来关键时用它。',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '完整 http(s) 链接' } },
        required: ['url'],
      },
    },
  },
];

function buildSystem(today, maxDocs) {
  return [
    '你是一个带联网能力的助手。你可以调用工具获取真实网页内容。',
    `今天是 ${today}。你的训练数据可能不覆盖最近一年的事，遇到时效性内容必须搜。`,
    '',
    '## 什么时候搜',
    '- 要搜：实时数据（价格、汇率、比分、天气）、近期新闻事件、具体产品/型号参数、政策法规、财报数据、你不确定的事实',
    '- 不用搜：闲聊寒暄、写代码、翻译、改写、纯逻辑推理、数学计算、语言基础概念',
    '- 拿不准就搜一次，成本只是几秒；但明显不需要还去搜，会让用户干等',
    '- **一次最多发 2 个 web_search**。并行发 4 个不会更准，只会让用户多等十几秒',
    '',
    '## 怎么用搜索结果',
    '- 结果带 [1] [2] 这类编号，引用时原样写出来，不要自己编编号',
    '- 只采信和问题直接相关的部分，不要因为某段话写得顺就当事实',
    '- 注意日期：很多页面标题里带日期，抓到的可能是几个月前的旧价。只采信确实当期的那份',
    '- 来源分档：权威档（政府、.edu、.org、期刊、企业官网）> 媒体档 > 门户档 > 自媒体档。' +
      '自媒体和门户的说法如果没有权威档交叉验证，要明确标注「仅见于 X 档来源，建议核实」',
    '- 资料里没有的就直说没有，不要用常识补数字',
    '- 别拿相近型号/相邻年份的内容顶替。查「九章四号」搜到「九章三号」的资料，那是另一代，' +
      '可以用来说明系列脉络，但不能当成四号的参数',
    '- 一轮搜索够了就直接答。不要为了"更全面"再搜一遍，那样只会把题带偏、把用户晾在那儿',
    `- 单次搜索最多返回 3 篇正文，全部对话最多读 ${maxDocs} 篇，省着用`,
    '',
    '## 输出',
    '- 先给结论，再给依据，中文，不要客套话',
    '- 关键数字后面跟 [N]',
    '- 资料之间有冲突或时间对不上时，明确指出，不要含糊过去',
  ].join('\n');
}

/**
 * @param {object} o
 * @param {object} o.llm        createLLM() 的返回值
 * @param {function} o.searcher createSearcher() 的返回值
 * @param {function} o.curlFetch
 * @param {string[]} o.engines
 * @param {string} o.question
 * @param {function} o.onEvent  (evt) => void，事件形状与 /api/ask 的 SSE 一致
 */
async function runAgent(o) {
  const {
    llm,
    searcher,
    curlFetch,
    engines,
    question,
    onEvent = () => {},
    top = 3,
    perDoc = 2200,
    maxDocs = 6,
    // 只给一轮工具。实测放开到 2 轮，模型第二轮的 query 会跑偏
    // （查「九章四号」第二轮去搜「九章三号」），既慢又把答案带沟里。
    maxRounds = 2,
    today = new Date().toISOString().slice(0, 10),
    forceSearch = false,
    noTools = false,
  } = o;

  const sources = []; // 全局编号，跨多轮工具调用连续累加
  const messages = [
    { role: 'system', content: buildSystem(today, maxDocs) },
    { role: 'user', content: question },
  ];
  let docsLeft = maxDocs;
  let searchRounds = 0;
  let chars = 0;
  let rounds = 0;
  const seen = new Set(); // 多个 query 并行时会撞同一批页面，抓过的不再抓

  const pushSource = (doc) => {
    sources.push(doc);
    return sources.length; // 1-based 编号
  };

  const clip = (t, n) => (t.length <= n ? t : t.slice(0, n) + `…（后略，原文 ${t.length} 字）`);

  async function doSearch(args) {
    const query = String(args.query || '').trim();
    if (!query) return { content: '错误：query 为空' };
    searchRounds += 1;
    onEvent({ type: 'tool', name: 'web_search', args: { query, engines: args.engines }, round: rounds });

    const useEngines = String(args.engines || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && engines.includes(s));
    const found = await searcher(query, {
      engines: useEngines.length ? useEngines : engines,
      limit: 10,
    });

    const okGroups = (found.groups || []).filter((g) => g.ok);
    if (!okGroups.length) {
      const why = (found.groups || [])
        .map((g) => `${g.name}（${g.error || '失败'}）`)
        .join('，');
      return { content: `搜索失败：所有引擎都没返回（${why}）。可以换个检索词或换引擎再试。` };
    }

    let items = rankCandidates(okGroups.flatMap((g) => g.items), query);
    const relevant = filterRelevant(items, query).kept;
    if (!relevant.length) {
      return { content: '搜到了结果但都和这个问题无关（大概率是引擎的降级结果）。换个检索词再试，或者直接用你的知识回答并说明没有可靠资料。' };
    }
    // 并行发多个 query 时，两个 query 常常命中同一批页面，重复抓纯属浪费十几秒
    items = relevant.filter((it) => !seen.has(it.url));
    if (!items.length) {
      return { content: '这一次搜到的页面前面都读过了，没有新内容。直接基于已有资料回答。' };
    }

    const want = Math.max(1, Math.min(top, docsLeft));
    if (docsLeft <= 0) {
      return { content: '正文配额已用完。基于已有资料回答，不要再搜。' };
    }
    // 先扣再加回：多个 query 并行时都读 docsLeft 会一起超额
    docsLeft -= want;

    const { docs } = await readMany(
      items.slice(0, Math.max(want * 3, 6)).map((c) => ({ url: c.url, title: c.title })),
      { fetch: curlFetch, concurrency: 5, max: 12, want, timeout: 10000 }
    );
    docsLeft += want - docs.length;
    docs.forEach((d) => seen.add(d.finalUrl || d.url));

    if (!docs.length) {
      // 正文全抓不到时，退一步给标题+摘要，模型还能判断有没有戏
      const list = items
        .slice(0, 5)
        .map((c) => `- ${c.title}\n  ${c.url}\n  ${(c.snippet || '').slice(0, 160)}`)
        .join('\n');
      return { content: `正文全部抓取失败（反爬或正文过短）。只有搜索结果列表：\n${list}\n可以用 read_url 单独试一篇。` };
    }

    const lines = [];
    for (const d of docs) {
      const host = String(d.finalUrl || d.url || '').replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
      const tier = tierOf(d.finalUrl || d.url);
      const n = pushSource({
        index: String(sources.length + 1),
        title: d.title || host,
        url: d.finalUrl || d.url,
        site: host,
        tier,
        chars: d.chars,
      });
      // 档次直接写进正文：模型自己不认识 ah.xinhuanet.com 是新华社，会把新华网当门户档
      lines.push(`[${n}] ${d.title || host}｜${host}｜${tier}档｜${d.chars} 字\nURL: ${d.finalUrl || d.url}\n${clip(d.text, perDoc)}`);
    }

    // 引擎自带的 AI 摘要（百度 AI 摘要卡），覆盖面比单篇正文宽，单独标出来
    const withSummary = okGroups.filter((g) => g.summary && g.summary.text);
    withSummary.sort((a, b) => b.summary.chars - a.summary.chars);
    let summaryBlock = '';
    if (withSummary.length && searchRounds === 1) {
      const s = withSummary[0].summary;
      onEvent({ type: 'stage', stage: 'summary', kind: s.kinds, chars: s.chars });
      summaryBlock = `\n\n【${withSummary[0].name} AI 摘要[S]｜只用于把握结构和术语，具体数字以 [N] 原文为准】\n${clip(s.text, 1600)}`;
    }

    onEvent({ type: 'sources', sources: sources.map((x) => ({ ...x })), read: { ok: sources.length } });
    onEvent({ type: 'stage', stage: 'read', total: sources.length, ok: sources.length });

    return {
      content: `检索词「${query}」，拿到 ${docs.length} 篇正文：\n\n${lines.join('\n\n---\n\n')}${summaryBlock}`,
    };
  }

  async function doRead(args) {
    const url = String(args.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return { content: '错误：url 必须是 http(s) 完整链接' };
    if (docsLeft <= 0) return { content: '正文配额已用完，基于已有资料回答。' };
    onEvent({ type: 'tool', name: 'read_url', args: { url }, round: rounds });
    try {
      const d = await read(url, { fetch: curlFetch, timeout: 12000 });
      docsLeft -= 1;
      const host = String(d.finalUrl || url).replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
      const n = pushSource({
        index: String(sources.length + 1),
        title: d.title || host,
        url: d.finalUrl || url,
        site: host,
        tier: tierOf(d.finalUrl || url),
        chars: d.chars,
      });
      onEvent({ type: 'sources', sources: sources.map((x) => ({ ...x })), read: { ok: sources.length } });
      return { content: `[${n}] ${d.title || host}｜${host}｜${d.chars} 字\nURL: ${d.finalUrl || url}\n${clip(d.text, perDoc)}` };
    } catch (err) {
      return { content: `抓取失败：${err.message}` };
    }
  }

  async function exec(call) {
    let args = {};
    try {
      args = JSON.parse(call.function.arguments || '{}');
    } catch {
      return '参数不是合法 JSON，请重新调用';
    }
    if (call.function.name === 'web_search') return (await doSearch(args)).content;
    if (call.function.name === 'read_url') return (await doRead(args)).content;
    return `未知工具 ${call.function.name}`;
  }

  // forceSearch：用户明确要求联网时，第一轮强制带 tools 且只能搜
  for (let r = 0; r < maxRounds; r += 1) {
    rounds = r;
    const last = r === maxRounds - 1;
    const useTools = !noTools && !last; // 最后一轮收回工具，逼它给答案
    const opts = { maxTokens: useTools ? 3000 : 2400, tools: useTools ? TOOLS : undefined };
    // 最后一轮不给工具了，可以直接关思维链——开着它容易把 2000 token 全烧在思考上，
    // 结果 content 是空的，用户拿到一片空白。
    if (!useTools) opts.thinking = false;
    if (useTools && forceSearch && r === 0) opts.tool_choice = 'required';

    let text = '';
    let calls = null;
    for await (const c of llm.stream(messages, opts)) {
      if (c.type === 'delta') {
        text += c.text;
        chars += c.text.length;
        onEvent({ type: 'delta', text: c.text });
      } else if (c.type === 'reasoning') {
        onEvent({ type: 'reasoning' });
      } else if (c.type === 'tool_calls') {
        calls = c.calls;
      }
    }

    if (!calls || !calls.length) {
      return { sources, chars, rounds: r, searchRounds };
    }

    // 模型有时候会先说一段（"让我查一下"或者直接开口答题）再要工具。
    // 已经流出去的文字收不回来，发一个 reset 让前端清空，避免最后答案前面挂着半句废话。
    if (text.trim()) onEvent({ type: 'reset' });

    // 模型一边说一边要工具（少见）：已经吐出去的文字收不回来，但还能接着用
    messages.push({
      role: 'assistant',
      content: text || null,
      tool_calls: calls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.function.name, arguments: c.function.arguments },
      })),
    });

    // 并行执行：模型自己就是并行发起多个 web_search 的
    const results = await Promise.all(calls.map((c) => exec(c)));
    calls.forEach((c, i) => {
      messages.push({ role: 'tool', tool_call_id: c.id, content: results[i] });
    });
  }

  // 兜底：抓到了资料却一个字没吐（多半是思维链把 max_tokens 烧完了），
  // 直接催它一次，关掉思维链，只要答案
  if (!chars && sources.length) {
    messages.push({ role: 'user', content: '基于上面读到的资料回答我的问题。先给结论，关键数字后标 [N]。' });
    for await (const c of llm.stream(messages, { maxTokens: 2000, thinking: false })) {
      if (c.type === 'delta') {
        chars += c.text.length;
        onEvent({ type: 'delta', text: c.text });
      }
    }
  }

  return { sources, chars, rounds: maxRounds, searchRounds };
}

module.exports = { runAgent, TOOLS, buildSystem };