import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Sidebar from './components/Sidebar.jsx';
import Topbar from './components/Topbar.jsx';
import Placeholder from './components/Placeholder.jsx';
import ChatView from './components/ChatView.jsx';
import NewsView from './components/NewsView.jsx';
import BenchView from './components/BenchView.jsx';
import ServiceForm from './components/ServiceForm.jsx';
import ConfirmDialog from './components/ConfirmDialog.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import ApiKeysModal from './components/ApiKeysModal.jsx';
import NewsFeedsModal from './components/NewsFeedsModal.jsx';
import Toast from './components/Toast.jsx';
import { api, CHAT_ID, NEWS_ID, BENCH_ID, VIRTUAL_IDS } from './lib/api.js';
import { toast } from './lib/toast.js';

const EMPTY_VIEW = { loading: false, canGoBack: false, canGoForward: false, zoom: 1, url: '', title: '' };

export default function App() {
  const [booted, setBooted] = useState(false);
  const [services, setServices] = useState([]);
  const [providers, setProviders] = useState([]);
  const [credentials, setCredentials] = useState({});
  const [loginMarks, setLoginMarks] = useState({});
  const [logins, setLogins] = useState({});
  const [proxies, setProxies] = useState([]);
  const [settings, setSettings] = useState({ restoreLast: true, sleepMinutes: 30, autoFill: false, defaultProxy: '', theme: 'dark' });
  const [meta, setMeta] = useState({});
  const [newsFeeds, setNewsFeeds] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [placeholder, setPlaceholder] = useState(true);
  const [query, setQuery] = useState('');
  const [view, setView] = useState(EMPTY_VIEW);
  const [collapsed, setCollapsed] = useState(false);
  const [modal, setModal] = useState(null);
  const [chatInfo, setChatInfo] = useState(null);

  const [providerId, setProviderId] = useState(() => {
    try {
      return localStorage.getItem('fai.chat.provider') || '';
    } catch {
      return '';
    }
  });
  const [model, setModel] = useState('');

  const stageRef = useRef(null);
  const activeRef = useRef(null);
  const stateRef = useRef({});
  const handlersRef = useRef({});

  activeRef.current = activeId;
  stateRef.current = { services, activeId, settings, modal, providers };

  // ---------- 布局同步给主进程（网页视图靠它定位） ----------
  const pushLayout = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    api.setLayout?.({ x: r.left, y: r.top, width: r.width, height: r.height });
  }, []);

  useEffect(() => {
    if (!booted) return;
    const stage = stageRef.current;
    const bar = document.querySelector('.sidebar');
    const ro = new ResizeObserver(pushLayout);
    if (stage) ro.observe(stage);
    if (bar) ro.observe(bar);
    window.addEventListener('resize', pushLayout);
    requestAnimationFrame(pushLayout);
    const t = setTimeout(pushLayout, 120);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', pushLayout);
      clearTimeout(t);
    };
  }, [booted, pushLayout]);

  // ---------- 启动 ----------
  useEffect(() => {
    window.addEventListener('error', (e) => {
      try {
        window.fai?.debugLog(`error: ${e.message} @${e.filename}:${e.lineno}`);
      } catch {}
    });
    window.addEventListener('unhandledrejection', (e) => {
      try {
        window.fai?.debugLog(`reject: ${e.reason && (e.reason.stack || e.reason.message || e.reason)}`);
      } catch {}
    });

    (async () => {
      const cfg = (await api.getConfig()) || {};
      const svcs = cfg.services || [];
      const st = { ...settings, ...(cfg.settings || {}) };
      setServices(svcs);
      setProviders(cfg.providers || []);
      setSettings(st);
      setMeta(cfg.meta || {});
      setCredentials(cfg.credentials || {});
      setLoginMarks(cfg.loginMarks || {});
      setProxies(cfg.proxies || []);
      setNewsFeeds(cfg.newsFeeds || []);
      applyTheme(st.theme || 'dark', false);
      setBooted(true);

      const last = cfg.activeId;
      const canRestore = st.restoreLast && last && (VIRTUAL_IDS.includes(last) || svcs.some((s) => s.id === last));
      if (canRestore) {
        setActiveId(last);
        setPlaceholder(false);
        api.switchTo?.(last);
      }

      setTimeout(() => refreshLogins().catch(() => {}), 600);
    })();
  }, []);

  // ---------- 主题 ----------
  const applyTheme = (theme, save) => {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    setSettings((s) => (s.theme === t ? s : { ...s, theme: t }));
    try {
      localStorage.setItem('fai_theme', t);
    } catch {}
    try {
      api.setTheme?.(t);
    } catch {}
    if (save) {
      setSettings((s) => {
        const next = { ...s, theme: t };
        api.setConfig?.({ services: stateRef.current.services, settings: next });
        return next;
      });
    }
  };

  const toggleTheme = () => applyTheme((stateRef.current.settings.theme === 'light' ? 'dark' : 'light'), true);

  // ---------- 持久化 ----------
  const persist = (svcs = stateRef.current.services, st = stateRef.current.settings) => {
    api.setConfig?.({ services: svcs, settings: st });
  };

  const updateSettings = (patch) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      api.setConfig?.({ services: stateRef.current.services, settings: next });
      return next;
    });
  };

  // ---------- 登录态 ----------
  const refreshLogins = async () => {
    const res = await api.loginProbeAll();
    setLogins((res && res.states) || {});
  };

  const probeOne = async (id) => {
    const res = await api.loginProbe(id);
    if (res) setLogins((prev) => ({ ...prev, [id]: { status: res.status, at: Date.now() } }));
  };

  const markLogin = async (id, status) => {
    setLoginMarks((prev) => ({ ...prev, [id]: status }));
    await api.loginMark?.(id, status);
    await probeOne(id);
  };

  // ---------- 站点激活 ----------
  const activate = (id) => {
    setActiveId(id);
    setPlaceholder(false);
    if (VIRTUAL_IDS.includes(id)) {
      api.switchTo?.(id);
      return;
    }
    api.switchTo?.(id);
    setView(EMPTY_VIEW);
    setTimeout(() => probeOne(id).catch(() => {}), 1200);
  };

  const reorder = (fromId, toId, after) => {
    setServices((prev) => {
      const list = [...prev];
      const fromIdx = list.findIndex((s) => s.id === fromId);
      if (fromIdx < 0) return prev;
      const [moved] = list.splice(fromIdx, 1);
      let toIdx = list.findIndex((s) => s.id === toId);
      if (toIdx < 0) return prev;
      if (after) toIdx += 1;
      list.splice(toIdx, 0, moved);
      api.setConfig?.({ services: list, settings: stateRef.current.settings });
      return list;
    });
  };

  const cycle = (delta) => {
    if (!services.length) return;
    const idx = services.findIndex((s) => s.id === activeRef.current);
    const next = (idx + delta + services.length) % services.length;
    activate(services[next].id);
  };

  const toggleSidebar = () => {
    setCollapsed((v) => !v);
    setTimeout(pushLayout, 220);
  };

  // ---------- 站点增删改 ----------
  const saveService = (data) => {
    const editing = data.id ? services.find((s) => s.id === data.id) : null;
    const next = editing
      ? services.map((s) => (s.id === data.id ? { ...s, ...data } : s))
      : [...services, { ...data, id: 'c' + Date.now().toString(36) }];
    setServices(next);
    persist(next, stateRef.current.settings);
    setModal(null);
    if (editing && editing.id === activeRef.current) api.command?.('home');
    toast(editing ? '已保存' : '已添加');
  };

  const deleteService = (id) => {
    const next = services.filter((s) => s.id !== id);
    setServices(next);
    persist(next, stateRef.current.settings);
    const wasActive = activeRef.current === id;
    if (wasActive) {
      setActiveId(null);
      api.switchTo?.(null);
      const first = next[0];
      if (first) activate(first.id);
      else {
        setPlaceholder(true);
        setActiveId(null);
      }
    }
    setModal(null);
    api.clearData?.(id);
  };

  // ---------- 主进程事件 ----------
  handlersRef.current = {
    activate,
    toggleSidebar,
    openSettings: () => setModal({ type: 'settings' }),
    openService: (id) => setModal({ type: 'service', id }),
    confirmDelete: (id) => {
      const svc = services.find((s) => s.id === id);
      if (svc) setModal({ type: 'confirm', title: `删除「${svc.name}」？`, desc: '该站点的登录状态会一并清除，此操作不可撤销。', okText: '删除', onOk: () => deleteService(id) });
    },
    confirmClear: (id) => {
      const svc = services.find((s) => s.id === id);
      if (svc)
        setModal({
          type: 'confirm',
          title: `清除「${svc.name}」的登录数据？`,
          desc: '会退出该站点的登录状态，下次需要重新扫码或输入账号。',
          okText: '清除',
          onOk: async () => {
            await api.clearData?.(id);
            setModal(null);
            toast('已清除登录数据');
          },
        });
    },
  };

  useEffect(() => {
    api.onState?.((v) => {
      if (!v || v.id !== activeRef.current) return;
      setView((prev) => ({ ...prev, ...v }));
      if (v.error) toast('页面加载失败：' + v.error);
    });

    api.onCommand?.((cmd) => {
      const h = handlersRef.current;
      if (cmd === 'sync-active') return;
      if (cmd === 'toggle-sidebar') return h.toggleSidebar();
      if (cmd === 'focus-search') return document.getElementById('search')?.focus();
      if (cmd === 'open-settings') return h.openSettings();
      if (typeof cmd === 'object' && cmd) {
        if (cmd.type === 'edit-service') h.openService(cmd.id);
        if (cmd.type === 'delete-service') h.confirmDelete(cmd.id);
        if (cmd.type === 'clear-service') h.confirmClear(cmd.id);
        if (cmd.type === 'fill-result') {
          if (cmd.ok) toast(cmd.hasCaptcha ? '已填入，页面有验证码，手动完成验证' : '已填入账号密码，确认后手动点登录');
          else {
            const map = { 'no-credential': '这个站点还没保存账号密码', 'no-password-field': '当前页面没找到密码输入框', 'no-view': '站点还没打开' };
            toast(map[cmd.reason] || '填充失败：' + cmd.reason);
          }
        }
      }
    });
  }, []);

  // ---------- 全局快捷键 ----------
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA';
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const el = document.getElementById('search');
        el?.focus();
        el?.select();
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      } else if (mod && e.key.toLowerCase() === 'r') {
        if (stateRef.current.modal) return;
        e.preventDefault();
        api.command?.('reload');
      } else if (mod && e.key === 'Tab') {
        e.preventDefault();
        cycle(e.shiftKey ? -1 : 1);
      } else if (mod && /^[1-9]$/.test(e.key) && !typing) {
        e.preventDefault();
        const target = stateRef.current.services[Number(e.key) - 1];
        if (target) activate(target.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [services]);

  // ---------- 派生 ----------
  const service = useMemo(() => services.find((s) => s.id === activeId) || null, [services, activeId]);
  const newsCount = newsFeeds.filter((f) => f.enabled !== false).length;

  const setServiceProxy = (id, proxy) => {
    setServices((prev) => {
      const next = prev.map((s) => (s.id === id ? { ...s, proxy } : s));
      persist(next, stateRef.current.settings);
      return next;
    });
  };

  const credSet = async (id, user, pass) => {
    const res = await api.credSet?.(id, user, pass);
    setCredentials((prev) => {
      const next = { ...prev };
      if (res && res.cred) next[id] = res.cred;
      else delete next[id];
      return next;
    });
  };

  const credClear = async (id) => {
    await api.credClear?.(id);
    setCredentials((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const credFill = async (id) => {
    const res = await api.credFill?.(id);
    const map = { 'no-credential': '这个站点还没保存账号密码', 'no-password-field': '当前页面没找到密码输入框，先打开登录页', 'no-view': '站点还没打开' };
    if (res && res.ok) toast(res.hasCaptcha ? '已填入，页面有验证码' : '已填入，手动点登录');
    else toast(map[(res && res.reason) || ''] || '填充失败');
  };

  return (
    <div className="app">
      <>
        <Sidebar
          services={services}
          activeId={activeId}
          query={query}
          onQuery={setQuery}
          onActivate={activate}
          onAdd={() => setModal({ type: 'service' })}
          onSettings={() => setModal({ type: 'settings' })}
          onMenu={(id) => api.serviceMenu?.(id)}
          onReorder={reorder}
          logins={logins}
          proxies={proxies}
          settings={settings}
          collapsed={collapsed}
        />
      </>

      <section className="main">
        <Topbar
          activeId={activeId}
          service={service}
          view={view}
          chatInfo={chatInfo}
          newsCount={newsCount}
          theme={settings.theme}
          placeholder={placeholder || !activeId}
          onCmd={(c) => api.command?.(c)}
          onZoom={(d) => api.command?.('zoom', d)}
          onTheme={toggleTheme}
          onMore={() => api.command?.('moreMenu')}
          onExternal={() => api.command?.('openExternal')}
        />

        <div className="stage" id="stage" ref={stageRef}>
          <ChatView
            hidden={placeholder || activeId !== CHAT_ID}
            providers={providers}
            providerId={providerId}
            setProviderId={setProviderId}
            model={model}
            setModel={setModel}
            onOpenKeys={() => setModal({ type: 'keys' })}
            onInfo={setChatInfo}
          />
          <NewsView hidden={placeholder || activeId !== NEWS_ID} active={activeId === NEWS_ID} feeds={newsFeeds} onOpenFeeds={() => setModal({ type: 'feeds' })} />
          <BenchView hidden={placeholder || activeId !== BENCH_ID} active={activeId === BENCH_ID} />
          <Placeholder hidden={!placeholder} services={services} onActivate={activate} />
        </div>
      </section>

      {modal?.type === 'service' && (
        <ServiceForm service={services.find((s) => s.id === modal.id) || null} services={services} proxies={proxies} onClose={() => setModal(null)} onSave={saveService} />
      )}

      {modal?.type === 'confirm' && (
        <ConfirmDialog
          title={modal.title}
          desc={modal.desc}
          okText={modal.okText}
          onClose={() => setModal(null)}
          onOk={() => {
            modal.onOk?.();
          }}
        />
      )}

      {modal?.type === 'settings' && (
        <SettingsModal
          services={services}
          settings={settings}
          meta={meta}
          proxies={proxies}
          logins={logins}
          loginMarks={loginMarks}
          credentials={credentials}
          onClose={() => setModal(null)}
          updateSettings={updateSettings}
          toggleTheme={toggleTheme}
          probeAll={refreshLogins}
          probeOne={probeOne}
          mark={markLogin}
          credSet={credSet}
          credClear={credClear}
          credFill={credFill}
          setServiceProxy={setServiceProxy}
        />
      )}

      {modal?.type === 'keys' && (
        <ApiKeysModal
          providers={providers}
          onClose={() => setModal(null)}
          onSaved={(next) => {
            setProviders(next);
            setChatInfo((c) => (c ? { ...c } : c));
          }}
        />
      )}

      {modal?.type === 'feeds' && (
        <NewsFeedsModal
          feeds={newsFeeds}
          onClose={() => setModal(null)}
          onSaved={(next) => {
            setNewsFeeds(next);
            setModal(null);
            toast('已保存，正在重新抓取');
          }}
        />
      )}

      <Toast />
    </div>
  );
}