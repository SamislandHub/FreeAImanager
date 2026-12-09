'use strict';

/**
 * 用系统 curl 抓页面。
 *
 * 为什么不用 node 的 fetch：undici 的 TLS/HTTP2 指纹跟浏览器差得远，
 * 实测必应对 undici 直接回 200 + 空 body，对 curl 回 100KB 正常页面。
 *
 * 为什么内置 UA 轮换 + 空响应重试：搜索引擎的反爬很"软"——不给你报错，
 * 就回一个 200 空 body。同一个 UA 连着打几次就会开始空回，隔几十秒又好了。
 * 换 UA 重试能把成功率从「时好时坏」拉到基本稳定。
 *
 * 用法：
 *   const { createCurlFetch } = require('./fetcher-curl');
 *   const fetch = createCurlFetch();                 // 无 cookie
 *   const fetch = createCurlFetch({ jar: 'c.txt' }); // 复用 cookie
 */

const { execFile } = require('child_process');
const fs = require('fs');

const META = '\n__CURL_META__';

const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15',
];

const BASE = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'Upgrade-Insecure-Requests': '1',
};

function runCurl(args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(
      'curl',
      args,
      { maxBuffer: 24 * 1024 * 1024, timeout: timeout + 2000, windowsHide: true },
      (err, stdout) => {
        if (err && !stdout) return reject(new Error(err.killed ? 'timeout' : err.message));
        resolve(stdout);
      }
    );
  });
}

function once({ url, headers, timeout, method, redirect, jar, ua }) {
  const args = ['-s', '--compressed', '-A', ua, '--max-time', String(Math.ceil(timeout / 1000))];
  if (method === 'HEAD') args.push('-I');
  if (method === 'HEAD' || redirect === 'manual') args.push('--max-redirs', '0');
  else args.push('-L');
  if (jar) args.push('-c', jar, '-b', jar);
  const merged = { ...BASE, ...headers };
  for (const [k, v] of Object.entries(merged)) args.push('-H', `${k}: ${v}`);
  args.push('-w', `${META} %{http_code} %{url_effective}`, '-o', '-', url);

  return runCurl(args, timeout).then((raw) => {
    const idx = raw.lastIndexOf(META);
    const body = idx >= 0 ? raw.slice(0, idx) : raw;
    const tail = idx >= 0 ? raw.slice(idx + META.length).trim() : '';
    const [statusStr, finalUrl] = tail.split(' ');
    const status = Number(statusStr) || 0;

    if (method === 'HEAD') {
      const loc = /^location:\s*(.+)$/im.exec(body);
      return { html: '', status, finalUrl: finalUrl || url, location: loc ? loc[1].trim() : '' };
    }
    return { html: body, status, finalUrl: finalUrl || url };
  });
}

function createCurlFetch(options = {}) {
  const jar = options.jar || null;
  const attempts = options.attempts || 3;
  const uaPool = options.userAgents || UA_POOL;
  let turn = 0;

  if (jar) {
    try {
      if (!fs.existsSync(jar)) fs.writeFileSync(jar, '');
    } catch {
      /* 只读环境就别用 cookie 了 */
    }
  }

  return async function curlFetch(url, opts = {}) {
    const { headers = {}, timeout = 9000, method = 'GET', redirect = 'follow' } = opts;
    let last = null;

    for (let i = 0; i < attempts; i++) {
      const ua = uaPool[turn++ % uaPool.length];
      const res = await once({ url, headers, timeout, method, redirect, jar, ua });
      if (res.html || method === 'HEAD') return res;

      last = res;
      // 200 空 body = 被软限流，歇一下换个 UA 再来
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 350 + i * 500));
    }
    throw new Error(`空响应 (${last ? last.status : '?'})，可能被限流`);
  };
}

module.exports = { createCurlFetch, UA_POOL };