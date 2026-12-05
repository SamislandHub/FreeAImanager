// 内置代理内核：把 mihomo（Clash Meta）作为子进程跑起来，只服务本应用的会话。
// 不碰系统代理、不做 TUN、不需要管理员权限。
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const { spawn } = require('node:child_process');

const EXE_NAME = process.platform === 'win32' ? 'mihomo.exe' : 'mihomo';

/** 内核可执行文件候选位置：优先 C 盘（F 盘不能执行新写入的 exe） */
function exeCandidates() {
  const out = [];
  if (process.env.LOCALAPPDATA) out.push(path.join(process.env.LOCALAPPDATA, 'FreeAI-Manager', 'core', EXE_NAME));
  out.push(path.join(app.getPath('userData'), 'core', EXE_NAME));
  out.push(path.join(__dirname, '..', 'build', 'core', EXE_NAME));
  return out;
}

function exePath() {
  for (const p of exeCandidates()) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return exeCandidates()[0];
}

function installed() {
  try {
    return fs.existsSync(exePath());
  } catch {
    return false;
  }
}

function workDir() {
  const d = path.join(app.getPath('userData'), 'kernel');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function tcpOpen(port, host = '127.0.0.1', timeout = 700) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const fin = (ok) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeout);
    s.once('connect', () => fin(true));
    s.once('timeout', () => fin(false));
    s.once('error', () => fin(false));
    s.connect(port, host);
  });
}

/** 生成内核配置。有订阅就走 proxy-providers 让内核自己拉节点，不在这里解析订阅。 */
function buildConfig(opts) {
  const { subUrl, mixedPort, ctrlPort, secret } = opts;
  const lines = [
    'log-level: warning',
    'mode: rule',
    'ipv6: false',
    `mixed-port: ${mixedPort}`,
    'allow-lan: false',
    'bind-address: 127.0.0.1',
    `external-controller: 127.0.0.1:${ctrlPort}`,
    `secret: "${secret}"`,
    'geodata-mode: false',
    'geo-auto-update: false',
    // 手工选的节点记到 cache 里，下次启动还是这条
    'store-selected: true',
  ];
  if (subUrl) {
    lines.push(
      'proxy-providers:',
      '  sub:',
      '    type: http',
      `    url: "${subUrl.replace(/"/g, '\\"')}"`,
      '    interval: 3600',
      '    path: ./providers/sub.yaml',
      '    health-check:',
      '      enable: true',
      '      url: https://www.gstatic.com/generate_204',
      '      interval: 300',
      'proxy-groups:',
      '  - name: PROXY',
      '    type: select',
      '    proxies:',
      '      - 自动选择',
      '      - DIRECT',
      '    use:',
      '      - sub',
      // 订阅里的节点名字乱七八糟（"剩余流量：44.14 GB" 这种），默认交给测速组自动挑最快的一个
      '  - name: 自动选择',
      '    type: url-test',
      '    use:',
      '      - sub',
      '    url: https://www.gstatic.com/generate_204',
      '    interval: 300',
      '    tolerance: 50',
      'rules:',
      '  - MATCH,PROXY'
    );
  } else {
    // 没有订阅时也起得来：直连出口，用来验证端口和内核本身是否正常
    lines.push('proxies: []', 'proxy-groups:', '  - name: PROXY', '    type: select', '    proxies:', '      - DIRECT', 'rules:', '  - MATCH,DIRECT');
  }
  return lines.join('\n') + '\n';
}

let child = null;
let state = {
  running: false,
  port: 0,
  ctrlPort: 0,
  startedAt: 0,
  lastError: '',
  autoRestarts: 0,
};
let opts_ref = { subUrl: '', port: 17890 };
let stopping = false;

function status() {
  return {
    installed: installed(),
    exe: exePath(),
    running: state.running,
    port: state.port,
    startedAt: state.startedAt,
    lastError: state.lastError,
  };
}

async function start(config) {
  opts_ref = { subUrl: (config && config.subUrl) || '', port: Number((config && config.port) || 17890) };
  if (state.running) return { ok: true, ...status() };
  if (!installed()) return { ok: false, reason: 'no-kernel', ...status() };

  const dir = workDir();
  const mixedPort = opts_ref.port;
  // 端口已经有人听：多半是上次被强杀留下的孤儿内核，先给个明确提示，不硬抢
  if (await tcpOpen(mixedPort)) {
    state.lastError = `端口 ${mixedPort} 已被占用（可能是上次残留的内核），换个端口或先去任务管理器结束 mihomo.exe`;
    return { ok: false, reason: 'port-busy', ...status() };
  }
  const ctrlPort = mixedPort + 1;
  const secret = Math.random().toString(36).slice(2, 12);
  const cfgPath = path.join(dir, 'config.yaml');
  fs.writeFileSync(cfgPath, buildConfig({ subUrl: opts_ref.subUrl, mixedPort, ctrlPort, secret }), 'utf8');

  stopping = false;
  const logPath = path.join(dir, 'kernel.log');
  let out = null;
  try {
    out = fs.openSync(logPath, 'a');
  } catch {}
  try {
    child = spawn(exePath(), ['-d', dir, '-f', cfgPath], {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', out != null ? out : 'ignore', out != null ? out : 'ignore'],
    });
  } catch (err) {
    state.lastError = '启动失败：' + (err && err.message);
    if (out != null) try { fs.closeSync(out); } catch {}
    return { ok: false, reason: 'spawn', ...status() };
  }

  child.on('exit', (code) => {
    const wasRunning = state.running;
    state.running = false;
    child = null;
    if (out != null) try { fs.closeSync(out); } catch {}
    if (!stopping && wasRunning && state.autoRestarts < 3) {
      state.autoRestarts += 1;
      state.lastError = `内核意外退出（code ${code}），第 ${state.autoRestarts} 次自动重启`;
      setTimeout(() => {
        start(opts_ref);
      }, 1500);
    }
  });

  // 等端口真的开起来再算成功
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    if (await tcpOpen(mixedPort)) {
      state = { running: true, port: mixedPort, ctrlPort, secret, startedAt: Date.now(), lastError: '', autoRestarts: 0 };
      return { ok: true, ...status() };
    }
    if (!child) break;
  }
  state.lastError = '内核起来了但端口没通，看 kernel.log';
  stop();
  return { ok: false, reason: 'port-timeout', ...status() };
}

async function stop() {
  stopping = true;
  const port = state.port;
  if (child) {
    const c = child;
    try {
      c.kill();
    } catch {}
    child = null;
  }
  state.running = false;
  // 等端口真的放掉再返回，避免「刚停就启动」撞到端口占用
  if (port) {
    for (let i = 0; i < 12; i += 1) {
      if (!(await tcpOpen(port, '127.0.0.1', 200))) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  state.port = 0;
  return status();
}

/** 用内核的控制器接口测一次延迟；顺带验证代理链路真的通 */
function probe(timeout = 6000) {
  return new Promise((resolve) => {
    if (!state.running) return resolve({ ok: false, reason: 'not-running' });
    const url = `http://127.0.0.1:${state.ctrlPort}/proxies/PROXY/delay?timeout=5000&url=https://www.gstatic.com/generate_204`;
    const req = require('node:http').get(url, { timeout, headers: { Authorization: `Bearer ${state.secret || ''}` } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          resolve({ ok: res.statusCode === 200 && typeof j.delay === 'number', delay: j.delay, reason: j.message || '' });
        } catch {
          resolve({ ok: false, reason: 'bad-response' });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, reason: 'timeout' });
    });
    req.on('error', (e) => resolve({ ok: false, reason: e.message }));
  });
}

/** 打内核控制器接口的通用小工具 */
function ctrl(method, pathname, body, timeout = 8000) {
  return new Promise((resolve) => {
    if (!state.running) return resolve({ ok: false, reason: 'not-running' });
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = require('node:http').request(
      {
        host: '127.0.0.1',
        port: state.ctrlPort,
        path: pathname,
        method,
        timeout,
        headers: Object.assign(
          { Authorization: `Bearer ${state.secret || ''}` },
          payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}
        ),
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, code: res.statusCode, json, text });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, reason: 'timeout' });
    });
    req.on('error', (e) => resolve({ ok: false, reason: e.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 节点列表：给界面手工选节点用。带每条节点最近一次测速的延迟 */
async function nodes() {
  if (!state.running) return { ok: false, reason: 'not-running', now: '', list: [] };
  const g = await ctrl('GET', '/proxies/PROXY');
  if (!g.ok || !g.json) return { ok: false, reason: g.reason || 'ctrl-fail', now: '', list: [] };

  const delays = {};
  const p = await ctrl('GET', '/providers/proxies/sub');
  const arr = p.ok && p.json && Array.isArray(p.json.proxies) ? p.json.proxies : [];
  arr.forEach((n) => {
    const h = Array.isArray(n.history) && n.history.length ? n.history[n.history.length - 1] : null;
    if (h && typeof h.delay === 'number') delays[n.name] = h.delay;
  });

  const all = Array.isArray(g.json.all) ? g.json.all : [];
  const list = all.map((name) => ({ name, delay: delays[name] || 0 }));
  // 第一条固定是自动测速组，其余按延迟从快到慢排，没测到过延迟的沉到最后
  list.sort((a, b) => {
    if (a.name === '自动选择') return -1;
    if (b.name === '自动选择') return 1;
    if (a.name === 'DIRECT') return -1;
    if (b.name === 'DIRECT') return 1;
    const da = a.delay || 99999;
    const db = b.delay || 99999;
    return da - db;
  });
  return { ok: true, now: g.json.now || '', list };
}

/** 手工切换到某个节点（组名固定是 PROXY） */
async function select(name) {
  if (!state.running) return { ok: false, reason: 'not-running' };
  if (!name) return { ok: false, reason: 'empty' };
  const r = await ctrl('PUT', '/proxies/PROXY', { name });
  return { ok: r.ok, reason: r.ok ? '' : r.text || r.reason || `http-${r.code}` };
}

module.exports = { installed, exePath, workDir, status, start, stop, probe, nodes, select };