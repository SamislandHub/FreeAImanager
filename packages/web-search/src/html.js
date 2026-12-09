'use strict';

/**
 * 极小的 HTML 文本工具，包内零依赖。
 * 只用正则 + 字符串处理，够解析搜索结果列表页即可。
 */

const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  middot: '·',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  times: '×',
  laquo: '«',
  raquo: '»',
};

function decodeEntities(str) {
  if (!str || str.indexOf('&') === -1) return str || '';
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]{2,8});/g, (m, ent) => {
    if (ent[0] === '#') {
      const hex = ent[1] === 'x' || ent[1] === 'X';
      const code = parseInt(hex ? ent.slice(2) : ent.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      try {
        return String.fromCodePoint(code);
      } catch {
        return m;
      }
    }
    const v = NAMED[ent.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** 去掉标签、解码实体、压空白 */
function text(html) {
  if (!html) return '';
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      // 搜索引擎喜欢用 <em> 标关键词。这些行内标签直接删掉，
      // 换成空格会在中文标题里留下「量子计算 的2026」这种多余空隙。
      .replace(/<\/?(?:em|b|strong|i|span|mark|font|u|small|sup|sub|abbr|label|time|cite)[^>]*>/gi, '')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** 取第一个匹配分组的原始 html 片段 */
function first(html, re) {
  const m = re.exec(html);
  return m ? (m[1] !== undefined ? m[1] : m[0]) : '';
}

/** 迭代所有匹配 */
function each(html, re, fn) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(html))) {
    out.push(fn(m));
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return out;
}

/** 把长文档按某个起始标记切成若干块，块内再解析 */
function splitBlocks(html, re) {
  const marks = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(html))) {
    marks.push(m.index);
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  const out = [];
  for (let i = 0; i < marks.length; i += 1) {
    out.push(html.slice(marks[i], i + 1 < marks.length ? marks[i + 1] : html.length));
  }
  return out;
}

/** 只保留正文的一段，避免把整页脚注塞进摘要 */
function clip(str, max) {
  const s = (str || '').trim();
  if (s.length <= max) return s;
  return s.slice(0, max).replace(/[\s,，、:：;；]$/, '') + '…';
}

/**
 * 搜索页里常混入内嵌 JSON / 脚本残留（百度尤其明显，摘要会出现
 * `"}],"clamp":3}` 这种碎片）。这里按特征切掉，只留人话。
 */
function cleanSnippet(str, max = 220) {
  let s = String(str || '');
  // 百度推广位常混进结果块：摘要变成广告文案，留着反而污染上下文
  if (/立即访问|立即下载|免费下载|完整PDF|热门专题报告|点击获取|一键查询|专业行业报告|限时优惠|限时享|速抢|低至\d+折|立即体验/.test(s)) return '';
  // 内嵌 JSON 碎片（百度百科这类页面满屏 "link":"..."）
  if (/"link"\s*:|"hashLink"\s*:|baidu\.com\/link\?url=/i.test(s)) return '';
  const cut = s.search(/["'`]\s*[}\],:]|[{}\[\]]\s*["'`]|\\u[0-9a-f]{4}|function\s*\(|var\s+\w+\s*=/i);
  if (cut >= 0) s = s.slice(0, cut);
  s = s.replace(/[|｜]\s*$/g, '').replace(/\s+/g, ' ').trim();
  // 必应摘要尾巴上的 UI 文案，对模型毫无信息量
  s = s
    .replace(/^\[?\s*(?:点击查看全文|展开全文|查看全文)\s*\]?\s*/i, '')
    .replace(/^查看此网页的中文翻译[，,]?\s*请点击\s*翻译此页[。.]?\s*/i, '')
    .replace(/\s*(?:\.{2,}|…)?\s*(?:阅读更多|展开|Read more|See more|更多内容)\s*$/i, '')
    .trim();
  // 纯符号 / 纯英文标点的碎片直接丢弃
  if (!/[0-9a-zA-Z\u4e00-\u9fa5]/.test(s)) return '';
  return clip(s, max);
}

/** 标题清理：去掉搜索引擎截断留下的省略号 */
function cleanTitle(str) {
  return String(str || '')
    .replace(/\s*(?:\.{3,}|…+)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { decodeEntities, text, first, each, splitBlocks, clip, cleanSnippet, cleanTitle };