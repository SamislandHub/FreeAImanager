// 搜索引擎自带的 AI 摘要：加载搜索结果页，只读页面上的回答卡片（不发任何接口请求）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ENGINES = {
  baidu: {
    name: '百度',
    url: (q) => 'https://www.baidu.com/s?wd=' + encodeURIComponent(q),
    card: 'div[tpl="new_baikan_index"]',
    min: 60,
    stripLinks: false, // 百度的链接多是正文里的名词（如 JSON、向量库），留着
  },
  bing: {
    name: '必应',
    // 只带 q 的话 bing 会返回一个空壳页（结果区整片空白），必须带 form=QBRE 才给真结果
    url: (q) => 'https://cn.bing.com/search?q=' + encodeURIComponent(q) + '&form=QBRE',
    card: 'li.b_ans',
    min: 60,
    stripLinks: true, // 必应的链接是引用站点名（搜狐/百度/腾讯网），要整段删掉
  },
  google: {
    name: 'Google',
    // AI 概览只在部分地区和语言下给，hl/gl 固定成中文 + 美国出口
    url: (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q) + '&hl=zh-CN&gl=us',
    card: 'div.hdzaWe',
    min: 60,
    stripLinks: false, // 来源卡片已经整块摘掉，正文里的链接文字（如「技术说明」）留着句子才通顺
    cleanMedia: true, // 答案里嵌视频卡片，整块摘掉
    proxy: true, // 走代理，直连打不开
  },
};

// 卡片里混着按钮和引用标记，按行过一遍，只留正文
function tidy(text) {
  const drop =
    /^(AI总结|AI 概览|以上内容均由AI生成|AI生成，仅供参考|结果由 AI 生成|结果由AI生成|参考资料\d*\/?\d*|长按识别|展开|展开全文|收起|查看更多|查看全部|全部显示|显示全部|换一换|内容由AI生成|智能推荐|喜欢|不喜欢|反馈|复制|分享|表格|。|\.)$/;
  const lines = String(text || '')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '') // 百度正文里塞了零宽字符
    .replace(/\[突显文字(开始|结束)\]/g, '') // Google 概览给读屏用的标记
    .split('\n')
    .map((s) => s.trim());
  // 页脚声明之后全是来源列表和「全部显示」按钮，从这里截断
  const cut = lines.findIndex((l) => /^(AI 可能会出错|以上内容均由AI生成|结果由 ?AI ?生成|AI生成，仅供参考)/.test(l));
  const kept = cut >= 0 ? lines.slice(0, cut) : lines;
  const out = [];
  for (const raw of kept) {
    if (!raw || drop.test(raw)) continue;
    if (/^\+\d+$/.test(raw) || /^\+\d+\s*个$/.test(raw)) continue;
    if (/^展开剩余\d+%内容$/.test(raw) || /^AI总结\d*篇?结果?生成$/.test(raw) || raw.startsWith('长按识别')) continue;
    const line = raw
      .replace(/^[。，；、]+\s*/, '') // Google 的断句会单独成行，留着就是一行孤零零的句号
      .replace(/\s*[^\s。，；、]{2,12}\s*\+\d+\s*$/, '')
      .replace(/\s+([。，；、])/g, '$1')
      .trim();
    if (line) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 搜索页的正文是纯文本排版，这里还原成 Markdown：
// 制表符分隔的连续行还原成表格，短标题行加 ###，其余保持段落
function toMarkdown(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  let i = 0;
  const isRow = (l) => /\t/.test(l);
  const isHeading = (l) => {
    const core = l.replace(/[？?]$/, '');
    return (
      core.length <= 14 &&
      !/[。！；，、：]/.test(core) &&
      !/^[|#>*\-\d]/.test(core) &&
      !/[*_`]/.test(core)
    );
  };
  while (i < lines.length) {
    const line = lines[i];
    if (isRow(line)) {
      const rows = [];
      while (i < lines.length && isRow(lines[i])) {
        rows.push(lines[i].split('\t').map((c) => c.trim()));
        i++;
      }
      const cols = Math.max(...rows.map((r) => r.length));
      const norm = rows.map((r) => {
        const a = r.slice();
        while (a.length < cols) a.push('');
        return a;
      });
      const head = norm[0];
      out.push('| ' + head.join(' | ') + ' |');
      out.push('| ' + head.map(() => '---').join(' | ') + ' |');
      norm.slice(1).forEach((r) => out.push('| ' + r.join(' | ') + ' |'));
      out.push('');
      continue;
    }
    i++;
    out.push(isHeading(line) ? '### ' + line : line);
    if (isHeading(line)) out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function run(wc, { engine = 'baidu', query, onStatus, shouldStop }) {
  const cfg = ENGINES[engine];
  if (!cfg) throw new Error('还没适配这个搜索引擎');
  const url = cfg.url(query);
  onStatus && onStatus(`正在用${cfg.name}搜…`);
  await wc.loadURL(url).catch(() => {});
  return waitCard(wc, cfg, url, query, shouldStop);
}

// AI 摘要是边生成边渲染的，长度连续几秒不变才算写完；必应中途会停一两秒，所以门槛给到 2 秒多
async function waitCard(wc, cfg, url, query, shouldStop) {

  // 卡片里的站点名都挂在 <a> 上，直接删链接节点比事后按文本清干净
  // innerText 需要真实布局，所以把副本挂到屏幕外读一次再摘掉
  const readCard = `(() => {
    const c = document.querySelector(${JSON.stringify(cfg.card)});
    if (!c) return '';
    const k = c.cloneNode(true);
    const strip = ${cfg.stripLinks ? '"a,button,svg,style,script,textarea"' : '"button,svg,style,script,textarea"'};
    k.querySelectorAll(strip + ',[class*="chat-input"],[class*="footer-container"],[class*="follow-up"]').forEach((n) => n.remove());
    // Google 把来源卡片塞在一个 aria-hidden 的抽屉里，按文案认出来整块扔掉
    k.querySelectorAll('[aria-hidden="true"]').forEach((n) => {
      if (/全部显示|已分享/.test(n.textContent || '')) n.remove();
    });
    ${cfg.cleanMedia ? `// 答案里嵌的视频/图片卡片（时长、播放量、频道名）整块摘掉，只留文字
    k.querySelectorAll('img').forEach((img) => {
      let el = img;
      while (el.parentElement && el.parentElement !== k && (el.parentElement.textContent || '').length <= 250) el = el.parentElement;
      if ((el.textContent || '').length <= 250) el.remove();
    });` : ''}
    k.style.cssText = 'position:fixed;left:-99999px;top:0;width:800px;';
    document.body.appendChild(k);
    const t = k.innerText || '';
    k.remove();
    return t || c.innerText || '';
  })()`;

  const t0 = Date.now();
  const deadline = t0 + 30000;
  let prev = -1;
  let stable = 0;
  let lastGood = '';
  while (Date.now() < deadline) {
    if (shouldStop && shouldStop()) throw Object.assign(new Error('aborted'), { aborted: true });
    await sleep(400);
    let raw = '';
    try {
      raw = await wc.executeJavaScript(readCard, true);
    } catch {
      continue;
    }
    const plain = tidy(raw)
      .split('\n')
      .filter((line) => line.replace(/\s+/g, '') !== String(query).replace(/\s+/g, ''))
      .join('\n');
    if (plain.length <= cfg.min) {
      prev = -1;
      stable = 0;
      continue;
    }
    const body = toMarkdown(plain);
    lastGood = body;
    if (plain.length === prev) stable++;
    else stable = 0;
    prev = plain.length;
    // 文本稳定 2 秒以上、并且至少等了 6 秒，就认为生成完了
    if (stable >= 5 && Date.now() - t0 > 6000) return { text: body, url, engineName: cfg.name };
  }
  if (lastGood) return { text: lastGood, url, engineName: cfg.name };
  throw new Error(`${cfg.name}这次没给出 AI 摘要（可能这个问题没有 AI 卡片，或页面被拦了验证）`);
}

module.exports = { run, ENGINES };