import { useMemo, useRef, useState } from 'react';
import { IconPlus, IconSearch, IconGear } from './icons.jsx';
import { CHAT_ID, NEWS_ID, BENCH_ID, serviceProxyLabel } from '../lib/api.js';
import { hostOf } from '../lib/format.js';

const SPECIALS = [
  { id: CHAT_ID, badge: 'AI', name: '本地 API 对话', host: '自带 Key · 流式输出' },
  { id: NEWS_ID, badge: 'N', name: 'AI 新闻', host: '多源 RSS 聚合' },
  { id: BENCH_ID, badge: '★', name: 'AI 评测', host: '客观指标 · 我的评分' },
];

export default function Sidebar({
  services,
  activeId,
  query,
  onQuery,
  onActivate,
  onAdd,
  onSettings,
  onMenu,
  onReorder,
  logins,
  proxies,
  settings,
  collapsed,
}) {
  const [dragId, setDragId] = useState(null);
  const [dropHint, setDropHint] = useState(null); // {id, after}
  const inputRef = useRef(null);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return services.filter((s) => !q || s.name.toLowerCase().includes(q) || hostOf(s.url).toLowerCase().includes(q));
  }, [services, query]);

  const groups = useMemo(() => {
    const out = [];
    for (const s of items) {
      const g = s.group || '其他';
      let bucket = out.find((x) => x.name === g);
      if (!bucket) {
        bucket = { name: g, list: [] };
        out.push(bucket);
      }
      bucket.list.push(s);
    }
    return out;
  }, [items]);

  const handleDrop = (targetId, e) => {
    e.preventDefault();
    if (!dragId || dragId === targetId) return;
    const r = e.currentTarget.getBoundingClientRect();
    onReorder(dragId, targetId, e.clientY > r.top + r.height / 2);
    setDragId(null);
    setDropHint(null);
  };

  return (
    <aside className={'sidebar' + (collapsed ? ' collapsed' : '')}>
      <div className="brand drag">
        <div className="logo">AI</div>
        <div className="brand-txt">
          <div className="t1">FreeAI</div>
          <div className="t2">MANAGER</div>
        </div>
      </div>

      <div className="search">
        <IconSearch width="15" height="15" />
        <input
          ref={inputRef}
          id="search"
          placeholder="搜索站点  Ctrl+K"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
        <button
          className="clear"
          hidden={!query}
          onClick={() => {
            onQuery('');
            inputRef.current?.focus();
          }}
        >
          ×
        </button>
      </div>

      <nav className="list" id="list">
        {SPECIALS.map((sp) => (
          <div
            key={sp.id}
            className={'item special' + (activeId === sp.id ? ' active' : '')}
            data-id={sp.id}
            onClick={() => onActivate(sp.id)}
          >
            <span className="badge">{sp.badge}</span>
            <div className="meta">
              <div className="name">{sp.name}</div>
              <div className="host">{sp.host}</div>
            </div>
          </div>
        ))}

        {!items.length && (
          <div className="empty-tip">
            没有匹配的站点
            <br />
            点下方「添加站点」新建一个
          </div>
        )}

        {groups.map((g) => (
          <div key={g.name}>
            <div className="group-title">{g.name}</div>
            {g.list.map((s) => {
              const px = serviceProxyLabel(s, proxies, settings);
              const st = (logins[s.id] || {}).status || 'unknown';
              const hint = dropHint && dropHint.id === s.id ? (dropHint.after ? ' drop-after' : ' drop-before') : '';
              return (
                <div
                  key={s.id}
                  className={'item' + (s.id === activeId ? ' active' : '') + (dragId === s.id ? ' dragging' : '') + hint}
                  data-id={s.id}
                  draggable
                  onClick={(e) => {
                    if (e.target.classList.contains('dots')) {
                      onMenu(s.id);
                      return;
                    }
                    onActivate(s.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onMenu(s.id);
                  }}
                  onDragStart={(e) => {
                    setDragId(s.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDropHint(null);
                  }}
                  onDragOver={(e) => {
                    if (!dragId || dragId === s.id) return;
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    setDropHint({ id: s.id, after: e.clientY > r.top + r.height / 2 });
                  }}
                  onDragLeave={() => setDropHint((d) => (d && d.id === s.id ? null : d))}
                  onDrop={(e) => handleDrop(s.id, e)}
                >
                  <span className="badge" style={{ '--c': s.color || '#4F6BFF' }}>
                    {s.letter || s.name.slice(0, 1)}
                  </span>
                  <div className="meta">
                    <div className="name">{s.name}</div>
                    <div className="host">
                      {hostOf(s.url)}
                      {px ? (
                        <span className="px-tag" title={'走代理：' + px}>
                          代理
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <span className={'login-dot ' + st} title={st === 'logged' ? '已登录' : st === 'maybe' ? '可能有登录态' : st === 'anon' ? '未登录' : '未检测'} />
                  <span className="dots" title="更多">
                    ⋯
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="side-footer">
        <button className="btn-add" onClick={onAdd}>
          <IconPlus width="15" height="15" />
          添加站点
        </button>
        <button className="icon-btn" title="设置" onClick={onSettings}>
          <IconGear width="17" height="17" />
        </button>
      </div>
    </aside>
  );
}