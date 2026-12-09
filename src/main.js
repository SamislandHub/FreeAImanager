const { app, BrowserWindow, WebContentsView, ipcMain, shell, Menu, session, clipboard, safeStorage, net, dialog, nativeTheme, protocol } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const DEFAULT_SERVICES = require('./services');
const { DEFAULT_FEEDS, fetchFeed } = require('./feeds');
const { encodeBackup, decodeBackup } = require('./backup');
const kernel = require('./kernel');
const websearch = require('./websearch');

const LOGIN_HINTS = DEFAULT_SERVICES.loginCookieHints || {};

const LOG_FILE = path.join(app.getPath('userData'), 'main.log');
function L(msg) {
  try {
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}
process.on('uncaughtException', (err) => L('uncaught: ' + (err && err.stack)));
process.on('unhandledRejection', (err) => L('unhandled: ' + (err && err.stack)));

// ---------- 全局身份伪装：去掉 UA 里的 Electron 标识，避免海外站点直接判定为“不支持的环境” ----------
const CHROME_MAJOR = process.versions.chrome.split('.')[0];
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
app.userAgentFallback = UA;

const DEFAULT_SETTINGS = {
  restoreLast: true,
  sleepMinutes: 30, // 非活动站点闲置多久后释放（0 = 不释放）
  sidebarWidth: 264,
  autoFill: false, // 打开登录页时是否自动填入已保存的账号密码
  defaultProxy: '', // 站点选了「跟随全局」时用的代理 id，空 = 直连
  theme: 'dark', // dark / light
};

// 内置站点目录版本：升级时把新增的内置站点补进老配置（用户自己删掉的会被补回一次）
const CATALOG_VERSION = 6;

// 本地 API 对话的虚拟站点 id（不创建网页视图，走渲染进程的聊天界面）
const CHAT_ID = '__chat__';
// 全部虚拟页：由渲染进程自己画，不挂 WebContentsView
const VIRTUAL_IDS = new Set([CHAT_ID, '__news__', '__bench__']);
const isVirtual = (id) => VIRTUAL_IDS.has(id);

let win = null;
let currentTheme = 'dark';
/** @type {Map<string, {view: WebContentsView, lastUsed: number}>} */
const views = new Map();
let activeId = null;
let overlayVisible = false;
let layout = { x: 264, y: 48, width: 1000, height: 700 };
let config = {
  services: [],
  settings: { ...DEFAULT_SETTINGS },
  activeId: null,
  zoom: {},
  catalogVersion: 0,
  providers: [],
  loginMarks: {},
  credentials: {},
  proxies: [],
  newsFeeds: [],
  benchScores: {},
};
let saveTimer = null;

// ---------- 配置读写 ----------
function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    config = {
      services: Array.isArray(raw.services) && raw.services.length ? raw.services : clone(DEFAULT_SERVICES),
      settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
      activeId: raw.activeId || null,
      zoom: raw.zoom || {},
      catalogVersion: raw.catalogVersion || 0,
      providers: Array.isArray(raw.providers) ? raw.providers : [],
      loginMarks: raw.loginMarks && typeof raw.loginMarks === 'object' ? raw.loginMarks : {},
      credentials: raw.credentials && typeof raw.credentials === 'object' ? raw.credentials : {},
      proxies: Array.isArray(raw.proxies) ? raw.proxies : [],
      newsFeeds: Array.isArray(raw.newsFeeds) ? raw.newsFeeds : [],
      benchScores: raw.benchScores && typeof raw.benchScores === 'object' ? raw.benchScores : {},
      kernel: { subUrl: '', port: 17890, autoStart: true, ...(raw.kernel || {}) },
    };
  } catch {
    config = {
      services: clone(DEFAULT_SERVICES),
      settings: { ...DEFAULT_SETTINGS },
      activeId: null,
      zoom: {},
      catalogVersion: CATALOG_VERSION,
      providers: [],
      loginMarks: {},
      credentials: {},
      proxies: [],
      newsFeeds: [],
      benchScores: {},
      kernel: { subUrl: '', port: 17890, autoStart: true },
    };
  }
  // 新闻源：老配置没这一项时补内置源；有的话只补新增的内置源，尊重用户关掉的开关
  if (!Array.isArray(config.newsFeeds) || !config.newsFeeds.length) {
    config.newsFeeds = clone(DEFAULT_FEEDS);
  } else {
    const known = new Map(config.newsFeeds.map((f) => [f.id, f]));
    for (const f of DEFAULT_FEEDS) if (!known.has(f.id)) config.newsFeeds.push({ ...f });
  }
  if (!config.benchScores || typeof config.benchScores !== 'object') config.benchScores = {};
  // 补齐字段
  config.services = config.services.map((s) => ({
    group: '对话助手',
    color: '#4F6BFF',
    letter: (s.name || '?').slice(0, 1),
    ...s,
  }));
  if (config.activeId !== CHAT_ID && !isVirtual(config.activeId) && !config.services.some((s) => s.id === config.activeId)) config.activeId = null;
  if ((config.catalogVersion || 0) < CATALOG_VERSION) {
    const ids = new Set(config.services.map((s) => s.id));
    const missing = clone(DEFAULT_SERVICES).filter((s) => !ids.has(s.id));
    if (missing.length) config.services = config.services.concat(missing);
    config.catalogVersion = CATALOG_VERSION;
    saveConfig();
  }

  // 不内置任何供应商：providers 完全由用户在「API 密钥」里自己维护
  if (!Array.isArray(config.providers)) config.providers = [];
  for (const p of config.providers) if (!p.key) p.key = '';

  if (config.activeId !== CHAT_ID && !isVirtual(config.activeId) && !config.services.some((s) => s.id === config.activeId)) config.activeId = null;
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function saveConfig() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(configPath()), { recursive: true });
      fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
    } catch (err) {
      console.error('[config] 保存失败', err);
    }
  }, 200);
}

// ---------- 窗口 ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#0b0d12',
    title: 'FreeAI Manager',
    icon: path.join(__dirname, '..', 'build', 'icon-256.png'),
    titleBarStyle: 'hidden',
    frame: false,
    thickFrame: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 渲染层：优先 React（ui/dist），没有构建产物时回落到旧版原生界面
  if (process.env.FAI_UI === 'dev') {
    win.loadURL('http://localhost:5273/');
  } else if (UI_READY) {
    win.loadURL('app://ui/index.html');
  } else {
    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }
  currentTheme = config.settings.theme === 'light' ? 'light' : 'dark';
  applyNativeTheme(currentTheme);
  win.webContents.on('console-message', (...args) => {
    const d = args[1];
    const msg = typeof d === 'object' && d ? `${d.message} @${d.sourceId}:${d.lineNumber}` : args.slice(1).join(' ');
    L('[renderer] ' + msg);
  });
  win.webContents.on('render-process-gone', (_e, details) => L('[renderer gone] ' + JSON.stringify(details)));
  win.once('ready-to-show', () => {
    win.show();
    applyNativeTheme(currentTheme);
    pushWinState();
  });
  win.webContents.on('did-finish-load', () => pushWinState());
  // Windows 在最大化/还原/重新获得焦点时会重绘标题栏按钮区，这里跟一次，避免白带
  for (const ev of ['maximize', 'unmaximize', 'restore', 'focus']) {
    win.on(ev, () => {
      applyNativeTheme(currentTheme);
      pushWinState();
    });
  }
  win.on('resize', () => {
    if (!win) return;
    const [w, h] = win.getContentSize();
    layout = clampRect(layout, w, h);
    if (activeId && views.has(activeId) && !overlayVisible) views.get(activeId).view.setBounds(layout);
  });
  win.on('closed', () => {
    win = null;
    views.clear();
    activeId = null;
  });
}

// ---------- 深浅色：窗口自绘部分（标题栏上的系统按钮）也要跟着换 ----------
function applyNativeTheme(theme) {
  if (!win || win.isDestroyed()) return;
  const light = theme === 'light';
  // 让站点页面里的 prefers-color-scheme 跟着应用主题走，而不是跟着 Windows 系统设置
  try {
    nativeTheme.themeSource = light ? 'light' : 'dark';
  } catch {}
  try {
    // 无边框窗口不再有系统按钮区，这里只同步背景色
    win.setBackgroundColor(light ? '#fbfcfe' : '#0b0d12');
  } catch {}
}

// ---------- 自绘窗口按钮 ----------
function pushWinState() {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send('win:state', { maximized: win.isMaximized() });
  } catch {}
}

ipcMain.on('win:min', () => {
  if (win && !win.isDestroyed()) win.minimize();
});
ipcMain.on('win:max', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on('win:close', () => {
  if (win && !win.isDestroyed()) win.close();
});

ipcMain.on('ui:theme', (_e, theme) => {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  applyNativeTheme(currentTheme);
});

function clampRect(rect, w, h) {
  const x = Math.max(0, Math.round(rect.x || 0));
  const y = Math.max(0, Math.round(rect.y || 0));
  const width = Math.max(0, Math.min(Math.round(rect.width || 0), w - x));
  const height = Math.max(0, Math.min(Math.round(rect.height || 0), h - y));
  return { x, y, width, height };
}

// ---------- 网络代理 ----------
// service.proxy: '' 直连 / 'default' 跟随全局 / 代理 id
function proxyById(id) {
  return (config.proxies || []).find((p) => p.id === id) || null;
}

/** 把站点解析成实际的代理 id（'' = 直连） */
function resolveProxyId(service) {
  const v = service.proxy;
  if (v === 'default') return config.settings.defaultProxy || '';
  return v || '';
}

function proxyRulesOf(service) {
  const p = proxyById(resolveProxyId(service));
  if (!p || !p.host) return { mode: 'direct' };
  const scheme = p.scheme === 'socks5' ? 'socks5' : 'http';
  return {
    mode: 'fixed_servers',
    proxyRules: `${scheme}://${p.host}:${Number(p.port) || 80}`,
    proxyBypassRules: '<-loopback>',
  };
}

/** 把代理规则写进该站点分区（必须在 loadURL 之前完成，否则首屏走直连） */
function applyProxy(service) {
  const sess = session.fromPartition(partitionOf(service));
  return sess.setProxy(proxyRulesOf(service)).catch((err) => {
    L('[proxy] set failed ' + service.id + ' ' + (err && err.message));
  });
}

/** 代理改了就把视图拆掉重建，比在活着的会话上切代理可靠 */
function recycleView(id) {
  if (!views.has(id)) return;
  const wasActive = id === activeId;
  destroyView(id);
  if (wasActive) switchTo(id);
}

// ---------- 站点视图 ----------
function partitionOf(service) {
  return `persist:svc-${service.id}`;
}

function setupSession(service) {
  const sess = session.fromPartition(partitionOf(service));
  if (sess.__faiConfigured) return sess;
  sess.__faiConfigured = true;
  sess.setUserAgent(UA);
  sess.setPermissionRequestHandler((wc, permission, callback) => {
    const allowed = ['media', 'fullscreen', 'clipboard-sanitized-write', 'notifications', 'clipboard-read', 'display-capture'];
    callback(allowed.includes(permission));
  });
  sess.on('will-download', () => {});
  return sess;
}

function attachWebContents(wc, id) {
  const service = config.services.find((s) => s.id === id);
  const notify = () => sendState(id);

  wc.on('did-start-loading', notify);
  wc.on('did-stop-loading', notify);
  wc.on('did-finish-load', () => {
    notify();
    if (!config.settings.autoFill) return;
    if (!credOf(id)) return;
    let url = '';
    try {
      url = wc.getURL();
    } catch {}
    if (!LOGIN_URL_RE.test(url)) return;
    setTimeout(() => {
      fillCredential(id).catch(() => {});
    }, 900);
  });
  wc.on('did-navigate', notify);
  wc.on('did-navigate-in-page', notify);
  wc.on('page-title-updated', notify);
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      sendState(id, { error: `${desc} (${code})` });
    }
  });

  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 780,
          autoHideMenuBar: true,
          backgroundColor: '#0b0d12',
          webPreferences: {
            partition: partitionOf(service || { id }),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (/^(mailto|tel|weixin|alipays?):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    if (!/^https?:/i.test(url)) {
      event.preventDefault();
      shell.openExternal(url).catch(() => {});
    }
  });

  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = (input.key || '').toLowerCase();

    if (key === 'f5' || (ctrl && key === 'r')) {
      event.preventDefault();
      if (input.shift) wc.reloadIgnoringCache();
      else wc.reload();
      return;
    }
    if (key === 'f12' || (ctrl && input.shift && key === 'i')) {
      event.preventDefault();
      wc.toggleDevTools();
      return;
    }
    if (ctrl && key === 'tab') {
      event.preventDefault();
      cycleService(input.shift ? -1 : 1);
      return;
    }
    if (ctrl && /^[1-9]$/.test(key)) {
      event.preventDefault();
      switchByIndex(Number(key) - 1);
      return;
    }
    if (ctrl && key === 'b') {
      event.preventDefault();
      win?.webContents.send('ui:command', 'toggle-sidebar');
      return;
    }
    if (ctrl && key === 'k') {
      event.preventDefault();
      win?.webContents.send('ui:command', 'focus-search');
    }
  });
}

function createView(service) {
  const view = new WebContentsView({
    webPreferences: {
      partition: partitionOf(service),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  view.setBackgroundColor('#ffffff');

  setupSession(service);
  const wc = view.webContents;
  wc.setUserAgent(UA);
  attachWebContents(wc, service.id);

  const zoom = config.zoom[service.id] || 1;
  wc.setZoomFactor(zoom);

  // 先落代理再开页，避免首屏直连（国外站点首屏直连会直接失败）
  applyProxy(service).then(() => {
    if (wc.isDestroyed()) return;
    wc.loadURL(service.url).catch((err) => console.warn('[load]', service.id, err.message));
  });
  views.set(service.id, { view, lastUsed: Date.now() });
  return view;
}

function ensureView(id) {
  const service = config.services.find((s) => s.id === id);
  if (!service) return null;
  const existing = views.get(id);
  if (existing) {
    existing.lastUsed = Date.now();
    return existing.view;
  }
  return createView(service);
}

function detachActive() {
  if (!win || !activeId || !views.has(activeId)) return;
  try {
    win.contentView.removeChildView(views.get(activeId).view);
  } catch {}
}

function attachActive() {
  if (!win || !activeId || !views.has(activeId) || overlayVisible) return;
  const v = views.get(activeId).view;
  win.contentView.addChildView(v);
  v.setBounds(layout);
  try {
    v.webContents.focus();
  } catch {}
}

function switchTo(id) {
  if (!win) return;
  if (!id) {
    detachActive();
    activeId = null;
    config.activeId = null;
    saveConfig();
    return;
  }
  if (id === CHAT_ID || isVirtual(id)) {
    detachActive();
    activeId = id;
    config.activeId = id;
    saveConfig();
    return;
  }
  if (id === activeId && views.has(id) && !overlayVisible) {
    views.get(id).view.setBounds(layout);
    return;
  }
  const view = ensureView(id);
  if (!view) return;

  detachActive();
  activeId = id;
  config.activeId = id;
  saveConfig();

  if (!overlayVisible) {
    win.contentView.addChildView(view);
    view.setBounds(layout);
    try {
      view.webContents.focus();
    } catch {}
  }
  sendState(id);
}

function cycleService(delta) {
  const list = config.services;
  if (!list.length) return;
  const idx = list.findIndex((s) => s.id === activeId);
  const next = (idx + delta + list.length) % list.length;
  switchTo(list[next].id);
  win?.webContents.send('ui:command', 'sync-active');
}

function switchByIndex(i) {
  const s = config.services[i];
  if (!s) return;
  switchTo(s.id);
  win?.webContents.send('ui:command', 'sync-active');
}

function sendState(id, extra = {}) {
  if (!win || win.isDestroyed()) return;
  const entry = views.get(id);
  if (!entry) return;
  const wc = entry.view.webContents;
  let url = '';
  try {
    url = wc.getURL();
  } catch {}
  win.webContents.send('view:state', {
    id,
    url,
    title: wc.getTitle(),
    loading: wc.isLoading(),
    canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
    canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(),
    zoom: wc.getZoomFactor(),
    ...extra,
  });
}

function destroyView(id) {
  const entry = views.get(id);
  if (!entry) return;
  if (id === activeId) detachActive();
  try {
    win?.contentView.removeChildView(entry.view);
  } catch {}
  try {
    entry.view.webContents.close();
  } catch {}
  views.delete(id);
}

// ---------- API Key 加密存储 ----------
function encryptKey(plain) {
  if (!plain) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(plain).toString('base64');
  } catch {}
  return 'raw:' + plain;
}

function decryptKey(stored) {
  if (!stored) return '';
  if (stored.startsWith('enc:')) {
    try {
      return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    } catch {
      return '';
    }
  }
  if (stored.startsWith('raw:')) return stored.slice(4);
  return stored;
}

// ---------- 登录管理：状态探测 ----------
// 判定优先级：用户手动标记 > 站点的明确 Cookie 规则 > 通用启发式（只敢说“可能”）
const loginCache = new Map();
const GEN_LOGIN_RE = /(^|[._-])(session|sessionid|sess|token|auth|ticket|tgc|jwt|passport|sid|login|userinfo)($|[._-])/i;
const LOGIN_URL_RE = /\/(login|signin|sign-in|passport|sso|authorize|oauth)(\/|\?|#|$)/i;

function serviceById(id) {
  return config.services.find((s) => s.id === id);
}

function rememberLogin(id, status) {
  loginCache.set(id, { status, at: Date.now() });
  return status;
}

async function probeLogin(id) {
  const service = serviceById(id);
  if (!service) return 'unknown';

  const mark = config.loginMarks && config.loginMarks[id];
  if (mark === 'logged' || mark === 'anon') return rememberLogin(id, mark);

  let names = [];
  try {
    const sess = session.fromPartition(partitionOf(service));
    const cookies = await sess.cookies.get({});
    names = cookies.map((c) => c.name);
  } catch {}

  let status;
  const hints = LOGIN_HINTS[id];
  if (Array.isArray(hints) && hints.length) {
    status = hints.some((h) => names.includes(h)) ? 'logged' : 'anon';
  } else {
    status = names.some((n) => GEN_LOGIN_RE.test(n)) ? 'maybe' : 'anon';
  }

  // 当前视图如果停在登录/授权页，无论 Cookie 如何都视为未登录
  const entry = views.get(id);
  if (entry) {
    let url = '';
    try {
      url = entry.view.webContents.getURL();
    } catch {}
    if (LOGIN_URL_RE.test(url)) status = 'anon';
  }

  return rememberLogin(id, status);
}

async function probeAllLogins() {
  const ids = config.services.map((s) => s.id);
  await Promise.all(ids.map((id) => probeLogin(id).catch(() => 'unknown')));
  return snapshotLogins();
}

function snapshotLogins() {
  const out = {};
  for (const s of config.services) {
    const hit = loginCache.get(s.id);
    out[s.id] = { status: hit ? hit.status : 'unknown', at: hit ? hit.at : 0 };
  }
  return out;
}

// ---------- 登录管理：账号凭据 ----------
function credOf(id) {
  return (config.credentials && config.credentials[id]) || null;
}

function publicCred(id) {
  const c = credOf(id);
  return c ? { user: c.user || '', hasPass: !!c.pass } : null;
}

const FILL_SCRIPT = (user, pass) => `(() => {
  const visible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  const setVal = (el, v) => {
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, v); else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll('input')].filter(visible);
  const pw = inputs.find((el) => el.type === 'password');
  if (!pw) return { ok: false, reason: 'no-password-field' };
  const idx = inputs.indexOf(pw);
  let userEl = null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const el = inputs[i];
    if (/^(text|email|tel|number)$/.test(el.type) && !el.value) { userEl = el; break; }
  }
  if (!userEl) {
    userEl = document.querySelector(
      'input[type=email], input[name*=user i], input[name*=phone i], input[name*=account i], input[name*=mobile i],' +
      'input[placeholder*=手机], input[placeholder*=账号], input[placeholder*=邮箱], input[placeholder*=用户]'
    );
  }
  let filledUser = false;
  if (userEl && ${JSON.stringify(user)}) {
    setVal(userEl, ${JSON.stringify(user)});
    filledUser = true;
  }
  if (${JSON.stringify(pass)}) setVal(pw, ${JSON.stringify(pass)});
  pw.focus();
  return { ok: true, filledUser, hasCaptcha: !!document.querySelector('img[src*=captcha i], .captcha, [class*=captcha i]') };
})()`;

async function fillCredential(id) {
  const service = serviceById(id);
  const cred = credOf(id);
  if (!service) return { ok: false, reason: 'no-service' };
  if (!cred || (!cred.user && !cred.pass)) return { ok: false, reason: 'no-credential' };
  const entry = views.get(id) || (ensureView(id) && views.get(id));
  if (!entry) return { ok: false, reason: 'no-view' };
  const pass = decryptKey(cred.pass || '');
  try {
    const res = await entry.view.webContents.executeJavaScript(FILL_SCRIPT(cred.user || '', pass), true);
    return res || { ok: false, reason: 'unknown' };
  } catch (err) {
    return { ok: false, reason: String(err && err.message) };
  }
}

// ---------- 登录管理：会话备份 / 迁移 ----------
const BACKUP_INCLUDE = [
  'Network/Cookies',
  'Network/Cookies-journal',
  'Network/Cookies-wal',
  'Network/Cookies-shm',
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'WebStorage',
  'Preferences',
];
const BACKUP_MAX_FILE = 24 * 1024 * 1024;

function partitionDirOf(id) {
  return path.join(app.getPath('userData'), 'Partitions', 'svc-' + id);
}

function walkDir(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let items = [];
    try {
      items = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of items) {
      const p = path.join(cur, d.name);
      if (d.isDirectory()) stack.push(p);
      else if (d.isFile()) out.push(p);
    }
  }
  return out;
}

function collectPartitionEntries(id, out) {
  const dir = partitionDirOf(id);
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  const push = (abs, rel) => {
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      return;
    }
    if (!st.isFile() || st.size === 0 || st.size > BACKUP_MAX_FILE) return;
    if (/(^|\/)(LOCK|LOG|LOG\.old)$/.test(rel)) return;
    try {
      out.push({ name: `svc-${id}/${rel}`, data: fs.readFileSync(abs) });
      count += 1;
    } catch {}
  };

  for (const rel of BACKUP_INCLUDE) {
    const abs = path.join(dir, rel);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (st.isFile()) {
      push(abs, rel.split(path.sep).join('/'));
    } else if (st.isDirectory()) {
      for (const f of walkDir(abs)) {
        const relName = path.relative(dir, f).split(path.sep).join('/');
        push(f, relName);
      }
    }
  }
  return count;
}

function makeBackupKey() {
  // 密钥随文件走：DPAPI 加密的密钥只在当前 Windows 账户下能解开，换电脑就作废，
  // 那样“迁移”功能等于没有。所以这里直接存原始密钥，安全性靠“文件不外传”来保证。
  const key = crypto.randomBytes(32);
  return { key, blob: 'raw:' + key.toString('base64') };
}

function readBackupKey(blob) {
  if (typeof blob !== 'string') throw new Error('备份头缺少密钥');
  if (blob.startsWith('enc:')) {
    return Buffer.from(safeStorage.decryptString(Buffer.from(blob.slice(4), 'base64')), 'base64');
  }
  if (blob.startsWith('raw:')) return Buffer.from(blob.slice(4), 'base64');
  throw new Error('无法识别的密钥格式');
}

async function exportBackup() {
  if (!win) return { ok: false };
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出登录数据',
    defaultPath: path.join(app.getPath('downloads'), `freeai-login-${stamp}.faibak`),
    filters: [{ name: 'FreeAI 登录备份', extensions: ['faibak'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  // 先把 Cookie 落盘，否则可能读到旧的 SQLite 内容
  for (const s of config.services) {
    try {
      await session.fromPartition(partitionOf(s)).cookies.flushStore();
    } catch {}
  }
  // 正在运行的视图会占着 Cookies 库，先释放
  for (const id of [...views.keys()]) destroyView(id);

  const entries = [];
  let sites = 0;
  for (const s of config.services) {
    const before = entries.length;
    const n = collectPartitionEntries(s.id, entries);
    // 只有真的带 Cookie 的站点才算“有登录态”，否则每个站点都有空目录
    const hasCookie = entries.slice(before).some((e) => e.name === `svc-${s.id}/Network/Cookies`);
    if (n && hasCookie) sites += 1;
  }
  if (!entries.length) return { ok: false, reason: 'empty' };

  const { key, blob } = makeBackupKey();
  const { buffer: file } = encodeBackup(entries, key, blob, { sites });
  fs.writeFileSync(filePath, file);

  // 视图被关掉了，把用户当前站点重新拉起来，别让界面空着
  if (activeId) switchTo(activeId);

  return { ok: true, path: filePath, size: file.length, sites, files: entries.length };
}

function pendingRoot() {
  return path.join(app.getPath('userData'), 'Partitions.pending');
}
function pendingMarker() {
  return path.join(app.getPath('userData'), 'partitions-restore.json');
}

async function importBackup() {
  if (!win) return { ok: false };
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: '导入登录数据',
    properties: ['openFile'],
    filters: [{ name: 'FreeAI 登录备份', extensions: ['faibak'] }],
  });
  if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };

  const buf = fs.readFileSync(filePaths[0]);

  // 头部单独读一次，为了拿到里面包装过的密钥
  let header;
  let entries;
  try {
    if (buf.length < 40 || buf.subarray(0, 8).toString('ascii') !== 'FAIBK001') throw new Error('bad-format');
    const headerLen = buf.readUInt32BE(8);
    header = JSON.parse(buf.subarray(12, 12 + headerLen).toString('utf8'));
    const key = readBackupKey(header.key);
    ({ entries } = decodeBackup(buf, key));
  } catch (err) {
    const msg = String((err && err.message) || err);
    return { ok: false, reason: msg === 'bad-format' ? 'bad-format' : 'decrypt-failed: ' + msg };
  }

  // 不直接覆盖正在使用的分区（Chromium 占着 Cookies 库），先写到暂存目录，下次启动应用
  const root = pendingRoot();
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  let count = 0;
  for (const e of entries) {
    if (!/^svc-[a-zA-Z0-9_-]+\//.test(e.name)) continue;
    const target = path.join(root, ...e.name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.data);
    count += 1;
  }
  if (!count) {
    fs.rmSync(root, { recursive: true, force: true });
    return { ok: false, reason: 'empty' };
  }
  fs.writeFileSync(pendingMarker(), JSON.stringify({ at: Date.now(), files: count, from: header.at || 0 }));
  return { ok: true, files: count, sites: header.sites || 0 };
}

/** 启动时把上一次导入的备份覆盖进分区目录 */
function applyPendingRestore() {
  const root = pendingRoot();
  const marker = pendingMarker();
  if (!fs.existsSync(root) || !fs.existsSync(marker)) return;
  const partitionsRoot = path.join(app.getPath('userData'), 'Partitions');
  let applied = 0;
  try {
    const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const d of dirs) {
      if (!/^svc-[a-zA-Z0-9_-]+$/.test(d.name)) continue;
      const target = path.join(partitionsRoot, d.name);
      fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(partitionsRoot, { recursive: true });
      fs.renameSync(path.join(root, d.name), target);
      applied += 1;
    }
  } catch (err) {
    L('[restore] failed: ' + String(err && err.message));
  }
  try {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(marker, { force: true });
  } catch {}
  L(`[restore] applied ${applied} partitions`);
}

// ---------- IPC ----------
ipcMain.handle('config:get', () => ({
  services: config.services,
  settings: config.settings,
  activeId: config.activeId,
  providers: config.providers.map((p) => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    model: p.model,
    hasKey: !!p.key,
  })),
  credentials: Object.fromEntries(config.services.map((s) => [s.id, publicCred(s.id)])),
  loginMarks: config.loginMarks || {},
  newsFeeds: config.newsFeeds || [],
  benchScores: config.benchScores || {},
  proxies: (config.proxies || []).map((p) => ({ id: p.id, name: p.name, scheme: p.scheme, host: p.host, port: p.port, user: p.user || '', hasPass: !!p.pass })),
  meta: {
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: CHROME_MAJOR,
    userData: app.getPath('userData'),
    configPath: configPath(),
  },
}));

ipcMain.handle('config:set', (_e, patch) => {
  const prevProxy = new Map(config.services.map((s) => [s.id, resolveProxyId(s)]));
  const prevDefault = config.settings.defaultProxy || '';

  if (patch && Array.isArray(patch.services)) {
    config.services = patch.services;
    if (!isVirtual(config.activeId) && !config.services.some((s) => s.id === config.activeId)) {
      const fallback = config.services[0] ? config.services[0].id : null;
      if (fallback) switchTo(fallback);
      else switchTo(null);
    }
  }
  if (patch && patch.settings) {
    const prevTheme = config.settings.theme;
    config.settings = { ...config.settings, ...patch.settings };
    if (config.settings.theme !== prevTheme) {
      currentTheme = config.settings.theme === 'light' ? 'light' : 'dark';
      applyNativeTheme(currentTheme);
    }
  }
  saveConfig();

  // 代理指向变了才重建视图，别的改动（改名、排序）不该打断正在用的页面
  const defaultChanged = (config.settings.defaultProxy || '') !== prevDefault;
  const touched = [];
  for (const s of config.services) {
    const now = resolveProxyId(s);
    const before = prevProxy.get(s.id);
    if (before !== now || (defaultChanged && s.proxy === 'default')) touched.push(s.id);
  }
  for (const id of touched) recycleView(id);
  if (touched.length) win?.webContents.send('ui:command', { type: 'proxy-applied', ids: touched });

  return { ok: true, touched };
});

ipcMain.handle('provider:add', (_e, input) => {
  const p = input || {};
  const name = String(p.name || '').trim();
  const baseUrl = String(p.baseUrl || '').trim();
  if (!name) return { ok: false, error: '名称必填' };
  if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: 'Base URL 要以 http(s):// 开头' };
  let id = String(p.id || '').trim();
  if (!id || config.providers.some((x) => x.id === id)) id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const item = { id, name, baseUrl, model: String(p.model || '').trim(), key: encryptKey(String(p.key || '').trim()) };
  config.providers.push(item);
  saveConfig();
  return { ok: true, provider: { id: item.id, name: item.name, baseUrl: item.baseUrl, model: item.model, hasKey: !!item.key } };
});

ipcMain.handle('provider:remove', (_e, id) => {
  const before = config.providers.length;
  config.providers = config.providers.filter((x) => x.id !== id);
  if (config.providers.length === before) return { ok: false, error: '找不到该供应商' };
  chatAborts.forEach((c, k) => {
    if (k.startsWith(id + ':')) { try { c.abort(); } catch {} }
  });
  saveConfig();
  return { ok: true };
});

ipcMain.handle('provider:update', (_e, patch) => {
  const p = config.providers.find((x) => x.id === patch.id);
  if (!p) return { ok: false };
  if (typeof patch.name === 'string' && patch.name.trim()) p.name = patch.name.trim();
  if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim()) p.baseUrl = patch.baseUrl.trim();
  if (typeof patch.model === 'string') p.model = patch.model.trim();
  saveConfig();
  return { ok: true, provider: { id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model, hasKey: !!p.key } };
});

ipcMain.handle('provider:key', (_e, { id, key }) => {
  const p = config.providers.find((x) => x.id === id);
  if (!p) return { ok: false };
  p.key = encryptKey((key || '').trim());
  saveConfig();
  return { ok: true, hasKey: !!p.key };
});

// ---------- 代理 IPC ----------
ipcMain.handle('proxy:list', () => ({
  proxies: (config.proxies || []).map((p) => ({ id: p.id, name: p.name, scheme: p.scheme, host: p.host, port: p.port, user: p.user || '', hasPass: !!p.pass })),
  defaultProxy: config.settings.defaultProxy || '',
}));

ipcMain.handle('proxy:save', (_e, payload) => {
  const list = Array.isArray(payload && payload.proxies) ? payload.proxies : null;
  if (!list) return { ok: false };
  const seen = new Set();
  config.proxies = list
    .filter((p) => p && p.host)
    .map((p) => {
      let id = typeof p.id === 'string' && p.id ? p.id : 'px' + Math.random().toString(36).slice(2, 8);
      while (seen.has(id)) id += 'x';
      seen.add(id);
      const prev = proxyById(p.id) || {};
      return {
        id,
        name: (p.name || '').trim() || `${p.host}:${p.port}`,
        scheme: p.scheme === 'socks5' ? 'socks5' : 'http',
        host: String(p.host).trim(),
        port: Number(p.port) || 80,
        user: (p.user || '').trim(),
        pass: p.pass ? encryptKey(p.pass) : p.pass === '' ? '' : prev.pass || '',
      };
    });
  if (payload && typeof payload.defaultProxy === 'string') {
    config.settings.defaultProxy = payload.defaultProxy;
  }
  if (config.settings.defaultProxy && !proxyById(config.settings.defaultProxy)) config.settings.defaultProxy = '';
  saveConfig();
  // 代理本身改了（端口/账号），用到它的站点得重建
  for (const s of config.services) if (resolveProxyId(s)) recycleView(s.id);
  return { ok: true, proxies: config.proxies.map((p) => ({ id: p.id, name: p.name, scheme: p.scheme, host: p.host, port: p.port, user: p.user, hasPass: !!p.pass })) };
});

/** 代理连通性测试：用临时会话走同一条规则，请求一个 204 接口 */
ipcMain.handle('proxy:test', async (_e, id) => {
  const p = proxyById(id);
  if (!p) return { ok: false, reason: 'no-proxy' };
  const sess = session.fromPartition('probe-' + Date.now(), { cache: false });
  const scheme = p.scheme === 'socks5' ? 'socks5' : 'http';
  const rules = { mode: 'fixed_servers', proxyRules: `${scheme}://${p.host}:${Number(p.port) || 80}` };
  const t0 = Date.now();
  try {
    await sess.setProxy(rules);
    const status = await new Promise((resolve, reject) => {
      const req = net.request({ method: 'GET', url: 'https://www.gstatic.com/generate_204', session: sess, redirect: 'follow' });
      const timer = setTimeout(() => {
        try {
          req.abort();
        } catch {}
        reject(new Error('timeout'));
      }, 8000);
      req.on('response', (res) => {
        clearTimeout(timer);
        res.on('data', () => {});
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.end();
    });
    return { ok: status >= 200 && status < 400, status, ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err), ms: Date.now() - t0 };
  } finally {
    try {
      await sess.closeAllConnections();
    } catch {}
  }
});

// ---------- 内置代理内核（mihomo）----------
/**
 * 内核线路对用户是隐形的：这里保证配置里始终只有一条指向本机内核的代理，
 * FlClash 时代留下的手填代理会被清掉，站点上残留的「跟随全局」也一并改成内核线路。
 */
function ensureKernelProxy() {
  const port = String((config.kernel && config.kernel.port) || 17890);
  if (!Array.isArray(config.proxies)) config.proxies = [];
  let hit = config.proxies.find((p) => p.host === '127.0.0.1' && String(p.port) === port);
  if (!hit) {
    hit = { id: 'pxk' + Date.now().toString(36), name: '内置内核', scheme: 'http', host: '127.0.0.1', port, user: '', pass: '' };
  }
  config.proxies = [hit];
  if (!config.settings) config.settings = {};
  config.settings.defaultProxy = hit.id;
  for (const s of config.services || []) if (s.proxy === 'default') s.proxy = hit.id;
  saveConfig();
  return hit.id;
}

ipcMain.handle('kernel:status', () => ({
  ...kernel.status(),
  subUrl: (config.kernel && config.kernel.subUrl) || '',
  port: (config.kernel && config.kernel.port) || 17890,
  autoStart: !!(config.kernel && config.kernel.autoStart),
  proxyId: (config.proxies && config.proxies[0] && config.proxies[0].id) || '',
}));

ipcMain.handle('kernel:save', (_e, payload) => {
  const p = payload || {};
  config.kernel = {
    subUrl: typeof p.subUrl === 'string' ? p.subUrl.trim() : '',
    port: Number(p.port) || 17890,
    autoStart: p.autoStart !== false,
  };
  saveConfig();
  ensureKernelProxy();
  return { ok: true, ...config.kernel };
});

ipcMain.handle('kernel:start', async () => {
  const proxyId = ensureKernelProxy();
  const r = await kernel.start(config.kernel || {});
  ensureKernelProxy();
  return { ...r, proxyId, subUrl: (config.kernel && config.kernel.subUrl) || '', port: (config.kernel && config.kernel.port) || 17890 };
});

ipcMain.handle('kernel:stop', () => kernel.stop());
ipcMain.handle('kernel:probe', () => kernel.probe());
ipcMain.handle('kernel:nodes', () => kernel.nodes());
ipcMain.handle('kernel:select', (_e, name) => kernel.select(name));

// ---------- 登录管理 IPC ----------
ipcMain.handle('login:probeAll', async () => ({ states: await probeAllLogins() }));
ipcMain.handle('login:probe', async (_e, id) => ({ id, status: await probeLogin(id) }));
ipcMain.handle('login:mark', (_e, { id, status }) => {
  if (!config.loginMarks) config.loginMarks = {};
  if (status === 'logged' || status === 'anon') config.loginMarks[id] = status;
  else delete config.loginMarks[id];
  saveConfig();
  loginCache.delete(id);
  return { ok: true };
});

ipcMain.handle('cred:get', (_e, id) => ({ cred: publicCred(id) }));
ipcMain.handle('cred:set', (_e, { id, user, pass }) => {
  if (!serviceById(id)) return { ok: false };
  if (!config.credentials) config.credentials = {};
  const prev = config.credentials[id] || {};
  const next = { user: (user || '').trim(), pass: pass ? encryptKey(pass) : prev.pass || '' };
  if (!next.user && !next.pass) delete config.credentials[id];
  else config.credentials[id] = next;
  saveConfig();
  return { ok: true, cred: publicCred(id) };
});
ipcMain.handle('cred:clear', (_e, id) => {
  if (config.credentials && config.credentials[id]) {
    delete config.credentials[id];
    saveConfig();
  }
  return { ok: true };
});
ipcMain.handle('cred:fill', (_e, id) => fillCredential(id));

ipcMain.handle('backup:export', () => exportBackup());
ipcMain.handle('backup:import', () => importBackup());
ipcMain.handle('backup:pending', () => ({
  pending: fs.existsSync(pendingMarker()),
}));

// ---------- AI 新闻（RSS 聚合） ----------
// 主进程抓取：渲染进程受 CORS 限制，而这些源基本都不发 Access-Control-Allow-Origin
const newsCache = { at: 0, items: [], sources: [] };
const NEWS_TTL = 5 * 60 * 1000;
let newsInflight = null;

function activeFeeds() {
  return (config.newsFeeds || []).filter((f) => f && f.enabled !== false && /^https?:\/\//i.test(f.url || ''));
}

async function refreshNews() {
  const feeds = activeFeeds();
  const results = await Promise.all(feeds.map((f) => fetchFeed(f)));
  const seen = new Set();
  const items = [];
  for (const r of results) {
    for (const it of r.items) {
      const key = it.link.replace(/[#?].*$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(it);
    }
  }
  items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  newsCache.at = Date.now();
  newsCache.items = items.slice(0, 150);
  newsCache.sources = results.map((r) => ({
    id: r.feed.id,
    name: r.feed.name,
    ok: r.ok,
    count: r.items.length,
    error: r.error || '',
  }));
  L(`[news] ${newsCache.items.length} 条 / ${feeds.length} 源`);
  return newsCache;
}

ipcMain.handle('news:list', async (_e, opts) => {
  const force = !!(opts && opts.force);
  if (!force && Date.now() - newsCache.at < NEWS_TTL) return { ...newsCache, cached: true };
  if (newsInflight) return newsInflight;
  newsInflight = refreshNews().finally(() => {
    newsInflight = null;
  });
  return newsInflight;
});

ipcMain.handle('news:saveFeeds', (_e, list) => {
  if (!Array.isArray(list)) return { ok: false };
  const seen = new Set();
  config.newsFeeds = list
    .filter((f) => f && /^https?:\/\//i.test(f.url || ''))
    .map((f) => {
      let id = typeof f.id === 'string' && f.id ? f.id : 'fd' + Math.random().toString(36).slice(2, 7);
      while (seen.has(id)) id += 'x';
      seen.add(id);
      let host = f.url;
      try {
        host = new URL(f.url).host.replace(/^www\./, '');
      } catch {}
      return { id, name: (f.name || '').trim() || host, url: String(f.url).trim(), enabled: f.enabled !== false };
    });
  config.newsFeeds = config.newsFeeds.length ? config.newsFeeds : clone(DEFAULT_FEEDS);
  saveConfig();
  newsCache.at = 0;
  return { ok: true, feeds: config.newsFeeds };
});

/** 在应用内开一个阅读窗（复用同一分区，登录态/缓存连续） */
function openReader(url) {
  if (!/^https?:\/\//i.test(url || '')) return { ok: false };
  const rw = new BrowserWindow({
    width: 1120,
    height: 820,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    title: '阅读',
    icon: path.join(__dirname, '..', 'build', 'icon-256.png'),
    webPreferences: {
      partition: 'persist:svc-news',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  rw.webContents.setUserAgent(UA);
  rw.loadURL(url).catch(() => {});
  rw.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:\/\//i.test(u)) openReader(u);
    return { action: 'deny' };
  });
  return { ok: true };
}

ipcMain.handle('news:open', (_e, url) => openReader(url));

// ---------- AI 评测（客观指标 + 我的评分） ----------
// 榜单类站点（LMArena / OpenCompass）在部分网络下取不到，也不该由我编造分数；
// 这里只放能真实拉到的客观指标，外加用户自己的打分，来源和时间都写在界面上。
const BENCH_SRC = 'https://openrouter.ai/api/v1/models';
const BENCH_TTL = 30 * 60 * 1000;
const USD_CNY = 7.2;
const benchCache = { at: 0, models: [], error: '' };
let benchInflight = null;

const round2 = (n) => Math.round(n * 100) / 100;

function normalizeModels(json) {
  const data = (json && json.data) || [];
  const out = [];
  for (const m of data) {
    if (!m || !m.id) continue;
    const p = m.pricing || {};
    const pin = Number(p.prompt) || 0;
    const pout = Number(p.completion) || 0;
    const inUsd = pin * 1e6;
    const outUsd = pout * 1e6;
    out.push({
      id: m.id,
      name: m.name || m.id,
      vendor: String(m.id).split('/')[0],
      ctx: m.context_length || (m.top_provider && m.top_provider.context_length) || 0,
      inUsd: round2(inUsd),
      outUsd: round2(outUsd),
      inCny: round2(inUsd * USD_CNY),
      outCny: round2(outUsd * USD_CNY),
      free: pin === 0 && pout === 0,
      modality: (m.architecture && m.architecture.modality) || '',
      open: !!(m.hugging_face_id || m.is_open_weight),
      created: m.created || 0,
    });
  }
  out.sort((a, b) => b.created - a.created);
  return out;
}

async function refreshBench() {
  let lastErr = null;
  // 这条链路偶尔会 ERR_CONNECTION_CLOSED，重试一次再判失败
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await net.fetch(BENCH_SRC, {
        signal: controller.signal,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      benchCache.models = normalizeModels(json);
      benchCache.at = Date.now();
      benchCache.error = '';
      L(`[bench] ${benchCache.models.length} 个模型`);
      return benchCache;
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    } finally {
      clearTimeout(timer);
    }
  }
  benchCache.error = (lastErr && lastErr.name === 'AbortError' ? '请求超时' : (lastErr && lastErr.message) || String(lastErr)).slice(0, 100);
  L('[bench] 失败 ' + benchCache.error);
  return benchCache;
}

ipcMain.handle('bench:list', async (_e, opts) => {
  const force = !!(opts && opts.force);
  if (!force && benchCache.at && Date.now() - benchCache.at < BENCH_TTL) {
    return { ...benchCache, cached: true, scores: config.benchScores || {}, usdCny: USD_CNY, source: BENCH_SRC };
  }
  if (benchInflight) return benchInflight;
  benchInflight = refreshBench().finally(() => {
    benchInflight = null;
  });
  const r = await benchInflight;
  return { ...r, scores: config.benchScores || {}, usdCny: USD_CNY, source: BENCH_SRC };
});

ipcMain.handle('bench:rate', (_e, { id, score }) => {
  if (!id || typeof id !== 'string') return { ok: false };
  if (!config.benchScores) config.benchScores = {};
  const n = Math.max(0, Math.min(5, Math.round(Number(score) || 0)));
  if (n === 0) delete config.benchScores[id];
  else config.benchScores[id] = { score: n, at: Date.now() };
  saveConfig();
  return { ok: true, scores: config.benchScores };
});

// ---------- 本地 API 对话（流式） ----------
const chatAborts = new Map();

ipcMain.on('chat:send', async (e, payload) => {
  const { reqId, providerId, model, messages } = payload || {};
  const sender = e.sender;
  const send = (data) => {
    if (sender.isDestroyed()) return;
    sender.send('chat:event', { reqId, ...data });
  };

  const provider = config.providers.find((p) => p.id === providerId);
  if (!provider) return send({ type: 'error', message: '找不到该供应商' });

  const key = decryptKey(provider.key);
  if (!key) return send({ type: 'error', message: `还没填 ${provider.name} 的 API Key，点「API 密钥」配置` });

  const controller = new AbortController();
  chatAborts.set(reqId, controller);

  try {
    const url = provider.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const res = await net.fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || provider.model,
        messages,
        stream: true,
        temperature: 0.7,
        ...(provider.body || {}),
      }),
    });

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      return send({ type: 'error', message: `HTTP ${res.status} ${text.slice(0, 400)}` });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;
          try {
            const json = JSON.parse(raw);
            const delta = json.choices?.[0]?.delta?.content ?? json.choices?.[0]?.message?.content ?? '';
            if (delta) send({ type: 'delta', text: delta });
          } catch {}
        }
      }
    }
    send({ type: 'done' });
  } catch (err) {
    if (err && err.name === 'AbortError') send({ type: 'done', aborted: true });
    else send({ type: 'error', message: (err && err.message) || String(err) });
  } finally {
    chatAborts.delete(reqId);
  }
});

ipcMain.on('chat:stop', (_e, reqId) => {
  const c = chatAborts.get(reqId);
  if (c) c.abort();
  const s = searchAborts.get(reqId);
  if (s) s.aborted = true;
});

// ---------------- 搜索引擎 AI 摘要（读搜索结果页上的卡片，不走接口） ----------------
let searchWin = null;
function searchWindow() {
  if (searchWin && !searchWin.isDestroyed()) return searchWin;
  searchWin = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      partition: 'persist:search',
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  return searchWin;
}

/** 每个引擎各自的出站方式：Google 必须过代理，百度和必应直连 */
async function applySearchProxy(engine) {
  const cfg = websearch.ENGINES[engine] || {};
  const sess = session.fromPartition('persist:search');
  if (!cfg.proxy) {
    await sess.setProxy({ mode: 'direct' }).catch(() => {});
    return;
  }
  // 优先跟随全局默认代理，没设就用列表里第一个（通常是内置内核）
  const id = resolveProxyId({ proxy: 'default' }) || ((config.proxies || [])[0] || {}).id || '';
  const p = proxyById(id);
  if (!p || !p.host) throw new Error(`${cfg.name} 需要代理才能访问，但还没有可用的代理节点，先去「代理」里配一个`);
  const scheme = p.scheme === 'socks5' ? 'socks5' : 'http';
  await sess.setProxy({
    mode: 'fixed_servers',
    proxyRules: `${scheme}://${p.host}:${Number(p.port) || 80}`,
    proxyBypassRules: '<-loopback>',
  });
}

const searchAborts = new Map();

ipcMain.on('search:web', async (e, payload) => {
  const { reqId, query, engine } = payload || {};
  const sender = e.sender;
  const send = (data) => {
    if (sender.isDestroyed()) return;
    sender.send('chat:event', { reqId, ...data });
  };
  const flag = { aborted: false };
  searchAborts.set(reqId, flag);
  try {
    await applySearchProxy(engine);
    const res = await websearch.run(searchWindow().webContents, {
      engine,
      query,
      onStatus: (message) => send({ type: 'status', message }),
      shouldStop: () => flag.aborted,
    });
    send({ type: 'replace', text: `${res.text}\n\n---\n\n来源：[${res.engineName}搜索结果](${res.url})` });
    send({ type: 'done' });
  } catch (err) {
    if (err && err.aborted) send({ type: 'done', aborted: true });
    else send({ type: 'error', message: (err && err.message) || String(err) });
  } finally {
    searchAborts.delete(reqId);
  }
});

ipcMain.on('debug:log', (_e, msg) => L('[ui] ' + msg));

ipcMain.handle('view:switch', (_e, id) => {
  switchTo(id || null);
  return { ok: true };
});

ipcMain.on('view:layout', (_e, rect) => {
  if (!win) return;
  const [w, h] = win.getContentSize();
  layout = clampRect(rect || layout, w, h);
  if (activeId && views.has(activeId) && !overlayVisible) views.get(activeId).view.setBounds(layout);
});

ipcMain.on('ui:overlay', (_e, visible) => {
  overlayVisible = !!visible;
  if (overlayVisible) detachActive();
  else attachActive();
});

function navOf(wc) {
  if (wc.navigationHistory) return wc.navigationHistory;
  return {
    canGoBack: () => wc.canGoBack(),
    canGoForward: () => wc.canGoForward(),
    goBack: () => wc.goBack(),
    goForward: () => wc.goForward(),
  };
}

ipcMain.on('view:command', (_e, payload) => {
  const { cmd, value } = payload || {};
  if (cmd === 'openUserData') {
    shell.openPath(app.getPath('userData'));
    return;
  }
  if (cmd === 'moreMenu') {
    showAppMenu();
    return;
  }
  if (!activeId || !views.has(activeId)) return;
  const wc = views.get(activeId).view.webContents;
  const nav = navOf(wc);

  switch (cmd) {
    case 'reload':
      wc.reload();
      break;
    case 'hardReload':
      wc.reloadIgnoringCache();
      break;
    case 'back':
      if (nav.canGoBack()) nav.goBack();
      break;
    case 'forward':
      if (nav.canGoForward()) nav.goForward();
      break;
    case 'home': {
      const s = config.services.find((x) => x.id === activeId);
      if (s) wc.loadURL(s.url).catch(() => {});
      break;
    }
    case 'openExternal': {
      const url = wc.getURL();
      if (/^https?:/i.test(url)) shell.openExternal(url);
      break;
    }
    case 'devtools':
      wc.toggleDevTools();
      break;
    case 'zoom': {
      const current = config.zoom[activeId] || 1;
      let next = Math.round((current + value) * 100) / 100;
      next = Math.min(2, Math.max(0.5, next));
      config.zoom[activeId] = next;
      wc.setZoomFactor(next);
      saveConfig();
      sendState(activeId);
      break;
    }
    case 'resetZoom':
      config.zoom[activeId] = 1;
      wc.setZoomFactor(1);
      saveConfig();
      sendState(activeId);
      break;
  }
});

ipcMain.handle('view:clear-data', async (_e, id) => {
  const service = config.services.find((s) => s.id === id);
  if (!service) return { ok: false };
  const sess = session.fromPartition(partitionOf(service));
  await sess.clearStorageData();
  await sess.clearCache();
  if (views.has(id)) {
    const wc = views.get(id).view.webContents;
    wc.loadURL(service.url).catch(() => {});
  }
  return { ok: true };
});

function showAppMenu() {
  if (!win) return;
  const service = config.services.find((s) => s.id === activeId);
  const wc = activeId && views.has(activeId) ? views.get(activeId).view.webContents : null;
  const menu = Menu.buildFromTemplate([
    { label: '强制重新载入', enabled: !!wc, click: () => wc && wc.reloadIgnoringCache() },
    { label: '开发者工具', enabled: !!wc, click: () => wc && wc.toggleDevTools() },
    { type: 'separator' },
    {
      label: '在系统浏览器打开',
      enabled: !!wc,
      click: () => {
        const u = wc && wc.getURL();
        if (u && /^https?:/i.test(u)) shell.openExternal(u);
      },
    },
    {
      label: '复制当前地址',
      enabled: !!wc,
      click: () => {
        const u = wc && wc.getURL();
        if (u) clipboard.writeText(u);
      },
    },
    { type: 'separator' },
    {
      label: '清除该站点登录数据',
      enabled: !!service,
      click: () => win.webContents.send('ui:command', { type: 'clear-service', id: service.id }),
    },
    { label: '设置…', click: () => win.webContents.send('ui:command', 'open-settings') },
  ]);
  menu.popup({ window: win });
}

ipcMain.on('menu:service', (e, id) => {
  const service = config.services.find((s) => s.id === id);
  if (!service) return;
  const menu = Menu.buildFromTemplate([
    { label: '打开', click: () => { switchTo(id); win?.webContents.send('ui:command', 'sync-active'); } },
    { label: '重新载入', click: () => { const v = ensureView(id); v?.webContents.reload(); } },
    {
      label: '填入已保存的账号密码',
      enabled: !!credOf(id),
      click: async () => {
        const r = await fillCredential(id);
        if (!r || !r.ok) {
          win?.webContents.send('ui:command', { type: 'fill-result', id, ok: false, reason: (r && r.reason) || 'unknown' });
        } else {
          win?.webContents.send('ui:command', {
            type: 'fill-result',
            id,
            ok: true,
            hasCaptcha: !!r.hasCaptcha,
          });
        }
      },
    },
    { type: 'separator' },
    { label: '编辑站点…', click: () => win?.webContents.send('ui:command', { type: 'edit-service', id }) },
    { label: '在系统浏览器打开', click: () => shell.openExternal(service.url) },
    { label: '清除该站点登录数据', click: () => win?.webContents.send('ui:command', { type: 'clear-service', id }) },
    { type: 'separator' },
    { label: '删除站点', click: () => win?.webContents.send('ui:command', { type: 'delete-service', id }) },
  ]);
  menu.popup({ window: BrowserWindow.fromWebContents(e.sender) });
});

ipcMain.handle('shell:open', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
  return { ok: true };
});

// ---------- 生命周期 ----------
// React 前端通过自定义协议加载，否则 file:// 下 ESM 脚本会被 CORS 拦
const UI_DIR = path.join(__dirname, '..', 'ui', 'dist');
const UI_READY = fs.existsSync(path.join(UI_DIR, 'index.html'));
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // 任务栏/开始菜单按这个 ID 归类，图标和通知才认得是同一个应用
    if (process.platform === 'win32') app.setAppUserModelId('com.freeai.manager');

    // app://ui/… → ui/dist 下的静态文件
    if (UI_READY) {
      protocol.handle('app', (req) => {
        const { pathname } = new URL(req.url);
        const filePath = path.join(UI_DIR, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
        if (!filePath.startsWith(UI_DIR)) return new Response('forbidden', { status: 403 });
        return net.fetch(pathToFileURL(filePath).toString());
      });
    }

    Menu.setApplicationMenu(null);
    applyPendingRestore();
    loadConfig();
    ensureKernelProxy();
    createWindow();

    // 内置内核：装了且开了自启就拉起来（没有订阅也能起，只是出口直连）
    if (config.kernel && config.kernel.autoStart !== false && kernel.installed()) {
      kernel.start(config.kernel).then((r) => {
        L('[kernel] autostart ' + JSON.stringify({ ok: r.ok, port: r.port, reason: r.reason || '' }));
      });
    }

    // 闲置站点释放，控制内存
    setInterval(() => {
      const minutes = Number(config.settings.sleepMinutes) || 0;
      if (minutes <= 0) return;
      const now = Date.now();
      for (const [id, entry] of [...views.entries()]) {
        if (id === activeId) continue;
        if (now - entry.lastUsed > minutes * 60000) destroyView(id);
      }
    }, 60000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // 代理需要账号密码时，Chromium 会弹认证；这里按 host:port 匹配已保存的代理凭据
  app.on('login', (event, webContents, details, authInfo, callback) => {
    if (!authInfo || !authInfo.isProxy) return;
    const host = authInfo.host;
    const port = Number(authInfo.port) || 0;
    const hit = (config.proxies || []).find((p) => p.host === host && (Number(p.port) || 80) === port && p.user);
    if (!hit) return;
    event.preventDefault();
    callback(hit.user, decryptKey(hit.pass || ''));
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    clearTimeout(saveTimer);
    try {
      kernel.stop();
    } catch {}
    try {
      fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), 'utf8');
    } catch {}
  });
}

