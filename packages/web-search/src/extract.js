'use strict';

/**
 * 正文提取（readability 的简化版，零依赖）。
 *
 * 思路跟 Mozilla Readability 一致但不是同一套算法：
 *   1. 先砍掉一定不是正文的标签（script/style/nav/footer/aside/表单/评论）
 *   2. 把剩下的 <p> / <h1-6> / <li> / <pre> / <blockquote> 按出现顺序抽出来
 *   3. 丢太短的块（导航项、按钮文字）和链接密度过高的块（相关推荐）
 *   4. 块太碎时按长度合并，输出纯文本段落
 *
 * 为什么不直接上 Readability / cheerio：宿主项目是零依赖的 CJS 包，
 * 引 DOM 解析器就等于引一堆东西。搜索结果页和新闻页结构都比较规整，
 * 启发式够用；真要更准，宿主可以注入真正的 Readability（Electron 里有 DOM）。
 */

const { decodeEntities, text: plainText } = require('./html');

const DROP_TAGS = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'nav',
  'footer',
  'header',
  'aside',
  'form',
  'button',
  'select',
  'input',
  'video',
  'audio',
];

const BLOCK_RE = /<(p|h[1-6]|li|pre|blockquote|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;

const NOISE_HINT =
  /(?:^|\s)(?:nav|menu|footer|header|sidebar|comment|share|related|recommend|breadcrumb|pagination|advert|ads?|banner|toolbar|login|subscribe|copyright)(?:\s|$)/i;

// 页面框架自带的句子：站点介绍、备案号、引导语。新闻正文里不会出现。
const BOILERPLATE =
  /更多\+|点击进入|版权所有|ICP备|公网安备|扫一扫|关注我们|订阅我们|分享到|责任编辑|免责声明|本文由|未经授权|广告|登录后|注册会员/;

function isBoilerplate(t) {
  return BOILERPLATE.test(t) || /^[\s\W]*$/.test(t);
}

/**
 * 挑出正文区间：对所有候选段落做滑动窗口，找「文字密度最高」的那一段连续区域。
 *
 * 为什么要这一步：中科院、政府站这类页面，顶部挂着几百字的站点简介，
 * 每段都符合 <p>、链接也少，单看每段都像正文。真正的正文是「一段连续的、
 * 长度都不短的块」，导航和简介则是「一堆短块夹着零星长块」。
 */
function pickContentSpan(blocks, windowSize = 6) {
  if (blocks.length <= windowSize) return blocks;
  const len = (b) => b.t.length;
  let best = -1;
  let bestIdx = 0;
  let sum = 0;
  for (let i = 0; i < blocks.length; i++) {
    sum += len(blocks[i]);
    if (i >= windowSize) sum -= len(blocks[i - windowSize]);
    if (i >= windowSize - 1 && sum > best) {
      best = sum;
      bestIdx = i - windowSize + 1;
    }
  }
  // 从最佳窗口向两侧扩展，遇到连续两个短块就停
  let start = bestIdx;
  let end = Math.min(blocks.length - 1, bestIdx + windowSize - 1);
  let short = 0;
  while (start > 0) {
    if (len(blocks[start - 1]) < 40) {
      if (++short >= 2) break;
    } else short = 0;
    start--;
  }
  short = 0;
  while (end < blocks.length - 1) {
    if (len(blocks[end + 1]) < 40) {
      if (++short >= 2) break;
    } else short = 0;
    end++;
  }
  return blocks.slice(start, end + 1);
}

function stripNoise(html) {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of DROP_TAGS) {
    s = s.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi'), ' ');
    s = s.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), ' ');
  }
  return s;
}

function linkDensity(fragment) {
  const all = plainText(fragment).length || 1;
  let linkChars = 0;
  fragment.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (_, inner) => {
    linkChars += plainText(inner).length;
    return '';
  });
  return linkChars / all;
}

function detectTitle(html) {
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
  if (og) return decodeEntities(og[1]).trim();
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (t) return decodeEntities(t[1]).replace(/\s+/g, ' ').trim();
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return h1 ? plainText(h1[1]) : '';
}

function detectDate(html) {
  const m =
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|pubdate|publishdate|date)["'][^>]+content=["']([^"']+)["']/i.exec(
      html
    ) ||
    /"(?:publishTime|pubTime|publish_time|datePublished)"\s*:\s*"([^"]{8,26})"/i.exec(html) ||
    /(20\d{2}[-/年]\d{1,2}[-/月]\d{1,2})/.exec(html);
  return m ? m[1].trim() : '';
}

/**
 * @param {string} html 整个页面 HTML
 * @returns {{ title: string, date: string, text: string, chars: number, paragraphs: number }}
 */
function extract(html, options = {}) {
  const minParaChars = options.minParaChars || 18;
  const minLinkDensity = options.maxLinkDensity == null ? 0.55 : options.maxLinkDensity;

  const raw = String(html || '');
  const title = detectTitle(raw);
  const date = detectDate(raw);
  const body = stripNoise(raw);
  // 去掉页面框架里的 div 包裹噪声（class 名带 nav/footer/sidebar 这类）
  const cleaned = body.replace(
    /<(div|section|ul|ol)\b[^>]*class=["'][^"']*["'][^>]*>[\s\S]*?<\/\1>/gi,
    (block) => (NOISE_HINT.test(/class=["']([^"']*)["']/i.exec(block)?.[1] || '') ? ' ' : block)
  );

  const blocks = [];
  let m;
  BLOCK_RE.lastIndex = 0;
  while ((m = BLOCK_RE.exec(cleaned))) {
    const fragment = m[0];
    if (linkDensity(fragment) > minLinkDensity) continue;
    const t = plainText(m[2]);
    if (t.length < minParaChars) continue;
    if (isBoilerplate(t)) continue;
    // 同一段重复出现（响应式布局常见），去重
    if (blocks.length && blocks[blocks.length - 1].t === t) continue;
    blocks.push({ t, tag: m[1].toLowerCase() });
  }

  const kept = options.span === false ? blocks : pickContentSpan(blocks);
  const paragraphs = kept.map((b) => b.t);

  let textOut = paragraphs.join('\n\n');
  if (!textOut && raw) textOut = plainText(stripNoise(raw)).slice(0, 3000);

  return {
    title,
    date,
    text: textOut,
    chars: textOut.length,
    paragraphs: paragraphs.length,
  };
}

module.exports = { extract };