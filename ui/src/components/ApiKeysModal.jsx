import { useState } from 'react';
import Modal, { ModalHead } from './Modal.jsx';
import { api } from '../lib/api.js';
import { toast } from '../lib/toast.js';

export default function ApiKeysModal({ providers, onClose, onSaved }) {
  const [rows, setRows] = useState(() => providers.map((p) => ({ ...p, key: '' })));
  const [saving, setSaving] = useState(false);

  const patch = (id, k, v) => setRows((list) => list.map((r) => (r.id === id ? { ...r, [k]: v } : r)));

  const save = async () => {
    setSaving(true);
    const next = rows.map((r) => ({ ...r }));
    for (const r of rows) {
      const res = await api.updateProvider({ id: r.id, baseUrl: r.baseUrl.trim(), model: r.model.trim() });
      if (res && res.provider) Object.assign(next.find((x) => x.id === r.id), res.provider);
      if (r.key.trim()) {
        const r2 = await api.setProviderKey(r.id, r.key.trim());
        if (r2 && r2.hasKey) next.find((x) => x.id === r.id).hasKey = true;
      }
    }
    setSaving(false);
    onSaved(next.map(({ key, ...rest }) => rest));
    toast('已保存');
    onClose();
  };

  return (
    <Modal wide onClose={onClose}>
      <ModalHead title="API 密钥" onClose={onClose} />
      <div className="modal-body">
        <p className="prov-tip">Key 只保存在本机，使用系统密钥加密（Windows DPAPI）。填完可以先在聊天框里发一句话验证余额。</p>
        <div className="prov-list">
          {rows.map((p) => (
            <div className="prov" key={p.id}>
              <div className="prov-head">
                <b>{p.name}</b>
                <span className={'prov-tag' + (p.hasKey ? ' ok' : '')}>{p.hasKey ? '已配置' : '未配置'}</span>
              </div>
              <div className="prov-line">
                <input className="prov-url" type="text" value={p.baseUrl} placeholder="Base URL" spellCheck={false} onChange={(e) => patch(p.id, 'baseUrl', e.target.value)} />
              </div>
              <div className="prov-line">
                <input className="prov-model" type="text" value={p.model} placeholder="默认模型 ID" spellCheck={false} onChange={(e) => patch(p.id, 'model', e.target.value)} />
                <input
                  className="prov-key"
                  type="password"
                  placeholder={p.hasKey ? 'Key 已保存，留空不改' : '粘贴 API Key'}
                  spellCheck={false}
                  value={p.key}
                  onChange={(e) => patch(p.id, 'key', e.target.value)}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          取消
        </button>
        <button className="btn primary" disabled={saving} onClick={save}>
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </Modal>
  );
}