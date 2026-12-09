import { useState } from 'react';
import Modal, { ModalHead } from './Modal.jsx';
import { api } from '../lib/api.js';
import { toast } from '../lib/toast.js';

export default function NewsFeedsModal({ feeds, onClose, onSaved }) {
  const [rows, setRows] = useState(() => feeds.map((f) => ({ ...f })));
  const [saving, setSaving] = useState(false);

  const patch = (i, k, v) => setRows((list) => list.map((r, idx) => (idx === i ? { ...r, [k]: v } : r)));

  const save = async () => {
    const feedsOut = rows
      .map((r) => ({ id: r.id || '', name: (r.name || '').trim(), url: (r.url || '').trim(), enabled: r.enabled !== false }))
      .filter((f) => f.url);
    setSaving(true);
    const r = await api.newsSaveFeeds(feedsOut);
    setSaving(false);
    if (r && r.ok) {
      onSaved(r.feeds);
      toast('已保存，正在重新抓取');
      onClose();
    } else {
      toast('保存失败');
    }
  };

  return (
    <Modal wide onClose={onClose}>
      <ModalHead title="新闻源" onClose={onClose} />
      <div className="modal-body">
        <p className="hint" style={{ margin: '0 0 10px' }}>
          支持 RSS / Atom。勾上的才抓。国内能直连的源不多，加之前可以先点开看看。
        </p>
        <div>
          {rows.map((f, i) => (
            <div className="cred-row fd-row" key={i}>
              <input type="checkbox" className="fd-on" checked={f.enabled !== false} onChange={(e) => patch(i, 'enabled', e.target.checked)} />
              <input className="fd-name" value={f.name || ''} placeholder="名称" onChange={(e) => patch(i, 'name', e.target.value)} />
              <input className="fd-url" value={f.url || ''} placeholder="RSS 地址" onChange={(e) => patch(i, 'url', e.target.value)} />
              <button className="btn" onClick={() => setRows((list) => list.filter((_x, idx) => idx !== i))}>
                删除
              </button>
            </div>
          ))}
        </div>
        <button className="btn" style={{ marginTop: 8 }} onClick={() => setRows((list) => [...list, { id: '', name: '', url: '', enabled: true }])}>
          + 添加源
        </button>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          取消
        </button>
        <button className="btn primary" disabled={saving} onClick={save}>
          保存并刷新
        </button>
      </div>
    </Modal>
  );
}