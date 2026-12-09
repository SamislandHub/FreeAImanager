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
 * @returns {Promise<{docs: Array, failed: Array}>}
 */
async function readMany(urls, options = {}) {
  const limit = options.concurrency || 4;
  const list = urls.slice(0, options.max || 6);
  const docs = [];
  const failed = [];

  for (let i = 0; i < list.length; i += limit) {
    const batch = list.slice(i, i + limit);
    const settled = await Promise.all(
      batch.map((u) =>
        read(typeof u === 'string' ? u : u.url, {
          ...options,
          title: typeof u === 'string' ? undefined : u.title,
        })
          .then((d) => ({ ok: true, d }))
          .catch((err) => ({ ok: false, url: typeof u === 'string' ? u : u.url, error: err.message }))
      )
    );
    settled.forEach((s) => {
      if (s.ok) docs.push(s.d);
      else failed.push({ url: s.url, error: s.error });
    });
  }

  return { docs, failed };
}

module.exports = { read, readMany };