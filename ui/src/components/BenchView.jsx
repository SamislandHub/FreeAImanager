import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { fmtCtx, priceText, stampOf } from '../lib/format.js';

const BENCH_LINKS = [
  { name: 'LMArena 竞技场', url: 'https://lmarena.ai/leaderboard' },
  { name: 'OpenCompass 榜单', url: 'https://rank.opencompass.org.cn/' },
  { name: 'SuperCLUE', url: 'https://www.superclueai.com/' },
];

function PriceCell({ cny, usd }) {
  const p = priceText(cny, usd);
  if (p.free) return <span style={{ color: '#7ee0a8' }}>免费</span>;
  return (
    <>
      {p.text} <span style={{ color: 'var(--muted-2)', fontSize: '10.5px' }}>{p.usd}</span>
    </>
  );
}

export default function BenchView({ hidden, active }) {
  const [data, setData] = useState(null);
  const [scores, setScores] = useState({});
  const [stamp, setStamp] = useState('');
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const [sort, setSort] = useState('rated');
  const [freeOnly, setFreeOnly] = useState(false);
  const [query, setQuery] = useState('');

  const load = async (force) => {
    if (loading) return;
    setLoading(true);
    setStamp('抓取中…');
    setErrMsg('');
    try {
      const r = await api.benchList({ force });
      setData(r);
      if (r.scores) setScores(r.scores);
      setStamp(r.at ? `抓取于 ${stampOf(r.at)}` : '');
    } catch (err) {
      setStamp('抓取失败');
      setErrMsg((err && err.message) || '未知错误');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (active && !data) load(false);
  }, [active]);

  const models = (data && data.models) || [];

  const shown = useMemo(() => {
    let list = models;
    if (freeOnly) list = list.filter((m) => m.free);
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || m.vendor.toLowerCase().includes(q));
    }
    const sorted = [...list].sort((a, b) => {
      if (sort === 'rated') {
        const sa = (scores[a.id] && scores[a.id].score) || 0;
        const sb = (scores[b.id] && scores[b.id].score) || 0;
        if (sa !== sb) return sb - sa;
        return (b.created || 0) - (a.created || 0);
      }
      if (sort === 'price') return (a.inCny < 0 ? 1e9 : a.inCny) - (b.inCny < 0 ? 1e9 : b.inCny);
      if (sort === 'ctx') return (b.ctx || 0) - (a.ctx || 0);
      return (b.created || 0) - (a.created || 0);
    });
    return sorted.slice(0, 250);
  }, [models, freeOnly, query, sort, scores]);

  const rate = async (id, v) => {
    const cur = (scores[id] && scores[id].score) || 0;
    const next = cur === v ? 0 : v;
    const r = await api.benchRate(id, next);
    if (r && r.ok) setScores(r.scores);
  };

  const note = (
    <div className="bench-note">
      <b>这里放的是能真实拉到的客观数据，不是能力评分。</b>
      每百万 token 价格、上下文长度、能力模态来自 OpenRouter 模型目录（{models.length} 个模型，{data && data.at ? stampOf(data.at) : '尚未抓取'}），人民币按 1 USD ≈{' '}
      {(data && data.usdCny) || 7.2} 折算。 能力排名在下面三个榜单里，我不代填分数——取不到就是取不到。
      <div className="bench-links">
        {BENCH_LINKS.map((l) => (
          <button key={l.url} className="bench-link" onClick={() => api.openExternal(l.url)}>
            {l.name}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="bench" hidden={hidden}>
      <div className="feed-bar">
        <input className="bench-search" placeholder="搜索模型 / 厂商" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="chat-select" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="rated">按我的评分</option>
          <option value="price">按输入价格（低→高）</option>
          <option value="ctx">按上下文（高→低）</option>
          <option value="new">按上线时间</option>
        </select>
        <label className="bench-free">
          <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} /> 只看免费
        </label>
        <div className="grow" />
        <span className="feed-stamp">{stamp}</span>
        <button className="btn primary" onClick={() => load(true)}>
          刷新
        </button>
      </div>

      <div className="feed-scroll">
        <div className="feed-inner wide">
          {errMsg && <div className="feed-warn">抓取失败：{errMsg}</div>}
          {!data && !errMsg && <div className="feed-empty">正在拉取模型数据…</div>}

          {data && (
            <>
              {data.error && <div className="feed-warn">上次抓取失败：{data.error}。下面可能是旧数据。</div>}
              {note}
              {!shown.length ? (
                <div className="feed-empty">没有符合条件的模型</div>
              ) : (
                <table className="bench-table">
                  <thead>
                    <tr>
                      <th style={{ width: '42%' }}>模型</th>
                      <th>上下文</th>
                      <th>输入 ¥/M</th>
                      <th>输出 ¥/M</th>
                      <th style={{ width: '120px' }}>我的评分</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((m) => {
                      const sc = (scores[m.id] && scores[m.id].score) || 0;
                      return (
                        <tr key={m.id}>
                          <td>
                            <div className="bm-name">
                              {m.name}
                              {m.free && <span className="bm-tag free">免费</span>}
                              {m.open && <span className="bm-tag open">开源权重</span>}
                            </div>
                            <div className="bm-id">{m.id}</div>
                          </td>
                          <td className="bm-num">{fmtCtx(m.ctx)}</td>
                          <td className="bm-num">
                            <PriceCell cny={m.inCny} usd={m.inUsd} />
                          </td>
                          <td className="bm-num">
                            <PriceCell cny={m.outCny} usd={m.outUsd} />
                          </td>
                          <td>
                            <div className="stars">
                              {[1, 2, 3, 4, 5].map((i) => (
                                <span key={i} className={'star' + (i <= sc ? ' on' : '')} onClick={() => rate(m.id, i)}>
                                  ★
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}