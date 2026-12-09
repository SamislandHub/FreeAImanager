'use strict';

/**
 * 极简的 OpenAI 兼容对话客户端（零依赖，用 node 18+ 内置 fetch）。
 * 只做一件事：把 messages 发出去，把流式增量吐回来。
 *
 * 之所以自己写而不是装 openai sdk：宿主主进程是 CJS + 不想引依赖。
 */

function normBase(u) {
  return String(u || '').replace(/\/+$/, '');
}

function createLLM(opts = {}) {
  const baseUrl = normBase(
    opts.baseUrl || process.env.ASK_BASE_URL || 'https://maas.qianwenaiapi.com/compatible-mode/v1'
  );
  const apiKey = opts.apiKey || process.env.ASK_API_KEY || '';
  const model = opts.model || process.env.ASK_MODEL || 'qwen4-35b-a3b';
  const timeout = opts.timeout || 120000;

  /**
   * @returns async generator，yield { type: 'reasoning'|'delta', text }
   */
  async function* stream(messages, o = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let resp;
    try {
      resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: o.temperature === undefined ? 0.3 : o.temperature,
          max_tokens: o.maxTokens || 1600,
          // 千问系的开关：搜索总结不需要思维链，开着会白烧一倍的 token
          ...(o.thinking === false ? { enable_thinking: false } : {}),
        }),
        signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }

    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      clearTimeout(timer);
      throw new Error(`模型接口 ${resp.status} ${body.slice(0, 300)}`);
    }

    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          const s = line.trim();
          if (!s || s.startsWith(':')) continue;
          if (!s.startsWith('data:')) continue;
          const payload = s.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let j;
          try {
            j = JSON.parse(payload);
          } catch {
            continue;
          }
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          if (!d) continue;
          if (d.reasoning_content) yield { type: 'reasoning', text: d.reasoning_content };
          if (d.content) yield { type: 'delta', text: d.content };
        }
      }
    } finally {
      clearTimeout(timer);
      try {
        reader.releaseLock();
      } catch {
        /* 流已结束 */
      }
    }
  }

  async function complete(messages, o = {}) {
    let text = '';
    for await (const c of stream(messages, o)) {
      if (c.type === 'delta') text += c.text;
    }
    return text;
  }

  function ready() {
    return Boolean(baseUrl && apiKey && model);
  }

  return { stream, complete, ready, model, baseUrl: baseUrl.replace(/\/compatible-mode.*$/, '') };
}

module.exports = { createLLM };