// 图片附件：读成 dataURL 并按长边缩放，控制体积（localStorage 与请求体都要吃得下）
const MAX_EDGE = 1280;
const QUALITY = 0.85;

export function fileToDataUrl(file, maxEdge = MAX_EDGE, quality = QUALITY) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('不是图片文件'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('图片解析失败'));
      img.onload = () => {
        const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        // PNG 里有大面积透明（图标/截图）时保留 PNG，其余走 JPEG 省体积
        const keepPng = file.type === 'image/png' && file.size < 220 * 1024;
        resolve(keepPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export async function filesToDataUrls(files, maxEdge) {
  const out = [];
  for (const f of Array.from(files || [])) {
    try {
      out.push(await fileToDataUrl(f, maxEdge));
    } catch {}
  }
  return out;
}

// 把一条消息转成 OpenAI 兼容的多模态 content
export function toApiMessage(m) {
  if (m.role === 'user' && Array.isArray(m.images) && m.images.length) {
    const parts = [];
    if (m.content) parts.push({ type: 'text', text: m.content });
    for (const url of m.images) parts.push({ type: 'image_url', image_url: { url } });
    return { role: 'user', content: parts };
  }
  return { role: m.role, content: m.content };
}