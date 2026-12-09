import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { toast } from '../lib/toast.js';
import { timeAgo, srcColor, stampOf } from '../lib/format.js';

const READ_KEY = 'fai_news_read';

function readSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem(READ_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

export default function NewsView({ hidden, active, feeds, onOpenFeeds }) {
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [stamp, setStamp] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [read, setRead] = useState(() => readSet());

  const load = async (force) => {
    if (loading) return;
    setLoading(true);
    setStamp('抓取中…');
    setErrMsg('');
    try {
      const r = await api.newsList({ force });
      setData(r);
      setStamp(`更新于 ${stampOf(r.at)}`);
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

  const sources = (data && data.sources) || [];
  const items = (data && data.items) || [];
  const failed = sources.filter((s) => !s.ok);
  const shown = items.filter((it) => filter === 'all' || it.source === (sources.find((s) => s.id === filter) || {}).name);

  const open = (it) => {
    const s = readSet();
    s.add(it.link);
    try {
      localStorage.setItem(READ_KEY, JSON.stringify([...s].slice(-600)));
    } catch {}
    setRead(s);
    api.newsOpen(it.link);
  };

  return (
    <div className="feed" hidden={hidden}>
      <div className="feed-bar">
        <div className="feed-tabs">
          <button className={'feed-tab' + (filter === 'all' ? ' on' : '')} onClick={() => setFilter('all')}>
            全部 {items.length}
          </button>
          {sources.map((s) => (
            <button
              key={s.id}
              className={'feed-tab' + (filter === s.id ? ' on' : '')}
              title={s.ok ? '' : '这个源这次没抓到'}
              onClick={() => setFilter(s.id)}
            >
              {s.name}
              {s.ok ? ` ${s.count}` : ' ⚠'}
            </button>
          ))}
        </div>
        <div className="grow" />
        <span className="feed-stamp">{stamp}</span>
        <button className="btn" onClick={onOpenFeeds}>
          新闻源
        </button>
        <button className="btn primary" onClick={() => load(true)}>
          刷新
        </button>
      </div>

      <div className="feed-scroll">
        <div className={'feed-inner' + (filter !== 'all' ? ' one-src' : '')}>
          {failed.length > 0 && (
            <div className="feed-warn">
              这些源这次没抓到：
              {failed.map((s) => `${s.name}（${s.error || '未知原因'}）`).join('、')}。可以重试，或改成别的源。
            </div>
          )}
          {errMsg && <div className="feed-empty">抓取失败：{errMsg}</div>}
          {!data && !errMsg && <div className="feed-empty">正在抓取新闻…</div>}
          {data && !shown.length && !errMsg && <div className="feed-empty">没有内容。检查一下网络，或在「新闻源」里换源。</div>}

          {shown.map((it) => (
            <button
              key={it.link + it.title}
              className={'news-item' + (read.has(it.link) ? ' read' : '')}
              style={{ '--src': srcColor(it.source) }}
              onClick={() => open(it)}
            >
              <div className="news-head">
                <i className="news-dot" />
                <span className="news-src">{it.source}</span>
                <span className="news-time">{timeAgo(it.ts)}</span>
                <span className="news-go">↗</span>
              </div>
              <div className="news-title">{it.title}</div>
              {it.summary ? <div className="news-sum">{it.summary}</div> : null}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}