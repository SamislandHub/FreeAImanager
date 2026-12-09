import { useState, useEffect } from 'react';
import { IconBack, IconForward, IconReload, IconHome, IconMoon, IconSun, IconMinus, IconPlus, IconExternal, IconMore, IconWinMin, IconWinMax, IconWinRestore, IconWinClose } from './icons.jsx';
import { CHAT_ID, NEWS_ID, BENCH_ID, api } from '../lib/api.js';
import { hostOf } from '../lib/format.js';

function WinControls() {
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    api.onWinState?.((s) => setMaxed(!!(s && s.maximized)));
  }, []);
  return (
    <div className="win-ctrl">
      <button className="wc-btn" title="最小化" onClick={() => api.winMin?.()}>
        <IconWinMin />
      </button>
      <button className="wc-btn" title={maxed ? '还原' : '最大化'} onClick={() => api.winMax?.()}>
        {maxed ? <IconWinRestore /> : <IconWinMax />}
      </button>
      <button className="wc-btn wc-close" title="关闭" onClick={() => api.winClose?.()}>
        <IconWinClose />
      </button>
    </div>
  );
}

export default function Topbar({ activeId, service, view, chatInfo, newsCount, theme, placeholder, onCmd, onZoom, onTheme, onMore, onExternal }) {
  const virtual = activeId === CHAT_ID || activeId === NEWS_ID || activeId === BENCH_ID;

  let badge = '·';
  let color = '#2a3145';
  let name = 'FreeAI Manager';
  let url = '选择左侧任意 AI 站点开始';
  let zoom = 1;
  let navOk = false;

  if (!placeholder && activeId === NEWS_ID) {
    badge = 'N';
    color = '#2bb3a3';
    name = 'AI 新闻';
    url = `${newsCount} 个源 · 只读标题，点开在应用内看原文`;
  } else if (!placeholder && activeId === BENCH_ID) {
    badge = '★';
    color = '#ffb340';
    name = 'AI 评测';
    url = '客观指标来自 OpenRouter 模型目录';
  } else if (!placeholder && activeId === CHAT_ID) {
    badge = 'AI';
    color = '#6f6bff';
    name = '本地 API 对话';
    url = chatInfo
      ? chatInfo.search
        ? `${chatInfo.name} · 读搜索结果页${chatInfo.proxyNote ? ' · 走代理' : ''}`
        : `${chatInfo.name} · ${chatInfo.model || '默认模型'}`
      : '还没配置供应商';
  } else if (!placeholder && service) {
    badge = service.letter || service.name.slice(0, 1);
    color = service.color || '#4F6BFF';
    name = service.name;
    url = hostOf(view.url || service.url);
    zoom = view.zoom || 1;
    navOk = true;
  }

  const navBtn = (cmd, title, Icon, extra = {}) => (
    <button className="icon-btn" data-cmd={cmd} title={title} disabled={!navOk || extra.disabled} onClick={() => onCmd(cmd)}>
      <Icon width="17" height="17" />
    </button>
  );

  return (
    <header className="topbar drag">
      <div className="nav-group">
        {navBtn('back', '后退', IconBack, { disabled: !view.canGoBack })}
        {navBtn('forward', '前进', IconForward, { disabled: !view.canGoForward })}
        <button
          className={'icon-btn' + (view.loading && navOk ? ' spin' : '')}
          data-cmd="reload"
          title="刷新 (Ctrl+R)"
          disabled={!navOk}
          onClick={() => onCmd('reload')}
        >
          <IconReload width="17" height="17" />
        </button>
        {navBtn('home', '回到首页', IconHome)}
      </div>

      <div className="divider" />

      <div className="current">
        <span className="badge" style={{ '--c': color }}>
          {badge}
        </span>
        <div className="cur-txt">
          <div className="cur-name">{name}</div>
          <div className="cur-url">{url}</div>
        </div>
      </div>

      <div className="grow" />

      <div className="actions">
        <button className="icon-btn theme-btn" title="切换深浅色" onClick={onTheme}>
          <IconMoon width="17" height="17" />
          <IconSun width="17" height="17" />
        </button>
        <div className="divider" />
        <button className="icon-btn" title="缩小" onClick={() => onZoom(-0.1)} disabled={!navOk}>
          <IconMinus width="17" height="17" />
        </button>
        <span className="zoom-label">{Math.round(zoom * 100)}%</span>
        <button className="icon-btn" title="放大" onClick={() => onZoom(0.1)} disabled={!navOk}>
          <IconPlus width="17" height="17" />
        </button>
        <button className="icon-btn" title="在系统浏览器打开" disabled={!navOk} onClick={onExternal}>
          <IconExternal width="17" height="17" />
        </button>
        <button className="icon-btn" title="更多" onClick={onMore}>
          <IconMore width="17" height="17" />
        </button>
      </div>
      <WinControls />
    </header>
  );
}