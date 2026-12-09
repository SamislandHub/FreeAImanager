'use strict';

/**
 * 读一篇文章：抓页面 → 提取正文 → 给出可用于上下文的结构。
 *
 * 跟搜索一样，抓取器可注入（默认 curl，可换成代理或隐藏窗口）。
 */

const { extract } = require('./extract');

const MAX_BYTES = 3 * 1024 * 1024;

// 这些页面"抓到了"，但其实是一张反爬占位页。塞进上下文比没有更糟——
// 模型会拿「百度安全验证」这四个字当资料开始编。
const PLACEHOLDER =
  /百度安全验证|请输入验证码|环境异常|请开启\s?JavaScript|Enable JavaScript|访问验证|Just a moment|Checking your browser|知乎，让每一次点击都充满意义|登录后查看|该内容已被发布者删除|页面不存在|404 Not Found/i;

async function read(url, options = {}) {
  const fetchImpl = options.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('read() 需要传入 fetch 抓取器');

  const res = await fetchImpl(url, {
    headers: { Referer: new URL(url).origin + '/' },
    timeout: options.timeout || 12000,
  });
  let html = (res && res.html) || '';
  if (!html) throw new Error('页面为空');
  if (html.length > MAX_BYTES) html = html.slice(0, MAX_BYTES);

  const doc = extract(html, options);
  const minChars = options.minChars == null ? 200 : options.minChars;
  if (!doc.chars || doc.chars < minChars) throw new Error(`正文过短（${doc.chars} 字），可能被反爬或需要登录`);
  if (PLACEHOLDER.test(doc.text.slice(0, 600))) throw new Error('拿到的是反爬占位页');

  return {
    url,
    finalUrl: (res && res.finalUrl) || url,
    title: options.title || doc.title,
    date: doc.date,
    text: doc.text,
    chars: doc.chars,
    paragraphs: doc.paragraphs,
  };
}

/**
 * 并发读多篇，失败的静默跳过（搜索场景下个别页面挂掉不该阻塞整体）。
 *
 * 用滑动窗口而不是分批 Promise.all：一批 3 篇里有 2 篇要等 10 秒超时，
 * 第二批也得等这一批完才发车，实际耗时 = 批数 × 超时。
 * 改成「谁先结束谁补位」，并且成功数够 want 立刻返回，不等剩下的。
 *
 * @returns {Promise<{docs: Array, failed: Array}>}
 */
async function readMany(urls, options = {}) {
  const conc = options.concurrency || 5;
  const want = options.want || 0; // 成功抓够这么多篇就不再开新的
  const list = urls.slice(0, options.max || 6);
  const docs = [];
  const failed = [];

  if (!list.length) return { docs, failed };

  return new Promise((resolve) => {
    let idx = 0;
    let running = 0;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      resolve({ docs, failed });
    };

    const pump = () => {
      if (done) return;
      if (want && docs.length >= want) return finish();
      if (idx >= list.length) {
        if (running === 0) finish();
        return;
      }
      const u = list[idx];
      idx += 1;
      running += 1;
      const target = typeof u === 'string' ? u : u.url;
      read(target, { ...options, title: typeof u === 'string' ? undefined : u.title })
        .then((d) => docs.push(d))
        .catch((err) => failed.push({ url: target, error: err.message }))
        .then(() => {
          running -= 1;
          if (want && docs.length >= want) return finish();
          if (idx >= list.length && running === 0) return finish();
          pump();
        });
    };

    for (let i = 0; i < Math.min(conc, list.length); i += 1) pump();
  });
}

module.exports = { read, readMany };