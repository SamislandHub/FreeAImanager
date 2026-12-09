'use strict';

/**
 * 要不要联网。
 *
 * 每次提问都搜一遍很浪费：问「JS 里 == 和 === 的区别」也去搜是没必要的，
 * 而且搜索管线本身要 4-15 秒。所以先让模型自己判断一次。
 *
 * 注意这不是 function calling——只是拿同一个小模型做一次极短的分类调用，
 * 所以对模型能力没有要求，任何 OpenAI 兼容接口都能跑。
 */

/**
 * 判断用的提示词。三条硬规则决定它准不准：
 *   1. 给出当前日期，并明确「知识可能不覆盖最近一年」——模型对自己的知识截止时间
 *      是没概念的，不提醒就会对 2026 年的新东西自信地说「我知道」；
 *   2. 把「必须搜」和「不用搜」列成清单，比抽象地问「你确定吗」稳得多；
 *   3. 强迫输出 JSON 且只输出 JSON，避免解析时在散文里捞字段。
 */
function buildJudgePrompt(question, today) {
  return [
    `今天是 ${today}。你在判断回答下面这个问题之前，需不需要先联网搜索。`,
    '',
    `问题：${question}`,
    '',
    '必须联网（search=true）：',
    '- 新闻、时事、政策法规、赛事、天气、股价汇率等时效性信息；',
    '- 2025 年之后才出现或发生变化的具名人物、产品、型号、版本、事件；',
    '- 具体的数字、价格、参数、排名、日期；',
    '- 用户明确要求「查一下」「最新」「现在」；',
    '- 你自己拿不准的专有名词。',
    '',
    '不用联网（search=false）：',
    '- 通用概念、原理、常识解释；',
    '- 写代码、改代码、翻译、改写、写文案；',
    '- 计算、推理、分析用户给的资料；',
    '- 闲聊、情绪陪伴。',
    '',
    '注意：你的训练数据可能不覆盖最近一年。凡涉及最近一年内的具体事实，一律 search=true。',
    '宁可多搜，也不要凭印象编。',
    '',
    '只输出一行 JSON，不要任何解释、不要代码块：',
    '{"search": true, "query": "检索用的关键词，3-8 个词，去掉「是什么」「怎么样」这类虚词", "why": "15 字以内"}',
    '或',
    '{"search": false, "why": "15 字以内"}',
  ].join('\n');
}

/** 从模型输出里抠 JSON。它会加代码块、加前后缀，甚至只给半个 */
function parseDecision(raw) {
  const text = String(raw || '');
  const starts = [];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '{') starts.push(i);
  for (const s of starts) {
    // 从每个 { 往后找到配对的 }
    let depth = 0;
    for (let i = s; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const obj = JSON.parse(text.slice(s, i + 1));
            if (typeof obj.search === 'boolean') return obj;
          } catch {
            /* 继续找下一个 */
          }
          break;
        }
      }
    }
  }
  return null;
}

/** 模型输出不靠谱时的兜底：含这些词就当需要时效信息 */
const TIMELY =
  /最新|今天|今日|现在|目前|昨天|本周|今年|最近|刚刚|实时|股价|汇率|天气|新闻|政策|发布|上市|价格|多少|几点|谁|哪一年|202[5-9]|203\d/i;

/**
 * @returns {{search: boolean, query?: string, why: string, source: 'model'|'fallback'|'forced'}}
 */
async function decide(llm, question, opts = {}) {
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const q = String(question || '').trim();
  if (!q) return { search: false, why: '空问题', source: 'forced' };

  try {
    const raw = await llm.complete(
      [
        { role: 'system', content: '你是一个判断器，只输出 JSON。' },
        { role: 'user', content: buildJudgePrompt(q, today) },
      ],
      { maxTokens: 120, temperature: 0, thinking: false }
    );
    const d = parseDecision(raw);
    if (d) {
      return {
        search: Boolean(d.search),
        query: d.query || q,
        why: String(d.why || '').slice(0, 30),
        source: 'model',
      };
    }
  } catch {
    /* 判断失败就走下面的规则兜底 */
  }

  // 判断不出来：宁可搜
  const search = TIMELY.test(q);
  return {
    search,
    query: q,
    why: search ? '判断失败，按时效词兜底' : '判断失败，按通用问题处理',
    source: 'fallback',
  };
}

module.exports = { decide, buildJudgePrompt, parseDecision };