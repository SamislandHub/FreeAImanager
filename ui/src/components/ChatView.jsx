import { useEffect, useRef, useState, memo, lazy, Suspense } from 'react';
import { IconSend, IconStop, IconCaret } from './icons.jsx';
import { api, availableProviders, providerGroups, CHAT_ID, LOGIN_LABEL } from '../lib/api.js';
import { mdToHtml, escapeHtml } from '../lib/md.js';
import { toast } from '../lib/toast.js';
import { filesToDataUrls, toApiMessage } from '../lib/image.js';
import { IconPlus } from './icons.jsx';

// 流式渲染器（streamdown）单独打包，首屏不加载，第一条 AI 回复时才拉取
const Markdown = lazy(() => import('./Markdown.jsx'));

function MdFallback({ text }) {
  return (
    <div className="md">
      <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</div>
    </div>
  );
}

const MSG_KEY = 'fai.chat.messages';
const PROV_KEY = 'fai.chat.provider';
const MAX_IMAGES = 4;

function persistMessages(list) {
  const cap = list.slice(-80);
  try {
    localStorage.setItem(MSG_KEY, JSON.stringify(cap));
    return;
  } catch {}
  // 图片撑爆额度：只保留最后一条消息的图片，其余剥掉再存
  const slim = cap.map((m, i) => (m.images && i < cap.length - 1 ? { ...m, images: [] } : m));
  try {
    localStorage.setItem(MSG_KEY, JSON.stringify(slim));
  } catch {}
}

const Message = memo(function Message({ m, providerName, modelName }) {
  if (m.role === 'user') {
    return (
      <div className="msg user">
        <div className="body">
          {Array.isArray(m.images) && m.images.length > 0 && (
            <div className={'msg-imgs n' + Math.min(3, m.images.length)}>
              {m.images.map((src, i) => (
                <img key={i} src={src} alt="" />
              ))}
            </div>
          )}
          {m.content ? (
            <div className="md" dangerouslySetInnerHTML={{ __html: escapeHtml(m.content).replace(/\n/g, '<br>') }} />
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className="msg assistant">
      <div className="avatar">AI</div>
      <div className="body">
        <div className="who">
          {providerName || 'AI'}
          {modelName ? <span className="who-model">{modelName}</span> : null}
        </div>
        <Suspense fallback={<MdFallback text={m.content} />}>
          <Markdown text={m.content} />
        </Suspense>
      </div>
    </div>
  );
});

export default function ChatView({ hidden, providers, providerId, setProviderId, model, setModel, onOpenKeys, onInfo }) {
  const [messages, setMessages] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(MSG_KEY) || '[]');
    } catch {
      return [];
    }
  });
  const [acc, setAcc] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [stateText, setStateText] = useState('');
  const [err, setErr] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [imgs, setImgs] = useState([]);
  const [imgBusy, setImgBusy] = useState(false);

  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const pickerRef = useRef(null);
  const fileRef = useRef(null);
  const reqRef = useRef(null);
  const accRef = useRef('');
  const srcRef = useRef(null);
  const [srcLive, setSrcLive] = useState(null);

  const list = availableProviders(providers);
  const current = list.find((p) => p.id === providerId) || list[0] || null;
  const groups = providerGroups(providers).filter((g) => g.items.length);
  const flat = groups.flatMap((g) => g.items);

  useEffect(() => {
    onInfo?.(current);
  }, [current?.id, current?.name, model, providers]);

  // 未配置 Key / 失配时自动回退到第一个可用来源
  useEffect(() => {
    if (current && current.id !== providerId) {
      setProviderId(current.id);
      try {
        localStorage.setItem(PROV_KEY, current.id);
      } catch {}
    }
  }, [current?.id, providerId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, acc]);

  useEffect(() => {
    api.onChatEvent?.((d) => {
      if (!d || d.reqId !== reqRef.current) return;

      if (d.type === 'delta') {
        accRef.current += d.text;
        setAcc(accRef.current);
        return;
      }
      if (d.type === 'replace') {
        accRef.current = d.text;
        setAcc(accRef.current);
        return;
      }
      if (d.type === 'status') {
        setStateText(d.message || '');
        setErr(false);
        return;
      }
      if (d.type === 'error') {
        accRef.current += `${accRef.current ? '\n\n' : ''}> ⚠️ ${d.message}`;
        setAcc(accRef.current);
        setStateText('请求失败');
        setErr(true);
      }
      finish();
    });
  }, []);

  const finish = () => {
    const text = accRef.current;
    if (text) {
      setMessages((prev) => {
        const next = [...prev, { role: 'assistant', content: text, src: srcRef.current }];
        persistMessages(next);
        return next;
      });
    }
    accRef.current = '';
    setAcc('');
    setStreaming(false);
    setSrcLive(null);
    reqRef.current = null;
  };

  const addFiles = async (files) => {
    const picked = Array.from(files || []).filter((f) => /^image\//.test(f.type));
    if (!picked.length) return;
    const room = MAX_IMAGES - imgs.length;
    if (room <= 0) return toast(`最多 ${MAX_IMAGES} 张图片`);
    setImgBusy(true);
    const urls = await filesToDataUrls(picked.slice(0, room));
    setImgBusy(false);
    if (!urls.length) return toast('图片读取失败');
    setImgs((prev) => [...prev, ...urls].slice(0, MAX_IMAGES));
    if (picked.length > room) toast(`最多 ${MAX_IMAGES} 张图片，多的已忽略`);
  };

  const send = () => {
    if (streaming) return;
    const text = (inputRef.current?.value || '').trim();
    const shots = imgs;
    if (!text && !shots.length) return;
    const provider = current;
    if (!provider) return toast('还没有可用的供应商');
    if (!provider.hasKey) {
      toast('先配置 API Key');
      return onOpenKeys();
    }
    if (shots.length && provider.search) {
      toast('搜索来源不支持图片，请切到对话模型');
      return;
    }

    const input = inputRef.current;
    input.value = '';
    input.style.height = 'auto';
    setImgs([]);

    const payload = { role: 'user', content: text };
    if (shots.length) payload.images = shots;
    const next = [...messages, payload];
    setMessages(next);
    persistMessages(next);

    // 记住这条回答是谁给的，历史消息不能跟着当前下拉走
    srcRef.current = provider.search
      ? { name: provider.name, model: '' }
      : { name: provider.name, model: (model || '').trim() || provider.model || '' };
    setSrcLive(srcRef.current);

    accRef.current = '';
    setAcc('');
    setStreaming(true);
    setStateText('生成中…');
    setErr(false);
    const reqId = 'r' + Date.now() + Math.random().toString(36).slice(2, 6);
    reqRef.current = reqId;

    if (provider.search) {
      api.searchWeb({ reqId, query: text, engine: provider.search });
      return;
    }
    api.chatSend({
      reqId,
      providerId: provider.id,
      model: (model || '').trim() || provider.model,
      messages: next.map(toApiMessage),
    });
  };

  const stop = () => {
    if (reqRef.current) api.chatStop(reqRef.current);
  };

  const choose = (id) => {
    setProviderId(id);
    try {
      localStorage.setItem(PROV_KEY, id);
    } catch {}
    setMenuOpen(false);
  };

  // 菜单键盘操作
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % Math.max(1, flat.length));
        return;
      }
      if (e.key === 'Enter') {
        const p = flat[activeIdx];
        if (p) {
          e.preventDefault();
          choose(p.id);
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen, activeIdx, flat.length]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [menuOpen]);

  const noMessages = messages.length === 0 && !streaming;

  return (
    <div className="chat" id="chatView" hidden={hidden}>
      <div className="chat-bar">
        <div className={'chat-picker' + (menuOpen ? ' open' : '')} ref={pickerRef}>
          <button
            type="button"
            className="chat-select"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            title={current ? (current.search ? `${current.name} · 读搜索结果页${current.proxyNote ? ' · 走代理' : ''}` : `${current.name} · ${current.model}`) : '选择对话来源'}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
              setActiveIdx(Math.max(0, flat.findIndex((p) => p.id === current?.id)));
            }}
          >
            <span className="cs-text">{current ? current.name : '加载中'}</span>
            <IconCaret />
          </button>

          {menuOpen && (
            <div className="chat-menu" role="listbox">
              {groups.map((g) => (
                <div key={g.title}>
                  <div className="cm-group">{g.title}</div>
                  {g.items.map((p) => {
                    const on = p.id === current?.id;
                    const idx = flat.findIndex((x) => x.id === p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="option"
                        aria-selected={on}
                        className={'cm-item' + (on ? ' on' : '') + (idx === activeIdx ? ' active' : '')}
                        onClick={() => choose(p.id)}
                      >
                        <span className="cm-name">{p.name}</span>
                        {g.kind === 'search' && <span className={'cm-chip' + (p.proxyNote ? ' proxy' : '')}>{p.proxyNote ? '走代理' : '网页'}</span>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        <input
          className="chat-model"
          placeholder={current?.search ? (current.proxyNote ? '由搜索结果页决定 · 走代理' : '由搜索结果页决定') : '模型 ID'}
          spellCheck={false}
          value={current?.search ? '' : model}
          disabled={!!current?.search}
          onChange={(e) => setModel(e.target.value)}
        />
        <span className={'chat-state' + (err ? ' err' : '')}>{stateText}</span>
        <div className="grow" />
        <button
          className="btn"
          onClick={() => {
            if (streaming) return toast('先停止当前回复');
            setMessages([]);
            try {
              localStorage.setItem(MSG_KEY, '[]');
            } catch {}
            toast('已开始新对话');
          }}
        >
          新对话
        </button>
        <button className="btn" onClick={onOpenKeys}>
          API 密钥
        </button>
      </div>

      <div className="chat-scroll" ref={scrollRef}>
        <div className="chat-inner">
          {noMessages && (
            <div className="chat-hero" onClick={() => inputRef.current?.focus()}>
              <div className="hero-mark">✦</div>
              {current && current.hasKey ? (
                <>
                  <h2>{current.name}</h2>
                  <div className="hero-chip">{current.search ? '读搜索结果页' : current.model || '默认模型'}</div>
                  <p>{current.search ? '输入问题，我打开结果页把 AI 摘要读回来，末尾附来源链接。' : '直接调用 API，回答逐字流式输出，不打开任何网页。'}</p>
                </>
              ) : (
                <>
                  <h2>直接调 API，不打开网页</h2>
                  <p>硅基流动、百炼、方舟、千帆、智谱、魔搭，一个 Key 就开聊。</p>
                  <button className="hero-btn" onClick={onOpenKeys}>
                    配置 API 密钥
                  </button>
                </>
              )}
            </div>
          )}

          {messages.map((m, i) => (
            <Message key={i} m={m} providerName={(m.src && m.src.name) || 'AI'} modelName={m.src && m.src.model} />
          ))}

          {streaming && (
            <div className="msg assistant">
              <div className="avatar">AI</div>
              <div className="body">
                <div className="who">
                  {(srcLive && srcLive.name) || 'AI'}
                  {srcLive && srcLive.model ? <span className="who-model">{srcLive.model}</span> : null}
                </div>
                {acc ? (
                  <Suspense fallback={<MdFallback text={acc} />}>
                    <Markdown text={acc} streaming />
                  </Suspense>
                ) : (
                  <div className="md"><span className="cursor" /></div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="composer">
        <div
          className="composer-box"
          onDragOver={(e) => {
            if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
          }}
          onDrop={(e) => {
            if (!e.dataTransfer?.files?.length) return;
            e.preventDefault();
            addFiles(e.dataTransfer.files);
          }}
        >
          {imgs.length > 0 && (
            <div className="composer-thumbs">
              {imgs.map((src, i) => (
                <div className="thumb" key={i}>
                  <img src={src} alt="" />
                  <button className="thumb-x" title="移除" onClick={() => setImgs((p) => p.filter((_, k) => k !== i))}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="composer-row">
            <button className="attach-btn" title="添加图片（也可以直接粘贴或拖进来）" onClick={() => fileRef.current?.click()} disabled={imgBusy}>
              <IconPlus width="17" height="17" strokeWidth="1.9" />
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              placeholder={
                imgs.length
                  ? `已选 ${imgs.length} 张图 · 说说想让我看什么`
                  : '给模型发消息 · Enter 发送，Shift+Enter 换行 · 可粘贴图片'
              }
              spellCheck={false}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.files || []).filter((f) => /^image\//.test(f.type));
                if (files.length) {
                  e.preventDefault();
                  addFiles(files);
                }
              }}
              onInput={(e) => {
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = Math.min(200, el.scrollHeight) + 'px';
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className={'send-btn' + (streaming ? ' stop' : '')} title={streaming ? '停止' : '发送'} aria-label={streaming ? '停止' : '发送'} onClick={() => (streaming ? stop() : send())}>
              {streaming ? <IconStop /> : <IconSend />}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </div>
    </div>
  );
}