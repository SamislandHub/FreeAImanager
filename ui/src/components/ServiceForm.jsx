import { useState } from 'react';
import Modal, { ModalHead } from './Modal.jsx';
import { toast } from '../lib/toast.js';

export default function ServiceForm({ service, services, proxies, onClose, onSave }) {
  const groups = [...new Set(services.map((s) => s.group).filter(Boolean))];
  const [name, setName] = useState(service?.name || '');
  const [url, setUrl] = useState(service?.url || '');
  const [group, setGroup] = useState(service?.group || groups[0] || '对话助手');
  const [proxy, setProxy] = useState(service?.proxy || '');
  const [color, setColor] = useState(service?.color || '#4F6BFF');
  const [letter, setLetter] = useState(service?.letter || '');

  const save = () => {
    const vName = name.trim();
    let vUrl = url.trim();
    if (!vName) return toast('请填写名称');
    if (!vUrl) return toast('请填写网址');
    if (!/^https?:\/\//i.test(vUrl)) vUrl = 'https://' + vUrl;
    try {
      new URL(vUrl);
    } catch {
      return toast('网址格式不正确');
    }
    onSave({
      id: service?.id,
      name: vName,
      url: vUrl,
      group: group.trim() || '对话助手',
      color,
      letter: letter.trim() || vName.slice(0, 1),
      proxy,
    });
  };

  return (
    <Modal onClose={onClose}>
      <ModalHead title={service ? '编辑站点' : '添加站点'} onClose={onClose} />
      <div className="modal-body">
        <div className="field">
          <label>名称</label>
          <input type="text" placeholder="例如：DeepSeek" value={name} autoFocus onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </div>
        <div className="field">
          <label>网址</label>
          <input type="text" placeholder="https://chat.deepseek.com/" value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="hint">必须是可以直接打开网页版对话的地址，可省略 https://</div>
        </div>
        <div className="field">
          <label>分组</label>
          <input type="text" list="group-list" value={group} onChange={(e) => setGroup(e.target.value)} />
          <datalist id="group-list">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label>网络代理</label>
          <select value={proxy} onChange={(e) => setProxy(e.target.value)}>
            <option value="">直连</option>
            <option value={(proxies[0] && proxies[0].id) || 'default'}>走内置代理</option>
          </select>
        </div>
        <div className="field">
          <label>标识色与字母</label>
          <div className="color-row">
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            <input type="text" maxLength={2} style={{ width: 64, textAlign: 'center' }} value={letter} placeholder="首字" onChange={(e) => setLetter(e.target.value)} />
            <span style={{ fontSize: '10.5px', color: 'var(--muted-2)' }}>留空自动取名称首字</span>
          </div>
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          取消
        </button>
        <button className="btn primary" onClick={save}>
          {service ? '保存' : '添加'}
        </button>
      </div>
    </Modal>
  );
}