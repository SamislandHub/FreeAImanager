import { useEffect, useState } from 'react';
import Modal, { ModalHead } from './Modal.jsx';
import { api, LOGIN_LABEL } from '../lib/api.js';
import { toast } from '../lib/toast.js';
import { hostOf } from '../lib/format.js';

const STATUS_RANK = { anon: 0, maybe: 1, unknown: 2, logged: 3 };
const TABS = [
  ['general', '常规'],
  ['login', '登录状态'],
  ['account', '账号密码'],
  ['proxy', '网络代理'],
  ['backup', '备份迁移'],
];

export default function SettingsModal(props) {
  const { services, settings, meta, proxies, logins, loginMarks, credentials, onClose, updateSettings, toggleTheme, probeAll, probeOne, mark, credSet, credClear, credFill, setServiceProxy } = props;
  const [tab, setTab] = useState('general');

  return (
    <Modal wide onClose={onClose}>
      <ModalHead title="设置" onClose={onClose} />
      <div className="tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={'tab' + (tab === id ? ' on' : '')} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="modal-body">
        {tab === 'general' && <GeneralPane settings={settings} meta={meta} updateSettings={updateSettings} toggleTheme={toggleTheme} />}
        {tab === 'login' && <LoginPane {...{ services, logins, loginMarks, onClose, probeAll, probeOne, mark }} />}
        {tab === 'account' && <AccountPane services={services} credentials={credentials} credSet={credSet} credClear={credClear} credFill={credFill} />}
        {tab === 'proxy' && <ProxyPane services={services} proxies={proxies} setServiceProxy={setServiceProxy} />}
        {tab === 'backup' && <BackupPane />}
      </div>
      <div className="modal-foot">
        <button className="btn primary" onClick={onClose}>
          完成
        </button>
      </div>
    </Modal>
  );
}

function GeneralPane({ settings: s, meta, updateSettings, toggleTheme }) {
  return (
    <div className="pane">
      <div className="settings-section">
        <div className="switch-row">
          <div>
            <div className="label">启动时回到上次的站点</div>
            <div className="desc">关闭后每次启动都停在快捷入口页</div>
          </div>
          <div className={'switch' + (s.restoreLast ? ' on' : '')} onClick={() => updateSettings({ restoreLast: !s.restoreLast })} />
        </div>
        <div className="switch-row">
          <div>
            <div className="label">后台站点自动休眠</div>
            <div className="desc">切走的站点闲置超过设定分钟数后释放内存</div>
          </div>
          <input
            className="num-input"
            type="number"
            min={0}
            max={240}
            value={Number(s.sleepMinutes) || 0}
            onChange={(e) => updateSettings({ sleepMinutes: Math.max(0, Math.min(240, Number(e.target.value) || 0)) })}
          />
        </div>
        <div className="switch-row">
          <div>
            <div className="label">自动填入已保存的账号密码</div>
            <div className="desc">站点停在登录页时自动填表，不会替你点「登录」</div>
          </div>
          <div className={'switch' + (s.autoFill ? ' on' : '')} onClick={() => updateSettings({ autoFill: !s.autoFill })} />
        </div>
        <div className="switch-row">
          <div>
            <div className="label">深色界面</div>
            <div className="desc">关掉切浅色。只影响应用外壳，网页本身由站点自己决定</div>
          </div>
          <div className={'switch' + (s.theme === 'light' ? '' : ' on')} onClick={toggleTheme} />
        </div>
      </div>

      <div className="settings-section">
        <h4>快捷键</h4>
        <div className="kbd-list">
          <div>
            <span>搜索站点</span>
            <kbd>Ctrl K</kbd>
          </div>
          <div>
            <span>收起 / 展开侧栏</span>
            <kbd>Ctrl B</kbd>
          </div>
          <div>
            <span>切换下一个站点</span>
            <kbd>Ctrl Tab</kbd>
          </div>
          <div>
            <span>按序号切换</span>
            <kbd>Ctrl 1-9</kbd>
          </div>
          <div>
            <span>刷新当前页</span>
            <kbd>Ctrl R</kbd>
          </div>
          <div>
            <span>开发者工具</span>
            <kbd>F12</kbd>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <h4>数据</h4>
        <div className="path-row">
          <div className="path-text" title={meta.configPath || ''}>
            {meta.configPath || ''}
          </div>
          <button className="btn" onClick={() => api.command('openUserData')}>
            打开目录
          </button>
        </div>
        <div className="desc" style={{ fontSize: '10.5px', color: 'var(--muted-2)', marginTop: 8 }}>
          所有站点配置、登录会话都保存在本机，不上传任何服务器。
        </div>
      </div>

      <div className="settings-section">
        <div className="desc" style={{ fontSize: '10.5px', color: 'var(--muted-2)' }}>
          FreeAI Manager v{meta.version || '0.1.0'} · Electron {meta.electron || ''} · Chromium {meta.chrome || ''}
        </div>
      </div>
    </div>
  );
}

function LoginPane({ services, logins, loginMarks, onClose, probeAll, probeOne, mark }) {
  const [busy, setBusy] = useState('');

  const rows = [...services].sort((a, b) => {
    const ra = STATUS_RANK[(logins[a.id] || {}).status || 'unknown'];
    const rb = STATUS_RANK[(logins[b.id] || {}).status || 'unknown'];
    return ra - rb || a.name.localeCompare(b.name, 'zh');
  });

  const counts = { logged: 0, maybe: 0, anon: 0, unknown: 0 };
  for (const svc of services) counts[(logins[svc.id] || {}).status || 'unknown'] += 1;

  return (
    <div className="pane">
      <div className="pane-head">
        <div>
          <div className="pane-desc">绿点＝确认检测到登录 Cookie；蓝点＝有会话 Cookie 但无法确定；灰点＝未登录或没登录过。</div>
        </div>
        <button
          className="btn"
          disabled={busy === 'all'}
          onClick={async () => {
            setBusy('all');
            await probeAll();
            setBusy('');
          }}
        >
          {busy === 'all' ? '检测中…' : '全部重新检测'}
        </button>
      </div>
      <div className="login-summary">
        <span className="chip logged">已登录 {counts.logged}</span>
        <span className="chip maybe">可能 {counts.maybe}</span>
        <span className="chip anon">未登录 {counts.anon}</span>
        <span className="chip unknown">未检测 {counts.unknown}</span>
      </div>
      <div className="login-list">
        {!rows.length && <div className="empty-tip">还没有站点</div>}
        {rows.map((svc) => {
          const st = (logins[svc.id] || {}).status || 'unknown';
          const marked = loginMarks && loginMarks[svc.id];
          return (
            <div className="login-row" key={svc.id}>
              <span className="badge" style={{ '--c': svc.color || '#4F6BFF' }}>
                {svc.letter || svc.name.slice(0, 1)}
              </span>
              <div className="login-main">
                <div className="login-name">
                  {svc.name}
                  {marked ? <span className="mark-tag">手动标记</span> : null}
                </div>
                <div className="login-host">{hostOf(svc.url)}</div>
              </div>
              <span className={'chip ' + st}>{LOGIN_LABEL[st] || st}</span>
              <button className="mini-btn" onClick={onClose}>
                打开
              </button>
              <button
                className="mini-btn"
                disabled={busy === svc.id}
                onClick={async () => {
                  setBusy(svc.id);
                  await probeOne(svc.id);
                  setBusy('');
                }}
              >
                {busy === svc.id ? '…' : '检测'}
              </button>
              <button className="mini-btn" onClick={() => mark(svc.id, st === 'logged' ? 'anon' : 'logged')}>
                {st === 'logged' ? '标为未登录' : '标为已登录'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AccountPane({ services, credentials, credSet, credClear, credFill }) {
  const [vals, setVals] = useState({});

  return (
    <div className="pane">
      <div className="pane-head">
        <div>
          <div className="pane-desc">用系统密钥（DPAPI）加密存在本机，只用于填写登录表单，不会替你提交。扫码 / 短信登录的站点用不上这项。</div>
        </div>
      </div>
      <div className="cred-list">
        {services.map((svc) => {
          const cred = credentials[svc.id] || null;
          const v = vals[svc.id] || {};
          return (
            <div className="cred-row" key={svc.id}>
              <div className="cred-head">
                <span className="badge sm" style={{ '--c': svc.color || '#4F6BFF' }}>
                  {svc.letter || svc.name.slice(0, 1)}
                </span>
                <span className="cred-name">{svc.name}</span>
                <span className={'cred-tag' + (cred && cred.hasPass ? ' ok' : '')}>{cred && cred.hasPass ? '已保存' : '未保存'}</span>
              </div>
              <div className="cred-inputs">
                <input
                  className="cred-user"
                  placeholder="账号 / 手机 / 邮箱"
                  spellCheck={false}
                  value={v.user ?? (cred && cred.user) ?? ''}
                  onChange={(e) => setVals((s) => ({ ...s, [svc.id]: { ...v, user: e.target.value } }))}
                />
                <input
                  className="cred-pass"
                  type="password"
                  placeholder={cred && cred.hasPass ? '密码已保存，留空不改' : '密码'}
                  spellCheck={false}
                  value={v.pass ?? ''}
                  onChange={(e) => setVals((s) => ({ ...s, [svc.id]: { ...v, pass: e.target.value } }))}
                />
                <button
                  className="mini-btn"
                  onClick={async () => {
                    await credSet(svc.id, v.user ?? (cred && cred.user) ?? '', v.pass ?? '');
                    setVals((s) => ({ ...s, [svc.id]: { ...v, pass: '' } }));
                    toast('已保存');
                  }}
                >
                  保存
                </button>
                <button className="mini-btn" onClick={() => credFill(svc.id)}>
                  填入当前页
                </button>
                <button
                  className="mini-btn danger"
                  onClick={async () => {
                    await credClear(svc.id);
                    toast('已清除');
                  }}
                >
                  清除
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ProxyPane({ services, proxies, setServiceProxy }) {
  const [k, setK] = useState(null);
  const [subUrl, setSubUrl] = useState('');
  const [nodes, setNodes] = useState([]);
  const [now, setNow] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  const refresh = async () => {
    const st = await api.kernelStatus();
    setK(st);
    setSubUrl((v) => v || (st && st.subUrl) || '');
    return st;
  };

  useEffect(() => {
    refresh().catch(() => {});
  }, []);

  const kid = (k && k.proxyId) || (proxies[0] && proxies[0].id) || '';

  const loadNodes = async () => {
    const r = await api.kernelNodes();
    setNodes((r && r.list) || []);
    setNow((r && r.now) || '');
  };

  useEffect(() => {
    if (k && k.running) loadNodes().catch(() => {});
  }, [k && k.running]);

  const toggleKernel = async () => {
    if (!k) return;
    const running = !!k.running;
    setBusy('kernel');
    await api.kernelSave({ subUrl: subUrl.trim(), port: Number(k.port) || 17890, autoStart: true });
    const r = running ? await api.kernelStop() : await api.kernelStart();
    const st = await api.kernelStatus();
    setK({ ...st, ...r });
    setBusy('');
    if (st && st.lastError) setNote(st.lastError);
  };

  const labelOf = (n) =>
    n.name === '自动选择' ? '自动选择（测速最快）' : n.name === 'DIRECT' ? 'DIRECT（直连）' : `${n.name} · ${n.delay ? n.delay + ' ms' : '未测速'}`;

  const groups = [];
  services.forEach((s) => {
    const g = s.group || '其他';
    if (!groups.includes(g)) groups.push(g);
  });

  if (!k) return <div className="pane">正在读取内核状态…</div>;

  return (
    <div className="pane">
      <div className="settings-section">
        <h4>订阅链接</h4>
        <div className="kn-row">
          <input className="kn-input" placeholder="订阅地址 https://..." value={subUrl} onChange={(e) => setSubUrl(e.target.value)} onBlur={() => api.kernelSave({ subUrl: subUrl.trim(), port: Number(k.port) || 17890, autoStart: true })} />
          <button className="mini-btn" disabled={busy === 'kernel'} onClick={toggleKernel}>
            {busy === 'kernel' ? '处理中…' : k.running ? '停止内核' : '启动内核'}
          </button>
        </div>
        <div className="kn-line">
          <span className={'kn-dot' + (k.running ? ' on' : '')} />
          <span className="kn-state" style={note ? { color: '#ff8b8b' } : undefined}>
            {note || (!k.installed ? '未安装内核文件' : k.running ? `运行中 · 127.0.0.1:${k.port}` : '已停止')}
          </span>
          <button
            className="mini-btn"
            disabled={!k.running}
            onClick={async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              btn.textContent = '测速中…';
              const r = await api.kernelProbe();
              btn.disabled = false;
              btn.textContent = '测延迟';
              setNote(r && r.ok ? `通 · ${r.delay} ms` : `不通：${(r && r.reason) || '未知'}`);
            }}
          >
            测延迟
          </button>
        </div>
        <div className="kn-node-row">
          <select
            value={now}
            disabled={!k.running}
            onChange={async (e) => {
              const name = e.target.value;
              if (!name) return;
              const r = await api.kernelSelect(name);
              setNow(name);
              setNote(r && r.ok ? `已切换到 ${name}` : `切换失败：${(r && r.reason) || '未知'}`);
            }}
          >
            {!k.running && <option value="">内核未运行</option>}
            {k.running && !nodes.length && <option value="">正在读取节点…</option>}
            {nodes.map((n) => (
              <option key={n.name} value={n.name}>
                {labelOf(n)}
              </option>
            ))}
          </select>
          <button
            className="mini-btn"
            disabled={!k.running}
            onClick={async (e) => {
              e.currentTarget.disabled = true;
              await loadNodes();
              e.currentTarget.disabled = false;
            }}
          >
            刷新
          </button>
        </div>
        {k.lastError && <div className="hint" style={{ color: '#ff8b8b' }}>{k.lastError}</div>}
      </div>

      <div className="settings-section">
        <h4>走代理的站点</h4>
        <div className="px-checks">
          {!services.length && <div className="pane-desc">还没有站点。</div>}
          {groups.map((g) => {
            const items = services.filter((s) => (s.group || '其他') === g);
            const on = items.filter((s) => kid && s.proxy === kid).length;
            return (
              <div className="px-group" key={g}>
                <div className="px-group-title">
                  {g}
                  <span className="px-group-count">
                    {on}/{items.length}
                  </span>
                </div>
                <div className="px-group-body">
                  {items.map((s) => (
                    <label className="px-check" key={s.id}>
                      <input type="checkbox" checked={!!(kid && s.proxy === kid)} disabled={!kid} onChange={(e) => setServiceProxy(s.id, e.target.checked ? kid : '')} />
                      <span className="px-check-name">{s.name}</span>
                      <span className="px-check-host">{String(s.url || '').replace(/^https?:\/\//, '').replace(/\/+$/, '')}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function BackupPane() {
  const [out, setOut] = useState('');
  const [inp, setInp] = useState('');
  const [busy, setBusy] = useState('');

  return (
    <div className="pane">
      <div className="pane-head">
        <div>
          <div className="pane-desc">
            把各站点的登录会话（Cookie / LocalStorage / IndexedDB）打包成一个加密文件，换电脑导入即可免去逐个重登。文件里带着解密密钥，等同于明文登录态，别外传。
          </div>
        </div>
      </div>

      <div className="settings-section">
        <h4>导出</h4>
        <p className="pane-desc" style={{ margin: '0 0 10px' }}>
          导出时会先让 Cookie 落盘，并关闭当前打开的站点视图以保证读到最新数据。
        </p>
        <button
          className="btn primary"
          disabled={busy === 'export'}
          onClick={async () => {
            setBusy('export');
            setOut('正在写入备份，站点较多时需要几秒…');
            const res = await api.backupExport();
            setBusy('');
            if (!res || res.canceled) return setOut('');
            if (!res.ok) return setOut(res.reason === 'empty' ? '没有可导出的登录数据（还没登录过任何站点）' : '导出失败：' + (res.reason || '未知错误'));
            setOut(`已导出 ${res.sites} 个站点 / ${res.files} 个文件 / ${(res.size / 1024 / 1024).toFixed(1)} MB`);
            toast('备份已保存');
          }}
        >
          {busy === 'export' ? '导出中…' : '导出登录数据…'}
        </button>
        <div className="bk-status">{out}</div>
      </div>

      <div className="settings-section">
        <h4>导入</h4>
        <p className="pane-desc" style={{ margin: '0 0 10px' }}>
          导入不会立刻覆盖正在运行的分区，而是先暂存，
          <b>下次启动应用时自动生效</b>。导入会覆盖同名站点的登录态。
        </p>
        <button
          className="btn"
          disabled={busy === 'import'}
          onClick={async () => {
            setBusy('import');
            const res = await api.backupImport();
            setBusy('');
            if (!res || res.canceled) return setInp('');
            if (!res.ok) {
              const map = { 'bad-format': '不是本应用导出的备份文件', empty: '备份里没有可导入的站点数据' };
              const r = (res.reason || '').startsWith('decrypt-failed') ? '文件损坏或密钥不匹配' : map[res.reason] || res.reason || '未知错误';
              return setInp('导入失败：' + r);
            }
            setInp(`已暂存 ${res.files} 个文件（来源 ${res.sites} 个站点）。重启应用后生效。`);
            toast('已导入，重启后生效');
          }}
        >
          {busy === 'import' ? '导入中…' : '导入备份…'}
        </button>
        <div className="bk-status">{inp}</div>
      </div>
    </div>
  );
}