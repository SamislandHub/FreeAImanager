export default function Placeholder({ hidden, services, onActivate }) {
  return (
    <div className="placeholder" hidden={hidden}>
      <div className="ph-inner">
        <div className="ph-kicker">FREE · FAST · LOCAL</div>
        <h1>所有 AI，一个入口</h1>
        <p>左侧选一个站点，登录一次就会记住。所有网页都在本地独立会话中运行，互不干扰。</p>
        <div className="ph-grid">
          {services.slice(0, 12).map((s) => (
            <button key={s.id} className="ph-card" onClick={() => onActivate(s.id)}>
              <span className="badge" style={{ '--c': s.color || '#4F6BFF' }}>
                {s.letter || s.name.slice(0, 1)}
              </span>
              <span className="name">{s.name}</span>
            </button>
          ))}
        </div>
        <div className="ph-tip">快捷键：Ctrl+K 搜索 · Ctrl+B 收起侧栏 · Ctrl+Tab 切换站点 · Ctrl+R 刷新</div>
      </div>
    </div>
  );
}