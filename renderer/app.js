const $ = (sel) => document.querySelector(sel);
const api = window.fai;

const CHAT_ID = '__chat__';
const NEWS_ID = '__news__';
const BENCH_ID = '__bench__';
const VIRTUAL_IDS = [CHAT_ID, NEWS_ID, BENCH_ID];

const state = {
  services: [],
  providers: [],
  credentials: {},
  loginMarks: {},
  logins: {},
  proxies: [],
  settings: { restoreLast: true, sleepMinutes: 30, autoFill: false, defaultProxy: '' },
  meta: {},
  activeId: null,
  query: '',
  newsFeeds: [],
  news: null,
  newsFilter: 'all',
  newsLoading: false,
  bench: null,
  benchLoading: false,
  benchSort: 'rated',
  benchFree: false,
  benchQuery: '',
  view: { loading: false, canGoBack: false, canGoForward: false, zoom: 1, url: '', title: '' },
};

let dragId = null;
let modalOpen = false;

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

// ---------------- 初始化 ----------------
init();

async function init() {
  const cfg = await api.getConfig();
  state.services = cfg.services || [];
  state.providers = cfg.providers || [];
  state.settings = cfg.settings || state.settings;
  state.meta = cfg.meta || {};
  state.credentials = cfg.credentials || {};
  state.loginMarks = cfg.loginMarks || {};
  state.proxies = cfg.proxies || [];
  state.newsFeeds = cfg.newsFeeds || [];
  state.benchScores = cfg.benchScores || {};
  applyTheme(cfg.settings.theme || localStorage.getItem('fai_theme') || 'dark', false);

  renderList();
  renderPlaceholder();
  bindGlobal();
  bindChat();
  bindFeeds();
  observeStage();

  api.onState(handleViewState);
  api.onCommand(handleCommand);
  api.onChatEvent(handleChatEvent);

  const last = cfg.activeId;
  const canRestore =
    state.settings.restoreLast &&
    last &&
    (VIRTUAL_IDS.includes(last) || state.services.some((s) => s.id === last));
  if (canRestore) activate(last);
  else showPlaceholder(true);

  // 登录态探测放到界面出来之后，避免拖慢首屏
  setTimeout(() => {
    refreshLogins().catch(() => {});
  }, 600);
}

// ---------------- 登录态 ----------------
const LOGIN_LABEL = {
  logged: '已登录',
  maybe: '可能有登录态',
  anon: '未登录',
  unknown: '未检测',
};

async function refreshLogins() {
  const res = await api.loginProbeAll();
  state.logins = (res && res.states) || {};
  paintLoginDots();
}

function paintLoginDots() {
  document.querySelectorAll('.item[data-id]').forEach((el) => {
    const dot = el.querySelector('.login-dot');
    if (!dot) return;
    const st = (state.logins[el.dataset.id] || {}).status || 'unknown';
    dot.className = 'login-dot ' + st;
    dot.title = LOGIN_LABEL[st] || st;
  });
}

async function probeOne(id) {
  const res = await api.loginProbe(id);
  if (res) state.logins[id] = { status: res.status, at: Date.now() };
  paintLoginDots();
}

// ---------------- 深浅色 ----------------
function applyTheme(theme, save) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  state.settings.theme = t;
  try {
    localStorage.setItem('fai_theme', t);
  } catch {}
  try {
    api.setTheme(t); // 原生标题栏的最小化/关闭按钮颜色跟着换
  } catch {}
  if (save) persist();
}

function toggleTheme() {
  applyTheme(state.settings.theme === 'light' ? 'dark' : 'light', true);
}

function bindGlobal() {
  $('#search').addEventListener('input', (e) => {
    state.query = e.target.value.trim().toLowerCase();
    $('#clearSearch').hidden = !state.query;
    renderList();
  });
  $('#clearSearch').addEventListener('click', () => {
    $('#search').value = '';
    state.query = '';
    $('#clearSearch').hidden = true;
    renderList();
    $('#search').focus();
  });
  $('#addBtn').addEventListener('click', () => openServiceModal(null));
  $('#themeBtn').addEventListener('click', toggleTheme);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#moreBtn').addEventListener('click', openMoreMenu);
  $('#openExternal').addEventListener('click', () => api.command('openExternal'));

  document.querySelectorAll('[data-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => api.command(btn.dataset.cmd));
  });
  document.querySelectorAll('[data-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => api.command('zoom', Number(btn.dataset.zoom)));
  });

  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('#search').focus();
      $('#search').select();
    } else if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleSidebar();
    } else if (mod && e.key.toLowerCase() === 'r') {
      if (modalOpen) return;
      e.preventDefault();
      api.command('reload');
    } else if (mod && e.key === 'Tab') {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
    } else if (mod && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const target = state.services[Number(e.key) - 1];
      if (target) activate(target.id);
    } else if (e.key === 'Escape' && modalOpen) {
      closeModal();
    }
  });
}

function handleCommand(cmd) {
  if (cmd === 'sync-active') {
    if (state.activeId) setActiveClass(state.activeId);
    return;
  }
  if (cmd === 'toggle-sidebar') return toggleSidebar();
  if (cmd === 'focus-search') {
    $('#search').focus();
    return;
  }
  if (cmd === 'open-settings') {
    openSettings();
    return;
  }
  if (typeof cmd === 'object' && cmd) {
    if (cmd.type === 'edit-service') openServiceModal(cmd.id);
    if (cmd.type === 'delete-service') confirmDelete(cmd.id);
    if (cmd.type === 'clear-service') confirmClear(cmd.id);
    if (cmd.type === 'fill-result') {
      if (cmd.ok) toast(cmd.hasCaptcha ? '已填入，页面有验证码，手动完成验证' : '已填入账号密码，确认后手动点登录');
      else {
        const map = {
          'no-credential': '这个站点还没保存账号密码',
          'no-password-field': '当前页面没找到密码输入框',
          'no-view': '站点还没打开',
        };
        toast(map[cmd.reason] || '填充失败：' + cmd.reason);
      }
    }
  }
}

// ---------------- 布局同步 ----------------
function observeStage() {
  const stage = $('#stage');
  const push = () => {
    const r = stage.getBoundingClientRect();
    api.setLayout({ x: r.left, y: r.top, width: r.width, height: r.height });
  };
  new ResizeObserver(push).observe(stage);
  new ResizeObserver(push).observe(document.querySelector('.sidebar'));
  window.addEventListener('resize', push);
  requestAnimationFrame(push);
  setTimeout(push, 120);
}

function toggleSidebar() {
  document.querySelector('.sidebar').classList.toggle('collapsed');
  setTimeout(() => {
    const r = $('#stage').getBoundingClientRect();
    api.setLayout({ x: r.left, y: r.top, width: r.width, height: r.height });
  }, 220);
}

// ---------------- 列表 ----------------
function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function renderList() {
  const list = $('#list');
  list.innerHTML = '';

  // 固定的虚拟页入口：本地 API 对话 / AI 新闻 / AI 评测
  const specials = [
    { id: CHAT_ID, badge: 'AI', name: '本地 API 对话', host: '自带 Key · 流式输出' },
    { id: NEWS_ID, badge: 'N', name: 'AI 新闻', host: '多源 RSS 聚合' },
    { id: BENCH_ID, badge: '★', name: 'AI 评测', host: '客观指标 · 我的评分' },
  ];
  for (const sp of specials) {
    const el = document.createElement('div');
    el.className = 'item special' + (state.activeId === sp.id ? ' active' : '');
    el.dataset.id = sp.id;
    el.innerHTML = `
      <span class="badge">${sp.badge}</span>
      <div class="meta">
        <div class="name">${sp.name}</div>
        <div class="host">${sp.host}</div>
      </div>`;
    el.addEventListener('click', () => activate(sp.id));
    list.appendChild(el);
  }

  const q = state.query;
  const items = state.services.filter(
    (s) => !q || s.name.toLowerCase().includes(q) || hostOf(s.url).toLowerCase().includes(q)
  );

  if (!items.length) {
    list.innerHTML = `<div class="empty-tip">没有匹配的站点<br/>点下方「添加站点」新建一个</div>`;
    return;
  }

  const groups = [];
  for (const s of items) {
    const g = s.group || '其他';
    let bucket = groups.find((x) => x.name === g);
    if (!bucket) {
      bucket = { name: g, list: [] };
      groups.push(bucket);
    }
    bucket.list.push(s);
  }

  for (const g of groups) {
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = g.name;
    list.appendChild(title);

    for (const s of g.list) {
      const el = document.createElement('div');
      el.className = 'item' + (s.id === state.activeId ? ' active' : '');
      el.dataset.id = s.id;
      el.draggable = true;
      el.innerHTML = `
        <span class="badge" style="--c:${escapeAttr(s.color || '#4F6BFF')}">${escapeHtml(s.letter || s.name.slice(0, 1))}</span>
        <div class="meta">
          <div class="name">${escapeHtml(s.name)}</div>
          <div class="host">${escapeHtml(hostOf(s.url))}${serviceProxyLabel(s) ? `<span class="px-tag" title="走代理：${escapeAttr(serviceProxyLabel(s))}">代理</span>` : ''}</div>
        </div>
        <span class="login-dot unknown" title="未检测"></span>
        <span class="dots" title="更多">⋯</span>`;
      el.addEventListener('click', (e) => {
        if (e.target.classList.contains('dots')) {
          api.serviceMenu(s.id);
          return;
        }
        activate(s.id);
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        api.serviceMenu(s.id);
      });
      bindDrag(el);
      list.appendChild(el);
    }
  }

  // 让当前站点始终可见（恢复上次站点时可能在其他分组）
  if (state.activeId) {
    const activeEl = list.querySelector('.item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }
}

function setActiveClass(id) {
  document.querySelectorAll('.item').forEach((el) => {
    el.classList.toggle('active', el.dataset.id === id);
  });
}

function bindDrag(el) {
  el.addEventListener('dragstart', (e) => {
    dragId = el.dataset.id;
    el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    document.querySelectorAll('.item').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
    dragId = null;
  });
  el.addEventListener('dragover', (e) => {
    if (!dragId || dragId === el.dataset.id) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    el.classList.toggle('drop-before', !after);
    el.classList.toggle('drop-after', after);
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!dragId || dragId === el.dataset.id) return;
    const r = el.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    reorder(dragId, el.dataset.id, after);
  });
}

function reorder(fromId, toId, after) {
  const list = [...state.services];
  const fromIdx = list.findIndex((s) => s.id === fromId);
  const [moved] = list.splice(fromIdx, 1);
  let toIdx = list.findIndex((s) => s.id === toId);
  if (after) toIdx += 1;
  list.splice(toIdx, 0, moved);
  state.services = list;
  persist();
  renderList();
}

function activate(id) {
  state.activeId = id;
  setActiveClass(id);
  const el = document.querySelector(`.item[data-id="${id}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });

  if (VIRTUAL_IDS.includes(id)) {
    showPlaceholder(false);
    $('#chatView').hidden = id !== CHAT_ID;
    $('#newsView').hidden = id !== NEWS_ID;
    $('#benchView').hidden = id !== BENCH_ID;
    updateTopbar();
    api.switchTo(id);
    if (id === CHAT_ID) setTimeout(() => $('#chatInput').focus(), 60);
    if (id === NEWS_ID) loadNews(false);
    if (id === BENCH_ID) loadBench(false);
    return;
  }

  $('#chatView').hidden = true;
  $('#newsView').hidden = true;
  $('#benchView').hidden = true;
  showPlaceholder(false);
  updateTopbar();
  api.switchTo(id);
  setTimeout(() => {
    probeOne(id).catch(() => {});
  }, 1200);
}

function showPlaceholder(show) {
  $('#placeholder').hidden = !show;
  if (show) {
    $('#chatView').hidden = true;
    $('#newsView').hidden = true;
    $('#benchView').hidden = true;
    $('#curBadge').textContent = '·';
    $('#curBadge').style.setProperty('--c', '#2a3145');
    $('#curName').textContent = 'FreeAI Manager';
    $('#curUrl').textContent = '选择左侧任意 AI 站点开始';
    $('#zoomLabel').textContent = '100%';
    ['back', 'forward', 'reload', 'home', 'openExternal'].forEach((c) => {
      const btn = document.querySelector(`[data-cmd="${c}"]`);
      if (btn) btn.disabled = true;
    });
    $('#reloadBtn').classList.remove('spin');
  }
}

function updateTopbar() {
  if (state.activeId === NEWS_ID || state.activeId === BENCH_ID) {
    const isNews = state.activeId === NEWS_ID;
    const badge = $('#curBadge');
    badge.textContent = isNews ? 'N' : '★';
    badge.style.setProperty('--c', isNews ? '#2bb3a3' : '#ffb340');
    $('#curName').textContent = isNews ? 'AI 新闻' : 'AI 评测';
    $('#curUrl').textContent = isNews
      ? `${state.newsFeeds.filter((f) => f.enabled !== false).length} 个源 · 只读标题，点开在应用内看原文`
      : '客观指标来自 OpenRouter 模型目录';
    $('#zoomLabel').textContent = '100%';
    ['back', 'forward', 'reload', 'home', 'openExternal'].forEach((c) => {
      const btn = document.querySelector(`[data-cmd="${c}"]`);
      if (btn) btn.disabled = true;
    });
    $('#reloadBtn').classList.remove('spin');
    return;
  }
  if (state.activeId === CHAT_ID) {
    const p = currentProvider();
    const badge = $('#curBadge');
    badge.textContent = 'AI';
    badge.style.setProperty('--c', '#6f6bff');
    $('#curName').textContent = '本地 API 对话';
    $('#curUrl').textContent = p
      ? p.search
        ? `${p.name} · 读搜索结果页${p.proxyNote ? ' · 走代理' : ''}`
        : `${p.name} · ${$('#chatModel').value || p.model}`
      : '还没配置供应商';
    $('#zoomLabel').textContent = '100%';
    ['back', 'forward', 'reload', 'home', 'openExternal'].forEach((c) => {
      const btn = document.querySelector(`[data-cmd="${c}"]`);
      if (btn) btn.disabled = true;
    });
    $('#reloadBtn').classList.remove('spin');
    return;
  }
  const svc = state.services.find((s) => s.id === state.activeId);
  if (!svc) return showPlaceholder(true);
  const badge = $('#curBadge');
  badge.textContent = svc.letter || svc.name.slice(0, 1);
  badge.style.setProperty('--c', svc.color || '#4F6BFF');
  $('#curName').textContent = svc.name;
  $('#curUrl').textContent = state.view.url ? hostOf(state.view.url) : hostOf(svc.url);
  $('#zoomLabel').textContent = Math.round((state.view.zoom || 1) * 100) + '%';
  ['back', 'forward', 'reload', 'home', 'openExternal'].forEach((c) => {
    const btn = document.querySelector(`[data-cmd="${c}"]`);
    if (btn) btn.disabled = false;
  });
  document.querySelector('[data-cmd="back"]').disabled = !state.view.canGoBack;
  document.querySelector('[data-cmd="forward"]').disabled = !state.view.canGoForward;
}

function handleViewState(v) {
  if (v.id !== state.activeId) return;
  Object.assign(state.view, v);
  $('#curUrl').textContent = v.url ? hostOf(v.url) : hostOf(state.services.find((s) => s.id === v.id)?.url || '');
  $('#zoomLabel').textContent = Math.round((v.zoom || 1) * 100) + '%';
  document.querySelector('[data-cmd="back"]').disabled = !v.canGoBack;
  document.querySelector('[data-cmd="forward"]').disabled = !v.canGoForward;
  $('#reloadBtn').classList.toggle('spin', !!v.loading);
  if (v.error) toast('页面加载失败：' + v.error);
}

function cycle(delta) {
  if (!state.services.length) return;
  const idx = state.services.findIndex((s) => s.id === state.activeId);
  const next = (idx + delta + state.services.length) % state.services.length;
  activate(state.services[next].id);
}

function renderPlaceholder() {
  const grid = $('#phGrid');
  grid.innerHTML = '';
  state.services.slice(0, 12).forEach((s) => {
    const btn = document.createElement('button');
    btn.className = 'ph-card';
    btn.innerHTML = `<span class="badge" style="--c:${escapeAttr(s.color || '#4F6BFF')}">${escapeHtml(s.letter || s.name.slice(0, 1))}</span><span class="name">${escapeHtml(s.name)}</span>`;
    btn.addEventListener('click', () => activate(s.id));
    grid.appendChild(btn);
  });
}

function persist() {
  api.setConfig({ services: state.services, settings: state.settings });
}

// ---------------- 弹窗 ----------------
function openModal(html, onMount) {
  modalOpen = true;
  api.setOverlay(true);
  const root = $('#modalRoot');
  root.hidden = false;
  root.innerHTML = `<div class="modal">${html}</div>`;
  root.addEventListener('mousedown', (e) => {
    if (e.target === root) closeModal();
  });
  onMount?.(root.querySelector('.modal'));
}

function closeModal() {
  modalOpen = false;
  const root = $('#modalRoot');
  root.hidden = true;
  root.innerHTML = '';
  api.setOverlay(false);
}

function openServiceModal(id) {
  const editing = state.services.find((s) => s.id === id);
  const groups = [...new Set(state.services.map((s) => s.group).filter(Boolean))];
  const html = `
    <div class="modal-head"><h3>${editing ? '编辑站点' : '添加站点'}</h3>
      <button class="icon-btn" data-close>✕</button></div>
    <div class="modal-body">
      <div class="field"><label>名称</label>
        <input id="f-name" type="text" placeholder="例如：DeepSeek" value="${escapeAttr(editing?.name || '')}" /></div>
      <div class="field"><label>网址</label>
        <input id="f-url" type="text" placeholder="https://chat.deepseek.com/" value="${escapeAttr(editing?.url || '')}" />
        <div class="hint">必须是可以直接打开网页版对话的地址，可省略 https://</div></div>
      <div class="field"><label>分组</label>
        <input id="f-group" type="text" list="group-list" value="${escapeAttr(editing?.group || groups[0] || '对话助手')}" />
        <datalist id="group-list">${groups.map((g) => `<option value="${escapeAttr(g)}"></option>`).join('')}</datalist></div>
      <div class="field"><label>网络代理</label>
        <select id="f-proxy">
          <option value="">直连</option>
          <option value="${escapeAttr((state.proxies[0] && state.proxies[0].id) || 'default')}" ${
            editing?.proxy && editing.proxy !== '' ? 'selected' : ''
          }>走内置代理</option>
        </select></div>
      <div class="field"><label>标识色与字母</label>
        <div class="color-row">
          <input id="f-color" type="color" value="${escapeAttr(editing?.color || '#4F6BFF')}" />
          <input id="f-letter" type="text" maxlength="2" style="width:64px;text-align:center" value="${escapeAttr(editing?.letter || '')}" placeholder="首字" />
          <span style="font-size:10.5px;color:var(--muted-2)">留空自动取名称首字</span>
        </div></div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close>取消</button>
      <button class="btn primary" id="f-save">${editing ? '保存' : '添加'}</button>
    </div>`;

  openModal(html, (modal) => {
    modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    const name = modal.querySelector('#f-name');
    name.focus();
    name.select();
    modal.querySelector('#f-save').addEventListener('click', () => {
      const vName = name.value.trim();
      let url = modal.querySelector('#f-url').value.trim();
      const group = modal.querySelector('#f-group').value.trim() || '对话助手';
      const color = modal.querySelector('#f-color').value;
      let letter = modal.querySelector('#f-letter').value.trim();
      const proxy = modal.querySelector('#f-proxy').value;

      if (!vName) return toast('请填写名称');
      if (!url) return toast('请填写网址');
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      try {
        new URL(url);
      } catch {
        return toast('网址格式不正确');
      }
      if (!letter) letter = vName.slice(0, 1);

      if (editing) {
        Object.assign(editing, { name: vName, url, group, color, letter, proxy });
      } else {
        state.services.push({
          id: 'c' + Date.now().toString(36),
          name: vName,
          url,
          group,
          color,
          letter,
          proxy,
        });
      }
      persist();
      renderList();
      renderPlaceholder();
      closeModal();
      if (editing && editing.id === state.activeId) api.command('home');
      toast(editing ? '已保存' : '已添加');
    });
  });
}

function confirmDelete(id) {
  const svc = state.services.find((s) => s.id === id);
  if (!svc) return;
  openConfirm(`删除「${svc.name}」？`, '该站点的登录状态会一并清除，此操作不可撤销。', '删除', () => {
    state.services = state.services.filter((s) => s.id !== id);
    persist();

    const wasActive = state.activeId === id;
    state.activeId = null;
    if (wasActive) api.switchTo(null);

    // 弹窗还开着（overlay=true），此时切换不会被系统视图遮挡
    const next = state.services[0];
    if (wasActive) {
      if (next) activate(next.id);
      else showPlaceholder(true);
      setActiveClass(next ? next.id : '');
    }
    closeModal();
    renderList();
    renderPlaceholder();
    api.clearData(id);
  });
}

function confirmClear(id) {
  const svc = state.services.find((s) => s.id === id);
  if (!svc) return;
  openConfirm(`清除「${svc.name}」的登录数据？`, '会退出该站点的登录状态，下次需要重新扫码或输入账号。', '清除', async () => {
    await api.clearData(id);
    closeModal();
    toast('已清除登录数据');
  });
}

function openConfirm(title, desc, okText, onOk) {
  openModal(
    `<div class="modal-head"><h3>${escapeHtml(title)}</h3><button class="icon-btn" data-close>✕</button></div>
     <div class="modal-body"><p style="margin:4px 0 14px;color:var(--muted);font-size:12.5px;line-height:1.7">${escapeHtml(desc)}</p></div>
     <div class="modal-foot"><button class="btn" data-close>取消</button><button class="btn danger" id="c-ok">${escapeHtml(okText)}</button></div>`,
    (modal) => {
      modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
      modal.querySelector('#c-ok').addEventListener('click', onOk);
    }
  );
}

function openSettings() {
  const s = state.settings;
  const tabs = [
    ['general', '常规'],
    ['login', '登录状态'],
    ['account', '账号密码'],
    ['proxy', '网络代理'],
    ['backup', '备份迁移'],
  ];
  const html = `
    <div class="modal-head"><h3>设置</h3><button class="icon-btn" data-close>✕</button></div>
    <div class="tabs">
      ${tabs.map(([id, label], i) => `<button class="tab${i === 0 ? ' on' : ''}" data-tab="${id}">${label}</button>`).join('')}
    </div>
    <div class="modal-body">
      <div class="pane" data-pane="general">
        <div class="settings-section">
          <div class="switch-row">
            <div><div class="label">启动时回到上次的站点</div>
              <div class="desc">关闭后每次启动都停在快捷入口页</div></div>
            <div class="switch ${s.restoreLast ? 'on' : ''}" id="sw-restore"></div>
          </div>
          <div class="switch-row">
            <div><div class="label">后台站点自动休眠</div>
              <div class="desc">切走的站点闲置超过设定分钟数后释放内存</div></div>
            <input class="num-input" id="in-sleep" type="number" min="0" max="240" value="${Number(s.sleepMinutes) || 0}" />
          </div>
          <div class="switch-row">
            <div><div class="label">自动填入已保存的账号密码</div>
              <div class="desc">站点停在登录页时自动填表，不会替你点「登录」</div></div>
            <div class="switch ${s.autoFill ? 'on' : ''}" id="sw-autofill"></div>
          </div>
          <div class="switch-row">
            <div><div class="label">深色界面</div>
              <div class="desc">关掉切浅色。只影响应用外壳，网页本身由站点自己决定</div></div>
            <div class="switch ${s.theme === 'light' ? '' : 'on'}" id="sw-theme"></div>
          </div>
        </div>

        <div class="settings-section">
          <h4>快捷键</h4>
          <div class="kbd-list">
            <div><span>搜索站点</span><kbd>Ctrl K</kbd></div>
            <div><span>收起 / 展开侧栏</span><kbd>Ctrl B</kbd></div>
            <div><span>切换下一个站点</span><kbd>Ctrl Tab</kbd></div>
            <div><span>按序号切换</span><kbd>Ctrl 1-9</kbd></div>
            <div><span>刷新当前页</span><kbd>Ctrl R</kbd></div>
            <div><span>开发者工具</span><kbd>F12</kbd></div>
          </div>
        </div>

        <div class="settings-section">
          <h4>数据</h4>
          <div class="path-row">
            <div class="path-text" title="${escapeAttr(state.meta.configPath || '')}">${escapeHtml(state.meta.configPath || '')}</div>
            <button class="btn" id="open-dir">打开目录</button>
          </div>
          <div class="desc" style="font-size:10.5px;color:var(--muted-2);margin-top:8px">
            所有站点配置、登录会话都保存在本机，不上传任何服务器。
          </div>
        </div>

        <div class="settings-section">
          <div class="desc" style="font-size:10.5px;color:var(--muted-2)">
            FreeAI Manager v${escapeHtml(state.meta.version || '0.1.0')} · Electron ${escapeHtml(state.meta.electron || '')} · Chromium ${escapeHtml(state.meta.chrome || '')}
          </div>
        </div>
      </div>

      <div class="pane" data-pane="login" hidden></div>
      <div class="pane" data-pane="account" hidden></div>
      <div class="pane" data-pane="proxy" hidden></div>
      <div class="pane" data-pane="backup" hidden></div>
    </div>
    <div class="modal-foot"><button class="btn primary" data-close>完成</button></div>`;

  openModal(html, (modal) => {
    modal.classList.add('wide');
    modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));

    modal.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        modal.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t === tab));
        modal.querySelectorAll('.pane').forEach((p) => {
          p.hidden = p.dataset.pane !== tab.dataset.tab;
        });
        if (tab.dataset.tab === 'login') renderLoginPane(modal);
        if (tab.dataset.tab === 'account') renderAccountPane(modal);
        if (tab.dataset.tab === 'proxy') renderProxyPane(modal);
        if (tab.dataset.tab === 'backup') renderBackupPane(modal);
      });
    });

    const sw = modal.querySelector('#sw-restore');
    sw.addEventListener('click', () => {
      state.settings.restoreLast = !state.settings.restoreLast;
      sw.classList.toggle('on', state.settings.restoreLast);
      persist();
    });
    const sleep = modal.querySelector('#in-sleep');
    sleep.addEventListener('change', () => {
      state.settings.sleepMinutes = Math.max(0, Math.min(240, Number(sleep.value) || 0));
      sleep.value = state.settings.sleepMinutes;
      persist();
    });
    const auto = modal.querySelector('#sw-autofill');
    auto.addEventListener('click', () => {
      state.settings.autoFill = !state.settings.autoFill;
      auto.classList.toggle('on', state.settings.autoFill);
      persist();
    });
    const th = modal.querySelector('#sw-theme');
    th.addEventListener('click', () => {
      toggleTheme();
      th.classList.toggle('on', state.settings.theme !== 'light');
    });
    modal.querySelector('#open-dir').addEventListener('click', () => api.command('openUserData'));
  });
}

// ---------------- 设置：登录状态 ----------------
const STATUS_RANK = { anon: 0, maybe: 1, unknown: 2, logged: 3 };

function renderLoginPane(modal) {
  const pane = modal.querySelector('[data-pane="login"]');
  const rows = [...state.services]
    .sort((a, b) => {
      const ra = STATUS_RANK[(state.logins[a.id] || {}).status || 'unknown'];
      const rb = STATUS_RANK[(state.logins[b.id] || {}).status || 'unknown'];
      return ra - rb || a.name.localeCompare(b.name, 'zh');
    })
    .map((svc) => {
      const st = (state.logins[svc.id] || {}).status || 'unknown';
      const marked = state.loginMarks && state.loginMarks[svc.id];
      return `<div class="login-row" data-id="${escapeAttr(svc.id)}">
        <span class="badge" style="--c:${escapeAttr(svc.color || '#4F6BFF')}">${escapeHtml(svc.letter || svc.name.slice(0, 1))}</span>
        <div class="login-main">
          <div class="login-name">${escapeHtml(svc.name)}${marked ? '<span class="mark-tag">手动标记</span>' : ''}</div>
          <div class="login-host">${escapeHtml(hostOf(svc.url))}</div>
        </div>
        <span class="chip ${st}">${LOGIN_LABEL[st] || st}</span>
        <button class="mini-btn" data-act="open">打开</button>
        <button class="mini-btn" data-act="check">检测</button>
        <button class="mini-btn" data-act="toggle">${st === 'logged' ? '标为未登录' : '标为已登录'}</button>
      </div>`;
    })
    .join('');

  const counts = { logged: 0, maybe: 0, anon: 0, unknown: 0 };
  for (const svc of state.services) counts[(state.logins[svc.id] || {}).status || 'unknown'] += 1;

  pane.innerHTML = `
    <div class="pane-head">
      <div>
        <div class="pane-desc">绿点＝确认检测到登录 Cookie；蓝点＝有会话 Cookie 但无法确定；灰点＝未登录或没登录过。</div>
      </div>
      <button class="btn" id="login-recheck">全部重新检测</button>
    </div>
    <div class="login-summary">
      <span class="chip logged">已登录 ${counts.logged}</span>
      <span class="chip maybe">可能 ${counts.maybe}</span>
      <span class="chip anon">未登录 ${counts.anon}</span>
      <span class="chip unknown">未检测 ${counts.unknown}</span>
    </div>
    <div class="login-list">${rows || '<div class="empty-tip">还没有站点</div>'}</div>`;

  pane.querySelector('#login-recheck').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = '检测中…';
    await refreshLogins();
    renderLoginPane(modal);
  });

  pane.querySelectorAll('.login-row').forEach((row) => {
    const id = row.dataset.id;
    row.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.act;
        if (act === 'open') {
          closeModal();
          activate(id);
          return;
        }
        if (act === 'check') {
          btn.disabled = true;
          btn.textContent = '…';
          await probeOne(id);
          renderLoginPane(modal);
          return;
        }
        if (act === 'toggle') {
          const cur = (state.logins[id] || {}).status;
          if (!state.loginMarks) state.loginMarks = {};
          if (cur === 'logged') {
            state.loginMarks[id] = 'anon';
            await api.loginMark(id, 'anon');
          } else {
            state.loginMarks[id] = 'logged';
            await api.loginMark(id, 'logged');
          }
          await probeOne(id);
          renderLoginPane(modal);
        }
      });
    });
  });
}

// ---------------- 设置：账号密码 ----------------
function renderAccountPane(modal) {
  const pane = modal.querySelector('[data-pane="account"]');
  const rows = state.services
    .map((svc) => {
      const cred = state.credentials[svc.id] || null;
      return `<div class="cred-row" data-id="${escapeAttr(svc.id)}">
        <div class="cred-head">
          <span class="badge sm" style="--c:${escapeAttr(svc.color || '#4F6BFF')}">${escapeHtml(svc.letter || svc.name.slice(0, 1))}</span>
          <span class="cred-name">${escapeHtml(svc.name)}</span>
          <span class="cred-tag ${cred && cred.hasPass ? 'ok' : ''}">${cred && cred.hasPass ? '已保存' : '未保存'}</span>
        </div>
        <div class="cred-inputs">
          <input class="cred-user" placeholder="账号 / 手机 / 邮箱" value="${escapeAttr((cred && cred.user) || '')}" spellcheck="false" />
          <input class="cred-pass" type="password" placeholder="${cred && cred.hasPass ? '密码已保存，留空不改' : '密码'}" spellcheck="false" />
          <button class="mini-btn" data-act="save">保存</button>
          <button class="mini-btn" data-act="fill">填入当前页</button>
          <button class="mini-btn danger" data-act="clear">清除</button>
        </div>
      </div>`;
    })
    .join('');

  pane.innerHTML = `
    <div class="pane-head">
      <div>
        <div class="pane-desc">用系统密钥（DPAPI）加密存在本机，只用于填写登录表单，不会替你提交。扫码 / 短信登录的站点用不上这项。</div>
      </div>
    </div>
    <div class="cred-list">${rows}</div>`;

  pane.querySelectorAll('.cred-row').forEach((row) => {
    const id = row.dataset.id;
    const userEl = row.querySelector('.cred-user');
    const passEl = row.querySelector('.cred-pass');
    row.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.act;
        if (act === 'save') {
          const res = await api.credSet(id, userEl.value, passEl.value);
          if (res && res.cred) state.credentials[id] = res.cred;
          else delete state.credentials[id];
          passEl.value = '';
          toast('已保存');
          renderAccountPane(modal);
          return;
        }
        if (act === 'clear') {
          await api.credClear(id);
          delete state.credentials[id];
          toast('已清除');
          renderAccountPane(modal);
          return;
        }
        if (act === 'fill') {
          const res = await api.credFill(id);
          const map = {
            'no-credential': '这个站点还没保存账号密码',
            'no-password-field': '当前页面没找到密码输入框，先打开登录页',
            'no-view': '站点还没打开',
          };
          if (res && res.ok) toast(res.hasCaptcha ? '已填入，页面有验证码' : '已填入，手动点登录');
          else toast(map[(res && res.reason) || ''] || '填充失败');
        }
      });
    });
  });
}

// ---------------- 设置：网络代理 ----------------
function proxyLabel(id) {
  const p = state.proxies.find((x) => x.id === id);
  return p ? p.name : '';
}

/** 站点实际生效的代理名（'' = 直连） */
function serviceProxyLabel(s) {
  const id = s.proxy === 'default' ? state.settings.defaultProxy || '' : s.proxy || '';
  return id ? proxyLabel(id) : '';
}

function renderProxyPane(modal) {
  const pane = modal.querySelector('[data-pane="proxy"]');
  const kr = state.kernel || { installed: true, running: false, port: 17890, subUrl: '', lastError: '', proxyId: '' };
  if (!state.kernel) {
    api.kernelStatus().then((k) => {
      state.kernel = k;
      renderProxyPane(modal);
    }).catch(() => {});
  }

  const draw = () => {
    const k = state.kernel || kr;
    const kid = k.proxyId || (state.proxies[0] && state.proxies[0].id) || '';

    const groups = [];
    state.services.forEach((s) => {
      const g = s.group || '其他';
      if (!groups.includes(g)) groups.push(g);
    });
    const siteRows = groups.map((g) => {
      const items = state.services.filter((s) => (s.group || '其他') === g);
      const on = items.filter((s) => kid && s.proxy === kid).length;
      return `
        <div class="px-group">
          <div class="px-group-title">${escapeHtml(g)}<span class="px-group-count">${on}/${items.length}</span></div>
          <div class="px-group-body">
            ${items.map((s) => `
              <label class="px-check">
                <input type="checkbox" data-id="${escapeAttr(s.id)}" ${kid && s.proxy === kid ? 'checked' : ''} ${kid ? '' : 'disabled'} />
                <span class="px-check-name">${escapeHtml(s.name)}</span>
                <span class="px-check-host">${escapeHtml(String(s.url || '').replace(/^https?:\/\//, '').replace(/\/+$/, ''))}</span>
              </label>`).join('')}
          </div>
        </div>`;
    }).join('');

    pane.innerHTML = `
      <div class="settings-section">
        <h4>订阅链接</h4>
        <div class="kn-row">
          <input class="kn-input" id="kr-sub" placeholder="订阅地址 https://..." value="${escapeAttr(k.subUrl || '')}" />
          <button class="mini-btn" id="kr-toggle">${k.running ? '停止内核' : '启动内核'}</button>
        </div>
        <div class="kn-line">
          <span class="kn-dot ${k.running ? 'on' : ''}"></span>
          <span class="kn-state" id="kr-state">${
            !k.installed ? '未安装内核文件' : k.running ? `运行中 · 127.0.0.1:${k.port}` : '已停止'
          }</span>
          <button class="mini-btn" id="kr-probe" ${k.running ? '' : 'disabled'}>测延迟</button>
        </div>
        <div class="kn-node-row">
          <select id="kr-node" ${k.running ? '' : 'disabled'}>
            <option value="">${k.running ? '正在读取节点…' : '内核未运行'}</option>
          </select>
          <button class="mini-btn" id="kr-node-refresh" ${k.running ? '' : 'disabled'}>刷新</button>
        </div>
        ${k.lastError ? `<div class="hint" style="color:#ff8b8b">${escapeHtml(k.lastError)}</div>` : ''}
      </div>

      <div class="settings-section">
        <h4>走代理的站点</h4>
        <div class="px-checks">${siteRows || '<div class="pane-desc">还没有站点。</div>'}</div>
      </div>`;

    const krState = pane.querySelector('#kr-state');
    const saveKernel = async () => {
      const subUrl = pane.querySelector('#kr-sub').value.trim();
      const port = Number((state.kernel || kr).port) || 17890;
      const r = await api.kernelSave({ subUrl, port, autoStart: true });
      state.kernel = { ...(state.kernel || {}), ...r, subUrl, port, proxyId: (state.kernel && state.kernel.proxyId) || '' };
      const st = await api.kernelStatus();
      state.kernel = st;
      return st;
    };

    pane.querySelector('#kr-toggle').addEventListener('click', async (e) => {
      const btn = e.target;
      const running = !!(state.kernel || kr).running;
      btn.disabled = true;
      btn.textContent = running ? '停止中…' : '启动中…';
      await saveKernel();
      const r = running ? await api.kernelStop() : await api.kernelStart();
      state.kernel = { ...(state.kernel || {}), ...r };
      btn.disabled = false;
      draw();
      const st = state.kernel;
      if (st && st.lastError) {
        const el = pane.querySelector('#kr-state');
        if (el) el.textContent = st.lastError;
      }
    });

    pane.querySelector('#kr-probe').addEventListener('click', async (e) => {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '测速中…';
      const r = await api.kernelProbe();
      btn.disabled = false;
      btn.textContent = '测延迟';
      krState.textContent = r && r.ok ? `通 · ${r.delay} ms` : `不通：${(r && r.reason) || '未知'}`;
      krState.style.color = r && r.ok ? '#6ee7a8' : '#ff8b8b';
    });

    pane.querySelector('#kr-sub').addEventListener('blur', () => {
      saveKernel();
    });

    const nodeSel = pane.querySelector('#kr-node');
    const nodeBtn = pane.querySelector('#kr-node-refresh');
    const labelOf = (n) =>
      n.name === '自动选择' ? '自动选择（测速最快）' : n.name === 'DIRECT' ? 'DIRECT（直连）' : `${n.name} · ${n.delay ? n.delay + ' ms' : '未测速'}`;
    const fillNodes = async () => {
      if (!nodeSel || !(state.kernel || kr).running) return;
      const r = await api.kernelNodes();
      if (!nodeSel.isConnected) return;
      const list = (r && r.list) || [];
      if (!list.length) {
        nodeSel.innerHTML = '<option value="">读不到节点（内核可能刚启动，稍等一下点刷新）</option>';
        return;
      }
      nodeSel.innerHTML = list
        .map((n) => `<option value="${escapeAttr(n.name)}"${n.name === r.now ? ' selected' : ''}>${escapeHtml(labelOf(n))}</option>`)
        .join('');
    };
    if (nodeSel && (state.kernel || kr).running) fillNodes();
    nodeBtn.addEventListener('click', async () => {
      nodeBtn.disabled = true;
      nodeBtn.textContent = '刷新中…';
      await fillNodes();
      nodeBtn.disabled = false;
      nodeBtn.textContent = '刷新';
    });
    nodeSel.addEventListener('change', async (e) => {
      const name = e.target.value;
      if (!name) return;
      const r = await api.kernelSelect(name);
      krState.textContent = r && r.ok ? `已切换到 ${name}` : `切换失败：${(r && r.reason) || '未知'}`;
      krState.style.color = r && r.ok ? '#6ee7a8' : '#ff8b8b';
    });

    pane.querySelectorAll('.px-check input').forEach((box) => {
      box.addEventListener('change', async () => {
        const s = state.services.find((x) => x.id === box.dataset.id);
        if (!s) return;
        s.proxy = box.checked ? kid : '';
        await persist();
        renderList();
      });
    });
  };

  draw();
}

// ---------------- 设置：备份迁移 ----------------
function renderBackupPane(modal) {
  const pane = modal.querySelector('[data-pane="backup"]');
  pane.innerHTML = `
    <div class="pane-head">
      <div>
        <div class="pane-desc">把各站点的登录会话（Cookie / LocalStorage / IndexedDB）打包成一个加密文件，换电脑导入即可免去逐个重登。文件里带着解密密钥，等同于明文登录态，别外传。</div>
      </div>
    </div>

    <div class="settings-section">
      <h4>导出</h4>
      <p class="pane-desc" style="margin:0 0 10px">
        导出时会先让 Cookie 落盘，并关闭当前打开的站点视图以保证读到最新数据。
      </p>
      <button class="btn primary" id="bk-export">导出登录数据…</button>
      <div class="bk-status" id="bk-status"></div>
    </div>

    <div class="settings-section">
      <h4>导入</h4>
      <p class="pane-desc" style="margin:0 0 10px">
        导入不会立刻覆盖正在运行的分区，而是先暂存，<b>下次启动应用时自动生效</b>。导入会覆盖同名站点的登录态。
      </p>
      <button class="btn" id="bk-import">导入备份…</button>
      <div class="bk-status" id="bk-import-status"></div>
    </div>`;

  const status = pane.querySelector('#bk-status');
  const importStatus = pane.querySelector('#bk-import-status');

  pane.querySelector('#bk-export').addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = '导出中…';
    status.textContent = '正在写入备份，站点较多时需要几秒…';
    const res = await api.backupExport();
    btn.disabled = false;
    btn.textContent = '导出登录数据…';
    if (!res || res.canceled) {
      status.textContent = '';
      return;
    }
    if (!res.ok) {
      status.textContent = res.reason === 'empty' ? '没有可导出的登录数据（还没登录过任何站点）' : '导出失败：' + (res.reason || '未知错误');
      return;
    }
    status.textContent = `已导出 ${res.sites} 个站点 / ${res.files} 个文件 / ${(res.size / 1024 / 1024).toFixed(1)} MB`;
    toast('备份已保存');
  });

  pane.querySelector('#bk-import').addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = '导入中…';
    const res = await api.backupImport();
    btn.disabled = false;
    btn.textContent = '导入备份…';
    if (!res || res.canceled) {
      importStatus.textContent = '';
      return;
    }
    if (!res.ok) {
      const map = {
        'bad-format': '不是本应用导出的备份文件',
        empty: '备份里没有可导入的站点数据',
      };
      const r = (res.reason || '').startsWith('decrypt-failed') ? '文件损坏或密钥不匹配' : map[res.reason] || res.reason || '未知错误';
      importStatus.textContent = '导入失败：' + r;
      return;
    }
    importStatus.textContent = `已暂存 ${res.files} 个文件（来源 ${res.sites} 个站点）。重启应用后生效。`;
    toast('已导入，重启后生效');
  });
}

function openMoreMenu() {
  api.command('moreMenu');
}

// ---------------- 本地 API 对话 ----------------
const chat = {
  messages: [],
  streaming: false,
  acc: '',
  reqId: null,
  holder: null,
};

function bindChat() {
  const stored = localStorage.getItem('fai.chat.provider');
  if (stored) chat.providerId = stored;
  loadChat();
  renderProviderSelect();
  renderChat();

  const pbtn = $('#chatProviderBtn');
  pbtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleProviderMenu();
  });
  pbtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openProviderMenu();
      moveActive(e.key === 'ArrowDown' ? 1 : -1);
    }
  });
  $('#chatProviderMenu').addEventListener('click', (e) => {
    const item = e.target.closest('.cm-item');
    if (item) chooseProvider(item.dataset.id);
  });
  document.addEventListener('click', (e) => {
    if (!$('#chatPicker').contains(e.target)) closeProviderMenu();
  });
  document.addEventListener('keydown', (e) => {
    if ($('#chatProviderMenu').hidden) return;
    if (e.key === 'Escape') {
      closeProviderMenu();
      pbtn.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      const cur = $('#chatProviderMenu .cm-item.active');
      if (cur) {
        e.preventDefault();
        chooseProvider(cur.dataset.id);
      }
    }
  });

  $('#chatModel').addEventListener('input', () => updateTopbar());
  $('#chatNew').addEventListener('click', () => {
    if (chat.streaming) return toast('先停止当前回复');
    chat.messages = [];
    saveChat();
    renderChat();
    toast('已开始新对话');
  });
  $('#chatKeys').addEventListener('click', openApiKeys);

  const input = $('#chatInput');
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendChat();
    }
  });

  $('#chatSend').addEventListener('click', () => {
    if (chat.streaming) {
      api.chatStop(chat.reqId);
      return;
    }
    sendChat();
  });

  // Markdown 里的链接交给系统浏览器，避免把应用本体导航走
  $('#chatMsgs').addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a && a.href) {
      e.preventDefault();
      api.openExternal(a.getAttribute('href'));
    }
  });
}

function currentProvider() {
  const list = availableProviders();
  return list.find((p) => p.id === chat.providerId) || list[0] || null;
}

// 除了配置里的 API 供应商，再挂三个「搜索引擎 AI 摘要」：不是接口，是去读搜索结果页
const SEARCH_PROVIDERS = [
  { id: 'search:baidu', name: '百度 AI 摘要', model: '—', hasKey: true, search: 'baidu' },
  { id: 'search:bing', name: '必应 AI 回答', model: '—', hasKey: true, search: 'bing' },
  { id: 'search:google', name: 'Google AI 概览', model: '—', hasKey: true, search: 'google', proxyNote: true },
];

// 全部来源（含没配 Key 的），只用于按 id 反查
function chatProviders() {
  return (state.providers || []).concat(SEARCH_PROVIDERS);
}

// 真正能用的来源：三家摘要 + 已经配好 Key 的 API 供应商
function availableProviders() {
  return SEARCH_PROVIDERS.concat((state.providers || []).filter((p) => p.hasKey));
}

// 下拉里的分组：AI 问答在上，API 供应商在下（没配 Key 的不出现）
function providerGroups() {
  return [
    { title: 'AI 问答 · 读搜索结果页', kind: 'search', items: SEARCH_PROVIDERS },
    { title: 'API 供应商', kind: 'api', items: (state.providers || []).filter((p) => p.hasKey) },
  ];
}

function applyProviderUi(p) {
  if (!p) return;
  const model = $('#chatModel');
  model.value = p.search ? '' : p.model;
  model.disabled = !!p.search;
  model.placeholder = p.search ? (p.proxyNote ? '由搜索结果页决定 · 走代理' : '由搜索结果页决定') : '模型 ID';
  $('#chatProviderLabel').textContent = p.name;
  $('#chatProviderBtn').title = p.search
    ? `${p.name} · 读搜索结果页${p.proxyNote ? ' · 走代理' : ''}`
    : `${p.name} · ${p.model}`;
}

function renderProviderSelect() {
  const list = availableProviders();
  if (!chat.providerId || !list.some((p) => p.id === chat.providerId)) {
    chat.providerId = (list[0] || {}).id;
    if (chat.providerId) localStorage.setItem('fai.chat.provider', chat.providerId);
  }

  $('#chatProviderMenu').innerHTML = providerGroups()
    .filter((g) => g.items.length)
    .map(
      (g) => `<div class="cm-group">${escapeHtml(g.title)}</div>` +
        g.items
          .map((p) => {
            const on = p.id === chat.providerId;
            const tag = g.kind === 'search'
              ? `<span class="cm-chip${p.proxyNote ? ' proxy' : ''}">${p.proxyNote ? '走代理' : '网页'}</span>`
              : '';
            return `<button type="button" class="cm-item${on ? ' on' : ''}" role="option" aria-selected="${on}" data-id="${p.id}">
              <span class="cm-name">${escapeHtml(p.name)}</span>${tag}
            </button>`;
          })
          .join('')
    )
    .join('');

  applyProviderUi(currentProvider());
}

function chooseProvider(id) {
  const p = chatProviders().find((x) => x.id === id);
  closeProviderMenu();
  if (!p) return;
  chat.providerId = p.id;
  localStorage.setItem('fai.chat.provider', p.id);
  renderProviderSelect();
  updateTopbar();
}

function toggleProviderMenu() {
  if ($('#chatProviderMenu').hidden) openProviderMenu();
  else closeProviderMenu();
}

function openProviderMenu() {
  const menu = $('#chatProviderMenu');
  if (!menu.hidden) return;
  menu.hidden = false;
  $('#chatProviderBtn').setAttribute('aria-expanded', 'true');
  $('#chatPicker').classList.add('open');
  const items = menu.querySelectorAll('.cm-item');
  const on = menu.querySelector('.cm-item.on') || items[0];
  items.forEach((n) => n.classList.remove('active'));
  if (on) {
    on.classList.add('active');
    on.scrollIntoView({ block: 'nearest' });
  }
}

function closeProviderMenu() {
  $('#chatProviderMenu').hidden = true;
  $('#chatProviderBtn').setAttribute('aria-expanded', 'false');
  $('#chatPicker').classList.remove('open');
}

function moveActive(step) {
  const items = [...$('#chatProviderMenu').querySelectorAll('.cm-item')];
  if (!items.length) return;
  let i = items.findIndex((n) => n.classList.contains('active'));
  i = i < 0 ? (step > 0 ? -1 : 0) : i;
  items.forEach((n) => n.classList.remove('active'));
  const next = items[(i + step + items.length) % items.length];
  next.classList.add('active');
  next.scrollIntoView({ block: 'nearest' });
}

function autoGrow() {
  const el = $('#chatInput');
  el.style.height = 'auto';
  el.style.height = Math.min(200, el.scrollHeight) + 'px';
}

const ICON_SEND = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>';
const ICON_STOP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';

function setSendState(streaming) {
  const btn = $('#chatSend');
  btn.innerHTML = streaming ? ICON_STOP : ICON_SEND;
  btn.title = streaming ? '停止' : '发送';
  btn.classList.toggle('stop', streaming);
  $('#chatState').textContent = streaming ? '生成中…' : '';
  $('#chatState').classList.remove('err');
}

function loadChat() {
  try {
    chat.messages = JSON.parse(localStorage.getItem('fai.chat.messages') || '[]');
  } catch {
    chat.messages = [];
  }
}

function saveChat() {
  try {
    localStorage.setItem('fai.chat.messages', JSON.stringify(chat.messages.slice(-80)));
  } catch {}
}

function chatHeroHtml() {
  const p = currentProvider();
  const ready = !!(p && p.hasKey);
  if (ready) {
    return `<div class="chat-hero">
      <div class="hero-mark">✦</div>
      <h2>${escapeHtml(p.name)}</h2>
      <div class="hero-chip">${escapeHtml(p.model || '默认模型')}</div>
      <button class="hero-btn" id="heroFocus">在下面输入框开始提问</button>
    </div>`;
  }
  return `<div class="chat-hero">
    <div class="hero-mark">✦</div>
    <h2>直接调 API，不打开网页</h2>
    <p>硅基流动、百炼、方舟、千帆、智谱、魔搭，一个 Key 就开聊。</p>
    <button class="hero-btn" id="heroKey">配置 API 密钥</button>
  </div>`;
}

function renderChat() {
  const box = $('#chatMsgs');
  if (!chat.messages.length) {
    box.innerHTML = chatHeroHtml();
    const keyBtn = box.querySelector('#heroKey');
    if (keyBtn) keyBtn.addEventListener('click', () => $('#chatKeys').click());
    const focusBtn = box.querySelector('#heroFocus');
    if (focusBtn) focusBtn.addEventListener('click', () => $('#chatInput').focus());
    return;
  }
  box.innerHTML = chat.messages.map((m) => msgHtml(m)).join('');
  scrollChatBottom();
}

function msgHtml(m) {
  if (m.role === 'user') {
    return `<div class="msg user"><div class="body"><div class="md">${escapeHtml(m.content).replace(/\n/g, '<br>')}</div></div></div>`;
  }
  const p = currentProvider();
  return `<div class="msg assistant"><div class="avatar">AI</div><div class="body">
    <div class="who">${escapeHtml(p ? p.name : 'AI')}</div>
    <div class="md">${mdToHtml(m.content)}</div></div></div>`;
}

function appendMsgEl(role, text) {
  const box = $('#chatMsgs');
  if (box.querySelector('.chat-hero')) box.innerHTML = '';
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  if (role === 'user') {
    div.innerHTML = `<div class="body"><div class="md">${escapeHtml(text).replace(/\n/g, '<br>')}</div></div>`;
  } else {
    const p = currentProvider();
    div.innerHTML = `<div class="avatar">AI</div><div class="body">
      <div class="who">${escapeHtml(p ? p.name : 'AI')}</div><div class="md"></div></div>`;
  }
  box.appendChild(div);
  scrollChatBottom();
  return div;
}

function scrollChatBottom() {
  const el = $('#chatScroll');
  el.scrollTop = el.scrollHeight;
}

function sendChat() {
  if (chat.streaming) return;
  const input = $('#chatInput');
  const text = input.value.trim();
  if (!text) return;

  const provider = currentProvider();
  if (!provider) return toast('还没有可用的供应商');
  if (!provider.hasKey) {
    toast('先配置 API Key');
    return openApiKeys();
  }

  input.value = '';
  autoGrow();

  chat.messages.push({ role: 'user', content: text });
  saveChat();
  appendMsgEl('user', text);

  chat.holder = appendMsgEl('assistant', '');
  chat.holder.querySelector('.md').innerHTML = '<span class="cursor"></span>';

  chat.streaming = true;
  chat.acc = '';
  chat.reqId = 'r' + Date.now() + Math.random().toString(36).slice(2, 6);
  setSendState(true);

  if (provider.search) {
    api.searchWeb({ reqId: chat.reqId, query: text, engine: provider.search });
    return;
  }

  api.chatSend({
    reqId: chat.reqId,
    providerId: provider.id,
    model: $('#chatModel').value.trim() || provider.model,
    messages: chat.messages.map((m) => ({ role: m.role, content: m.content })),
  });
}

function handleChatEvent(d) {
  if (!d || d.reqId !== chat.reqId || !chat.streaming) return;

  if (d.type === 'delta') {
    chat.acc += d.text;
    if (chat.holder) {
      chat.holder.querySelector('.md').innerHTML = mdToHtml(chat.acc) + '<span class="cursor"></span>';
      scrollChatBottom();
    }
    return;
  }

  if (d.type === 'replace') {
    chat.acc = d.text;
    if (chat.holder) {
      chat.holder.querySelector('.md').innerHTML = mdToHtml(chat.acc) + '<span class="cursor"></span>';
      scrollChatBottom();
    }
    return;
  }

  if (d.type === 'status') {
    $('#chatState').textContent = d.message;
    $('#chatState').classList.remove('err');
    return;
  }

  if (d.type === 'error') {
    chat.acc += `${chat.acc ? '\n\n' : ''}> ⚠️ ${d.message}`;
    $('#chatState').textContent = '请求失败';
    $('#chatState').classList.add('err');
  }
  finishChat();
}

function finishChat() {
  chat.streaming = false;
  if (chat.holder && chat.acc) {
    chat.holder.querySelector('.md').innerHTML = mdToHtml(chat.acc);
    chat.messages.push({ role: 'assistant', content: chat.acc });
    saveChat();
  }
  chat.holder = null;
  chat.acc = '';
  setSendState(false);
  scrollChatBottom();
}

// ---------------- 极简 Markdown ----------------
function mdToHtml(src) {
  const blocks = [];
  let s = String(src ?? '').replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code) => {
    blocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });

  s = escapeHtml(s);
  s = s
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/^&gt; (.*)$/gm, '<blockquote>$1</blockquote>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');

  const lines = s.split('\n');
  const out = [];
  let list = null;
  const flush = () => {
    if (!list) return;
    const tag = list.type;
    out.push(`<${tag}>${list.items.join('')}</${tag}>`);
    list = null;
  };
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    // 表格：| a | b | 后面跟 | --- | --- |
    if (/^\|.*\|$/.test(line)) {
      const rows = [];
      let j = idx;
      while (j < lines.length && /^\|.*\|$/.test(lines[j].trim())) {
        rows.push(lines[j].trim());
        j++;
      }
      const cells = (r) =>
        r
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const isSep = (r) => cells(r).every((c) => /^:?-{2,}:?$/.test(c));
      if (rows.length >= 2 && isSep(rows[1])) {
        flush();
        const head = cells(rows[0]);
        const bodyRows = rows.slice(2).filter((r) => !isSep(r)).map(cells);
        const th = head.map((c) => `<th>${c}</th>`).join('');
        const tb = bodyRows.map((r) => `<tr>${head.map((_h, i) => `<td>${r[i] || ''}</td>`).join('')}</tr>`).join('');
        out.push(`<div class="md-table"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`);
        idx = j - 1;
        continue;
      }
    }
    if (/^-{3,}$|^\*{3,}$/.test(line)) {
      flush();
      out.push('<hr>');
      continue;
    }
    let m = line.match(/^\d+\.\s+(.*)$/);
    if (m) {
      if (!list || list.type !== 'ol') {
        flush();
        list = { type: 'ol', items: [] };
      }
      list.items.push(`<li>${m[1]}</li>`);
      continue;
    }
    m = line.match(/^[-*]\s+(.*)$/);
    if (m) {
      if (!list || list.type !== 'ul') {
        flush();
        list = { type: 'ul', items: [] };
      }
      list.items.push(`<li>${m[1]}</li>`);
      continue;
    }
    flush();
    out.push(/^<(h\d|pre|blockquote)/.test(line) ? line : `<p>${line}</p>`);
  }
  flush();

  return out.join('').replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)]);
}

// ---------------- API 密钥 ----------------
function openApiKeys() {
  const rows = state.providers
    .map(
      (p) => `<div class="prov" data-id="${p.id}">
        <div class="prov-head">
          <b>${escapeHtml(p.name)}</b>
          <span class="prov-tag ${p.hasKey ? 'ok' : ''}">${p.hasKey ? '已配置' : '未配置'}</span>
        </div>
        <div class="prov-line">
          <input class="prov-url" type="text" value="${escapeAttr(p.baseUrl)}" placeholder="Base URL" spellcheck="false" />
        </div>
        <div class="prov-line">
          <input class="prov-model" type="text" value="${escapeAttr(p.model)}" placeholder="默认模型 ID" spellcheck="false" />
          <input class="prov-key" type="password" placeholder="${p.hasKey ? 'Key 已保存，留空不改' : '粘贴 API Key'}" spellcheck="false" />
        </div>
      </div>`
    )
    .join('');

  openModal(
    `<div class="modal-head"><h3>API 密钥</h3><button class="icon-btn" data-close>✕</button></div>
     <div class="modal-body">
       <p class="prov-tip">Key 只保存在本机，使用系统密钥加密（Windows DPAPI）。填完可以先在聊天框里发一句话验证余额。</p>
       <div class="prov-list">${rows}</div>
     </div>
     <div class="modal-foot">
       <button class="btn" data-close>取消</button>
       <button class="btn primary" id="keys-save">保存</button>
     </div>`,
    (modal) => {
      modal.classList.add('wide');
      modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
      modal.querySelector('#keys-save').addEventListener('click', async () => {
        const nodes = modal.querySelectorAll('.prov');
        for (const node of nodes) {
          const id = node.dataset.id;
          const baseUrl = node.querySelector('.prov-url').value.trim();
          const model = node.querySelector('.prov-model').value.trim();
          const key = node.querySelector('.prov-key').value.trim();
          const res = await api.updateProvider({ id, baseUrl, model });
          if (res && res.provider) {
            const idx = state.providers.findIndex((x) => x.id === id);
            if (idx >= 0) state.providers[idx] = res.provider;
          }
          if (key) {
            const r2 = await api.setProviderKey(id, key);
            if (r2 && r2.hasKey) {
              const idx = state.providers.findIndex((x) => x.id === id);
              if (idx >= 0) state.providers[idx].hasKey = true;
            }
          }
        }
        renderProviderSelect();
        renderChat();
        updateTopbar();
        closeModal();
        toast('已保存');
      });
    }
  );
}

// ---------------- 工具 ----------------
let toastTimer = null;
function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) {
  return escapeHtml(str);
}

// ---------------- AI 新闻 ----------------
const READ_KEY = 'fai_news_read';
function readSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem(READ_KEY) || '[]'));
  } catch {
    return new Set();
  }
}
function markRead(link) {
  const s = readSet();
  s.add(link);
  const arr = [...s].slice(-600);
  try {
    localStorage.setItem(READ_KEY, JSON.stringify(arr));
  } catch {}
}

function timeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 0) return -diff < 86400000 ? '刚刚' : new Date(ts).toLocaleDateString('zh-CN');
  const m = Math.floor(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

// 每个源固定一个色相（按名字哈希），卡片左侧色标、源标签、悬停边框都跟它走
const SRC_COLORS = ['#5b8cff', '#22c1a4', '#f0a13c', '#a06bff', '#ff6b8a', '#3fb6f0'];
function srcColor(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return SRC_COLORS[h % SRC_COLORS.length];
}

function stampOf(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function bindFeeds() {
  $('#newsRefresh').addEventListener('click', () => loadNews(true));
  $('#newsFeedsBtn').addEventListener('click', openNewsFeeds);
  $('#benchRefresh').addEventListener('click', () => loadBench(true));
  $('#benchSort').addEventListener('change', (e) => {
    state.benchSort = e.target.value;
    renderBench();
  });
  $('#benchFree').addEventListener('change', (e) => {
    state.benchFree = e.target.checked;
    renderBench();
  });
  $('#benchSearch').addEventListener('input', (e) => {
    state.benchQuery = e.target.value.trim().toLowerCase();
    renderBench();
  });
}

async function loadNews(force) {
  if (state.newsLoading) return;
  state.newsLoading = true;
  $('#newsStamp').textContent = '抓取中…';
  try {
    const r = await api.newsList({ force });
    state.news = r;
    renderNews();
  } catch (err) {
    $('#newsStamp').textContent = '抓取失败';
    $('#newsList').innerHTML = `<div class="feed-empty">抓取失败：${escapeHtml(err && err.message)}</div>`;
  } finally {
    state.newsLoading = false;
  }
}

function renderNews() {
  const data = state.news;
  if (!data) {
    $('#newsList').innerHTML = '<div class="feed-empty">正在抓取新闻…</div>';
    return;
  }
  const sources = data.sources || [];
  const items = data.items || [];
  const read = readSet();

  // 源筛选
  const tabs = $('#newsTabs');
  const chips = [{ id: 'all', name: `全部 ${items.length}` }].concat(
    sources.map((s) => ({ id: s.id, name: `${s.name}${s.ok ? ' ' + s.count : ' ⚠'}`, failed: !s.ok }))
  );
  tabs.innerHTML = chips
    .map(
      (c) =>
        `<button class="feed-tab${state.newsFilter === c.id ? ' on' : ''}" data-src="${escapeAttr(c.id)}"${
          c.failed ? ' title="这个源这次没抓到"' : ''
        }>${escapeHtml(c.name)}</button>`
    )
    .join('');
  tabs.querySelectorAll('.feed-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newsFilter = btn.dataset.src;
      renderNews();
    });
  });

  $('#newsStamp').textContent = `更新于 ${stampOf(data.at)}`;

  const failed = sources.filter((s) => !s.ok);
  const warn = failed.length
    ? `<div class="feed-warn">这些源这次没抓到：${failed
        .map((s) => `${escapeHtml(s.name)}（${escapeHtml(s.error || '未知原因')}）`)
        .join('、')}。可以重试，或改成别的源。</div>`
    : '';

  const shown = items.filter((it) => state.newsFilter === 'all' || it.source === (sources.find((s) => s.id === state.newsFilter) || {}).name);

  if (!shown.length) {
    $('#newsList').innerHTML = warn + '<div class="feed-empty">没有内容。检查一下网络，或在「新闻源」里换源。</div>';
    return;
  }

  $('#newsList').classList.toggle('one-src', state.newsFilter !== 'all');
  $('#newsList').innerHTML =
    warn +
    shown
      .map(
        (it) => `
      <button class="news-item${read.has(it.link) ? ' read' : ''}" data-link="${escapeAttr(it.link)}" style="--src:${srcColor(it.source)}">
        <div class="news-head">
          <i class="news-dot"></i>
          <span class="news-src">${escapeHtml(it.source)}</span>
          <span class="news-time">${escapeHtml(timeAgo(it.ts))}</span>
          <span class="news-go">↗</span>
        </div>
        <div class="news-title">${escapeHtml(it.title)}</div>
        ${it.summary ? `<div class="news-sum">${escapeHtml(it.summary)}</div>` : ''}
      </button>`
      )
      .join('');

  $('#newsList')
    .querySelectorAll('.news-item')
    .forEach((el) => {
      el.addEventListener('click', () => {
        const link = el.dataset.link;
        markRead(link);
        el.classList.add('read');
        api.newsOpen(link);
      });
    });
}

function openNewsFeeds() {
  const rows = state.newsFeeds
    .map(
      (f) => `
    <div class="cred-row fd-row" data-id="${escapeAttr(f.id)}">
      <input type="checkbox" class="fd-on" ${f.enabled !== false ? 'checked' : ''} />
      <input class="fd-name" value="${escapeAttr(f.name || '')}" placeholder="名称" />
      <input class="fd-url" value="${escapeAttr(f.url || '')}" placeholder="RSS 地址" />
      <button class="btn" data-del>删除</button>
    </div>`
    )
    .join('');

  openModal(
    `<div class="modal-head"><h3>新闻源</h3><button class="icon-btn" data-close>×</button></div>
     <div class="modal-body">
       <p class="hint" style="margin:0 0 10px">支持 RSS / Atom。勾上的才抓。国内能直连的源不多，加之前可以先点开看看。</p>
       <div id="fd-rows">${rows}</div>
       <button class="btn" id="fd-add" style="margin-top:8px">+ 添加源</button>
     </div>
     <div class="modal-foot">
       <button class="btn" data-close>取消</button>
       <button class="btn primary" id="fd-save">保存并刷新</button>
     </div>`,
    (modal) => {
      modal.classList.add('wide');
      modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
      const list = modal.querySelector('#fd-rows');

      const bindDel = (row) =>
        row.querySelector('[data-del]').addEventListener('click', () => {
          row.remove();
        });

      list.querySelectorAll('.cred-row').forEach(bindDel);

      modal.querySelector('#fd-add').addEventListener('click', () => {
        const row = document.createElement('div');
        row.className = 'cred-row fd-row';
        row.dataset.id = '';
        row.innerHTML = `
          <input type="checkbox" class="fd-on" checked />
          <input class="fd-name" placeholder="名称" />
          <input class="fd-url" placeholder="RSS 地址" />
          <button class="btn" data-del>删除</button>`;
        list.appendChild(row);
        bindDel(row);
        row.querySelector('.fd-url').focus();
      });

      modal.querySelector('#fd-save').addEventListener('click', async () => {
        const feeds = [...list.querySelectorAll('.cred-row')]
          .map((row) => ({
            id: row.dataset.id,
            name: row.querySelector('.fd-name').value.trim(),
            url: row.querySelector('.fd-url').value.trim(),
            enabled: row.querySelector('.fd-on').checked,
          }))
          .filter((f) => f.url);
        const r = await api.newsSaveFeeds(feeds);
        if (r && r.ok) {
          state.newsFeeds = r.feeds;
          closeModal();
          updateTopbar();
          loadNews(true);
          toast('已保存，正在重新抓取');
        } else {
          toast('保存失败');
        }
      });
    }
  );
}

// ---------------- AI 评测 ----------------
const BENCH_LINKS = [
  { name: 'LMArena 竞技场', url: 'https://lmarena.ai/leaderboard' },
  { name: 'OpenCompass 榜单', url: 'https://rank.opencompass.org.cn/' },
  { name: 'SuperCLUE', url: 'https://www.superclueai.com/' },
];

async function loadBench(force) {
  if (state.benchLoading) return;
  state.benchLoading = true;
  $('#benchStamp').textContent = '抓取中…';
  try {
    const r = await api.benchList({ force });
    state.bench = r;
    if (r.scores) state.benchScores = r.scores;
    renderBench();
  } catch (err) {
    $('#benchStamp').textContent = '抓取失败';
    $('#benchBody').innerHTML = `<div class="feed-empty">抓取失败：${escapeHtml(err && err.message)}</div>`;
  } finally {
    state.benchLoading = false;
  }
}

function fmtCtx(n) {
  if (!n) return '—';
  if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 ? 1 : 0) + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'K';
  return String(n);
}

function priceCell(cny, usd) {
  if (cny === 0 && usd === 0) return '<span style="color:#7ee0a8">免费</span>';
  if (cny < 0) return '按需';
  return `¥${cny} <span style="color:var(--muted-2);font-size:10.5px">$${usd}</span>`;
}

function renderBench() {
  const data = state.bench;
  const body = $('#benchBody');
  if (!data) {
    body.innerHTML = '<div class="feed-empty">正在拉取模型数据…</div>';
    return;
  }
  const models = data.models || [];
  const scores = state.benchScores || {};
  $('#benchStamp').textContent = data.at ? `抓取于 ${stampOf(data.at)}` : '';

  let list = models;
  if (state.benchFree) list = list.filter((m) => m.free);
  if (state.benchQuery) {
    const q = state.benchQuery;
    list = list.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || m.vendor.toLowerCase().includes(q)
    );
  }

  const sort = state.benchSort;
  list = [...list].sort((a, b) => {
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

  const shown = list.slice(0, 250);
  const note = `
    <div class="bench-note">
      <b>这里放的是能真实拉到的客观数据，不是能力评分。</b>
      每百万 token 价格、上下文长度、能力模态来自 OpenRouter 模型目录（${models.length} 个模型，${
    data.at ? escapeHtml(stampOf(data.at)) : '尚未抓取'
  }），人民币按 1 USD ≈ ${data.usdCny || 7.2} 折算。
      能力排名在下面三个榜单里，我不代填分数——取不到就是取不到。
      <div class="bench-links">
        ${BENCH_LINKS.map((l) => `<button class="bench-link" data-url="${escapeAttr(l.url)}">${escapeHtml(l.name)}</button>`).join('')}
      </div>
    </div>`;

  if (data.error) {
    body.innerHTML =
      `<div class="feed-warn">上次抓取失败：${escapeHtml(data.error)}。下面可能是旧数据。</div>` + note +
      (shown.length ? tableHtml(shown, scores) : '<div class="feed-empty">还没有数据</div>');
    wireBench(body);
    return;
  }

  body.innerHTML = note + (shown.length ? tableHtml(shown, scores) : '<div class="feed-empty">没有符合条件的模型</div>');
  wireBench(body);
}

function tableHtml(list, scores) {
  return `<table class="bench-table">
    <thead><tr>
      <th style="width:42%">模型</th>
      <th>上下文</th>
      <th>输入 ¥/M</th>
      <th>输出 ¥/M</th>
      <th style="width:120px">我的评分</th>
    </tr></thead>
    <tbody>
      ${list
        .map((m) => {
          const sc = (scores[m.id] && scores[m.id].score) || 0;
          return `<tr data-id="${escapeAttr(m.id)}">
            <td>
              <div class="bm-name">${escapeHtml(m.name)}${
            m.free ? '<span class="bm-tag free">免费</span>' : ''
          }${m.open ? '<span class="bm-tag open">开源权重</span>' : ''}</div>
              <div class="bm-id">${escapeHtml(m.id)}</div>
            </td>
            <td class="bm-num">${fmtCtx(m.ctx)}</td>
            <td class="bm-num">${priceCell(m.inCny, m.inUsd)}</td>
            <td class="bm-num">${priceCell(m.outCny, m.outUsd)}</td>
            <td><div class="stars" data-id="${escapeAttr(m.id)}">${[1, 2, 3, 4, 5]
            .map((i) => `<span class="star${i <= sc ? ' on' : ''}" data-v="${i}">★</span>`)
            .join('')}</div></td>
          </tr>`;
        })
        .join('')}
    </tbody>
  </table>`;
}

function wireBench(root) {
  root.querySelectorAll('.bench-link').forEach((b) =>
    b.addEventListener('click', () => api.openExternal(b.dataset.url))
  );
  root.querySelectorAll('.stars').forEach((wrap) => {
    wrap.querySelectorAll('.star').forEach((star) => {
      star.addEventListener('click', async () => {
        const id = wrap.dataset.id;
        const v = Number(star.dataset.v);
        const cur = (state.benchScores[id] && state.benchScores[id].score) || 0;
        const next = cur === v ? 0 : v;
        const r = await api.benchRate(id, next);
        if (r && r.ok) {
          state.benchScores = r.scores;
          wrap.querySelectorAll('.star').forEach((s) => s.classList.toggle('on', Number(s.dataset.v) <= next));
          if (state.benchSort === 'rated') renderBench();
        }
      });
    });
  });
}
