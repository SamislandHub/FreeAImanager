import { useState } from 'react';
import Modal, { ModalHead } from './Modal.jsx';
import { api } from '../lib/api.js';
import { toast } from '../lib/toast.js';

const EMPTY = { name: '', baseUrl: '', model: '', key: '' };

export default function ApiKeysModal({ providers, onClose, onSaved }) {
  const [list, setList] = useState(() => (providers || []).map((p) => ({ ...p })));
  const [editing, setEditing] = useState(null); // null | 'new' | 供应商 id
  const [form, setForm] = useState(EMPTY);
  const [confirmId, setConfirmId] = useState(null);
  const [saving, setSaving] = useState(false);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const commit = (next) => {
    setList(next);
    onSaved?.(next);
  };

  const startNew = () => {
    setForm(EMPTY);
    setEditing('new');
    setConfirmId(null);
  };

  const startEdit = (p) => {
    setForm({ name: p.name, baseUrl: p.baseUrl, model: p.model || '', key: '' });
    setEditing(p.id);
    setConfirmId(null);
  };

  const saveForm = async () => {
    const name = form.name.trim();
    const baseUrl = form.baseUrl.trim();
    if (!name) return toast('名称必填');
    if (!/^https?:\/\//i.test(baseUrl)) return toast('Base URL 要以 http(s):// 开头');
    setSaving(true);
    try {
      if (editing === 'new') {
        const r = await api.addProvider({ name, baseUrl, model: form.model.trim(), key: form.key.trim() });
        if (!r || !r.ok) {
          setSaving(false);
          return toast((r && r.error) || '添加失败');
        }
        commit([...list, r.provider]);
        toast('已添加');
      } else {
        const r = await api.updateProvider({ id: editing, name, baseUrl, model: form.model.trim() });
        if (!r || !r.ok) {
          setSaving(false);
          return toast('保存失败');
        }
        let item = list.find((x) => x.id === editing);
        item = { ...item, ...r.provider };
        if (form.key.trim()) {
          const r2 = await api.setProviderKey(editing, form.key.trim());
          if (r2 && r2.hasKey) item = { ...item, hasKey: true };
        }
        commit(list.map((x) => (x.id === editing ? item : x)));
        toast('已保存');
      }
      setEditing(null);
      setForm(EMPTY);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (p) => {
    const r = await api.removeProvider(p.id);
    if (!r || !r.ok) return toast((r && r.error) || '删除失败');
    commit(list.filter((x) => x.id !== p.id));
    setConfirmId(null);
    toast(`已删除 ${p.name}`);
  };

  const copy = async (p) => {
    const text = (p.baseUrl || '').replace(/\/+$/, '') + (p.model ? `  ${p.model}` : '');
    try {
      await navigator.clipboard.writeText(text);
      toast('Base URL 与模型已复制');
    } catch {
      toast(text);
    }
  };

  return (
    <Modal onClose={onClose}>
      <ModalHead title="API 密钥" onClose={onClose} />
      <div className="modal-body">
        <p className="prov-tip">Key 只保存在本机，使用系统密钥加密（Windows DPAPI）。一个配置点就是一个供应商，可随时增删改。</p>

        {editing ? (
          <div className="ak-form">
            <label className="ak-field">
              <span>名称</span>
              <input type="text" value={form.name} placeholder="例如 智谱开放平台" spellCheck={false} onChange={(e) => set('name', e.target.value)} />
            </label>
            <label className="ak-field">
              <span>Base URL</span>
              <input type="text" value={form.baseUrl} placeholder="https://open.bigmodel.cn/api/paas/v4" spellCheck={false} onChange={(e) => set('baseUrl', e.target.value)} />
            </label>
            <label className="ak-field">
              <span>默认模型</span>
              <input type="text" value={form.model} placeholder="glm-4.7-flash" spellCheck={false} onChange={(e) => set('model', e.target.value)} />
            </label>
            <label className="ak-field">
              <span>API Key</span>
              <input
                type="password"
                value={form.key}
                placeholder={editing === 'new' ? '粘贴 API Key' : '已保存，留空不改'}
                spellCheck={false}
                onChange={(e) => set('key', e.target.value)}
              />
            </label>
            <div className="ak-form-foot">
              <button
                className="btn"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY);
                }}
              >
                取消
              </button>
              <button className="btn primary" disabled={saving} onClick={saveForm}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="ak-list">
              {list.length === 0 && <div className="ak-empty">还没有供应商，点下面的「＋ 添加」建一个。</div>}
              {list.map((p) => (
                <div className="ak-row" key={p.id}>
                  <div className="ak-main">
                    <div className="ak-title">
                      <b>{p.name}</b>
                      <span className={'prov-tag' + (p.hasKey ? ' ok' : '')}>{p.hasKey ? '已配置' : '未配置'}</span>
                    </div>
                    <div className="ak-meta" title={p.baseUrl}>
                      {p.baseUrl}
                      {p.model ? ` · ${p.model}` : ''}
                    </div>
                  </div>
                  {confirmId === p.id ? (
                    <div className="ak-actions">
                      <button className="ak-del" onClick={() => remove(p)}>
                        确认删除
                      </button>
                      <button className="ak-link" onClick={() => setConfirmId(null)}>
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="ak-actions">
                      <button className="ak-link" title="复制 Base URL 与模型" onClick={() => copy(p)}>
                        复制
                      </button>
                      <button className="ak-link" onClick={() => startEdit(p)}>
                        编辑
                      </button>
                      <button className="ak-link danger" onClick={() => setConfirmId(p.id)}>
                        删除
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <button className="ak-add" onClick={startNew}>
              ＋ 添加供应商
            </button>
          </>
        )}
      </div>
      <div className="modal-foot split">
        {editing ? (
          <span className="ak-hint">{editing === 'new' ? '新建供应商' : '编辑供应商'}</span>
        ) : (
          <button className="btn" onClick={startNew}>
            ＋ 添加
          </button>
        )}
        <button className="btn primary" onClick={onClose}>
          完成
        </button>
      </div>
    </Modal>
  );
}