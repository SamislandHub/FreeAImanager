'use strict';

/**
 * 默认抓取器：用运行时自带的 fetch（Node 18+ / Electron 主进程均可）。
 * 宿主可以注入自己的 fetch，比如走代理的 undici Agent，或者 Electron 的
 * 隐藏窗口抓取（能执行 JS、带 Cookie、过验证码）。
 *
 * 注入签名：
 *   async (url, { headers, signal, timeout }) => ({ html, finalUrl })
 * 只要返回 html 字符串即可，其余字段可选。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const BASE_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'Cache-Control': 'no-cache',
  'Upgrade-Insecure-Requests': '1',
};

async function defaultFetch(url, opts = {}) {
  const { headers = {}, timeout = 8000, method = 'GET', redirect = 'follow' } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeout);
  try {
    const res = await fetch(url, {
      method,
      headers: { ...BASE_HEADERS, ...headers },
      redirect,
      signal: ctrl.signal,
    });
    const html = method === 'HEAD' ? '' : await res.text();
    return {
      html,
      finalUrl: res.url || url,
      status: res.status,
      location: res.headers.get('location') || '',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 解出百度 / 必应那种跳转链接背后的真实地址。
 * 只发 HEAD 且不跟随跳转，读 Location；失败就保留原链接。
 */
const REDIRECT_RE =
  /^https?:\/\/(?:www\.)?(?:baidu\.com\/link\?|bing\.com\/ck\/a|duckduckgo\.com\/l\/|sogou\.com\/link\?)/i;

function needsResolve(url) {
  return REDIRECT_RE.test(url || '');
}

async function resolveRedirect(url, fetchImpl = defaultFetch, timeout = 2500) {
  try {
    const res = await fetchImpl(url, { method: 'HEAD', redirect: 'manual', timeout });
    const loc = (res && (res.location || res.finalUrl)) || '';
    if (loc && /^https?:\/\//i.test(loc) && !REDIRECT_RE.test(loc)) return loc;
  } catch {
    /* 忽略，退回原链接 */
  }
  return url;
}

module.exports = { defaultFetch, resolveRedirect, needsResolve, BASE_HEADERS, UA };